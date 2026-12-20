/**
 * The sandbox as a tool of a loop that runs in alineod.
 *
 * The agent does not own a container: it asks for one when a tool needs it, and the one it gets
 * can be lost and replaced while a turn runs. Nothing in here trusts what the container answers.
 */
import type { SandboxHandle } from "@alineo-labs/sandbox";
import { sleep } from "../util";
import type { Gate } from "./gate";

/** The calls a tool makes on a sandbox. */
export type Machine = Pick<
  SandboxHandle,
  | "sandboxId"
  | "startCommand"
  | "commandStatus"
  | "commandOutput"
  | "stopCommand"
  | "writeFileBytes"
>;

export interface Computer {
  /** The sandbox to work in. Makes one on the first call, and after the last one was lost. */
  machine(signal?: AbortSignal): Promise<Machine>;
  /** Whether `machine` is gone for good, and its commands with it. Asked after a failed call. */
  isGone(machine: Machine): Promise<boolean>;
}

/** The container was lost while something ran in it. */
export class MachineLost extends Error {
  override readonly name = "MachineLost";
}

/** One request to the sandbox. A command takes as long as it takes: this is for asking about it. */
const CALL_TIMEOUT_MS = 30_000;
const MAX_FAILED_CALLS = 5;
const FIRST_POLL_MS = 15;
const MAX_POLL_MS = 400;

export interface FollowOptions {
  gate: Gate;
  onBytes(bytes: Uint8Array): void;
  signal?: AbortSignal;
  /** Counted only while the gate is open. */
  timeoutMs?: number;
}

/** Bound a call that takes no signal of its own. The request may go on, but nobody waits for it. */
export async function bounded<T>(
  work: (signal: AbortSignal) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const limit = AbortSignal.timeout(CALL_TIMEOUT_MS);
  const both = signal ? AbortSignal.any([signal, limit]) : limit;
  both.throwIfAborted();
  let stop: () => void = () => {};
  const aborted = new Promise<never>((_, reject) => {
    stop = () => {
      reject(both.reason instanceof Error ? both.reason : new Error("aborted"));
    };
    both.addEventListener("abort", stop, { once: true });
  });
  try {
    return await Promise.race([work(both), aborted]);
  } finally {
    both.removeEventListener("abort", stop);
  }
}

async function nap(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return sleep(ms);
  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * Read a started command's output to its end. Any process that has the id can do this, which is
 * how a command outlives a restart of alineod.
 *
 * Throws `MachineLost` when the container is gone, and the abort reason on an abort. It never
 * stops the command: that is the caller's decision.
 */
export async function follow(
  computer: Computer,
  machine: Machine,
  commandId: string,
  opts: FollowOptions,
): Promise<{ exitCode: number } | { timedOut: true }> {
  const { gate, signal, onBytes, timeoutMs } = opts;
  const startedAt = Date.now();
  const heldBefore = gate.heldFor();
  const overdue = () =>
    timeoutMs !== undefined && Date.now() - startedAt - (gate.heldFor() - heldBefore) >= timeoutMs;

  let cursor = 0;
  let wait = FIRST_POLL_MS;
  let failed = 0;
  for (;;) {
    signal?.throwIfAborted();
    try {
      const status = await gate.run(
        () => bounded((s) => machine.commandStatus(commandId, { signal: s }), signal),
        signal,
      );
      if (!status) throw new MachineLost("the sandbox does not know this command");
      // A command that writes faster than this reads would never drain, so each page also looks at
      // the abort and the clock.
      for (;;) {
        const at = cursor;
        const page = await gate.run(
          () => bounded((s) => machine.commandOutput(commandId, { cursor: at, signal: s }), signal),
          signal,
        );
        if (page.bytes.length === 0 || page.cursor <= cursor) break;
        cursor = page.cursor;
        onBytes(page.bytes);
        signal?.throwIfAborted();
        if (overdue()) return { timedOut: true };
      }
      if (!status.running) return { exitCode: status.exitCode ?? -1 };
      failed = 0;
    } catch (err) {
      if (signal?.aborted || err instanceof MachineLost) throw err;
      if (await computer.isGone(machine)) throw new MachineLost("the sandbox is gone");
      if (++failed >= MAX_FAILED_CALLS) throw err;
    }
    if (overdue()) return { timedOut: true };
    await nap(wait, signal);
    wait = Math.min(wait * 1.6, MAX_POLL_MS);
  }
}

/** Stop a command without waiting on a sandbox that may be frozen or gone. */
export async function stop(machine: Machine, commandId: string): Promise<void> {
  await bounded(() => machine.stopCommand(commandId)).catch(() => {});
}
