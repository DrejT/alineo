/**
 * Crash-only recovery. Each test builds the ledger a crashed alineod would have left behind,
 * drops every open connection (a fresh process has none), then runs rehydrate().
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { emit } from "../src/engine/emit";
import { get } from "../src/engine/registry";
import { rehydrate, restoreWaves } from "../src/engine/rehydrate";
import type { AgentRow } from "../src/state/projection";
import { newAgentId, newRunId } from "../src/ids";
import { getAgentRow, getHandle, getRun } from "../src/state/projection";
import { db, reserveIdempotentCommand } from "../src/state/db";
import { call, events, spec, until, wipeState } from "./helpers";
import { FakeAgent, fakeSdk } from "./fakes";

beforeEach(() => wipeState());
afterEach(() => fakeSdk.reset());

interface Seed {
  runId: string;
  name?: string;
  parentAgentId?: string | null;
  depth?: number;
  sandbox?: FakeAgent | null;
  state?: string;
  waitFor?: string[];
  prompt?: string;
  ended?: string;
  /** What the row records for this agent's own budget. Default 1 for a child, 2 for a root. */
  spawnBudget?: number;
  maxAgentsBudget?: number;
}

/** Write the ledger rows for one agent as a crashed process would have left them. */
function seed(s: Seed): string {
  const id = newAgentId();
  const name = s.name ?? "agent";
  emit(s.runId, id, "agent.spawned", {
    parentAgentId: s.parentAgentId ?? null,
    runId: s.runId,
    specName: name,
    specJson: JSON.stringify(spec(name)),
    depth: s.depth ?? (s.parentAgentId ? 1 : 0),
    spawnIndex: 0,
    sandboxId: null,
    spawnBudget: s.spawnBudget ?? (s.parentAgentId ? 1 : 2),
    maxAgentsBudget: s.maxAgentsBudget ?? null,
    waitFor: s.waitFor ?? null,
    prompt: s.prompt ?? null,
  });
  if (s.sandbox) emit(s.runId, id, "agent.provisioned", { sandboxId: s.sandbox.sandboxId });
  if (s.state) emit(s.runId, id, "agent.state_changed", { from: "provisioning", to: s.state });
  if (s.ended) {
    emit(s.runId, id, "handle.settled", { outcome: s.ended, resultRef: null });
    emit(s.runId, id, "agent.ended", { outcome: s.ended, endedAt: Date.now() });
  }
  return id;
}

function container(runId: string, name = "agent"): FakeAgent {
  return new FakeAgent({ name, runId });
}

describe("a command that was in flight at the crash", () => {
  test("is not still in flight after the restart, so the retry runs", async () => {
    const agentId = newAgentId();
    expect(reserveIdempotentCommand(agentId, "stop", "k1").won).toBe(true);
    // The process died before it recorded a result. The retry would see `pending` for ever.
    expect(reserveIdempotentCommand(agentId, "stop", "k1")).toMatchObject({
      won: false,
      status: "pending",
    });

    await rehydrate();
    expect(reserveIdempotentCommand(agentId, "stop", "k1").won).toBe(true);
  });
});

describe("a DELETE that crashed after it aborted the agents and before it closed their sandboxes", () => {
  function abortedAgent(runId: string, sandboxId: string) {
    const id = newAgentId();
    emit(runId, id, "agent.spawned", {
      parentAgentId: null,
      runId,
      specName: "a",
      specJson: JSON.stringify(spec("a")),
      depth: 0,
      spawnIndex: 0,
      sandboxId: null,
      spawnBudget: 2,
      maxAgentsBudget: null,
      waitFor: null,
      prompt: null,
    });
    emit(runId, id, "agent.provisioned", { sandboxId });
    emit(runId, id, "agent.ended", { outcome: "aborted", endedAt: Date.now() });
    return id;
  }

  test("closes the sandbox at boot, and records the release", async () => {
    const runId = newRunId();
    const id = abortedAgent(runId, "sb-orphan-1");
    const closed: string[] = [];
    const closeSandboxById = async (sandboxId: string) => {
      closed.push(sandboxId);
    };
    await rehydrate({ closeSandboxById });
    expect(closed).toEqual(["sb-orphan-1"]);
    expect(getAgentRow(id)?.released_at).not.toBeNull();
    // Not again at the next boot.
    await rehydrate({ closeSandboxById });
    expect(closed).toEqual(["sb-orphan-1"]);
  });

  test("leaves the agent unreleased when the close fails, so the next boot tries again", async () => {
    const runId = newRunId();
    const id = abortedAgent(runId, "sb-orphan-2");
    await rehydrate({
      closeSandboxById: async () => {
        throw new Error("OpenSandbox unreachable");
      },
    });
    expect(getAgentRow(id)?.released_at).toBeNull();
  });
});

describe("an agent provisioned just before the crash, whose first turn never began", () => {
  test("starts its stored prompt once, and not again at the next boot", async () => {
    const runId = newRunId();
    const sandbox = container(runId);
    const id = seed({ runId, sandbox, prompt: "do the work" });

    await rehydrate();
    await until(() => sandbox.prompts.length === 1, "the prompt to start");
    expect(sandbox.prompts).toEqual(["do the work"]);
    await until(() => getHandle(id)?.state === "settled", "the turn to settle");

    await rehydrate();
    expect(sandbox.prompts).toEqual(["do the work"]);
  });

  test("does not start a prompt for an agent that has none", async () => {
    const runId = newRunId();
    const sandbox = container(runId);
    seed({ runId, sandbox });
    await rehydrate();
    expect(sandbox.prompts).toEqual([]);
  });
});

describe("agents with a sandbox", () => {
  test("reattach without restarting the bridge", async () => {
    const runId = newRunId();
    const sandbox = container(runId);
    const id = seed({ runId, sandbox });

    await rehydrate();

    expect(get(id)).toBe(sandbox as never);
    expect(fakeSdk.calls.reattach).toEqual([sandbox.sandboxId]);
    expect(fakeSdk.calls.resume).toEqual([]);
    expect(getAgentRow(id)?.state).toBe("provisioning");
  });

  test("fall back to resume when the bridge doesn't answer", async () => {
    const runId = newRunId();
    const sandbox = container(runId);
    const id = seed({ runId, sandbox });
    fakeSdk.reattachFails.add(sandbox.sandboxId);

    await rehydrate();

    expect(get(id)).toBe(sandbox as never);
    expect(fakeSdk.calls.resume).toEqual([sandbox.sandboxId]);
  });

  test("are marked lost when neither reattach nor resume works", async () => {
    const runId = newRunId();
    const sandbox = container(runId);
    const id = seed({ runId, sandbox });
    fakeSdk.reattachFails.add(sandbox.sandboxId);
    fakeSdk.resumeFails.add(sandbox.sandboxId);

    await rehydrate();

    expect(get(id)).toBeUndefined();
    expect(getAgentRow(id)).toMatchObject({ state: "lost", outcome: "lost" });
    expect(getHandle(id)?.state).toBe("settled");
    // OpenSandbox's raw JSON body is unwrapped to a sentence before it reaches the ledger.
    expect(events(runId).find((e) => e.event === "agent.ended")).toMatchObject({
      error: `Sandbox ${sandbox.sandboxId} not found. (DOCKER::SANDBOX_NOT_FOUND)`,
    });
  });

  test("an agent is not lost when the sandbox service is only unreachable, and reconnects later", async () => {
    const runId = newRunId();
    const sandbox = container(runId);
    const id = seed({ runId, sandbox });
    fakeSdk.reattachFails.add(sandbox.sandboxId);
    fakeSdk.resumeUnavailable.add(sandbox.sandboxId);

    await rehydrate();
    expect(get(id)).toBeUndefined();
    expect(getAgentRow(id)?.state).not.toBe("lost");

    // OpenSandbox comes up.
    fakeSdk.reattachFails.delete(sandbox.sandboxId);
    fakeSdk.resumeUnavailable.delete(sandbox.sandboxId);
    await until(() => get(id) !== undefined, "reconnected", 5_000);
    expect(get(id)).toBe(sandbox as never);
    expect(getAgentRow(id)?.state).not.toBe("lost");
  }, 10_000);

  test("reattach onto a fresh sandbox (container gone entirely) updates the persisted sandboxId", async () => {
    // Regression test for a real bug found live on my-vps, 2026-10-04: Alineo.reattach() got
    // the same restore-from-checkpoint fallback as Alineo.resume() in 3.3, but the first
    // version of 3.4's fix only checked for a changed sandboxId after the resume() branch --
    // a container that restored successfully through reattachWithRetry (THIS branch) kept its
    // stale sandbox_id forever, and every later boot re-restored from the same old checkpoint
    // into yet another fresh, orphaned container.
    const runId = newRunId();
    const oldSandbox = container(runId);
    const id = seed({ runId, sandbox: oldSandbox });
    const newSandbox = container(runId);
    newSandbox.restore = { fromVolumes: true };
    fakeSdk.reattachOntoNewSandbox.set(oldSandbox.sandboxId, newSandbox);

    await rehydrate();

    expect(get(id)).toBe(newSandbox as never);
    expect(fakeSdk.calls.resume).toEqual([]); // reattach succeeded; resume() never needed
    expect(getAgentRow(id)?.sandbox_id).toBe(newSandbox.sandboxId);
    expect(
      events(runId).findLast((e) => e.event === "agent.provisioned" && e.agentId === id),
    ).toMatchObject({ sandboxId: newSandbox.sandboxId });
    // The restore says what the agent came back with, after `provisioned` moved the sandbox id.
    const restored = events(runId).findLast(
      (e) => e.event === "agent.restored" && e.agentId === id,
    );
    expect(restored).toMatchObject({ oldSandboxId: oldSandbox.sandboxId, fromVolumes: true });
    expect(restored!.seq).toBeGreaterThan(
      events(runId).findLast((e) => e.event === "agent.provisioned" && e.agentId === id)!.seq,
    );
  });

  test("resume onto a fresh sandbox (container gone entirely) updates the persisted sandboxId", async () => {
    // durability-roadmap M3, 3.3/3.4: simulates resumeAgent()'s real replace-lost-sandbox
    // fallback having already run (that logic lives in packages/agent, not in this fake) and
    // returned a FakeAgent standing in for the *different*, freshly-provisioned container.
    const runId = newRunId();
    const oldSandbox = container(runId);
    const id = seed({ runId, sandbox: oldSandbox });
    fakeSdk.reattachFails.add(oldSandbox.sandboxId);
    const newSandbox = container(runId);
    fakeSdk.resumeOntoNewSandbox.set(oldSandbox.sandboxId, newSandbox);

    await rehydrate();

    expect(get(id)).toBe(newSandbox as never);
    expect(getAgentRow(id)?.sandbox_id).toBe(newSandbox.sandboxId);
    // The *latest* agent.provisioned, not the one seed() already wrote for the original
    // (now-gone) sandbox at creation time.
    expect(
      events(runId).findLast((e) => e.event === "agent.provisioned" && e.agentId === id),
    ).toMatchObject({ sandboxId: newSandbox.sandboxId });
  });

  test("a restore without volumes is reported as blank, not as a restore of the agent's state", async () => {
    // Alineo.resume() returns an agent on a fresh container with `restore.fromVolumes: false`
    // when the old sandbox had no volumes. Before agent.restored this looked identical to a
    // good restore in the event stream.
    const runId = newRunId();
    const oldSandbox = container(runId);
    const id = seed({ runId, sandbox: oldSandbox });
    fakeSdk.reattachFails.add(oldSandbox.sandboxId);
    const newSandbox = container(runId);
    newSandbox.restore = { fromVolumes: false };
    fakeSdk.resumeOntoNewSandbox.set(oldSandbox.sandboxId, newSandbox);

    await rehydrate();

    expect(
      events(runId).findLast((e) => e.event === "agent.restored" && e.agentId === id),
    ).toMatchObject({ oldSandboxId: oldSandbox.sandboxId, fromVolumes: false });
  });

  test("a reattach to the same sandbox emits no agent.restored", async () => {
    const runId = newRunId();
    const sandbox = container(runId);
    const id = seed({ runId, sandbox });

    await rehydrate();

    expect(events(runId).some((e) => e.event === "agent.restored" && e.agentId === id)).toBe(false);
  });

  test("resume onto a fresh sandbox re-materializes waitFor inputs the checkpoint never captured", async () => {
    const runId = newRunId();
    const dep = seed({ runId, ended: "success" });
    const oldSandbox = container(runId);
    seed({ runId, sandbox: oldSandbox, waitFor: [dep] });
    fakeSdk.reattachFails.add(oldSandbox.sandboxId);
    const newSandbox = container(runId);
    fakeSdk.resumeOntoNewSandbox.set(oldSandbox.sandboxId, newSandbox);

    await rehydrate();

    expect(newSandbox.files.get(`/inputs/${dep}.txt`)).toBeDefined();
    expect(newSandbox.files.get("/inputs.json")).toBeDefined();
    // The old (now-gone) container's own files are untouched — proof this wrote into the new
    // one, not a stale reference to the old.
    expect(oldSandbox.files.get("/inputs.json")).toBeUndefined();
  });

  test("resume onto the same sandbox (ordinary bridge restart) does not re-run input injection", async () => {
    const runId = newRunId();
    const dep = seed({ runId, ended: "success" });
    const sandbox = container(runId);
    const id = seed({ runId, sandbox, waitFor: [dep] });
    fakeSdk.reattachFails.add(sandbox.sandboxId);
    // No resumeOntoNewSandbox entry -- resume() returns the SAME sandbox, same as a plain
    // bridge-only restart.

    await rehydrate();

    expect(get(id)).toBe(sandbox as never);
    // Only seed()'s own original agent.provisioned (from creation time) -- rehydrate's resume
    // path never adds a second one when the sandboxId didn't actually change.
    expect(
      events(runId).filter((e) => e.event === "agent.provisioned" && e.agentId === id),
    ).toHaveLength(1);
    // injectInputs() was never called against this path -- the container was never lost, so
    // whatever it already had on disk is untouched by rehydrate itself.
    expect(sandbox.files.get("/inputs.json")).toBeUndefined();
  });

  test("a turn that was in flight is caught up and its result recorded exactly once", async () => {
    const runId = newRunId();
    const sandbox = container(runId);
    sandbox.streaming = true; // Pi is still mid-turn inside the container
    const id = seed({ runId, sandbox, state: "running" });

    await rehydrate();
    expect(getHandle(id)?.state).toBe("pending");
    expect(events(runId).find((e) => e.event === "agent.turn_interrupted")).toMatchObject({
      agentId: id,
    });

    sandbox.lastText = "finished while alineod was down";
    sandbox.streaming = false;

    await until(() => getHandle(id)?.state === "settled", "catch-up settle", 6_000);
    expect(getHandle(id)).toMatchObject({ outcome: "success", result_ref: `fs://${id}/result.md` });
    expect(getAgentRow(id)).toMatchObject({ state: "done", outcome: "success" });

    await Bun.sleep(100);
    expect(
      events(runId).filter((e) => e.event === "handle.settled" && e.agentId === id),
    ).toHaveLength(1);
  }, 10_000);

  describe("a turn in flight when the bridge process died (reattach fails, resume restarts it)", () => {
    // The restarted bridge is idle — the turn died with the old one — so catch-up settles the
    // handle at once instead of leaving the agent "running" for a turn nothing is following.
    test("with no text to keep, it settles as failed", async () => {
      const runId = newRunId();
      const sandbox = container(runId);
      const id = seed({ runId, sandbox, state: "running" });
      fakeSdk.reattachFails.add(sandbox.sandboxId);

      await rehydrate();
      expect(fakeSdk.calls.resume).toEqual([sandbox.sandboxId]);
      expect(events(runId).find((e) => e.event === "agent.turn_interrupted")).toMatchObject({
        agentId: id,
      });

      await until(() => getHandle(id)?.state === "settled", "catch-up settle after resume", 6_000);
      expect(getAgentRow(id)).toMatchObject({ state: "failed", outcome: "failed" });
      expect(events(runId).find((e) => e.event === "agent.ended")).toMatchObject({
        agentId: id,
        outcome: "failed",
        error: "catch-up: no retrievable result",
      });
    }, 10_000);

    test("partial text is kept, as for any other failed turn", async () => {
      const runId = newRunId();
      const sandbox = container(runId);
      sandbox.lastText = "got as far as this";
      const id = seed({ runId, sandbox, state: "running" });
      fakeSdk.reattachFails.add(sandbox.sandboxId);

      await rehydrate();

      await until(() => getHandle(id)?.state === "settled", "catch-up settle after resume", 6_000);
      expect(getHandle(id)).toMatchObject({
        outcome: "success",
        result_ref: `fs://${id}/result.md`,
      });
      expect(getAgentRow(id)).toMatchObject({ state: "done", outcome: "success" });
      expect(
        events(runId).filter((e) => e.event === "handle.settled" && e.agentId === id),
      ).toHaveLength(1);
    }, 10_000);

    test("an agent that wasn't mid-turn is not settled by the resume", async () => {
      const runId = newRunId();
      const sandbox = container(runId);
      const id = seed({ runId, sandbox }); // provisioned, no turn started
      fakeSdk.reattachFails.add(sandbox.sandboxId);

      await rehydrate();
      await Bun.sleep(150);

      expect(get(id)).toBe(sandbox as never);
      expect(getHandle(id)?.state).not.toBe("settled");
      expect(getAgentRow(id)?.state).toBe("provisioning");
      expect(events(runId).find((e) => e.event === "agent.turn_interrupted")).toBeUndefined();
    });
  });

  test("a finished agent with an open sandbox is reconnected so it can be prompted again", async () => {
    const runId = newRunId();
    const sandbox = container(runId);
    const id = seed({ runId, sandbox, state: "running", ended: "success" });

    await rehydrate();

    expect(get(id)).toBe(sandbox as never);
    expect(fakeSdk.calls.reattach).toEqual([sandbox.sandboxId]);
    // Already settled before the crash — no catch-up poll needed, and its recorded outcome
    // is untouched by being reconnected.
    expect(getAgentRow(id)).toMatchObject({ state: "done", outcome: "success" });
  });

  test("an aborted (closed) agent is left alone — its sandbox is genuinely gone", async () => {
    const runId = newRunId();
    const sandbox = container(runId);
    seed({ runId, sandbox, ended: "aborted" });

    await rehydrate();

    expect(fakeSdk.calls.reattach).toEqual([]);
    expect(fakeSdk.calls.resume).toEqual([]);
  });

  test("an already-lost agent is not retried again this boot", async () => {
    const runId = newRunId();
    const sandbox = container(runId);
    seed({ runId, sandbox, ended: "lost" });

    await rehydrate();

    expect(fakeSdk.calls.reattach).toEqual([]);
  });

  test("a finished agent whose sandbox is gone keeps its outcome and is released, once", async () => {
    const runId = newRunId();
    const sandbox = container(runId);
    const id = seed({ runId, sandbox, ended: "failed" });
    fakeSdk.reattachFails.add(sandbox.sandboxId);
    fakeSdk.resumeFails.add(sandbox.sandboxId); // OpenSandbox: DOCKER::SANDBOX_NOT_FOUND

    await rehydrate();

    expect(get(id)).toBeUndefined();
    expect(getAgentRow(id)).toMatchObject({ state: "failed", outcome: "failed" });
    expect(getAgentRow(id)?.released_at).not.toBeNull();
    const released = events(runId).filter((e) => e.agentId === id && e.event === "agent.released");
    expect(released.map((e) => e.reason)).toEqual(["sandbox-missing"]);

    // The next boot doesn't try it again, and doesn't release it twice.
    fakeSdk.calls.reattach = [];
    fakeSdk.calls.resume = [];
    await rehydrate();
    expect(fakeSdk.calls.reattach).toEqual([]);
    expect(fakeSdk.calls.resume).toEqual([]);
    expect(events(runId).filter((e) => e.event === "agent.released")).toHaveLength(1);
  });

  test("a finished agent that is only unreachable is not released, and is tried again next boot", async () => {
    const runId = newRunId();
    const sandbox = container(runId);
    const id = seed({ runId, sandbox, ended: "success" });
    fakeSdk.reattachFails.add(sandbox.sandboxId);
    fakeSdk.resumeUnavailable.add(sandbox.sandboxId); // OpenSandbox down, not "not found"

    await rehydrate();

    expect(getAgentRow(id)).toMatchObject({ state: "done", outcome: "success", released_at: null });
    expect(events(runId).some((e) => e.event === "agent.released")).toBe(false);

    fakeSdk.reattachFails.clear();
    fakeSdk.resumeUnavailable.clear();
    await rehydrate();
    expect(get(id)).toBe(sandbox as never);
  });

  test("a released agent whose state still says running is not reconnected on every boot", async () => {
    const runId = newRunId();
    const sandbox = container(runId);
    // The shape found on the VPS: ended with an outcome, released, but its state left `running`.
    const id = seed({ runId, sandbox, state: "running", ended: "success" });
    emit(runId, id, "agent.state_changed", { from: "done", to: "running", reason: "prompt" });
    emit(runId, id, "agent.released", { reason: "sandbox-missing" });

    await rehydrate();

    expect(fakeSdk.calls.reattach).toEqual([]);
    expect(fakeSdk.calls.resume).toEqual([]);
    expect(events(runId).filter((e) => e.event === "agent.released")).toHaveLength(1);
  });

  test("a finished agent that was stopped before the crash is not reconnected", async () => {
    const runId = newRunId();
    const sandbox = container(runId);
    const id = seed({ runId, sandbox, ended: "success" });
    emit(runId, id, "agent.released", { reason: "stop:abort" });

    await rehydrate();

    expect(fakeSdk.calls.reattach).toEqual([]);
    expect(fakeSdk.calls.resume).toEqual([]);
  });
});

describe("sandboxes that no agent names", () => {
  test("closes one of a known run that no agent holds, and leaves the rest", async () => {
    const runId = newRunId();
    emit(runId, null, "run.started", { runId });
    const held = container(runId, "held");
    seed({ runId, name: "held", sandbox: held, state: "running" });
    const closed: string[] = [];

    await rehydrate({
      closeSandboxById: async (id) => void closed.push(id),
      listSandboxes: async () => [
        { id: held.sandboxId, metadata: { runId } }, // an agent names it
        { id: "builder", metadata: { runId } }, // a setup build that the crash cut short
        { id: "foreign", metadata: { runId: "r_somebody_else" } }, // another client
        { id: "plain" }, // no metadata at all
      ],
    });

    expect(closed).toEqual(["builder"]);
  });

  test("a provider that cannot be listed does not stop the start", async () => {
    const runId = newRunId();
    const box = container(runId);
    const id = seed({ runId, sandbox: box, state: "running" });

    await rehydrate({
      listSandboxes: async () => {
        throw new Error("connection refused");
      },
    });

    expect(get(id)).toBeDefined();
  });
});

describe("agents that hadn't forked yet", () => {
  test("a gather held by waitFor is retried: it waits, forks, gets its inputs, and runs its prompt", async () => {
    const runId = newRunId();
    const rootBox = container(runId, "root");
    const root = seed({
      runId,
      name: "root",
      sandbox: rootBox,
      state: "running",
      ended: "success",
    });

    const workerBox = container(runId, "worker");
    workerBox.lastText = "worker output";
    const worker = seed({
      runId,
      name: "worker",
      parentAgentId: root,
      sandbox: workerBox,
      state: "running",
    });

    const gather = seed({
      runId,
      name: "gather",
      parentAgentId: root,
      state: "spawning",
      waitFor: [worker],
      prompt: "combine the inputs",
    });

    await rehydrate();

    await until(() => getAgentRow(gather)?.sandbox_id, "gather to fork", 6_000);
    const child = rootBox.spawns[0]!.child;
    expect(getAgentRow(gather)?.sandbox_id).toBe(child.sandboxId);
    expect(child.files.get(`/inputs/${worker}.txt`)).toBe("worker output");
    expect(JSON.parse(child.files.get("/inputs.json")!)).toEqual({
      [worker]: { path: `/inputs/${worker}.txt`, outcome: "success" },
    });
    await until(() => child.prompts.includes("combine the inputs"), "gather prompt");
  }, 10_000);

  test("a child whose parent already finished its own turn still forks from the parent's sandbox", async () => {
    const runId = newRunId();
    const rootBox = container(runId, "root");
    const root = seed({ runId, name: "root", sandbox: rootBox, ended: "success" });
    const child = seed({ runId, name: "child", parentAgentId: root });

    await rehydrate();

    await until(() => getAgentRow(child)?.sandbox_id, "child to fork");
    expect(fakeSdk.calls.reattach).toEqual([rootBox.sandboxId]);
    expect(rootBox.spawns).toHaveLength(1);
  });

  test("a retried child gets the budget it was spawned with, not one level less", async () => {
    const runId = newRunId();
    const rootBox = container(runId, "root");
    // The root may spawn one level deep and one agent. Its child's own budget is therefore 0 and 0.
    const root = seed({ runId, name: "root", sandbox: rootBox, ended: "success", spawnBudget: 1 });
    const child = seed({
      runId,
      name: "child",
      parentAgentId: root,
      spawnBudget: 0,
      maxAgentsBudget: 0,
    });
    emit(runId, root, "agent.state_changed", { from: "running", to: "done" });

    await rehydrate();

    await until(() => getAgentRow(child)?.sandbox_id, "child to fork");
    expect(getAgentRow(child)?.outcome).toBeNull();
    // The fork is made from the parent's remaining budget (1 and 1), as the first spawn made it.
    expect(rootBox.spawns[0]!.opts).toMatchObject({ spawnDepth: 1, maxAgents: 1 });
  });

  test("a root still being provisioned is loaded again and its prompt run", async () => {
    const runId = newRunId();
    const root = seed({ runId, name: "root", prompt: "start" });

    await rehydrate();

    const sandboxId = await until(() => getAgentRow(root)?.sandbox_id, "root to provision");
    expect(fakeSdk.calls.start).toBe(1);
    await until(() => fakeSdk.sandboxes.get(sandboxId)?.prompts.includes("start"), "root prompt");
  });

  test("a child waits for a parent that is only slow to reconnect, and is not marked lost", async () => {
    const runId = newRunId();
    const rootBox = container(runId, "root");
    const root = seed({ runId, name: "root", sandbox: rootBox, state: "running" });
    const child = seed({ runId, name: "child", parentAgentId: root });
    fakeSdk.reattachFails.add(rootBox.sandboxId);
    fakeSdk.resumeUnavailable.add(rootBox.sandboxId);

    await rehydrate();
    await Bun.sleep(300);
    expect(getAgentRow(child)?.state).not.toBe("lost");

    fakeSdk.reattachFails.delete(rootBox.sandboxId);
    fakeSdk.resumeUnavailable.delete(rootBox.sandboxId);
    await until(
      () => getAgentRow(child)?.sandbox_id,
      "child forked once the parent was back",
      8_000,
    );
    expect(getAgentRow(child)?.state).not.toBe("lost");
  }, 12_000);

  test("a child whose parent can't be reconnected is marked lost", async () => {
    const runId = newRunId();
    const rootBox = container(runId, "root");
    const root = seed({ runId, name: "root", sandbox: rootBox, state: "running" });
    const child = seed({ runId, name: "child", parentAgentId: root });
    fakeSdk.reattachFails.add(rootBox.sandboxId);
    fakeSdk.resumeFails.add(rootBox.sandboxId);

    await rehydrate();

    await until(() => getAgentRow(child)?.state === "lost", "child lost");
    const ended = events(runId).find((e) => e.event === "agent.ended" && e.agentId === child);
    expect(ended?.error).toContain("did not come back");
  });

  test("a transient reattach failure is retried, so a pending child isn't wrongly lost", async () => {
    // Live on a VPS (durability-roadmap M0.2, 2026-10-01): a just-checkpointed sandbox was
    // reported Paused by OpenSandbox for about a second, exactly when alineod tried to reattach.
    const runId = newRunId();
    const rootBox = container(runId, "root");
    const root = seed({ runId, name: "root", sandbox: rootBox, ended: "success" });
    const child = seed({ runId, name: "child", parentAgentId: root });
    fakeSdk.reattachFailsOnce.add(rootBox.sandboxId);

    await rehydrate();

    await until(() => getAgentRow(child)?.sandbox_id, "child to fork despite the hiccup");
    expect(fakeSdk.calls.reattach).toEqual([rootBox.sandboxId, rootBox.sandboxId]);
    expect(fakeSdk.calls.resume).toEqual([]); // retry succeeded; never fell back to resume
    expect(getAgentRow(root)?.outcome).toBe("success");
  });
});

describe("a finished agent of a run that closed while its sandbox was unreachable", () => {
  test("is not reconnected into the closed run, and its sandbox is closed at boot", async () => {
    const runId = newRunId();
    const sandbox = container(runId);
    emit(runId, null, "run.started", { runId, closeWhen: "explicit" });
    const id = seed({ runId, sandbox, ended: "success" });
    emit(runId, null, "run.closed", { reason: "explicit" });
    expect(getRun(runId)?.state).toBe("closed");
    const closed: string[] = [];

    await rehydrate({ closeSandboxById: async (sid) => void closed.push(sid) });

    expect(get(id)).toBeUndefined();
    expect(fakeSdk.calls.reattach).toEqual([]);
    expect(closed).toEqual([sandbox.sandboxId]);
    expect(events(runId).some((e) => e.event === "agent.released" && e.agentId === id)).toBe(true);
  });
});

describe("a child whose waitFor inputs were being written when alineod died", () => {
  test("gets them again before its prompt starts", async () => {
    const runId = newRunId();
    const dep = seed({ runId, ended: "success" });
    const sandbox = container(runId);
    const id = seed({
      runId,
      sandbox,
      state: "provisioning",
      waitFor: [dep],
      prompt: "use the inputs",
    });

    await rehydrate();

    await until(() => sandbox.prompts.includes("use the inputs"), "prompt started");
    expect(sandbox.files.get("/inputs.json")).toBeDefined();
    expect(sandbox.files.get(`/inputs/${dep}.txt`)).toBeDefined();
    expect(get(id)).toBe(sandbox as never);
  });
});

describe("a stop that the crash cut short", () => {
  test("ends the agent as aborted and closes its sandbox", async () => {
    const runId = newRunId();
    const sandbox = container(runId);
    const id = seed({ runId, sandbox, state: "running" });
    // `stopAgent` writes the state first. The crash came before `agent.ended`.
    emit(runId, id, "agent.state_changed", {
      from: "running",
      to: "aborted",
      reason: "stop:abort",
    });
    expect(getAgentRow(id)).toMatchObject({ state: "aborted", ended_at: null });
    const closed: string[] = [];

    await rehydrate({ closeSandboxById: async (sid) => void closed.push(sid) });

    expect(getAgentRow(id)).toMatchObject({ outcome: "aborted" });
    expect(getAgentRow(id)?.ended_at).not.toBeNull();
    expect(closed).toEqual([sandbox.sandboxId]);
  });
});

describe("a host-loop agent whose first turn never began", () => {
  test("starts its stored prompt at boot", async () => {
    const runId = newRunId();
    const id = newAgentId();
    const sandbox = container(runId);
    emit(runId, id, "agent.spawned", {
      parentAgentId: null,
      runId,
      specName: "agent",
      specJson: JSON.stringify(spec("agent")),
      depth: 0,
      spawnIndex: 0,
      sandboxId: null,
      spawnBudget: 2,
      maxAgentsBudget: null,
      waitFor: null,
      prompt: "do it",
      loop: "host",
    });
    emit(runId, id, "agent.provisioned", { sandboxId: sandbox.sandboxId });
    expect(getAgentRow(id)?.loop).toBe("host");

    await rehydrate();

    await until(
      () => events(runId).some((e) => e.event === "agent.prompted" && e.agentId === id),
      "prompt started",
    );
  });
});

describe("paused agents", () => {
  /** An agent that was mid-turn and then paused when the previous process died. */
  function seedPaused(runId: string, sandbox: FakeAgent): string {
    sandbox.paused = true;
    sandbox.streaming = true;
    const id = seed({ runId, sandbox, state: "running" });
    emit(runId, id, "agent.state_changed", { from: "running", to: "paused", reason: "operator" });
    return id;
  }

  test("are reconnected without probing their frozen bridge, and stay paused", async () => {
    const runId = newRunId();
    const sandbox = container(runId);
    const id = seedPaused(runId, sandbox);

    await rehydrate();

    expect(get(id)).toBe(sandbox as never);
    expect(fakeSdk.calls.reattachOpts[0]).toMatchObject({ skipReadyCheck: true });
    expect(fakeSdk.calls.resume).toEqual([]);
    expect(getAgentRow(id)?.state).toBe("paused");
    expect(getHandle(id)?.state).toBe("pending");
  });

  test("resuming after the restart catches up the turn that was running", async () => {
    const runId = newRunId();
    const sandbox = container(runId);
    const id = seedPaused(runId, sandbox);
    await rehydrate();

    expect((await call("POST", `/agents/${id}/resume`)).status).toBe(202);
    expect(getAgentRow(id)?.state).toBe("running");
    expect(getHandle(id)?.state).toBe("pending");

    sandbox.lastText = "finished after the restart";
    sandbox.streaming = false;
    await until(() => getHandle(id)?.state === "settled", "catch-up settle");
    expect(getAgentRow(id)).toMatchObject({ state: "done", outcome: "success" });
    expect(fakeSdk.calls.resume).toEqual([]);
  });

  test("resume restarts the bridge if it doesn't answer once the container is running", async () => {
    const runId = newRunId();
    const sandbox = container(runId);
    const id = seedPaused(runId, sandbox);
    sandbox.bridgeDown = true;
    await rehydrate();

    sandbox.lastText = "done";
    sandbox.streaming = false;
    expect((await call("POST", `/agents/${id}/resume`)).status).toBe(202);
    expect(fakeSdk.calls.resume).toEqual([sandbox.sandboxId]);
    await until(() => getHandle(id)?.state === "settled", "catch-up settle");
  });

  test("a paused agent is not lost by one transient failure, and reconnects", async () => {
    const runId = newRunId();
    const sandbox = container(runId);
    const id = seedPaused(runId, sandbox);
    fakeSdk.reattachFailsOnce.add(sandbox.sandboxId);

    await rehydrate();
    expect(getAgentRow(id)?.state).toBe("paused");

    await until(() => get(id) !== undefined, "reconnected", 5_000);
    expect(getAgentRow(id)?.state).toBe("paused");
  }, 10_000);

  test("a paused agent whose sandbox is gone is marked lost", async () => {
    const runId = newRunId();
    const sandbox = container(runId);
    const id = seedPaused(runId, sandbox);
    await sandbox.close();

    await rehydrate();

    expect(getAgentRow(id)).toMatchObject({ state: "lost", outcome: "lost" });
    expect(fakeSdk.calls.resume).toEqual([]);
  });
});

describe("restoreWaves (M4: bounded parallel restore)", () => {
  const row = (id: string, specName: string) =>
    ({ agent_id: id, spec_json: JSON.stringify({ name: specName }) }) as unknown as AgentRow;

  const ids = (waves: AgentRow[][]) => waves.map((w) => w.map((a) => a.agent_id));

  test("a limit of one is a single wave in the given order", () => {
    const agents = [row("a", "x"), row("b", "y"), row("c", "x")];
    expect(ids(restoreWaves(agents, 1))).toEqual([["a", "b", "c"]]);
  });

  test("with more, the first agent of each spec goes first and its siblings after", () => {
    const agents = [row("a", "x"), row("b", "x"), row("c", "y"), row("d", "x"), row("e", "y")];
    expect(ids(restoreWaves(agents, 4))).toEqual([
      ["a", "c"],
      ["b", "d", "e"],
    ]);
  });

  test("agents that all have their own spec need only one wave", () => {
    const agents = [row("a", "x"), row("b", "y"), row("c", "z")];
    expect(ids(restoreWaves(agents, 4))).toEqual([["a", "b", "c"]]);
  });

  test("no agents means no waves", () => {
    expect(restoreWaves([], 4)).toEqual([]);
    expect(restoreWaves([], 1)).toEqual([]);
  });

  test("a spec that does not parse is its own group and does not hold others back", () => {
    const broken = { agent_id: "bad", spec_json: "{not json" } as unknown as AgentRow;
    const agents = [broken, row("a", "x"), row("b", "x")];
    expect(ids(restoreWaves(agents, 4))).toEqual([["bad", "a"], ["b"]]);
  });

  test("every agent appears exactly once", () => {
    const agents = Array.from({ length: 25 }, (_, i) => row(`a${i}`, `s${i % 4}`));
    const flat = restoreWaves(agents, 3).flat();
    expect(flat.map((a) => a.agent_id).sort()).toEqual(agents.map((a) => a.agent_id).sort());
  });
});

describe("a closeWhen: quiescent run that the crash left open", () => {
  /** The ledger a daemon leaves when it dies after the last member ends and before `run.closed`. */
  function crashedBeforeClose(): string {
    const runId = newRunId();
    emit(runId, null, "run.started", { runId, closeWhen: "quiescent" });
    seed({ runId, state: "done", ended: "done" });
    // seed()'s own events closed the run, as the live listener does. The crash is the missing row.
    db.run("DELETE FROM ledger WHERE run_id = ? AND event = 'run.closed'", [runId]);
    return runId;
  }

  test("rehydrate closes it when every member already ended", async () => {
    const runId = crashedBeforeClose();
    fakeSdk.reset();
    await rehydrate();
    await until(() => getRun(runId)?.state === "closed", "the run to close");
  });

  test("rehydrate leaves an explicit run open", async () => {
    const runId = newRunId();
    emit(runId, null, "run.started", { runId, closeWhen: "explicit" });
    seed({ runId, state: "done", ended: "done" });
    await rehydrate();
    expect(getRun(runId)?.state).toBe("open");
  });
});
