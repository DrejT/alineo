import { describe, expect, test } from "bun:test";
import {
  frameCommand,
  needsFramePolling,
  pollBrowserFrames,
  relayBrowserStream,
  type RelayUpstream,
} from "../src/index";

const JPEG_A = "/9j/AAAA";
const JPEG_B = "/9j/BBBB";
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

/** A sandbox whose exec returns the queued outputs in order, then the last one forever. */
function sandbox(outputs: string[]) {
  const cmds: string[] = [];
  let i = 0;
  return {
    cmds,
    exec: (cmd: string) => {
      cmds.push(cmd);
      const stdout = outputs[Math.min(i++, outputs.length - 1)] ?? "";
      return Promise.resolve({ stdout, stderr: "", exitCode: 0 });
    },
  };
}

describe("needsFramePolling", () => {
  test("only a connected Obscura stream that is not screencasting", () => {
    const base = { type: "status", connected: true, screencasting: false, engine: "obscura" };
    expect(needsFramePolling(base)).toBe(true);
    expect(needsFramePolling({ ...base, engine: "chrome" })).toBe(false);
    expect(needsFramePolling({ ...base, screencasting: true })).toBe(false);
    expect(needsFramePolling({ ...base, connected: false })).toBe(false);
    expect(needsFramePolling({ ...base, type: "url" })).toBe(false);
    expect(needsFramePolling(null)).toBe(false);
  });
});

describe("frameCommand", () => {
  test("a JPEG screenshot printed as one base64 line, session quoted, quality clamped", () => {
    expect(frameCommand({ session: "a'b", quality: 500 })).toBe(
      "agent-browser --session 'a'\\''b' --json screenshot /tmp/alineo-live-frame.jpg " +
        "--screenshot-format jpeg --screenshot-quality 100 >/dev/null && " +
        "base64 -w0 /tmp/alineo-live-frame.jpg && rm -f /tmp/alineo-live-frame.jpg",
    );
  });
});

describe("pollBrowserFrames", () => {
  test("sends frame messages, skips repeats and non-JPEG output, stops on stop()", async () => {
    const sb = sandbox([JPEG_A, JPEG_A, "", "error text", JPEG_B]);
    type Frame = { type: string; seq: number; data: string };
    const sent: Frame[] = [];
    const poller = pollBrowserFrames(sb, (m) => sent.push(JSON.parse(m) as Frame), {
      intervalMs: 1,
    });
    await tick(60);
    poller.stop();
    const n = sb.cmds.length;
    await tick(20);
    expect(sb.cmds.length).toBe(n);
    expect(sent.map((f) => [f.type, f.seq, f.data])).toEqual([
      ["frame", 1, JPEG_A],
      ["frame", 2, JPEG_B],
    ]);
  });

  test("a failed capture is reported and polling continues", async () => {
    let calls = 0;
    const errors: unknown[] = [];
    const sent: string[] = [];
    const poller = pollBrowserFrames(
      {
        exec: () => {
          calls += 1;
          return calls === 1
            ? Promise.reject(new Error("exec failed"))
            : Promise.resolve({ stdout: JPEG_A, stderr: "", exitCode: 0 });
        },
      },
      (m) => sent.push(m),
      { intervalMs: 1, onError: (e) => errors.push(e) },
    );
    await tick(30);
    poller.stop();
    expect(errors).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });
});

describe("relayBrowserStream with frames", () => {
  test("polls while an Obscura browser is connected, and stops when it disconnects", async () => {
    const listeners: Record<string, Array<(e: { data: unknown }) => void>> = {};
    const upstream: RelayUpstream = {
      send: () => undefined,
      close: () => undefined,
      addEventListener: (type: string, fn: (e: { data: unknown }) => void) => {
        const list = listeners[type] ?? [];
        list.push(fn);
        listeners[type] = list;
      },
    };
    const fire = (data: unknown) => {
      for (const fn of listeners.message ?? []) fn({ data: JSON.stringify(data) });
    };
    const sb = sandbox([JPEG_A, JPEG_B]);
    const toViewer: Array<{ type: string }> = [];
    relayBrowserStream(
      { url: "ws://proxy/p/1", headers: {}, port: 1 },
      { send: (m) => toViewer.push(JSON.parse(m) as { type: string }), close: () => undefined },
      { connect: () => upstream, frames: { sandbox: sb, intervalMs: 1 } },
    );

    fire({ type: "status", connected: false, screencasting: false, engine: "obscura" });
    await tick(10);
    expect(sb.cmds).toHaveLength(0);

    fire({ type: "status", connected: true, screencasting: false, engine: "obscura" });
    await tick(30);
    expect(toViewer.filter((m) => m.type === "frame").length).toBe(2);

    fire({ type: "status", connected: false, screencasting: false, engine: "obscura" });
    const n = sb.cmds.length;
    await tick(20);
    expect(sb.cmds.length).toBe(n);
  });
});
