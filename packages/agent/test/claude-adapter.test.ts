import { afterAll, describe, expect, it, setDefaultTimeout } from "bun:test";
import { legacyStream, type HarnessEvent } from "../src/harness";
import type { AgentEvent } from "../src/types";
import { startClaudeBridge, stopClaudeBridges } from "./fixtures/claude-bridge-harness";

// Each test starts a node process, which is slow when the whole suite runs at once.
setDefaultTimeout(20_000);
afterAll(stopClaudeBridges);

async function collect(it: AsyncIterable<HarnessEvent>): Promise<HarnessEvent[]> {
  const out: HarnessEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

describe("ClaudeCodeAdapter against the built bridge", () => {
  it("carries the session id on run_start and the sdk uuid as messageId", async () => {
    const a = await startClaudeBridge({ kind: "text", text: "hello" });
    const evs = await collect(a.runTurn({ message: "x" }));
    expect(evs[0]).toMatchObject({ type: "run_start", sessionRef: "sess-1" });
    expect(evs.find((e) => e.type === "message_start")).toMatchObject({ messageId: "a1" });
  });

  it("sends the text once when it arrives as deltas and again in the full message", async () => {
    const a = await startClaudeBridge({ kind: "text", text: "hello" });
    const evs = await collect(a.runTurn({ message: "x" }));
    const text = evs.flatMap((e) => (e.type === "text" ? [e.text] : [])).join("");
    expect(text).toBe("hello");
  });

  it("names the tool on tool_end from the earlier tool_start", async () => {
    const a = await startClaudeBridge({ kind: "tool", toolName: "Bash", result: "42" });
    const evs = await collect(a.runTurn({ message: "x" }));
    expect(evs.find((e) => e.type === "tool_end")).toMatchObject({
      toolCallId: "tu1",
      toolName: "Bash",
      result: "42",
      isError: false,
    });
  });

  it("puts the turn's messages on agent_end, in the shape of Pi's", async () => {
    const a = await startClaudeBridge({ kind: "transcript" } as never);
    const evs: AgentEvent[] = [];
    for await (const e of legacyStream(a, { message: "list the files" })) evs.push(e);
    expect(evs.at(-1)).toEqual({
      type: "agent_end",
      messages: [
        { role: "user", content: [{ type: "text", text: "list the files" }] },
        {
          role: "assistant",
          content: [
            { type: "text", text: "Let me look." },
            { type: "toolCall", id: "tu1", name: "Bash", arguments: { command: "ls" } },
          ],
        },
        {
          role: "toolResult",
          toolCallId: "tu1",
          toolName: "Bash",
          content: [{ type: "text", text: "a.txt" }],
          isError: false,
        },
        { role: "assistant", content: [{ type: "text", text: "One file." }] },
      ],
    });
  });

  it("keeps the last assistant text, so a caller that stopped reading can get it", async () => {
    const a = await startClaudeBridge({ kind: "transcript" } as never);
    expect(await a.lastAssistantText()).toBeNull();
    await collect(a.runTurn({ message: "list the files" }));
    expect(await a.lastAssistantText()).toBe("One file.");
  });

  it("starts each turn's messages afresh, and reads a string tool result as text", async () => {
    const a = await startClaudeBridge({ kind: "tool", toolName: "Bash", result: "42" });
    await collect(a.runTurn({ message: "one" }));
    const evs = await collect(a.runTurn({ message: "two" }));
    expect(evs.at(-1)).toMatchObject({
      type: "done",
      messages: [
        { role: "user", content: [{ type: "text", text: "two" }] },
        { role: "assistant", content: [{ type: "toolCall", id: "tu1" }] },
        { role: "toolResult", content: [{ type: "text", text: "42" }] },
      ],
    });
    expect((evs.at(-1) as { messages: unknown[] }).messages).toHaveLength(3);
  });

  it("forks at the messageId it issued, and gets a new session ref", async () => {
    const a = await startClaudeBridge({ kind: "text", text: "hello" });
    const evs = await collect(a.runTurn({ message: "x" }));
    const mid = evs.flatMap((e) => (e.type === "message_start" ? [e.messageId] : []))[0];
    expect(mid).toBe("a1");
    const forked = await a.forkAt(mid ?? "");
    expect(forked.sessionRef).toBe("sess-1-fork-a1");
  });

  it("ends a turn once when the sdk throws after an error result", async () => {
    // Found by running the real SDK with a bad key: result(is_error) and then a throw.
    const a = await startClaudeBridge({
      kind: "error-result-then-throw",
      message: "Invalid API key",
    } as never);
    const evs = await collect(a.runTurn({ message: "x" }));
    expect(evs.filter((e) => e.type === "done")).toHaveLength(1);
    expect(evs.at(-1)).toMatchObject({ type: "done", reason: "error" });
    expect(evs.filter((e) => e.type === "error")).toHaveLength(1);
    // The synthesised API-error message is reported by the result, not also as prose.
    expect(evs.some((e) => e.type === "text")).toBe(false);
  });

  it("keeps the turn's messages after the stream, with the failure last", async () => {
    const ok = await startClaudeBridge({ kind: "transcript" } as never);
    expect(await ok.turnMessages()).toBeNull();
    await collect(ok.runTurn({ message: "list the files" }));
    const messages = await ok.turnMessages();
    expect(messages?.[0]).toMatchObject({ role: "user" });
    expect(messages?.at(-1)).toMatchObject({ role: "assistant" });

    const bad = await startClaudeBridge({
      kind: "error-result-then-throw",
      message: "Invalid API key",
    } as never);
    await collect(bad.runTurn({ message: "x" }));
    expect((await bad.turnMessages())?.at(-1)).toMatchObject({
      role: "assistant",
      stopReason: "error",
      errorMessage: "Invalid API key",
    });
  });

  it("keeps only the newest turn's messages", async () => {
    const a = await startClaudeBridge({ kind: "transcript" } as never);
    await collect(a.runTurn({ message: "first" }));
    await collect(a.runTurn({ message: "second" }));
    const messages = (await a.turnMessages()) ?? [];
    expect(messages.filter((m) => (m as { role?: string }).role === "user")).toHaveLength(1);
    expect(JSON.stringify(messages[0])).toContain("second");
  });

  it("refuses a second turn while one is running", async () => {
    const a = await startClaudeBridge({ kind: "hang" });
    const first = collect(a.runTurn({ message: "one" }));
    await Bun.sleep(100);
    const second = await collect(a.runTurn({ message: "two" }));
    expect(second.some((e) => e.type === "error")).toBe(true);
    expect(second.at(-1)).toMatchObject({ type: "done", reason: "error" });
    await a.abort();
    await first;
  });

  it("says whether a turn is running", async () => {
    const a = await startClaudeBridge({ kind: "hang" });
    expect(await a.isBusy()).toBe(false);
    const turn = collect(a.runTurn({ message: "one" }));
    await Bun.sleep(100);
    expect(await a.isBusy()).toBe(true);
    await a.abort();
    await turn;
    expect(await a.isBusy()).toBe(false);
  });

  it("allows a call the policy allows, with no permission_request", async () => {
    const a = await startClaudeBridge(
      { kind: "permission", tool: "bash", target: "ls" },
      {
        permissions: {
          default: "ask",
          rules: [{ tool: "bash", action: "allow" }],
          disabledTools: [],
          restrictToTools: [],
        },
      },
    );
    const evs = await collect(a.runTurn({ message: "x" }));
    expect(evs.some((e) => e.type === "permission_request")).toBe(false);
    expect(evs.some((e) => e.type === "tool_end" && !e.isError)).toBe(true);
  });

  it("blocks a call the policy denies, with no permission_request", async () => {
    const a = await startClaudeBridge(
      { kind: "permission", tool: "bash", target: "rm -rf /" },
      {
        permissions: { default: "allow", rules: [], disabledTools: ["bash"], restrictToTools: [] },
      },
    );
    const evs = await collect(a.runTurn({ message: "x" }));
    expect(evs.some((e) => e.type === "permission_request")).toBe(false);
    expect(evs.some((e) => e.type === "tool_end" && !e.isError)).toBe(false);
  });

  it("pauses and resumes permission timeout clocks", async () => {
    const a = await startClaudeBridge({ kind: "text", text: "hello" });
    await a.pausePermissionTimers();
    await a.resumePermissionTimers();
  });
});
