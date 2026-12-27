import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildMemory, installMemoryForTests, resetMemoryForTests } from "../src/engine/memory";
import { guidedMessage, startRsi } from "../src/engine/rsi";
import { driveTurn } from "../src/engine/stream";
import { events, startRun, spec, wipeState } from "./helpers";
import { fakeSdk } from "./fakes";

const ref = { resourceId: "feedback", teamId: "blue" };
const key = "alineo.rsi.v1";
let stop: (() => void) | undefined;
beforeEach(() => wipeState());
afterEach(() => {
  stop?.();
  stop = undefined;
  fakeSdk.reset();
  resetMemoryForTests();
});
const db = () => join(mkdtempSync(join(tmpdir(), "alineo-rsi-test-")), "memory.db");

test("tool failures survive memory reopen, stay scoped and clear on a clean turn", async () => {
  const dbPath = db();
  const store = buildMemory({ dbPath });
  installMemoryForTests(store);
  stop = startRsi(store);
  const a = await startRun({ spec: spec("review", ref) });
  a.root.turn = {
    events: [
      {
        type: "tool_end",
        toolName: "read",
        toolCallId: "t1",
        isError: true,
        result: "private data",
      },
    ],
  };
  await driveTurn(a.rootAgentId, "first task");
  expect(await guidedMessage(a.rootAgentId, "second")).toContain("arguments");
  const memory = await store.working.get(ref, key);
  expect(memory).toMatchObject({
    turns: 1,
    lesson: "check-tool",
    last: {
      runId: a.runId,
      toolErrors: 1,
      seq: events(a.runId).find((e) => e.event === "agent.ended")?.seq,
    },
  });
  expect(JSON.stringify(memory)).not.toContain("private data");
  stop();
  const reopened = buildMemory({ dbPath });
  installMemoryForTests(reopened);
  stop = startRsi(reopened);
  const other = await startRun({ spec: spec("review", { ...ref, teamId: "red" }) });
  expect(await guidedMessage(other.rootAgentId, "next")).toBe("next");
  const b = await startRun({ spec: spec("review", ref) });
  await driveTurn(b.rootAgentId, "second task");
  expect(b.root.prompts[0]).toContain("arguments");
  expect(events(b.runId).find((e) => e.event === "agent.prompted")?.message).toBe("second task");
  expect(await guidedMessage(b.rootAgentId, "third")).toBe("third");
  expect(await reopened.working.get(ref, key)).toMatchObject({ turns: 2, lesson: "none" });
});
test("no instructions are added when memory or the observer is disabled", async () => {
  const agent = await startRun();
  stop = startRsi(undefined);
  await driveTurn(agent.rootAgentId, "unchanged");
  expect(agent.root.prompts).toEqual(["unchanged"]);
});
test("storage errors do not interrupt execution", async () => {
  const store = buildMemory({ dbPath: db() });
  store.working.get = () => Promise.reject(Error("unavailable"));
  stop = startRsi(store);
  const agent = await startRun();
  await driveTurn(agent.rootAgentId, "still works");
  expect(agent.root.prompts).toEqual(["still works"]);
  expect(
    events(agent.runId).some((e) => e.event === "agent.ended" && e.outcome === "success"),
  ).toBe(true);
});
