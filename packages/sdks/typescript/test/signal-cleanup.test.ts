import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { installSignalCleanup } from "../src/signal-cleanup.ts";

function makeTarget() {
  const emitter = new EventEmitter();
  return { emitter, target: emitter };
}

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

describe("installSignalCleanup", () => {
  it("runs cleanup on SIGTERM and re-raises when no other listener exists", async () => {
    const { emitter, target } = makeTarget();
    const cleanup = vi.fn().mockResolvedValue(undefined);
    const reRaise = vi.fn();

    installSignalCleanup(target, cleanup, reRaise);
    emitter.emit("SIGTERM");
    await flush();

    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(reRaise).toHaveBeenCalledWith("SIGTERM");
    expect(emitter.listenerCount("SIGINT")).toBe(0);
    expect(emitter.listenerCount("SIGTERM")).toBe(0);
  });

  it("runs cleanup on SIGINT and re-raises when no other listener exists", async () => {
    const { emitter, target } = makeTarget();
    const cleanup = vi.fn().mockResolvedValue(undefined);
    const reRaise = vi.fn();

    installSignalCleanup(target, cleanup, reRaise);
    emitter.emit("SIGINT");
    await flush();

    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(reRaise).toHaveBeenCalledWith("SIGINT");
  });

  it("does not re-raise when another listener is registered for the signal", async () => {
    const { emitter, target } = makeTarget();
    const userHandler = vi.fn();
    emitter.on("SIGTERM", userHandler);

    const cleanup = vi.fn().mockResolvedValue(undefined);
    const reRaise = vi.fn();
    installSignalCleanup(target, cleanup, reRaise);

    emitter.emit("SIGTERM");
    await flush();

    expect(userHandler).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(reRaise).not.toHaveBeenCalled();
  });

  it("runs cleanup at most once when multiple signals arrive", async () => {
    const { emitter, target } = makeTarget();
    let finish!: () => void;
    const cleanup = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const reRaise = vi.fn();

    installSignalCleanup(target, cleanup, reRaise);
    emitter.emit("SIGINT");
    emitter.emit("SIGTERM");
    await flush();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(reRaise).not.toHaveBeenCalled();

    finish();
    await flush();
    expect(reRaise).toHaveBeenCalledTimes(1);
    expect(reRaise).toHaveBeenCalledWith("SIGINT");
  });

  it("swallows cleanup failures and still re-raises when sole listener", async () => {
    const { emitter, target } = makeTarget();
    const cleanup = vi.fn().mockRejectedValue(new Error("delete failed"));
    const reRaise = vi.fn();

    installSignalCleanup(target, cleanup, reRaise);
    emitter.emit("SIGTERM");
    await flush();

    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(reRaise).toHaveBeenCalledWith("SIGTERM");
  });

  it("dispose() removes listeners without running cleanup", async () => {
    const { emitter, target } = makeTarget();
    const cleanup = vi.fn().mockResolvedValue(undefined);
    const reRaise = vi.fn();

    const dispose = installSignalCleanup(target, cleanup, reRaise);
    dispose();
    emitter.emit("SIGTERM");
    await flush();

    expect(cleanup).not.toHaveBeenCalled();
    expect(reRaise).not.toHaveBeenCalled();
    expect(emitter.listenerCount("SIGINT")).toBe(0);
    expect(emitter.listenerCount("SIGTERM")).toBe(0);
  });
});
