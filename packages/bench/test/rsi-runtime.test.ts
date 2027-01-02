import { expect, test } from "vitest";
import {
  formatRsiScope,
  nextHint,
  nextHintWithMeta,
  reflectTurn,
  type ProgressV1,
  type TurnEvidence,
} from "@alineo-labs/rsi";

const event: TurnEvidence = { agentId: "a", runId: "r", seq: 2, outcome: "failed", toolErrors: 0 };

test("only fixed guidance is derived from stored structured evidence", () => {
  const progress = reflectTurn(undefined, event);
  expect(nextHint(progress)).toContain("prerequisites");
  expect(nextHint({ ...progress, lesson: "untrusted text" })).toBeUndefined();
  expect(reflectTurn(progress, event)).toBeUndefined();
  expect(reflectTurn(progress, { ...event, seq: 1 })).toBeUndefined();

  // C1: unverified turn completion must NOT clear an active lesson.
  const unverified = reflectTurn(progress, { ...event, seq: 3, outcome: "success" });
  expect(unverified?.lesson).toBe("recover");
  expect(nextHint(unverified)).toContain("prerequisites");

  // Explicit verification passing clears the lesson.
  const verified = reflectTurn(unverified, {
    ...event,
    seq: 4,
    outcome: "success",
    verify: "passed",
    verifiedBy: "verifier",
  });
  expect(verified?.turns).toBe(3);
  expect(verified?.lesson).toBe("none");
  expect(nextHint(verified)).toBeUndefined();
});

test("tool errors select verification guidance, track recurrence, and stay bounded", () => {
  let previous;
  for (let i = 0; i < 40; i++) {
    previous = reflectTurn(previous, {
      ...event,
      runId: String(i),
      seq: i + 1,
      toolErrors: 1,
      model: "m1",
    });
  }
  expect(previous?.cursors).toHaveLength(32);
  expect(reflectTurn(previous, { ...event, runId: "0", seq: 1 })).toBeUndefined();
  expect(previous?.history).toHaveLength(16);
  expect(previous?.toolErrorTurns).toBe(40);
  expect(previous?.consecutiveFailures).toBe(40);
  expect(previous?.lessonCounts["check-tool"]).toBe(40);
  const meta = nextHintWithMeta(previous);
  expect(meta?.hint).toContain("arguments");
  expect(meta?.hint).toContain("40 consecutive");
  expect(meta?.model).toBe("m1");
});

test("v1 progress records migrate cleanly to v2", () => {
  const v1: ProgressV1 = {
    version: 1,
    turns: 3,
    failures: 1,
    lesson: "check-tool",
    last: event,
    cursors: [{ runId: "r", seq: 2 }],
  };
  expect(nextHint(v1)).toContain("arguments");
  const updated = reflectTurn(v1, { ...event, seq: 5, outcome: "success", verify: "passed" });
  expect(updated?.version).toBe(2);
  expect(updated?.turns).toBe(4);
  expect(updated?.lesson).toBe("none");
});

test("formatRsiScope isolates tenants, teams, runs, and agents", () => {
  const a = formatRsiScope({ tenantId: "t1", resourceId: "rev", teamId: "blue", mode: "spec" });
  const b = formatRsiScope({ tenantId: "t2", resourceId: "rev", teamId: "blue", mode: "spec" });
  expect(a).not.toBe(b);
  const r1 = formatRsiScope({ resourceId: "rev", runId: "r1", agentId: "a1", mode: "agent" });
  const r2 = formatRsiScope({ resourceId: "rev", runId: "r1", agentId: "a2", mode: "agent" });
  expect(r1).not.toBe(r2);
});
