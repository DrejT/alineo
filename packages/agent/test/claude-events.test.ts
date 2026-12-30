
import { describe, expect, it } from "bun:test";
import {
  ClaudePermissionGate,
  ClaudeTurnMapper,
  claudeToolNames,
  policyToolName,
  targetOf,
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

  it("expires a held call and emits the expired resolution", async () => {
    const frames: Frame[] = [];
    let expire!: () => void;
    let cancelled = false;

    const schedule = (callback: () => void, delayMs: number) => {
      expect(delayMs).toBe(25);
      expire = callback;
      return () => {
        cancelled = true;
      };
    };

    const gate = new ClaudePermissionGate(
      () => policy,
      (frame) => frames.push(frame),
      25,
      schedule,
    );

    const call = gate.canUseTool(
      "mcp__sandbox__bash",
      { command: "rm -rf x" },
      {
        toolUseID: "expired-1",
        signal: signal(),
      },
    );

    expect(gate.list().map((p) => p.requestId)).toEqual(["expired-1"]);
    expect(frames[0]).toMatchObject({
      type: "permission_request",
      requestId: "expired-1",
    });

    expire();

    const result = await call;

    expect(result).toMatchObject({
      behavior: "deny",
      message: "Approval expired before an operator responded.",
    });

    expect(frames).toContainEqual({
      type: "permission_resolved",
      requestId: "expired-1",
      decision: { kind: "expired" },
    });

    expect(cancelled).toBe(true);
    expect(gate.list()).toEqual([]);
    expect(gate.resolve("expired-1", { kind: "once" })).toBe(false);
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

describe("ClaudePermissionGate as a PreToolUse hook", () => {
  const hookOf = (
    gate: ClaudePermissionGate,
    name: string,
    input: Record<string, unknown>,
    id = "t1",
  ) =>
    gate.preToolUse({ tool_name: name, tool_input: input, tool_use_id: id }, id, {
      signal: signal(),
    });
  const decisionOf = (r: unknown) =>
    (r as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput
      ?.permissionDecision;

  it("does nothing when there is no policy", async () => {
    const gate = new ClaudePermissionGate(
      () => undefined,
      () => {},
    );
    expect(await hookOf(gate, "Bash", { command: "ls" })).toEqual({});
  });

  it("denies a tool that a layer disables, and a call that a rule denies, before the SDK decides", async () => {
    const policy = normalizePermissions({
      default: "allow",
      disabledTools: ["write"],
      rules: [{ tool: "bash", pattern: "rm *", action: "deny" }],
    });
    const gate = new ClaudePermissionGate(
      () => policy,
      () => {},
    );
    expect(decisionOf(await hookOf(gate, "Write", { file_path: "/x", content: "y" }))).toBe("deny");
    expect(decisionOf(await hookOf(gate, "Bash", { command: "rm -rf x" }))).toBe("deny");
    expect(decisionOf(await hookOf(gate, "Bash", { command: "ls" }))).toBe("allow");
  });

  it("holds an ask call in the hook, and canUseTool does not ask again for it", async () => {
    const frames: Frame[] = [];
    const gate = new ClaudePermissionGate(
      () => normalizePermissions("ask"),
      (f) => frames.push(f),
    );
    const call = hookOf(gate, "Bash", { command: "ls" }, "h1");
    expect(gate.list().map((p) => p.requestId)).toEqual(["h1"]);
    gate.resolve("h1", { kind: "once" });
    expect(decisionOf(await call)).toBe("allow");
    // The SDK asks anyway: the call was decided, so no second request.
    const again = await gate.canUseTool(
      "Bash",
      { command: "ls" },
      { toolUseID: "h1", signal: signal() },
    );
    expect(again.behavior).toBe("allow");
    expect(frames.filter((f) => f.type === "permission_request")).toHaveLength(1);
  });

  it("counts a rate-limited call once, whichever of the two paths the SDK takes", async () => {
    const policy = normalizePermissions({
      default: "allow",
      rules: [{ tool: "bash", action: "rate_limit", limit: { count: 1, windowMs: 60_000 } }],
    });
    const gate = new ClaudePermissionGate(
      () => policy,
      () => {},
    );
    expect(decisionOf(await hookOf(gate, "Bash", { command: "a" }, "r1"))).toBe("allow");
    const second = await gate.canUseTool(
      "Bash",
      { command: "a" },
      { toolUseID: "r1", signal: signal() },
    );
    expect(second.behavior).toBe("allow");
    // A different command text does not start a new count.
    expect(decisionOf(await hookOf(gate, "Bash", { command: "b" }, "r2"))).toBe("deny");
  });
});

describe("tools that the policy must see under the right name", () => {
  it("treats Monitor as bash, with its command as the target", () => {
    expect(policyToolName("Monitor")).toBe("bash");
    expect(targetOf("bash", { command: "touch x" })).toBe("touch x");
  });

  it("reads the notebook path as the target of NotebookEdit", () => {
    expect(policyToolName("NotebookEdit")).toBe("edit");
    expect(targetOf("edit", { notebook_path: "/workspace/a.ipynb" })).toBe("/workspace/a.ipynb");
  });

  it("denies Monitor under a bash deny rule, and NotebookEdit under an edit deny rule", async () => {
    const gate = new ClaudePermissionGate(
      () =>
        normalizePermissions({
          default: "allow",
          rules: [
            { tool: "bash", pattern: "touch *", action: "deny" },
            { tool: "edit", pattern: "/workspace/*", action: "deny" },
          ],
        }),
      () => {},
    );
    const run = (name: string, input: Record<string, unknown>) =>
      gate.preToolUse({ tool_name: name, tool_input: input, tool_use_id: name }, name, {
        signal: signal(),
      });
    const decision = (r: unknown) =>
      (r as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput
        ?.permissionDecision;
    expect(decision(await run("Monitor", { command: "touch x" }))).toBe("deny");
    expect(decision(await run("NotebookEdit", { notebook_path: "/workspace/a.ipynb" }))).toBe(
      "deny",
    );
  });
});

describe("claudeToolNames", () => {
  it("maps a policy name to the Claude Code tools it stands for", () => {
    expect(claudeToolNames("bash")).toEqual(["Bash", "Monitor"]);
    expect(claudeToolNames("edit")).toEqual(["Edit", "MultiEdit", "NotebookEdit"]);
    expect(claudeToolNames("find")).toEqual(["Glob"]);
    expect(claudeToolNames("something_else")).toEqual(["something_else"]);
  });
});

describe("rate limits across layers", () => {
  it("holds a child to its parent's limit, even when the child's own limit has a lower rate", async () => {
    const policy = normalizePermissions({
      default: "allow",
      rules: [
        { tool: "bash", action: "rate_limit", limit: { count: 1000, windowMs: 1_000_000_000 } },
      ],
      inherited: [
        {
          default: "allow",
          rules: [{ tool: "bash", action: "rate_limit", limit: { count: 1, windowMs: 60_000 } }],
          disabledTools: [],
          restrictToTools: [],
        },
      ],
    })!;
    const gate = new ClaudePermissionGate(
      () => policy,
      () => {},
    );
    const run = async (id: string) =>
      (
        (await gate.preToolUse(
          { tool_name: "Bash", tool_input: { command: "a" }, tool_use_id: id },
          id,
          {
            signal: signal(),
          },
        )) as { hookSpecificOutput: { permissionDecision: string } }
      ).hookSpecificOutput.permissionDecision;
    expect(await run("1")).toBe("allow");
    expect(await run("2")).toBe("deny");
  });
});
