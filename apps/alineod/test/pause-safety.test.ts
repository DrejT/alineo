/**
 * Pausing must never break the swarm it pauses (research/subtree-controls-fixes.md):
 *
 * - G3: checking a turn's state never hangs on a frozen or dead bridge.
 * - B1/B2: a stream timeout (including one that fires during a pause) hands the turn to
 *   catch-up instead of settling it with a cut-off result.
 * - B4: a spawn under a paused parent waits for the resume instead of failing.
 * - Resume restores the state the agent had before the pause.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { isCatchingUp, probeTurn } from "../src/engine/stream";
import { getAgentRow, getHandle } from "../src/state/projection";
import { call, deferred, events, spec, startRun, until } from "./helpers";
import { fakeSdk } from "./fakes";

afterEach(() => fakeSdk.reset());

const root = { spec: spec("root", { spawnDepth: 2 }) };

describe("probeTurn", () => {
  test("reports a paused agent without asking its frozen bridge", async () => {
    const gate = deferred();
    fakeSdk.nextTurn = { gate: gate.promise };
    const { rootAgentId } = await startRun({ prompt: "work" });
    await until(() => getAgentRow(rootAgentId)?.state === "running");
    await call("POST", `/agents/${rootAgentId}/pause`);

    const started = Date.now();
    expect(await probeTurn(rootAgentId)).toBe("paused");
    expect(Date.now() - started).toBeLessThan(50);

    await call("POST", `/agents/${rootAgentId}/resume`);
    gate.resolve();
  });

  test("reports an unresponsive bridge as unreachable after the probe timeout", async () => {
    const { rootAgentId, root: agent } = await startRun();
    agent.hangState = true;
    expect(await probeTurn(rootAgentId)).toBe("unreachable");
  });

  test("asks a harness that is not Pi whether a turn runs, not for Pi's state", async () => {
    // getState() is Pi's. A claude-code agent has none, which made every probe "unreachable" and
    // sent catch-up to restart a healthy bridge, killing the turn it was following.
    const gate = deferred();
    fakeSdk.nextTurn = { gate: gate.promise };
    const { rootAgentId, root: agent } = await startRun({ prompt: "work" });
    agent.noPiState = true;
    await until(() => getAgentRow(rootAgentId)?.state === "running");
    expect(await probeTurn(rootAgentId)).toBe("streaming");
    gate.resolve();
    await until(() => agent.streaming === false);
    expect(await probeTurn(rootAgentId)).toBe("idle");
  });

  test("reports a stopped agent as gone", async () => {
    const { rootAgentId } = await startRun();
    await call("POST", `/agents/${rootAgentId}/stop`);
    expect(await probeTurn(rootAgentId)).toBe("gone");
  });
});

describe("permission timers", () => {
  test("pause and resume suspend and restore the adapter's permission clocks", async () => {
    const { rootAgentId, root: agent } = await startRun();
    expect((await call("POST", `/agents/${rootAgentId}/pause`)).status).toBe(202);
    expect(agent.permissionTimerCalls).toEqual(["pause"]);
    expect((await call("POST", `/agents/${rootAgentId}/resume`)).status).toBe(202);
    expect(agent.permissionTimerCalls).toEqual(["pause", "resume"]);
  });

  test("a failed pause resumes the permission clocks", async () => {
    const { rootAgentId, root: agent } = await startRun();
    agent.pauseError = new Error("sandbox froze badly");
    expect((await call("POST", `/agents/${rootAgentId}/pause`)).status).toBe(502);
    expect(agent.permissionTimerCalls).toEqual(["pause", "resume"]);
  });

  test("a stuck pause permission timer RPC does not block pause beyond its timeout", async () => {
    const { rootAgentId, root: agent } = await startRun();
    agent.hangPermissionPause = true;
    const started = Date.now();
    expect((await call("POST", `/agents/${rootAgentId}/pause`)).status).toBe(202);
    expect(Date.now() - started).toBeLessThan(7_000);
    expect(agent.paused).toBe(true);
    expect(agent.permissionTimerCalls).toEqual(["pause"]);
  }, 10_000);
});

describe("stream timeouts", () => {
  test("hand the turn to catch-up, which records the full answer once Pi finishes", async () => {
    fakeSdk.nextTurn = { detach: true };
    const { runId, rootAgentId, root: agent } = await startRun({ prompt: "long task" });

    await until(() => isCatchingUp(rootAgentId), "catch-up to start");
    expect(getHandle(rootAgentId)?.state).toBe("pending");
    expect(getAgentRow(rootAgentId)?.state).toBe("running");
    expect(events(runId).some((e) => e.event === "agent.ended")).toBe(false);

    agent.lastText = "the full answer";
    agent.streaming = false;

    await until(() => getHandle(rootAgentId)?.state === "settled", "settle");
    expect(getAgentRow(rootAgentId)).toMatchObject({ state: "done", outcome: "success" });
    expect((await call("GET", `/agents/${rootAgentId}/result`)).body.result).toBe(
      "the full answer",
    );
  });

  test("keeps the turn in the transcript, from the prompt that started it", async () => {
    fakeSdk.nextTurn = { detach: true };
    const { rootAgentId, root: agent } = await startRun({ prompt: "long task" });
    await until(() => isCatchingUp(rootAgentId), "catch-up to start");

    agent.messages = [
      { role: "user", content: [{ type: "text", text: "an older turn" }] },
      { role: "user", content: [{ type: "text", text: "long task" }] },
      { role: "user", content: [{ type: "text", text: "steered in" }] },
      { role: "assistant", content: [{ type: "text", text: "done" }], stopReason: "stop" },
    ];
    agent.lastText = "done";
    agent.streaming = false;
    await until(() => getHandle(rootAgentId)?.state === "settled", "settle");

    const { body } = await call("GET", `/agents/${rootAgentId}/transcript`);
    expect(body.turns).toHaveLength(1);
    expect(body.turns[0].messages.map((m: { text: string }) => m.text)).toEqual([
      "long task",
      "steered in",
      "done",
    ]);
  });

  test("records the tool calls Pi made after the stream went quiet, once, and before the turn ends", async () => {
    fakeSdk.nextTurn = {
      events: [{ type: "tool_start", toolCallId: "c1", toolName: "bash", args: { command: "ls" } }],
      detach: true,
    };
    const { runId, rootAgentId, root: agent } = await startRun({ prompt: "long task" });
    await until(() => isCatchingUp(rootAgentId), "catch-up to start");

    // Pi finished c1 and made c2 (a spawn) while alineod was only polling.
    agent.messages = [
      { role: "user", content: [{ type: "text", text: "long task" }] },
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls" } }],
      },
      {
        role: "toolResult",
        toolCallId: "c1",
        toolName: "bash",
        content: [{ type: "text", text: "a" }],
        isError: false,
      },
      {
        role: "assistant",
        content: [
          {
            type: "toolCall",
            id: "c2",
            name: "bash",
            arguments: { command: "alineo spawn self w.json" },
          },
        ],
      },
      {
        role: "toolResult",
        toolCallId: "c2",
        toolName: "bash",
        content: [{ type: "text", text: "boom" }],
        isError: true,
      },
      { role: "assistant", content: [{ type: "text", text: "done" }] },
    ];
    agent.lastText = "done";
    agent.streaming = false;
    await until(() => getHandle(rootAgentId)?.state === "settled", "settle");

    const evs = events(runId);
    const tools = evs
      .filter((e) => e.event === "tool.started" || e.event === "tool.ended")
      .map((e) => {
        const d = e as unknown as { toolCallId: string; isError?: boolean; backfilled?: boolean };
        return [e.event, d.toolCallId, d.backfilled ?? false, d.isError ?? null];
      });
    expect(tools).toEqual([
      ["tool.started", "c1", false, null],
      ["tool.ended", "c1", true, false],
      ["tool.started", "c2", true, null],
      ["tool.ended", "c2", true, true],
    ]);
    const lastTool = evs.findLastIndex((e) => e.event === "tool.ended");
    expect(lastTool).toBeLessThan(evs.findIndex((e) => e.event === "agent.ended"));
  });

  test("a new prompt is refused while the previous turn is still being caught up", async () => {
    fakeSdk.nextTurn = { detach: true };
    const { rootAgentId, root: agent } = await startRun({ prompt: "long task" });
    await until(() => isCatchingUp(rootAgentId), "catch-up to start");

    const res = await call("POST", `/agents/${rootAgentId}/prompt`, { text: "more" });
    expect(res.status).toBe(409);
    expect(agent.prompts).toEqual(["long task"]);

    agent.streaming = false;
    await until(() => !isCatchingUp(rootAgentId), "catch-up to finish");
    expect((await call("POST", `/agents/${rootAgentId}/prompt`, { text: "more" })).status).toBe(
      202,
    );
  });

  test("a pause longer than the turn limit doesn't end the turn", async () => {
    fakeSdk.nextTurn = { detach: true };
    const { rootAgentId, root: agent } = await startRun({ prompt: "long task" });
    await until(() => isCatchingUp(rootAgentId), "catch-up to start");

    await call("POST", `/agents/${rootAgentId}/pause`);
    await Bun.sleep(2_500); // longer than ALINEOD_TURN_MAX_MS (2000) in test setup
    expect(getHandle(rootAgentId)?.state).toBe("pending");
    expect(isCatchingUp(rootAgentId)).toBe(true);

    expect((await call("POST", `/agents/${rootAgentId}/resume`)).status).toBe(202);
    agent.lastText = "finished after the pause";
    agent.streaming = false;

    await until(() => getHandle(rootAgentId)?.state === "settled", "settle");
    expect(getHandle(rootAgentId)).toMatchObject({ outcome: "success" });
  }, 10_000);

  test("a turn still running past the limit is settled with its partial text", async () => {
    fakeSdk.nextTurn = { detach: true };
    const { runId, rootAgentId, root: agent } = await startRun({ prompt: "never ends" });
    agent.lastText = "partial";

    await until(() => getHandle(rootAgentId)?.state === "settled", "give up", 6_000);
    expect(getHandle(rootAgentId)).toMatchObject({ outcome: "success" });
    const ended = events(runId).find((e) => e.event === "agent.ended");
    expect(ended?.error).toContain("still running");
    expect(agent.aborted).toBe(true);
    expect(agent.streaming).toBe(false);
    expect(fakeSdk.calls.resume).toEqual([]); // the abort was enough
  }, 10_000);

  test("a turn that survives the abort has its bridge restarted, so nothing is left running", async () => {
    fakeSdk.nextTurn = { detach: true };
    const { rootAgentId, root: agent } = await startRun({ prompt: "never ends" });
    agent.lastText = "partial";
    agent.ignoresAbort = true;

    await until(() => getHandle(rootAgentId)?.state === "settled", "give up", 6_000);
    expect(agent.aborted).toBe(true);
    expect(fakeSdk.calls.resume).toEqual([agent.sandboxId]);
    expect(getHandle(rootAgentId)).toMatchObject({ outcome: "success" });
  }, 10_000);

  test("a stop during the abort still leaves the agent aborted", async () => {
    fakeSdk.nextTurn = { detach: true };
    const { runId, rootAgentId, root: agent } = await startRun({ prompt: "never ends" });
    agent.lastText = "partial";
    agent.ignoresAbort = true;

    await until(() => agent.aborted, "the turn limit's abort", 6_000);
    await call("POST", `/agents/${rootAgentId}/stop`);

    await until(() => !isCatchingUp(rootAgentId), "catch-up to exit");
    expect(getAgentRow(rootAgentId)).toMatchObject({ state: "aborted", outcome: "aborted" });
    expect(events(runId).filter((e) => e.event === "agent.ended")).toHaveLength(1);
    expect(fakeSdk.calls.resume).toEqual([]);
  }, 10_000);

  test("stopping the agent during catch-up leaves it aborted", async () => {
    fakeSdk.nextTurn = { detach: true };
    const { runId, rootAgentId, root: agent } = await startRun({ prompt: "long task" });
    await until(() => isCatchingUp(rootAgentId), "catch-up to start");

    await call("POST", `/agents/${rootAgentId}/stop`);
    agent.lastText = "too late";
    agent.streaming = false;

    await until(() => !isCatchingUp(rootAgentId), "catch-up to exit");
    expect(getAgentRow(rootAgentId)).toMatchObject({ state: "aborted", outcome: "aborted" });
    expect(events(runId).filter((e) => e.event === "agent.ended")).toHaveLength(1);
  });
});

describe("resume", () => {
  test("restores the state the agent had before the pause", async () => {
    const { runId, rootAgentId } = await startRun({ prompt: "quick" });
    await until(() => getAgentRow(rootAgentId)?.state === "done", "turn to finish");

    await call("POST", `/agents/${rootAgentId}/pause`);
    expect((await call("POST", `/agents/${rootAgentId}/resume`)).status).toBe(202);

    expect(getAgentRow(rootAgentId)).toMatchObject({ state: "done", outcome: "success" });
    await Bun.sleep(100);
    expect(events(runId).filter((e) => e.event === "agent.ended")).toHaveLength(1);
  });

  test("pausing mid-turn-2 keeps handle pending and marks lost if bridge dies", async () => {
    fakeSdk.nextTurn = { text: "turn 1" };
    const { rootAgentId, root: agent } = await startRun({ prompt: "first" });
    await until(() => getAgentRow(rootAgentId)?.state === "done", "turn 1 done");

    agent.turn = { detach: true };
    await call("POST", `/agents/${rootAgentId}/prompt`, { text: "second" });
    await until(() => isCatchingUp(rootAgentId), "turn 2 catch-up");

    expect((await call("POST", `/agents/${rootAgentId}/pause`)).status).toBe(202);
    expect(getHandle(rootAgentId)?.state).toBe("pending");
    expect(getAgentRow(rootAgentId)?.ended_at).toBeNull();

    agent.bridgeDown = true;
    fakeSdk.resumeFails.add(agent.sandboxId);
    const res = await call("POST", `/agents/${rootAgentId}/resume`);
    expect(res.status).toBe(502);
    expect(getAgentRow(rootAgentId)).toMatchObject({ state: "lost", outcome: "lost" });
    expect(getHandle(rootAgentId)).toMatchObject({ state: "settled", outcome: "lost" });
  });

  test("pausing mid-turn-2 resumes cleanly and settles with turn 2's result", async () => {
    fakeSdk.nextTurn = { text: "turn 1" };
    const { rootAgentId, root: agent } = await startRun({ prompt: "first" });
    await until(() => getAgentRow(rootAgentId)?.state === "done", "turn 1 done");

    agent.turn = { detach: true };
    await call("POST", `/agents/${rootAgentId}/prompt`, { text: "second" });
    await until(() => isCatchingUp(rootAgentId), "turn 2 catch-up");

    expect((await call("POST", `/agents/${rootAgentId}/pause`)).status).toBe(202);
    expect(getHandle(rootAgentId)?.state).toBe("pending");
    expect((await call("POST", `/agents/${rootAgentId}/resume`)).status).toBe(202);

    agent.lastText = "turn 2 after resume";
    agent.streaming = false;
    await until(() => getHandle(rootAgentId)?.state === "settled", "turn 2 settle");
    expect((await call("GET", `/agents/${rootAgentId}/result`)).body).toMatchObject({
      state: "settled",
      outcome: "success",
      result: "turn 2 after resume",
    });
  });
});

describe("spawning under a paused parent", () => {
  test("the child waits for the resume, then forks and runs its prompt", async () => {
    const { runId, rootAgentId, root: parent } = await startRun(root);
    await call("POST", `/agents/${rootAgentId}/pause`);

    const res = await call("POST", `/runs/${runId}/agents`, {
      parentAgentId: rootAgentId,
      spec: spec("child"),
      prompt: "go",
    });
    expect(res.status).toBe(202);
    const childId = res.body.agentId as string;

    await until(() => getAgentRow(childId)?.state === "spawning", "child to hold");
    await Bun.sleep(100);
    expect(parent.spawns).toHaveLength(0);
    expect(getAgentRow(childId)?.outcome).toBeNull();

    await call("POST", `/agents/${rootAgentId}/resume`);
    await until(() => parent.spawns.length === 1, "fork after resume");
    const child = parent.spawns[0]!.child;
    await until(() => child.prompts.includes("go"), "child prompt");

    const reasons = events(runId)
      .filter((e) => e.event === "agent.state_changed" && e.agentId === childId)
      .map((e) => e.reason);
    expect(reasons).toEqual(["parent-paused", "parent-resumed", "prompt"]);
  });

  test("a pause that lands while the fork is in flight is retried after resume, forking once", async () => {
    const { runId, rootAgentId, root: parent } = await startRun(root);
    const gate = deferred();
    parent.forkGate = gate.promise;

    const res = await call("POST", `/runs/${runId}/agents`, {
      parentAgentId: rootAgentId,
      spec: spec("child"),
    });
    const childId = res.body.agentId as string;
    await Bun.sleep(50); // the fork is now waiting on the gate

    await call("POST", `/agents/${rootAgentId}/pause`);
    gate.resolve(); // the in-flight fork is refused: the parent is paused
    await until(() => getAgentRow(childId)?.state === "spawning", "child to hold");
    expect(parent.spawns).toHaveLength(0);

    parent.forkGate = undefined;
    await call("POST", `/agents/${rootAgentId}/resume`);
    await until(() => getAgentRow(childId)?.sandbox_id, "child to fork");
    await Bun.sleep(100);
    expect(parent.spawns).toHaveLength(1);
    expect(getAgentRow(childId)?.outcome).toBeNull();
  });

  test("a held child fails if its parent is stopped instead of resumed", async () => {
    const { runId, rootAgentId } = await startRun(root);
    await call("POST", `/agents/${rootAgentId}/pause`);

    const res = await call("POST", `/runs/${runId}/agents`, {
      parentAgentId: rootAgentId,
      spec: spec("child"),
    });
    const childId = res.body.agentId as string;
    await until(() => getAgentRow(childId)?.state === "spawning", "child to hold");

    await call("POST", `/agents/${rootAgentId}/stop`);
    await until(() => getAgentRow(childId)?.outcome, "child to end");
    expect(getAgentRow(childId)).toMatchObject({ state: "failed", outcome: "failed" });
    expect(
      events(runId).find((e) => e.event === "agent.ended" && e.agentId === childId)?.error,
    ).toContain("no longer live");
  });
});

describe("concurrent commands on the same agent are serialized (agent-lock.ts)", () => {
  test("two concurrent pause calls never overlap against the sandbox", async () => {
    const { rootAgentId, root: agent } = await startRun({ prompt: "quick" });
    await until(() => getAgentRow(rootAgentId)?.state === "done", "turn to finish");

    const gate = deferred();
    agent.pauseGate = gate.promise; // stretch the in-flight window so any overlap gets caught

    const calls = Promise.all([
      call("POST", `/agents/${rootAgentId}/pause`),
      call("POST", `/agents/${rootAgentId}/pause`),
    ]);
    await Bun.sleep(20); // the first pause is now mid-flight, waiting on the gate
    gate.resolve();
    const [a, b] = await calls;

    // Neither request errored (the fake throws "concurrent pause()/resume()" on overlap), and
    // the second call correctly saw the already-paused state once it was its turn to run.
    expect([a.status, b.status]).toEqual([202, 202]);
    expect(getAgentRow(rootAgentId)?.state).toBe("paused");
  });

  test("a pause landing while a resume is still in flight queues instead of interleaving", async () => {
    const { rootAgentId, root: agent } = await startRun({ prompt: "quick" });
    await until(() => getAgentRow(rootAgentId)?.state === "done", "turn to finish");
    await call("POST", `/agents/${rootAgentId}/pause`);

    const gate = deferred();
    agent.resumeGate = gate.promise;

    const resumeCall = call("POST", `/agents/${rootAgentId}/resume`);
    await Bun.sleep(20); // resume is now mid-flight, waiting on the gate
    const pauseCall = call("POST", `/agents/${rootAgentId}/pause`);
    await Bun.sleep(20);
    gate.resolve();

    const [resumeRes, pauseRes] = await Promise.all([resumeCall, pauseCall]);
    expect(resumeRes.status).toBe(202);
    expect(pauseRes.status).toBe(202);
    // The pause queued behind the resume rather than racing it against the live sandbox: final
    // state is paused, reached via a real resume-then-pause sequence.
    expect(getAgentRow(rootAgentId)?.state).toBe("paused");
  });
});
