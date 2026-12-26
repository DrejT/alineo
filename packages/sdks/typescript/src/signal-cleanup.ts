export const TERMINATION_SIGNALS = ["SIGINT", "SIGTERM"] as const;
export type TerminationSignal = (typeof TERMINATION_SIGNALS)[number];

export interface SignalTarget {
  once(event: TerminationSignal, listener: () => void): unknown;
  off(event: TerminationSignal, listener: () => void): unknown;
  listenerCount(event: TerminationSignal): number;
  getMaxListeners(): number;
  setMaxListeners(n: number): unknown;
}

/**
 * Register best-effort `SIGINT`/`SIGTERM` cleanup handlers that do not conflict with other
 * listeners on the same process.
 *
 * - Runs `cleanup()` at most once even if multiple signals arrive.
 * - Swallows errors thrown by `cleanup()` so termination cannot hang on an unhandled rejection.
 * - Re-raises the signal only when no other listener remains registered on it, preserving
 *   default OS termination semantics without calling `process.exit()` prematurely.
 */
export function installSignalCleanup(
  target: SignalTarget,
  cleanup: () => Promise<void>,
  reRaise: (signal: TerminationSignal) => void = (signal) => {
    process.kill(process.pid, signal);
  },
): () => void {
  let triggered = false;
  let disposed = false;
  const listeners = new Map<TerminationSignal, () => void>();

  const maxListeners = target.getMaxListeners();
  if (maxListeners > 0) {
    target.setMaxListeners(maxListeners + TERMINATION_SIGNALS.length);
  }

  const detach = () => {
    if (disposed) return;
    disposed = true;
    for (const [signal, listener] of listeners) {
      target.off(signal, listener);
    }
    listeners.clear();
  };

  for (const signal of TERMINATION_SIGNALS) {
    const handler = () => {
      if (triggered) return;
      triggered = true;
      detach();
      void Promise.resolve()
        .then(cleanup)
        .catch(() => {})
        .finally(() => {
          if (target.listenerCount(signal) === 0) {
            reRaise(signal);
          }
        });
    };
    listeners.set(signal, handler);
    target.once(signal, handler);
  }

  return detach;
}
