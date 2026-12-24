import { describe, expect, it } from "bun:test";
import {
  ClaudePermissionGate,
  ClaudeTurnMapper,
  policyToolName,
  type Frame,
} from "../src/bridge/claude-events";
import { normalizePermissions } from "../src/permissions";

const signal = () => new AbortController().signal;

describe("ClaudeTurnMapper", () => {
  it("keeps the turn's messages in the shape of Pi's and ends with done", () => {
    const m = new ClaudeTurnMapper("list");
    m.map({ type: "system", subtype: "init", session_id: "s1" });
    m.map({
      type: "assistant",
      uuid: "a1",
      message: {
        id: "m1",
        content: [
          { type: "text", text: "Looking." },
          { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } },
        ],
      },
    });
    const end = m.map({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "a.txt" }] },
    });
    expect(end[0]).toMatchObject({ type: "tool_end", toolName: "Bash", result: "a.txt" });
    const done = m.map({ type: "result", subtype: "success" });
    expect(m.sessionId).toBe("s1");
    expect(m.lastText).toBe("Looking.");
    expect(done).toEqual([{ type: "done", reason: "completed", messages: m.turn.messages }]);
    expect(m.turn.messages.map((x) => x.role)).toEqual(["user", "assistant", "toolResult"]);
  });

  it("ends a failed turn with an error message in the log", () => {
    const m = new ClaudeTurnMapper("x");
    const frames = m.map({ type: "result", subtype: "error_during_execution", is_error: true });
    expect(frames.map((f) => f.type)).toEqual(["error", "done"]);
    expect(m.turn.messages.at(-1)).toMatchObject({ stopReason: "error" });
  });
});

describe("ClaudePermissionGate", () => {
  const policy = normalizePermissions({ mode: "ask" } as never);

  it("names an MCP tool by its own name", () => {
    expect(policyToolName("mcp__sandbox__bash")).toBe("bash");
    expect(policyToolName("mcp__sandbox__glob")).toBe("find");
    expect(policyToolName("Bash")).toBe("bash");
  });

  it("allows everything when there is no policy", async () => {
    const gate = new ClaudePermissionGate(
      () => undefined,
      () => {},
    );
    const r = await gate.canUseTool(
      "mcp__sandbox__bash",
      { command: "ls" },
      {
        toolUseID: "1",
        signal: signal(),
      },
    );
    expect(r.behavior).toBe("allow");
  });

  it("holds a call, then runs it once the operator answers", async () => {
    const frames: Frame[] = [];
    const gate = new ClaudePermissionGate(
      () => policy,
      (f) => frames.push(f),
    );
    const call = gate.canUseTool(
      "mcp__sandbox__bash",
      { command: "rm -rf x" },
      {
        toolUseID: "r1",
        signal: signal(),
      },
    );
    expect(gate.list().map((p) => p.requestId)).toEqual(["r1"]);
    expect(frames[0]).toMatchObject({ type: "permission_request", tool: "bash" });
    expect(gate.resolve("r1", { kind: "once" })).toBe(true);
    expect((await call).behavior).toBe("allow");
    expect(gate.list()).toEqual([]);
    expect(gate.resolve("r1", { kind: "once" })).toBe(false);
  });

  it("denies a held call that is rejected, and rejectAll ends the rest", async () => {
    const gate = new ClaudePermissionGate(
      () => policy,
      () => {},
    );
    const call = gate.canUseTool(
      "mcp__sandbox__bash",
      { command: "x" },
      {
        toolUseID: "r2",
        signal: signal(),
      },
    );
    gate.rejectAll("The turn ended.");
    const r = await call;
    expect(r).toMatchObject({ behavior: "deny" });
  });
});
