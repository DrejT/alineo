import { afterAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import type { HarnessEvent } from "../src/harness";
import { startCodexBridge, stopCodexBridges } from "./fixtures/codex-bridge-harness";

setDefaultTimeout(20_000);
afterAll(stopCodexBridges);

async function collect(it: AsyncIterable<HarnessEvent>): Promise<HarnessEvent[]> {
  const out: HarnessEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

describe("CodexAdapter against the built bridge", () => {
  it("carries the thread id on run_start and the turn id as messageId", async () => {
    const a = await startCodexBridge({ kind: "text", text: "hello" });
    const evs = await collect(a.runTurn({ message: "x" }));
    expect(evs[0]).toMatchObject({ type: "run_start", sessionRef: "th-1" });
    expect(evs.find((e) => e.type === "message_start")).toMatchObject({ messageId: "tu-1" });
    expect(evs.flatMap((e) => (e.type === "text" ? [e.text] : [])).join("")).toBe("hello");
  });

  it("names a command execution bash, with its output as the result", async () => {
    const a = await startCodexBridge({ kind: "tool", toolName: "ls", result: "a b" });
    const evs = await collect(a.runTurn({ message: "x" }));
    expect(evs.find((e) => e.type === "tool_start")).toMatchObject({
      toolName: "bash",
      args: { command: "ls" },
    });
    expect(evs.find((e) => e.type === "tool_end")).toMatchObject({
      toolName: "bash",
      result: "a b",
      isError: false,
    });
  });

  it("accepts a steer while a turn runs, and the turn can then finish", async () => {
    const a = await startCodexBridge({ kind: "hang", finishOnSteer: true });
    const run = collect(a.runTurn({ message: "work" }));
    await Bun.sleep(150);
    await a.steer("also say hello");
    const evs = await run;
    expect(evs.at(-1)).toMatchObject({ type: "done", reason: "completed" });
  });

  it("refuses a steer between turns", async () => {
    const a = await startCodexBridge({ kind: "text", text: "x" });
    let message = "";
    try {
      await a.steer("go left");
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    }
    expect(message).toContain("no turn in progress");
  });

  it("forks at the turn id it issued, and compacts", async () => {
    const a = await startCodexBridge({ kind: "text", text: "hello" });
    const evs = await collect(a.runTurn({ message: "x" }));
    const mid = evs.flatMap((e) => (e.type === "message_start" ? [e.messageId] : []))[0];
    expect(mid).toBe("tu-1");
    expect((await a.forkAt(mid ?? "")).sessionRef).toBe("th-fork-tu-1");
    await a.compact();
  });

  it("reports a failed turn as one error then one done", async () => {
    const a = await startCodexBridge({ kind: "fail", message: "model overloaded" });
    const evs = await collect(a.runTurn({ message: "x" }));
    expect(evs.filter((e) => e.type === "done")).toHaveLength(1);
    // The real app-server reports it twice (error notification, then turn/completed).
    expect(evs.filter((e) => e.type === "error")).toHaveLength(1);
    expect(evs.find((e) => e.type === "error")).toMatchObject({ message: "model overloaded" });
  });

  it("declines a call the policy denies, without asking", async () => {
    const a = await startCodexBridge(
      { kind: "permission", tool: "bash", target: "rm -rf /" },
      {
        permissions: { default: "allow", rules: [], disabledTools: ["bash"], restrictToTools: [] },
      },
    );
    const evs = await collect(a.runTurn({ message: "x" }));
    expect(evs.some((e) => e.type === "permission_request")).toBe(false);
    expect(evs.some((e) => e.type === "tool_end" && !e.isError)).toBe(false);
  });
});

describe("Codex's built-in web search under a policy", () => {
  const policy = (extra: Record<string, unknown>) => ({
    default: "allow",
    rules: [],
    disabledTools: [],
    restrictToTools: [],
    ...extra,
  });

  /** The params the bridge sent on `thread/start`, read from the stub's record. */
  async function threadStart(permissions: object): Promise<Record<string, unknown>> {
    const file = `${process.env.TMPDIR ?? "/tmp"}/codex-record-${crypto.randomUUID()}.jsonl`;
    process.env.ALINEO_STUB_RECORD = file;
    try {
      const a = await startCodexBridge({ kind: "text", text: "hi" }, { permissions });
      await collect(a.runTurn({ message: "x" }));
    } finally {
      delete process.env.ALINEO_STUB_RECORD;
    }
    type Recorded = { method: string; params: Record<string, unknown> };
    const lines = (await Bun.file(file).text()).trim().split("\n");
    const recorded = lines.map((l) => JSON.parse(l) as Recorded);
    const start = recorded.find((r) => r.method === "thread/start");
    if (!start) throw new Error("the bridge sent no thread/start");
    return start.params;
  }

  it("is off when the policy would ask: Codex never asks before a search", async () => {
    const params = await threadStart(policy({ default: "ask" }));
    expect(params).toMatchObject({
      approvalPolicy: "untrusted",
      sandbox: "workspace-write",
      config: { web_search: "disabled" },
    });
  });

  it("is off when the policy restricts tools and leaves it out", async () => {
    const params = await threadStart(policy({ restrictToTools: ["bash", "read"] }));
    expect(params.config).toEqual({ web_search: "disabled" });
  });

  it("stays on when the policy allows it", async () => {
    const params = await threadStart(policy({}));
    expect(params.config).toBeUndefined();
  });
});

describe("CodexAdapter permission timers", () => {
  it("does not count paused time toward the timeout, so a late answer still allows once", async () => {
    const a = await startCodexBridge(
      { kind: "permission", tool: "bash", target: "echo hi" },
      { env: { ALINEO_PERMISSION_TIMEOUT_MS: "400" } },
    );
    const events: HarnessEvent[] = [];
    let requestId = "";
    const run = (async () => {
      for await (const e of a.runTurn({ message: "x" })) {
        events.push(e);
        if (e.type === "permission_request") requestId = e.requestId;
      }
    })();
    for (let i = 0; i < 100 && !requestId; i++) await Bun.sleep(20);
    expect(requestId).not.toBe("");

    await a.pausePermissionTimers();
    await Bun.sleep(600);
    expect((await a.listPendingPermissions()).map((p) => p.requestId)).toContain(requestId);

    await a.resumePermissionTimers();
    await a.resolvePermission(requestId, { kind: "once" });
    await run;

    expect(events.find((e) => e.type === "permission_resolved")).toMatchObject({
      requestId,
      decision: { kind: "once" },
    });
    expect(events.some((e) => e.type === "tool_end" && !e.isError)).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "done", reason: "completed" });
  }, 20_000);
});
