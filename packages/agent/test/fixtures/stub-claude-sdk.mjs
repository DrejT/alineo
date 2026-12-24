// A stand-in for @anthropic-ai/claude-agent-sdk. Plays the scenario in ALINEO_STUB_SCENARIO
// with the message shapes the real SDK documents (system init, stream_event, assistant, user,
// result). It exists so claude-bridge.ts can run end to end with no model and no key.
const sc = JSON.parse(process.env.ALINEO_STUB_SCENARIO || '{"kind":"text","text":"hi"}');

export function query({ prompt, options }) {
  const ac = options.abortController;
  async function* gen() {
    yield { type: "system", subtype: "init", session_id: "sess-1" };
    switch (sc.kind) {
      case "text":
        yield {
          type: "stream_event",
          event: { type: "content_block_delta", delta: { type: "text_delta", text: sc.text } },
        };
        yield {
          type: "assistant",
          uuid: "a1",
          message: { content: [{ type: "text", text: sc.text }] },
        };
        yield { type: "result", subtype: "success", is_error: false, result: sc.text };
        return;
      case "tool":
        yield {
          type: "assistant",
          uuid: "a1",
          message: { content: [{ type: "tool_use", id: "tu1", name: sc.toolName, input: {} }] },
        };
        yield {
          type: "user",
          message: { content: [{ type: "tool_result", tool_use_id: "tu1", content: sc.result }] },
        };
        yield { type: "result", subtype: "success", is_error: false };
        return;
      case "transcript": {
        // The real SDK can send one API message as several `assistant` messages, one per block.
        const part = (block) => ({
          type: "assistant",
          uuid: `u-${block.type}`,
          message: { id: "msg_1", content: [block] },
        });
        yield part({ type: "text", text: "Let me look." });
        yield part({ type: "tool_use", id: "tu1", name: "Bash", input: { command: "ls" } });
        // A subagent's message, which is not this agent's own.
        yield {
          type: "assistant",
          uuid: "s1",
          parent_tool_use_id: "tu0",
          message: { id: "msg_sub", content: [{ type: "text", text: "from a subagent" }] },
        };
        yield {
          type: "user",
          message: {
            content: [
              {
                type: "tool_result",
                tool_use_id: "tu1",
                content: [{ type: "text", text: "a.txt" }],
              },
            ],
          },
        };
        yield {
          type: "assistant",
          uuid: "a2",
          message: { id: "msg_2", content: [{ type: "text", text: "One file." }] },
        };
        yield { type: "result", subtype: "success", is_error: false, result: "One file." };
        return;
      }
      case "hang":
        await new Promise((_, reject) => {
          ac.signal.addEventListener("abort", () => reject(new Error("aborted")));
        });
        return;
      case "fail":
        throw new Error(sc.message);
      case "error-result-then-throw":
        // What the real SDK does for a bad key: an error result, then the iterator throws.
        yield {
          type: "assistant",
          uuid: "a1",
          error: "authentication_failed",
          message: { content: [{ type: "text", text: sc.message }] },
        };
        yield { type: "result", subtype: "success", is_error: true, result: sc.message };
        throw new Error("Claude Code returned an error result: " + sc.message);
      case "permission": {
        // As the real SDK does: the PreToolUse hooks first. A hook that answers allow or deny
        // settles the call, and only otherwise is canUseTool asked.
        let r;
        for (const matcher of options.hooks?.PreToolUse ?? []) {
          for (const hook of matcher.hooks) {
            const out = await hook(
              {
                hook_event_name: "PreToolUse",
                tool_name: "Bash",
                tool_input: { command: sc.target },
                tool_use_id: "tu1",
              },
              "tu1",
              { signal: ac.signal },
            );
            const decision = out?.hookSpecificOutput?.permissionDecision;
            if (decision === "deny")
              r = { behavior: "deny", message: out.hookSpecificOutput.permissionDecisionReason };
            if (decision === "allow") r = { behavior: "allow" };
          }
        }
        r ??= await options.canUseTool(
          "Bash",
          { command: sc.target },
          {
            toolUseID: "tu1",
            signal: ac.signal,
          },
        );
        if (r.behavior === "allow") {
          yield {
            type: "assistant",
            uuid: "a1",
            message: {
              content: [
                { type: "tool_use", id: "tu1", name: "Bash", input: { command: sc.target } },
              ],
            },
          };
          yield {
            type: "user",
            message: { content: [{ type: "tool_result", tool_use_id: "tu1", content: "ok" }] },
          };
        } else {
          yield {
            type: "assistant",
            uuid: "a1",
            message: { content: [{ type: "text", text: r.message }] },
          };
        }
        yield { type: "result", subtype: "success", is_error: false };
        return;
      }
    }
  }
  const it = gen();
  it.interrupt = () => Promise.resolve();
  return it;
}

export async function forkSession(sessionId, options) {
  return { sessionId: `${sessionId}-fork-${options?.upToMessageId ?? "head"}` };
}
