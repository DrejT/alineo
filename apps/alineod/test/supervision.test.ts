/**
 * Failure policy (agent-supervision.md): onFailure ask/retry/fail, the cross-turn circuit
 * breaker, handle-hold-through-retry, resolving a blocked agent via the existing prompt/stop
 * routes (no new route), and the automatic (non-opt-in) parent notification.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { getAgentRow, getHandle, inboxOf } from "../src/state/projection";
import { getSupervisionCounters } from "../src/state/db";
import { transientDelayMs } from "../src/engine/supervision";
import { call, deferred, events, spawnChild, spec, startRun, until } from "./helpers";
import { onEmit } from "../src/engine/emit";
import { turnCutShort } from "../src/engine/stream";
import { simulateCrashAndRehydrate } from "./fault/simulate-crash";
import { fakeSdk } from "./fakes";

afterEach(() => fakeSdk.reset());

async function endedView(agentId: string) {
  return until(async () => {
    const r = await call("GET", `/agents/${agentId}`);
    return r.body.outcome ? r.body : null;
  }, `${agentId} to end`);
}

describe("onFailure default (fail) — unchanged behavior for every pre-existing spec", () => {
  test("a spec with no onFailure still settles failed immediately, no hold", async () => {
    fakeSdk.nextTurn = { text: null, error: "boom" };
    const { rootAgentId } = await startRun({ prompt: "go" });
    expect(await endedView(rootAgentId)).toMatchObject({ state: "failed", outcome: "failed" });
  });
});

describe("onFailure: ask", () => {
  test("holds the agent blocked instead of settling, and notifies via agent.supervision_needed", async () => {
    fakeSdk.nextTurn = { text: null, error: "boom" };
    const { runId, rootAgentId } = await startRun({
      spec: spec("root", { onFailure: "ask" }),
      prompt: "go",
    });

    await until(() => getAgentRow(rootAgentId)?.state === "blocked", "agent to block");
    expect(getHandle(rootAgentId)?.state).toBe("pending"); // NOT settled
    expect(getAgentRow(rootAgentId)?.ended_at).toBeNull(); // NOT ended

    const needed = events(runId).find((e) => e.event === "agent.supervision_needed");
    expect(needed).toMatchObject({ reason: "ask", error: "boom" });
  });

  test("resolving by prompting retries, and a success settles the handle", async () => {
    fakeSdk.nextTurn = { text: null, error: "boom" };
    const { rootAgentId, root: agent } = await startRun({
      spec: spec("root", { onFailure: "ask" }),
      prompt: "go",
    });
    await until(() => getAgentRow(rootAgentId)?.state === "blocked", "agent to block");

    agent.turn = { text: "finished on retry" };
    expect(
      (await call("POST", `/agents/${rootAgentId}/prompt`, { text: "try again" })).status,
    ).toBe(202);

    await until(() => getHandle(rootAgentId)?.state === "settled", "settle after retry");
    expect(getAgentRow(rootAgentId)).toMatchObject({ state: "done", outcome: "success" });
    expect(getSupervisionCounters(rootAgentId).consecutiveFailures).toBe(0); // reset on success
  });

  test("resolving by stopping settles it aborted — no new route needed", async () => {
    fakeSdk.nextTurn = { text: null, error: "boom" };
    const { rootAgentId } = await startRun({
      spec: spec("root", { onFailure: "ask" }),
      prompt: "go",
    });
    await until(() => getAgentRow(rootAgentId)?.state === "blocked", "agent to block");

    expect((await call("POST", `/agents/${rootAgentId}/stop`)).status).toBe(202);
    expect(await endedView(rootAgentId)).toMatchObject({ outcome: "aborted" });
  });
});

describe("onFailure: retry", () => {
  test("automatically re-prompts up to maxRetries, then blocks with retries-exhausted", async () => {
    fakeSdk.nextTurn = { text: null, error: "boom" };
    const {
      runId,
      rootAgentId,
      root: agent,
    } = await startRun({
      spec: spec("root", { onFailure: "retry", maxRetries: 2, maxConsecutiveFailures: 10 }),
      prompt: "go",
    });

    await until(() => getAgentRow(rootAgentId)?.state === "blocked", "agent to give up", 6_000);
    expect(agent.prompts.length).toBe(3); // original + 2 automatic retries
    expect(getHandle(rootAgentId)?.state).toBe("pending"); // never settled through all 3 attempts
    expect(events(runId).filter((e) => e.event === "agent.turn_failed")).toHaveLength(3);
    expect(events(runId).find((e) => e.event === "agent.supervision_needed")).toMatchObject({
      reason: "retries-exhausted",
    });
  }, 10_000);

  test("a success partway through resets the retry count", async () => {
    const gate = deferred();
    fakeSdk.nextTurn = { gate: gate.promise, text: null, error: "boom" };
    const { rootAgentId, root: agent } = await startRun({
      spec: spec("root", { onFailure: "retry", maxRetries: 3, maxConsecutiveFailures: 10 }),
      prompt: "go",
    });
    // Gated, so the first attempt can't resolve (and the retry it triggers can't fire) before
    // this fixes what the NEXT attempt sees — the fake's retries otherwise resolve fast enough
    // that polling for an exact prompts.length can miss the window entirely.
    await until(() => agent.prompts.includes("go"), "first attempt reaches the gate");
    gate.resolve();
    agent.turn = { text: "recovered" };

    await until(() => getHandle(rootAgentId)?.state === "settled", "settles on the auto-retry");
    expect(getAgentRow(rootAgentId)).toMatchObject({ state: "done", outcome: "success" });
    expect(getSupervisionCounters(rootAgentId)).toEqual({
      turnRetryCount: 0,
      consecutiveFailures: 0,
    });
  });
});

describe("circuit breaker — overrides onFailure regardless of remaining budget", () => {
  test("trips before a generous retry budget is exhausted", async () => {
    fakeSdk.nextTurn = { text: null, error: "boom" };
    const {
      runId,
      rootAgentId,
      root: agent,
    } = await startRun({
      spec: spec("root", { onFailure: "retry", maxRetries: 10, maxConsecutiveFailures: 2 }),
      prompt: "go",
    });

    await until(() => getAgentRow(rootAgentId)?.state === "blocked", "circuit to trip", 6_000);
    expect(agent.prompts.length).toBe(2); // tripped at 2, nowhere near the budget of 10
    expect(events(runId).find((e) => e.event === "agent.supervision_needed")).toMatchObject({
      reason: "circuit-tripped",
    });
  }, 10_000);
});

describe("handle-hold-through-retry — an awaiter never sees a premature failure", () => {
  test("a waitFor dependent stays held while the dependency is still retrying, then proceeds", async () => {
    const root = await startRun({ spec: spec("root", { spawnDepth: 2 }) });
    const gate = deferred();
    fakeSdk.nextTurn = { gate: gate.promise, text: null, error: "boom" };
    const dep = await spawnChild(root.runId, root.rootAgentId, {
      spec: spec("dep", { onFailure: "retry", maxRetries: 2, maxConsecutiveFailures: 10 }),
      prompt: "work",
    });
    await until(() => dep.agent.prompts.includes("work"), "dep's first attempt reaches the gate");

    const res = await call("POST", `/runs/${root.runId}/agents`, {
      parentAgentId: root.rootAgentId,
      spec: spec("gather"),
      waitFor: [dep.agentId],
      prompt: "combine",
    });
    const gatherId = res.body.agentId as string;
    await Bun.sleep(50);
    // The dependency is still gated mid-attempt — the gather must NOT have forked.
    expect(getAgentRow(gatherId)?.state).toBe("spawning");
    expect(root.root.spawns.find((s) => s.child.name === "gather")).toBeUndefined();

    gate.resolve();
    dep.agent.turn = { text: "done on retry" };
    await until(
      () => root.root.spawns.find((s) => s.child.name === "gather") !== undefined,
      "gather forks once the dependency actually settles",
      6_000,
    );
  }, 10_000);
});

describe("automatic parent notification — not opt-in via notifyOn", () => {
  test("a blocked child's parent gets a supervision inbox entry with no subscription set up", async () => {
    const root = await startRun({ spec: spec("root", { spawnDepth: 2 }) });
    fakeSdk.nextTurn = { text: null, error: "boom" };
    const child = await spawnChild(root.runId, root.rootAgentId, {
      spec: spec("child", { onFailure: "ask" }),
      prompt: "work",
    });

    await until(() => getAgentRow(child.agentId)?.state === "blocked", "child to block");
    const inbox = await until(
      () => inboxOf(root.rootAgentId).find((i) => i.kind === "supervision") ?? null,
      "parent inbox to receive the supervision notice",
    );
    expect(inbox).toMatchObject({ about_agent_id: child.agentId, outcome: "ask" });
  });
});

describe("errorCode on failure events", () => {
  test("a 429 turn failure records MODEL_RATE_LIMITED on turn_failed and ended", async () => {
    fakeSdk.nextTurn = { text: null, error: '429 {"status":429,"title":"Too Many Requests"}' };
    const { runId, rootAgentId } = await startRun({ prompt: "go" });
    await endedView(rootAgentId);

    const all = events(runId);
    expect(all.find((e) => e.event === "agent.turn_failed")).toMatchObject({
      errorCode: "MODEL_RATE_LIMITED",
    });
    expect(all.find((e) => e.event === "agent.ended")).toMatchObject({
      outcome: "failed",
      errorCode: "MODEL_RATE_LIMITED",
    });
  });

  test("a held agent's supervision_needed carries the same code", async () => {
    fakeSdk.nextTurn = { text: null, error: "503 Service Unavailable" };
    const { runId, rootAgentId } = await startRun({
      spec: spec("root", { onFailure: "ask" }),
      prompt: "go",
    });
    await until(() => getAgentRow(rootAgentId)?.state === "blocked", "agent to block");

    expect(events(runId).find((e) => e.event === "agent.supervision_needed")).toMatchObject({
      reason: "ask",
      errorCode: "MODEL_UNAVAILABLE",
    });
  });

  test("a failure with no recognisable signal records no errorCode", async () => {
    fakeSdk.nextTurn = { text: null, error: "boom" };
    const { runId, rootAgentId } = await startRun({ prompt: "go" });
    await endedView(rootAgentId);

    const failed = events(runId).find((e) => e.event === "agent.turn_failed");
    expect(failed).toMatchObject({ error: "boom" });
    expect(failed).not.toHaveProperty("errorCode");
  });
});

describe("transient model-provider failures (429, 5xx)", () => {
  const rateLimited = '429 {"status":429,"title":"Too Many Requests"}';

  test("a 429 is re-sent after a backoff and the agent succeeds, with no failure recorded", async () => {
    fakeSdk.nextTurn = { error: rateLimited, failTimes: 1 };
    const { runId, rootAgentId } = await startRun({ prompt: "go" });

    expect(await endedView(rootAgentId)).toMatchObject({ state: "done", outcome: "success" });

    const all = events(runId);
    expect(all.filter((e) => e.event === "agent.turn_retried")).toHaveLength(1);
    expect(all.find((e) => e.event === "agent.turn_retried")).toMatchObject({
      errorCode: "MODEL_RATE_LIMITED",
      attempt: 1,
      maxAttempts: 2,
    });
    expect(all.some((e) => e.event === "agent.turn_failed")).toBe(false);
    expect(getSupervisionCounters(rootAgentId).consecutiveFailures).toBe(0);
  });

  test("the same prompt is sent again, not a different one", async () => {
    fakeSdk.nextTurn = { error: rateLimited, failTimes: 1 };
    const { rootAgentId, root: agent } = await startRun({ prompt: "do the thing" });
    await endedView(rootAgentId);

    expect(agent.prompts).toHaveLength(2);
    expect(agent.prompts[1]).toBe(agent.prompts[0]);
  });

  test("stops after the configured attempts, then applies the normal policy", async () => {
    fakeSdk.nextTurn = { text: null, error: rateLimited };
    const { runId, rootAgentId } = await startRun({ prompt: "go" });

    expect(await endedView(rootAgentId)).toMatchObject({ state: "failed", outcome: "failed" });

    const all = events(runId);
    expect(all.filter((e) => e.event === "agent.turn_retried")).toHaveLength(2);
    expect(all.find((e) => e.event === "agent.turn_failed")).toMatchObject({
      errorCode: "MODEL_RATE_LIMITED",
      // The two retries were not counted. Only the final failure is.
      consecutiveFailures: 1,
    });
  });

  test("an error with no transient signal is not retried", async () => {
    fakeSdk.nextTurn = { text: null, error: "boom" };
    const { runId, rootAgentId } = await startRun({ prompt: "go" });
    await endedView(rootAgentId);

    expect(events(runId).some((e) => e.event === "agent.turn_retried")).toBe(false);
  });

  test("onFailure: ask holds only after the transient retries are used up", async () => {
    fakeSdk.nextTurn = { text: null, error: rateLimited };
    const { runId, rootAgentId } = await startRun({
      spec: spec("root", { onFailure: "ask" }),
      prompt: "go",
    });
    await until(() => getAgentRow(rootAgentId)?.state === "blocked", "agent to block");

    const all = events(runId);
    expect(all.filter((e) => e.event === "agent.turn_retried")).toHaveLength(2);
    expect(all.find((e) => e.event === "agent.supervision_needed")).toMatchObject({
      reason: "ask",
      errorCode: "MODEL_RATE_LIMITED",
    });
  });
});

describe("transientDelayMs", () => {
  test("doubles each attempt from the base, with the middle of the jitter range", () => {
    const mid = () => 0.5; // jitter factor 1.0
    expect(transientDelayMs(1, mid)).toBe(10);
    expect(transientDelayMs(2, mid)).toBe(20);
  });

  test("is capped at the maximum delay", () => {
    const mid = () => 0.5;
    expect(transientDelayMs(10, mid)).toBe(40);
  });

  test("jitter stays within 25% either way", () => {
    expect(transientDelayMs(2, () => 0)).toBe(15); // 20 * 0.75
    expect(transientDelayMs(2, () => 0.999999)).toBeLessThanOrEqual(25); // 20 * 1.25
  });
});

describe("a stop during a transient-retry backoff", () => {
  const rateLimited = '429 {"status":429,"title":"Too Many Requests"}';
  let armed = false;

  // Registered once: `onEmit` has no way to remove a listener, so it is switched by `armed`.
  onEmit((_runId, agentId, event) => {
    if (armed && agentId && event === "agent.turn_retried") {
      armed = false;
      // Fires inside the emit, so the stop runs before the backoff timer can: the retry has been
      // announced and its timer set, and nothing has had a chance to tick yet.
      void call("POST", `/agents/${agentId}/stop`, {});
    }
  });

  // What stops the re-send is that a stopped agent is forgotten by the registry, so `driveTurn`
  // finds nothing to prompt. `cancelBackoff` makes that explicit and frees the retry count.
  test("the retry never fires and the agent stays stopped", async () => {
    fakeSdk.nextTurn = { error: rateLimited };
    // No prompt at creation, so the agent is in hand before the turn that fails.
    const { rootAgentId, root: agent } = await startRun();
    armed = true;
    expect((await call("POST", `/agents/${rootAgentId}/prompt`, { text: "go" })).status).toBe(202);
    await until(() => getAgentRow(rootAgentId)?.state === "aborted", "agent to be stopped");
    const promptsAtStop = agent.prompts.length;

    await Bun.sleep(150); // several times the whole backoff the test config allows

    expect(agent.prompts.length).toBe(promptsAtStop);
    expect(getAgentRow(rootAgentId)).toMatchObject({ state: "aborted" });
  });
});

const user = (content: string) => ({ role: "user", content });
const says = (text: string, stopReason = "stop") => ({
  role: "assistant",
  stopReason,
  content: [{ type: "text", text }],
});
const toolResult = { role: "toolResult", content: [{ type: "text", text: "(no output)" }] };

describe("a follow-up prompt whose turn is cut off", () => {
  /** First turn done, then a follow-up that stops answering, leaving `left` in Pi's history. */
  async function cutFollowUp(left: unknown[], lastText: string | null) {
    const run = await startRun({
      spec: spec("root", { onFailure: "retry", maxRetries: 2 }),
      prompt: "first task",
    });
    await until(() => getAgentRow(run.rootAgentId)?.state === "done", "first turn");
    const gate = deferred();
    run.root.turn = { gate: gate.promise, disconnect: true };
    await call("POST", `/agents/${run.rootAgentId}/prompt`, { text: "second task" });
    await until(() => run.root.prompts.includes("second task"), "the follow-up to start");
    run.root.messages = [user("first task"), says("first answer"), user("second task"), ...left];
    run.root.lastText = lastText;
    return { ...run, gate };
  }

  const retried = (agent: { prompts: string[] }) =>
    until(() => agent.prompts.length >= 3, "the automatic retry", 6_000);

  test("is retried with its own text, not the prompt the agent was spawned with", async () => {
    const { root: agent, rootAgentId, runId, gate } = await cutFollowUp([toolResult], null);
    agent.turn = { text: "second answer" };
    gate.resolve();
    await until(() => {
      agent.streaming = false; // the cut turn's process is gone
      return agent.prompts.length >= 3;
    }, "the automatic retry");

    expect(agent.prompts).toEqual(["first task", "second task", "second task"]);
    await until(() => getAgentRow(rootAgentId)?.state === "done", "the retry to finish");
    expect(events(runId).filter((e) => e.event === "agent.prompted")).toMatchObject([
      { message: "first task" },
      { message: "second task" },
      { message: "second task" },
    ]);
  }, 10_000);

  test("is retried with its own text after alineod restarts", async () => {
    const { root: agent, rootAgentId } = await cutFollowUp([toolResult], null);
    await simulateCrashAndRehydrate();
    agent.turn = { text: "second answer" };
    agent.streaming = false;

    await retried(agent);
    expect(agent.prompts.at(-1)).toBe("second task");
    await until(() => getAgentRow(rootAgentId)?.state === "done", "the retry to finish");
  }, 10_000);

  test("does not succeed with the earlier turn's answer when the model never replied", async () => {
    const { root: agent, runId } = await cutFollowUp([], "first answer");
    await simulateCrashAndRehydrate();
    agent.turn = { text: "second answer" };
    agent.streaming = false;

    await retried(agent);
    expect(events(runId).find((e) => e.event === "agent.turn_failed")).toMatchObject({
      error: "catch-up: no retrievable result",
    });
  }, 10_000);

  test("does not succeed with text from before the cut", async () => {
    const left = [says("Let me check.", "toolUse"), toolResult];
    const { root: agent, runId } = await cutFollowUp(left, "Let me check.");
    await simulateCrashAndRehydrate();
    agent.turn = { text: "second answer" };
    agent.streaming = false;

    await retried(agent);
    expect(events(runId).find((e) => e.event === "agent.turn_failed")).toMatchObject({
      error: "catch-up: the turn was cut off before it finished",
    });
  }, 10_000);
});

test("turnCutShort tells a finished turn from one that stopped part way", () => {
  expect(turnCutShort([user("a"), says("b")])).toBeUndefined();
  expect(turnCutShort([user("a"), says("b", "aborted")])).toBeUndefined();
  expect(turnCutShort([user("a"), says("b"), user("c")])).toBe("unanswered");
  expect(turnCutShort([user("a"), says("b", "toolUse")])).toBe("cut");
  expect(turnCutShort([user("a"), says("b", "toolUse"), toolResult])).toBe("cut");
  expect(turnCutShort([])).toBeUndefined();
  expect(turnCutShort(undefined)).toBeUndefined();
});
