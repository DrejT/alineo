import { shellQuote } from "./commands";

/**
 * Live-view frames for a browser whose stream sends none.
 *
 * agent-browser's stream server only screencasts engines it knows can do it. With
 * `--engine obscura` (agent-browser 0.43.0) it reports `"screencasting": false` and sends no
 * `frame` messages at all, even after an explicit `screencast_start` (seen live, 2026-11-29),
 * although Obscura itself answers `Page.startScreencast`. So a live view of an Obscura browser
 * takes screenshots instead: one JPEG at a time through the same agent-browser session, sent to
 * the viewer as the same `frame` message the stream would have sent.
 */

/** The sandbox method the poller uses. A `SandboxHandle` has it. */
export interface FrameSandbox {
  exec(cmd: string): PromiseLike<{ stdout: string }>;
}

export interface FramePollerOptions {
  /** agent-browser session name (`browser({ session })`). Default: agent-browser's own. */
  session?: string;
  /** Time between the end of one capture and the start of the next. Default 1000 ms. */
  intervalMs?: number;
  /** JPEG quality, 1 to 100. Default 60. */
  quality?: number;
  /** Called when a capture fails. The poller keeps going. */
  onError?: (err: unknown) => void;
}

export interface FramePoller {
  /** Stop capturing. Safe to call more than once. A capture already running finishes first. */
  stop(): void;
}

/** True when a stream `status` message says frames will not come by themselves. */
export function needsFramePolling(status: unknown): boolean {
  if (typeof status !== "object" || status === null) return false;
  const s = status as {
    type?: unknown;
    connected?: unknown;
    screencasting?: unknown;
    engine?: unknown;
  };
  return (
    s.type === "status" &&
    s.connected === true &&
    s.screencasting === false &&
    s.engine === "obscura"
  );
}

/** The shell command for one capture: a JPEG screenshot, printed as one line of base64. */
export function frameCommand(opts: Pick<FramePollerOptions, "session" | "quality"> = {}): string {
  const quality = Math.min(100, Math.max(1, Math.round(opts.quality ?? 60)));
  const session = opts.session === undefined ? "" : ` --session ${shellQuote(opts.session)}`;
  const path = "/tmp/alineo-live-frame.jpg";
  return (
    `agent-browser${session} --json screenshot ${path} --screenshot-format jpeg ` +
    `--screenshot-quality ${String(quality)} >/dev/null && base64 -w0 ${path} && rm -f ${path}`
  );
}

/**
 * Capture the page every `intervalMs` and pass each new frame to `send`, as the JSON text of a
 * stream `frame` message (`{ type, seq, data, metadata }`). A frame identical to the last one is
 * not sent again. Captures never overlap. Start it only once the browser is running (see
 * `needsFramePolling`): a screenshot on a session with no browser would launch one.
 */
export function pollBrowserFrames(
  sandbox: FrameSandbox,
  send: (message: string) => void,
  opts: FramePollerOptions = {},
): FramePoller {
  const interval = opts.intervalMs ?? 1000;
  const cmd = frameCommand(opts);
  const state = { stopped: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let seq = 0;
  let last = "";

  const tick = async (): Promise<void> => {
    if (state.stopped) return;
    try {
      const res = await sandbox.exec(cmd);
      const data = res.stdout.trim();
      if (!state.stopped && data.length > 0 && data !== last && data.startsWith("/9j/")) {
        last = data;
        seq += 1;
        send(
          JSON.stringify({
            type: "frame",
            seq,
            data,
            metadata: { timestamp: Date.now(), source: "screenshot" },
          }),
        );
      }
    } catch (err) {
      opts.onError?.(err);
    }
    if (!state.stopped) timer = setTimeout(() => void tick(), interval);
  };
  void tick();

  return {
    stop() {
      state.stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    },
  };
}
