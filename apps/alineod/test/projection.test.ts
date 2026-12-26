/** The ledger → projection fold: the only writer of `agents` and `handles`. */
import { describe, expect, test } from "bun:test";
import { emit } from "../src/engine/emit";
import {
  countSandboxAgents,
  getAgentRow,
  getHandle,
  liveAgents,
  rebuild,
  reconnectableTerminalAgents,
  runAsOf,
} from "../src/state/projection";
import { appendRow } from "../src/state/db";
import { newAgentId, newRunId } from "../src/ids";

function seedAgent(runId: string, agentId = newAgentId()) {
  emit(runId, agentId, "agent.spawned", {
    parentAgentId: null,
    runId,
    specName: "worker",
    specJson: JSON.stringify({ name: "worker", harness: "pi" }),
    depth: 0,
    spawnIndex: 0,
    sandboxId: null,
    spawnBudget: 2,
    maxAgentsBudget: null,
    waitFor: ["a_dep"],
    prompt: "do it",
  });
  return agentId;
}

describe("apply()", () => {
  test("agent_spawned creates a provisioning agent with a pending handle and persisted intent", () => {
    const runId = newRunId();
    const id = seedAgent(runId);
    const row = getAgentRow(id)!;
    expect(row.state).toBe("provisioning");
    expect(row.spawn_budget).toBe(2);
    expect(JSON.parse(row.wait_for!)).toEqual(["a_dep"]);
    expect(row.prompt).toBe("do it");
    expect(getHandle(id)?.state).toBe("pending");
  });

  test("agent_state_changed and agent_provisioned update state and sandbox", () => {
    const runId = newRunId();
    const id = seedAgent(runId);
    emit(runId, id, "agent.state_changed", { from: "provisioning", to: "running" });
    emit(runId, id, "agent.provisioned", { sandboxId: "sb-x" });
    const row = getAgentRow(id)!;
    expect(row.state).toBe("running");
    expect(row.sandbox_id).toBe("sb-x");
  });

  test.each([
    ["success", "done"],
    ["failed", "failed"],
    ["aborted", "aborted"],
    ["lost", "lost"],
    ["budget-exceeded", "failed"],
  ])("agent_ended with outcome %s → state %s", (outcome, state) => {
    const runId = newRunId();
    const id = seedAgent(runId);
    emit(runId, id, "agent.ended", { outcome, endedAt: Date.now() });
    const row = getAgentRow(id)!;
    expect(row.state).toBe(state);
    expect(row.outcome).toBe(outcome);
    expect(row.ended_at).not.toBeNull();
  });

  test("agent_ended settles a still-pending handle", () => {
    const runId = newRunId();
    const id = seedAgent(runId);
    emit(runId, id, "agent.ended", { outcome: "aborted", endedAt: Date.now() });
    expect(getHandle(id)).toMatchObject({ state: "settled", outcome: "aborted", result_ref: null });
  });

  test("agent_ended never overwrites a handle that handle_settled already resolved", () => {
    const runId = newRunId();
    const id = seedAgent(runId);
    emit(runId, id, "handle.settled", { outcome: "success", resultRef: `fs://${id}/result.md` });
    emit(runId, id, "agent.ended", { outcome: "failed", endedAt: Date.now() });
    expect(getHandle(id)).toMatchObject({
      state: "settled",
      outcome: "success",
      result_ref: `fs://${id}/result.md`,
    });
  });

  test("agent.prompted reopens a settled handle and ended agent, kept across rebuild()", () => {
    const runId = newRunId();
    const id = seedAgent(runId);
    emit(runId, id, "agent.prompted", { message: "turn 1" });
    emit(runId, id, "agent.state_changed", {
      from: "provisioning",
      to: "running",
      reason: "prompt",
    });
    emit(runId, id, "handle.settled", { outcome: "success", resultRef: `fs://${id}/result.md` });
    emit(runId, id, "agent.ended", { outcome: "success", endedAt: Date.now() });

    emit(runId, id, "agent.prompted", { message: "turn 2" });
    emit(runId, id, "agent.state_changed", { from: "done", to: "running", reason: "prompt" });

    expect(getHandle(id)).toMatchObject({
      state: "pending",
      outcome: null,
      result_ref: null,
      settled_at: null,
    });
    expect(getAgentRow(id)).toMatchObject({
      state: "running",
      outcome: null,
      ended_at: null,
    });

    const before = { row: getAgentRow(id), handle: getHandle(id) };
    rebuild();
    expect(getAgentRow(id)).toEqual(before.row);
    expect(getHandle(id)).toEqual(before.handle);
  });

  test("state_changed to running (prompt) resets a settled handle without agent.prompted", () => {
    const runId = newRunId();
    const id = seedAgent(runId);
    emit(runId, id, "handle.settled", { outcome: "success", resultRef: `fs://${id}/result.md` });
    emit(runId, id, "agent.ended", { outcome: "success", endedAt: Date.now() });

    emit(runId, id, "agent.state_changed", { from: "done", to: "running", reason: "prompt" });
    expect(getHandle(id)?.state).toBe("pending");
    expect(getAgentRow(id)?.ended_at).toBeNull();
  });

  test("pausing and resuming a finished agent leaves its settled handle intact", () => {
    const runId = newRunId();
    const id = seedAgent(runId);
    emit(runId, id, "handle.settled", { outcome: "success", resultRef: `fs://${id}/result.md` });
    emit(runId, id, "agent.ended", { outcome: "success", endedAt: Date.now() });

    emit(runId, id, "agent.state_changed", { from: "done", to: "paused", reason: "operator" });
    emit(runId, id, "agent.state_changed", { from: "paused", to: "done", reason: "operator" });

    expect(getHandle(id)).toMatchObject({
      state: "settled",
      outcome: "success",
      result_ref: `fs://${id}/result.md`,
    });
    expect(getAgentRow(id)).toMatchObject({ state: "done", outcome: "success" });
  });

  test("forwarded harness events don't touch the projections", () => {
    const runId = newRunId();
    const id = seedAgent(runId);
    appendRow(runId, id, "tool_start", { agentId: id, toolName: "bash" });
    expect(getAgentRow(id)?.state).toBe("provisioning");
  });
});

describe("readers", () => {
  test("liveAgents() is exactly provisioning, spawning, running, and paused", () => {
    const runId = newRunId();
    const byState: Record<string, string> = {};
    for (const to of ["provisioning", "spawning", "running", "paused"]) {
      const id = seedAgent(runId);
      if (to !== "provisioning")
        emit(runId, id, "agent.state_changed", { from: "provisioning", to });
      byState[to] = id;
    }
    const done = seedAgent(runId);
    emit(runId, done, "agent.ended", { outcome: "success", endedAt: Date.now() });

    const live = new Set(liveAgents().map((a) => a.agent_id));
    for (const id of Object.values(byState)) expect(live.has(id)).toBe(true);
    expect(live.has(done)).toBe(false);
  });

  test("runAsOf() is the run's highest ledger seq", () => {
    const runId = newRunId();
    const id = seedAgent(runId);
    const last = emit(runId, id, "agent.steered", { message: "x" });
    expect(runAsOf(runId)).toBe(last);
    expect(runAsOf(newRunId())).toBe(0);
  });
});

test("rebuild() refolds the projections to exactly what incremental apply() produced", () => {
  const runId = newRunId();
  const id = seedAgent(runId);
  emit(runId, id, "agent.provisioned", { sandboxId: "sb-rebuild" });
  emit(runId, id, "agent.state_changed", {
    from: "provisioning",
    to: "paused",
    reason: "operator",
  });
  emit(runId, id, "handle.settled", { outcome: "success", resultRef: "fs://x/result.md" });
  const before = { row: getAgentRow(id), handle: getHandle(id) };

  rebuild();

  expect(getAgentRow(id)).toEqual(before.row);
  expect(getHandle(id)).toEqual(before.handle);
});

describe("provider on the agent row", () => {
  test("agent.provisioned records the provider that owns the sandbox", () => {
    const runId = newRunId();
    const id = seedAgent(runId);
    emit(runId, id, "agent.provisioned", { sandboxId: "sb-1", provider: "e2b" });

    expect(getAgentRow(id)).toMatchObject({ sandbox_id: "sb-1", provider: "e2b" });
  });

  test("an event written before provider ids existed means opensandbox", () => {
    const runId = newRunId();
    const id = seedAgent(runId);
    emit(runId, id, "agent.provisioned", { sandboxId: "sb-old" });

    expect(getAgentRow(id)).toMatchObject({ sandbox_id: "sb-old", provider: "opensandbox" });
  });

  test("rebuild() derives the column from the ledger", () => {
    const runId = newRunId();
    const id = seedAgent(runId);
    emit(runId, id, "agent.provisioned", { sandboxId: "sb-2", provider: "e2b" });

    rebuild();

    expect(getAgentRow(id)?.provider).toBe("e2b");
  });

  test("an agent with no sandbox yet has no provider", () => {
    const runId = newRunId();
    const id = seedAgent(runId);
    expect(getAgentRow(id)?.provider).toBeNull();
  });
});

describe("an agent whose loop runs in alineod", () => {
  function seedHost(runId: string, tenant: string) {
    emit(runId, null, "run.started", { runId, closeWhen: "explicit", tenantId: tenant });
    const agentId = newAgentId();
    emit(runId, agentId, "agent.spawned", {
      parentAgentId: null,
      runId,
      specName: "worker",
      specJson: JSON.stringify({ name: "worker", harness: "pi" }),
      depth: 0,
      spawnIndex: 0,
      sandboxId: null,
      loop: "host",
    });
    return agentId;
  }

  test("records its loop, and a finished one with no sandbox can still be reconnected", () => {
    const runId = newRunId();
    const id = seedHost(runId, `t_${runId}`);
    expect(getAgentRow(id)?.loop).toBe("host");
    emit(runId, id, "agent.ended", { outcome: "success", endedAt: Date.now() });
    expect(reconnectableTerminalAgents().map((a) => a.agent_id)).toContain(id);
    emit(runId, id, "agent.released", { reason: "test" });
    expect(reconnectableTerminalAgents().map((a) => a.agent_id)).not.toContain(id);
  });

  test("counts against the live agent limit before it has a sandbox", () => {
    const runId = newRunId();
    const tenant = `t_${runId}`;
    const id = seedHost(runId, tenant);
    emit(runId, id, "agent.state_changed", { from: "provisioning", to: "running" });
    const scope = { tenant, legacyTenant: "legacy" };
    expect(countSandboxAgents(scope)).toBe(1);
    emit(runId, id, "agent.ended", { outcome: "aborted", endedAt: Date.now() });
    expect(countSandboxAgents(scope)).toBe(0);
  });

  test("a row from before the setting reads as a loop in the sandbox", () => {
    const id = seedAgent(newRunId());
    expect(getAgentRow(id)?.loop).toBeNull();
  });
});
