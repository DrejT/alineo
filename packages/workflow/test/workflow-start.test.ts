import { describe, expect, it, vi } from "vitest";
import { AlineoError, Environment, Sandbox } from "@alineo-labs/sandbox";
import { workflow } from "../src/index.ts";

function execResult(exitCode = 0) {
  return Object.assign(Promise.resolve({ stdout: "ok\n", stderr: "", exitCode }), {
    stdout: function* () {
      yield "ok\n";
    },
  });
}

function fakeHandle(firstExec?: () => unknown) {
  let calls = 0;
  return {
    exec: vi.fn().mockImplementation(() => {
      calls++;
      if (calls === 1 && firstExec) {
        return Object.assign(Promise.reject(firstExec()), { stdout: function* () {} });
      }
      return execResult();
    }),
    close: vi.fn().mockResolvedValue(undefined),
  };
}

function fakeClient(...handles: ReturnType<typeof fakeHandle>[]) {
  const sandbox = vi.fn();
  for (const h of handles) sandbox.mockResolvedValueOnce(h);
  // A real Sandbox instance with only sandbox() replaced: no server is contacted.
  const client: Sandbox = Object.assign(Object.create(Sandbox.prototype) as Sandbox, { sandbox });
  return { client, sandbox };
}

const notReady = () => new AlineoError("EXEC_NOT_READY", "execd not ready for sandbox sb-1");
const opts = { image: "node:22-slim", resources: { cpu: "500m", memory: "256Mi" } };

describe("workflow stage from an environment", () => {
  it("starts the stage's sandbox from the environment, with the stage's extras", async () => {
    const handle = fakeHandle();
    const { client, sandbox } = fakeClient();
    const env = Object.create(Environment.prototype) as Environment;
    const envSandbox = vi.fn().mockResolvedValue(handle);
    Object.assign(env, { sandbox: envSandbox });

    const { vars } = await workflow(client)
      .sandbox({ environment: env, timeout: 600, env: { A: "1" } }, (sb) =>
        sb.exec("echo ok", { as: "out" }),
      )
      .result();

    expect(vars).toEqual({ out: "ok" });
    expect(envSandbox).toHaveBeenCalledWith({ timeout: 600, env: { A: "1" } });
    expect(sandbox).not.toHaveBeenCalled();
    expect(handle.close).toHaveBeenCalledOnce();
  });
});

describe("workflow(client, { startAttempts })", () => {
  it("does not probe the sandbox by default", async () => {
    const handle = fakeHandle();
    const { client } = fakeClient(handle);
    await workflow(client)
      .sandbox(opts, (sb) => sb.exec("echo ok"))
      .result();
    expect(handle.exec).toHaveBeenCalledOnce();
    expect(handle.exec.mock.calls[0]?.[0]).toBe("echo ok");
  });

  it("replaces a sandbox whose exec daemon is never ready", async () => {
    const bad = fakeHandle(notReady);
    const good = fakeHandle();
    const { client, sandbox } = fakeClient(bad, good);

    const { vars } = await workflow(client, { startAttempts: 2 })
      .sandbox(opts, (sb) => sb.exec("echo ok", { as: "out" }))
      .result();

    expect(vars).toEqual({ out: "ok" });
    expect(sandbox).toHaveBeenCalledTimes(2);
    expect(bad.close).toHaveBeenCalledOnce();
    expect(good.exec.mock.calls.map((c): unknown => c[0])).toEqual(["true", "echo ok"]);
  });

  it("gives up after startAttempts sandboxes", async () => {
    const a = fakeHandle(notReady);
    const b = fakeHandle(notReady);
    const { client, sandbox } = fakeClient(a, b);

    await expect(
      workflow(client, { startAttempts: 2 })
        .sandbox(opts, (sb) => sb.exec("echo ok"))
        .result(),
    ).rejects.toThrow("execd not ready");
    expect(sandbox).toHaveBeenCalledTimes(2);
    expect(a.close).toHaveBeenCalledOnce();
    expect(b.close).toHaveBeenCalledOnce();
  });

  it("does not retry other start errors", async () => {
    const bad = fakeHandle(() => new AlineoError("SANDBOX_NOT_FOUND", "gone"));
    const { client, sandbox } = fakeClient(bad, fakeHandle());

    await expect(
      workflow(client, { startAttempts: 3 })
        .sandbox(opts, (sb) => sb.exec("echo ok"))
        .result(),
    ).rejects.toThrow("gone");
    expect(sandbox).toHaveBeenCalledOnce();
    expect(bad.close).toHaveBeenCalledOnce();
  });
});
