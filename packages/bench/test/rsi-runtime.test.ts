import { expect, test } from "vitest";
import { reflectTurn, nextHint, type TurnEvidence } from "@alineo-labs/rsi";

const event: TurnEvidence = { agentId: "a", runId: "r", seq: 2, outcome: "failed", toolErrors: 0 };
test("only fixed guidance is derived from stored structured evidence", () => {
  const progress = reflectTurn(undefined, event);
  expect(nextHint(progress)).toContain("prerequisites");
  expect(nextHint({ ...progress, lesson: "untrusted text" })).toBeUndefined();
  expect(reflectTurn(progress, event)).toBeUndefined();
  expect(reflectTurn(progress, { ...event, seq: 1 })).toBeUndefined();
  const recovered = reflectTurn(progress, { ...event, seq: 3, outcome: "success" });
  expect(recovered?.turns).toBe(2);
  expect(nextHint(recovered)).toBeUndefined();
});
test("tool errors select verification guidance, and replay metadata stays bounded", () => {
  let previous;
  for (let i = 0; i < 40; i++)
    previous = reflectTurn(previous, { ...event, runId: String(i), toolErrors: 1 });
  expect(previous?.cursors).toHaveLength(32);
  expect(nextHint(previous)).toContain("arguments");
});
