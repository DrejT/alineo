import { describe, expect, it } from "bun:test";
import { createHarness } from "../src/harness";
import type { HarnessAdapter, TurnInput } from "../src/harness/adapter";
import type { HarnessEvent } from "../src/harness/events";
import type { AgentInternal } from "../src/agent/internal";
import { getLastAssistantText } from "../src/agent/introspection";
import { prompt } from "../src/agent/session-control";

/** An agent on a harness that cannot be asked for its last text, and that streams `events`. */
function agentWith(events: HarnessEvent[]): AgentInternal {
  const adapter = createHarness("claude-code");
  Object.assign(adapter, {
    // eslint-disable-next-line require-yield
    runTurn: async function* (_t: TurnInput) {
      for (const ev of events) yield ev;
    },
  });
  // eslint-disable-next-line strict-ts/no-chained-type-assertions -- deliberately partial: prompt() reads only these fields
  return {
    adapter: adapter as HarnessAdapter,
    sandbox: { emit: async () => {} },
    env: {},
  } as unknown as AgentInternal;
}

async function drain(a: AgentInternal): Promise<void> {
  for await (const ev of prompt(a, "x")) void ev;
}

const done: HarnessEvent = { type: "done", reason: "completed" };

describe("the last assistant text of a harness that has no query for it", () => {
  it("is null before any turn", async () => {
    expect(await getLastAssistantText(agentWith([]))).toBeNull();
  });

  it("is the streamed text, which arrives before message_start and message_end", async () => {
    const a = agentWith([
      { type: "text", text: "O" },
      { type: "text", text: "K" },
      { type: "message_start", messageId: "m1" },
      { type: "message_end", messageId: "m1" },
      done,
    ]);
    await drain(a);
    expect(await getLastAssistantText(a)).toBe("OK");
  });

  it("is the text of the last message that had text, not all of them", async () => {
    const a = agentWith([
      { type: "message_start", messageId: "m1" },
      { type: "text", text: "Let me look." },
      { type: "message_end", messageId: "m1" },
      { type: "message_start", messageId: "m2" },
      { type: "message_end", messageId: "m2" },
      { type: "message_start", messageId: "m3" },
      { type: "text", text: "The answer is 4." },
      { type: "message_end", messageId: "m3" },
      done,
    ]);
    await drain(a);
    expect(await getLastAssistantText(a)).toBe("The answer is 4.");
  });

  it("starts empty again on the next turn", async () => {
    const a = agentWith([{ type: "text", text: "first" }, done]);
    await drain(a);
    Object.assign(a.adapter, {
      // eslint-disable-next-line require-yield
      runTurn: async function* () {
        yield done;
      },
    });
    await drain(a);
    expect(await getLastAssistantText(a)).toBeNull();
  });
});
