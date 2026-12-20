import { describe, expect, it, vi } from "vitest";
import type { ExecChannel, ExecEvent } from "@alineo-labs/provider";
import { SandboxHandle } from "../src/sandbox/index.ts";
import type { IStorageAdapter } from "../src/ledger.ts";
import { stubChannel } from "./channel-stub.ts";
import { stubProvider } from "./provider-stub.ts";

function adapter(): IStorageAdapter {
  return {
    append: vi.fn().mockResolvedValue(undefined),
    readAll: vi.fn().mockResolvedValue([]),
    lastCheckpoint: vi.fn().mockResolvedValue(null),
    listCheckpoints: vi.fn().mockResolvedValue([]),
    listSandboxDetails: vi.fn().mockResolvedValue([]),
    listAllSandboxDetails: vi.fn().mockResolvedValue([]),
    getSandboxDetails: vi.fn().mockResolvedValue(null),
    deleteSandbox: vi.fn().mockResolvedValue(undefined),
    getEnvironment: vi.fn().mockResolvedValue(null),
    saveEnvironment: vi.fn().mockResolvedValue(undefined),
    deleteEnvironment: vi.fn().mockResolvedValue(undefined),
    listEnvironments: vi.fn().mockResolvedValue([]),
  };
}

const out = (text: string): ExecEvent => ({ type: "stdout", text, timestamp: 0 });
const init = (id: string): ExecEvent => ({ type: "init", text: id, timestamp: 0 });
const exit0: ExecEvent = { type: "error", error: { evalue: "0" }, timestamp: 0 };

/** A channel whose command streams `events`, optionally throwing partway, and records interrupts. */
function channelWith(events: ExecEvent[], failAfter?: number) {
  const interruptCommand = vi.fn().mockResolvedValue(undefined);
  const channel: ExecChannel = stubChannel({
    withSignal: () => channel,
    // eslint-disable-next-line typescript/require-await -- an async generator by signature
    executeCommand: async function* () {
      let n = 0;
      for (const ev of events) {
        if (failAfter !== undefined && n++ >= failAfter) throw new Error("stream broke");
        yield ev;
      }
    },
    interruptCommand,
  });
  return { channel, interruptCommand };
}

function sandboxWith(channel: ExecChannel) {
  const provider = stubProvider({ connectExec: vi.fn().mockResolvedValue(channel) });
  return new SandboxHandle("sb-1", "t", { provider, adapter: adapter() });
}

describe("the abort listener on exec()", () => {
  /** A channel whose command runs until its request is aborted. `sendId` delivers its `init`. */
  function hangingChannel() {
    const { channel, interruptCommand } = channelWith([]);
    let started!: () => void;
    const running = new Promise<void>((r) => (started = r));
    let sendId!: () => void;
    const idSent = new Promise<void>((r) => (sendId = r));
    channel.withSignal = (signal) => ({
      ...channel,
      executeCommand: async function* () {
        started();
        const aborted = new Promise<never>((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason as Error), { once: true });
        });
        aborted.catch(() => {});
        await Promise.race([idSent, aborted]);
        yield init("cmd-1");
        await aborted;
      },
    });
    return { channel, interruptCommand, running, sendId };
  }

  it("stops the command by its own id when the signal aborts while it runs", async () => {
    const { channel, interruptCommand, sendId } = hangingChannel();
    const sb = sandboxWith(channel);
    const controller = new AbortController();

    const ended = Promise.resolve(sb.exec("sleep 60", { signal: controller.signal })).catch(
      (e: unknown) => e,
    );
    sendId();
    await new Promise((r) => setTimeout(r, 20));
    controller.abort();

    expect(((await ended) as Error).name).toBe("AbortError");
    expect(interruptCommand.mock.calls).toEqual([["cmd-1"]]);
  });

  it("still stops the command when the abort comes before its id", async () => {
    const { channel, interruptCommand, running, sendId } = hangingChannel();
    const sb = sandboxWith(channel);
    const controller = new AbortController();

    const ended = Promise.resolve(sb.exec("sleep 60", { signal: controller.signal })).catch(
      (e: unknown) => e,
    );
    await running;
    controller.abort();
    expect(interruptCommand).not.toHaveBeenCalled();
    sendId();

    expect(((await ended) as Error).name).toBe("AbortError");
    expect(interruptCommand.mock.calls).toEqual([["cmd-1"]]);
  });

  it("rejects when the id never comes", async () => {
    const { channel, interruptCommand, running } = hangingChannel();
    const sb = sandboxWith(channel);
    const controller = new AbortController();

    const ended = Promise.resolve(sb.exec("sleep 60", { signal: controller.signal })).catch(
      (e: unknown) => e,
    );
    await running;
    controller.abort();

    expect(((await ended) as Error).name).toBe("AbortError");
    expect(interruptCommand).not.toHaveBeenCalled();
  });

  it("does not start the command when the abort comes before it is sent", async () => {
    const { channel } = channelWith([init("cmd-1"), exit0]);
    const executeCommand = vi.spyOn(channel, "executeCommand");
    const controller = new AbortController();
    const provider = stubProvider({ connectExec: vi.fn().mockResolvedValue(channel) });
    const sb = new SandboxHandle("sb-1", "t", {
      provider,
      adapter: adapter(),
      hooks: { onExecStart: () => controller.abort() },
    });

    await expect(
      Promise.resolve(sb.exec("sleep 60", { signal: controller.signal })),
    ).rejects.toThrow();
    expect(executeCommand).not.toHaveBeenCalled();
  });

  it("is removed when the command finishes, so a later abort interrupts nothing", async () => {
    const { channel, interruptCommand } = channelWith([init("cmd-1"), out("a\n"), exit0]);
    const sb = sandboxWith(channel);
    const controller = new AbortController();

    await sb.exec("echo a", { signal: controller.signal });
    controller.abort();

    expect(interruptCommand).not.toHaveBeenCalled();
  });

  it("is removed when the stream fails partway, so a later abort interrupts nothing", async () => {
    const { channel, interruptCommand } = channelWith([init("cmd-1"), out("a\n"), exit0], 2);
    const sb = sandboxWith(channel);
    const controller = new AbortController();

    await expect(
      Promise.resolve(sb.exec("echo a", { signal: controller.signal, strict: false })),
    ).rejects.toThrow("stream broke");
    // The next command on this channel is not the one this signal was for.
    controller.abort();

    expect(interruptCommand).not.toHaveBeenCalled();
  });
});
