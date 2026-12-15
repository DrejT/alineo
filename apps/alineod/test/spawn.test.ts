/** POST /runs/:runId/agents — forking, budgets, waitFor, and idempotency. */
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { getAgentRow } from "../src/state/projection";
import { call, deferred, events, spawnChild, spec, startRun, until } from "./helpers";
import { fakeSdk } from "./fakes";

afterEach(() => fakeSdk.reset());

const root = { spec: spec("root", { spawnDepth: 2 }) };

async function endedView(agentId: string) {
  return until(async () => {
    const r = await call("GET", `/agents/${agentId}`);
    return r.body.outcome ? r.body : null;
  }, `${agentId} to end`);
}

describe("spawning a child", () => {
  test("accepts immediately, then forks the parent's sandbox and runs the child's prompt", async () => {
    const run = await startRun(root);

    const res = await call("POST", `/runs/${run.runId}/agents`, {
      parentAgentId: run.rootAgentId,
      spec: spec("worker"),
      prompt: "handle auth",
    });
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ agentId: expect.stringMatching(/^a_/), state: "provisioning" });

    const childId = res.body.agentId;
    const sandboxId = await until(
      async () => (await call("GET", `/agents/${childId}`)).body.sandboxId,
    );
    const fork = run.root.spawns[0]!;
    expect(fork.child.sandboxId).toBe(sandboxId);
    expect(JSON.parse(readFileSync(fork.specPath, "utf8"))).toEqual({
      ...spec("worker"),
      env: { ALINEO_AGENT_TOKEN: expect.any(String), ALINEOD_AGENT_URL: "http://agents.test:4601" },
    });
    await until(() => fork.child.prompts.includes("handle auth"));

    expect((await call("GET", `/agents/${childId}`)).body).toMatchObject({
      runId: run.runId,
      parentAgentId: run.rootAgentId,
      depth: 1,
      spawnIndex: 0,
      specName: "worker",
    });
  });

  test("concurrent spawns under one parent get distinct spawnIndex values", async () => {
    const run = await startRun(root);
    const results = await Promise.all(
      [0, 1, 2].map(() =>
        call("POST", `/runs/${run.runId}/agents`, {
          parentAgentId: run.rootAgentId,
          spec: spec("w"),
        }),
      ),
    );
    const indexes = results.map((r) => getAgentRow(r.body.agentId)!.spawn_index).sort();
    expect(indexes).toEqual([0, 1, 2]);
  });

  test("forks of the same parent are serialized, never overlapping against its sandbox (OpenSandbox#1831)", async () => {
    const run = await startRun(root);
    const gate = deferred();
    run.root.forkGate = gate.promise; // stretch the in-flight window so any overlap gets caught

    const [a, b] = await Promise.all([
      call("POST", `/runs/${run.runId}/agents`, {
        parentAgentId: run.rootAgentId,
        spec: spec("w1"),
      }),
      call("POST", `/runs/${run.runId}/agents`, {
        parentAgentId: run.rootAgentId,
        spec: spec("w2"),
      }),
    ]);
    await Bun.sleep(20); // let both requests' background provisionChild() reach the fork
    gate.resolve();

    const [aView, bView] = await Promise.all(
      [a.body.agentId, b.body.agentId].map((id) =>
        until(async () => {
          const r = await call("GET", `/agents/${id}`);
          return r.body.sandboxId || r.body.outcome ? r.body : null;
        }),
      ),
    );

    expect(aView).toMatchObject({ sandboxId: expect.stringMatching(/^sb-/), outcome: null });
    expect(bView).toMatchObject({ sandboxId: expect.stringMatching(/^sb-/), outcome: null });
    expect(run.root.spawns).toHaveLength(2);
  });

  // The specs here have to be VALID, or every case 400s on body validation before the thing
  // it is actually testing is reached — alineod validates the AgentSpec at the boundary now,
  // rather than passing it through opaquely for the SDK to reject later.
  test.each([
    ["no parentAgentId", { spec: spec("w") }, 400],
    ["no spec", { parentAgentId: "PARENT" }, 400],
    ["a parent from another run", { parentAgentId: "OTHER", spec: spec("w") }, 404],
    ["an unknown parent", { parentAgentId: "a_missing", spec: spec("w") }, 404],
    [
      "waitFor on an unknown agent",
      { parentAgentId: "PARENT", spec: spec("w"), waitFor: ["a_missing"] },
      400,
    ],
  ])("rejects %s", async (_label, body, status) => {
    const run = await startRun(root);
    const other = await startRun(root);
    const resolved = JSON.parse(
      JSON.stringify(body).replace("PARENT", run.rootAgentId).replace("OTHER", other.rootAgentId),
    );
    expect((await call("POST", `/runs/${run.runId}/agents`, resolved)).status).toBe(status);
  });

  test("409 when the parent isn't live", async () => {
    const run = await startRun(root);
    await call("POST", `/agents/${run.rootAgentId}/stop`);
    const res = await call("POST", `/runs/${run.runId}/agents`, {
      parentAgentId: run.rootAgentId,
      spec: spec("w"),
    });
    expect(res.status).toBe(409);
  });
});

test("a forked child's turn events are filed under alineod's run, not the SDK's own run id", async () => {
  const run = await startRun(root);
  const child = await spawnChild(run.runId, run.rootAgentId, { prompt: "hello" });
  expect(child.agent.runId).not.toBe(run.runId); // the SDK's correlation id differs
  await until(
    () => events(run.runId).some((e) => e.event === "agent.ended" && e.agentId === child.agentId),
    "the child's agent_ended in its run",
  );
  expect(
    events(run.runId).some((e) => e.event === "handle.settled" && e.agentId === child.agentId),
  ).toBe(true);
});

describe("budgets", () => {
  test("hands the parent's remaining budget to spawn() and records one less on the child", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 2, maxAgents: 5 }) });
    const child = await spawnChild(run.runId, run.rootAgentId);

    expect(run.root.spawns[0]!.opts).toEqual({ spawnDepth: 2, maxAgents: 5 });
    expect(getAgentRow(child.agentId)).toMatchObject({ spawn_budget: 1, max_agents_budget: 4 });
  });

  test("a request budget can lower the parent's", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 3, maxAgents: 5 }) });
    const child = await spawnChild(run.runId, run.rootAgentId, {
      budget: { spawnDepth: 2, maxAgents: 2 },
    });
    expect(run.root.spawns[0]!.opts).toEqual({ spawnDepth: 2, maxAgents: 2 });
    expect(getAgentRow(child.agentId)).toMatchObject({ spawn_budget: 1, max_agents_budget: 1 });
  });

  test("a request budget cannot raise the parent's", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 2, maxAgents: 3 }) });
    const child = await spawnChild(run.runId, run.rootAgentId, {
      budget: { spawnDepth: 50, maxAgents: 50 },
    });
    expect(run.root.spawns[0]!.opts).toEqual({ spawnDepth: 2, maxAgents: 3 });
    expect(getAgentRow(child.agentId)).toMatchObject({ spawn_budget: 1, max_agents_budget: 2 });
  });

  test("a request budget applies as is when the parent has none", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 2 }) });
    const child = await spawnChild(run.runId, run.rootAgentId, { budget: { maxAgents: 4 } });
    expect(getAgentRow(child.agentId)?.max_agents_budget).toBe(3);
  });

  test("an exhausted spawn depth ends the child as budget-exceeded and emits budget_denied", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 1 }) });
    const child = await spawnChild(run.runId, run.rootAgentId);

    const res = await call("POST", `/runs/${run.runId}/agents`, {
      parentAgentId: child.agentId,
      spec: spec("grandchild"),
    });
    expect(res.status).toBe(202);

    expect(await endedView(res.body.agentId)).toMatchObject({
      state: "failed",
      outcome: "budget-exceeded",
      depth: 2,
    });
    expect(events(run.runId).filter((e) => e.event === "budget.denied")).toEqual([
      expect.objectContaining({ agentId: child.agentId, dimension: "spawnDepth", remaining: 0 }),
    ]);
    expect(child.agent.spawns).toHaveLength(0);
  });

  test("a root with no spawnDepth can't spawn at all", async () => {
    const run = await startRun({ spec: spec("root") });
    const res = await call("POST", `/runs/${run.runId}/agents`, {
      parentAgentId: run.rootAgentId,
      spec: spec("w"),
    });
    expect(await endedView(res.body.agentId)).toMatchObject({ outcome: "budget-exceeded" });
  });

  test("an exhausted maxAgents refuses the spawn before any child is recorded", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 3, maxAgents: 1 }) });
    const child = await spawnChild(run.runId, run.rootAgentId);

    const res = await call("POST", `/runs/${run.runId}/agents`, {
      parentAgentId: child.agentId,
      spec: spec("grandchild"),
    });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("LIMIT_EXCEEDED");
    expect(events(run.runId).filter((e) => e.event === "agent.spawned")).toHaveLength(2);
  });

  test("siblings share their parent's maxAgents count", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 3, maxAgents: 2 }) });
    await spawnChild(run.runId, run.rootAgentId);
    await spawnChild(run.runId, run.rootAgentId);

    const third = await call("POST", `/runs/${run.runId}/agents`, {
      parentAgentId: run.rootAgentId,
      spec: spec("child"),
    });
    expect(third.status).toBe(409);
    expect(third.body.code).toBe("LIMIT_EXCEEDED");
  });

  test("a grandchild counts against every ancestor's cap", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 3, maxAgents: 2 }) });
    const a = await spawnChild(run.runId, run.rootAgentId, { budget: { maxAgents: 2 } });
    const b = await spawnChild(run.runId, run.rootAgentId);
    // a's own cap (1) would allow one grandchild, but the root's cap of 2 is already used by a and b.
    const res = await call("POST", `/runs/${run.runId}/agents`, {
      parentAgentId: a.agentId,
      spec: spec("grandchild"),
    });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("LIMIT_EXCEEDED");
    expect(getAgentRow(b.agentId)).not.toBeNull();
  });

  test("parallel spawns under one parent cannot pass the cap together", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 3, maxAgents: 2 }) });
    const results = await Promise.all(
      [1, 2, 3, 4].map(() =>
        call("POST", `/runs/${run.runId}/agents`, {
          parentAgentId: run.rootAgentId,
          spec: spec("child"),
        }),
      ),
    );
    expect(results.filter((r) => r.status === 202)).toHaveLength(2);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
  });
});

describe("waitFor", () => {
  test("holds the child until every dependency settles, then injects their results", async () => {
    const run = await startRun(root);
    const gateA = deferred();
    fakeSdk.nextTurn = { gate: gateA.promise, text: "haiku about the ocean" };
    const a = await spawnChild(run.runId, run.rootAgentId, {
      spec: spec("worker-a"),
      prompt: "ocean",
    });
    fakeSdk.nextTurn = { text: null, error: "provider 500" };
    const b = await spawnChild(run.runId, run.rootAgentId, {
      spec: spec("worker-b"),
      prompt: "desert",
    });
    await until(async () => (await call("GET", `/agents/${b.agentId}/result`)).status === 200);

    const res = await call("POST", `/runs/${run.runId}/agents`, {
      parentAgentId: run.rootAgentId,
      spec: spec("gather"),
      waitFor: [a.agentId, b.agentId],
      prompt: "combine",
    });
    expect(res.body.state).toBe("spawning");
    const gatherId = res.body.agentId;

    await Bun.sleep(100);
    expect((await call("GET", `/agents/${gatherId}`)).body).toMatchObject({
      state: "spawning",
      sandboxId: null,
    });
    expect(run.root.spawns).toHaveLength(2);

    gateA.resolve();
    await until(
      async () => (await call("GET", `/agents/${gatherId}`)).body.sandboxId,
      "gather to fork",
    );
    const gather = run.root.spawns[2]!.child;

    expect(gather.files.get(`/inputs/${a.agentId}.txt`)).toBe("haiku about the ocean");
    expect(gather.files.get(`/inputs/${b.agentId}.txt`)).toBe("");
    expect(JSON.parse(gather.files.get("/inputs.json")!)).toEqual({
      [a.agentId]: { path: `/inputs/${a.agentId}.txt`, outcome: "success" },
      [b.agentId]: { path: `/inputs/${b.agentId}.txt`, outcome: "failed" },
    });
    await until(() => gather.prompts.includes("combine"));

    const transitions = events(run.runId).filter(
      (e) => e.event === "agent.state_changed" && e.agentId === gatherId,
    );
    expect(transitions.map((e) => e.reason)).toEqual(["waitFor", "deps-settled", "prompt"]);
  });

  test("fails the held child if its parent is gone by the time the dependencies settle", async () => {
    const run = await startRun(root);
    const gate = deferred();
    fakeSdk.nextTurn = { gate: gate.promise };
    const dep = await spawnChild(run.runId, run.rootAgentId, { prompt: "slow" });

    const res = await call("POST", `/runs/${run.runId}/agents`, {
      parentAgentId: run.rootAgentId,
      spec: spec("gather"),
      waitFor: [dep.agentId],
    });
    await call("POST", `/agents/${run.rootAgentId}/stop`);
    gate.resolve();

    expect(await endedView(res.body.agentId)).toMatchObject({ outcome: "failed" });
    expect(
      events(run.runId).find((e) => e.event === "agent.ended" && e.agentId === res.body.agentId)
        ?.error,
    ).toContain("no longer live");
  });
});

describe("idempotencyKey", () => {
  test("a retried request returns the original child and forks only once", async () => {
    const run = await startRun(root);
    const body = {
      parentAgentId: run.rootAgentId,
      spec: spec("w"),
      idempotencyKey: "review-auth-1",
    };

    const first = await call("POST", `/runs/${run.runId}/agents`, body);
    const retry = await call("POST", `/runs/${run.runId}/agents`, body);
    expect(retry.status).toBe(202);
    expect(retry.body.agentId).toBe(first.body.agentId);

    await until(async () => (await call("GET", `/agents/${first.body.agentId}`)).body.sandboxId);
    expect(run.root.spawns).toHaveLength(1);
    expect((await call("GET", `/runs/${run.runId}`)).body.agents).toHaveLength(2);
  });

  test("keys are scoped to their run", async () => {
    const one = await startRun(root);
    const two = await startRun(root);
    const a = await call("POST", `/runs/${one.runId}/agents`, {
      parentAgentId: one.rootAgentId,
      spec: spec("w"),
      idempotencyKey: "k",
    });
    const b = await call("POST", `/runs/${two.runId}/agents`, {
      parentAgentId: two.rootAgentId,
      spec: spec("w"),
      idempotencyKey: "k",
    });
    expect(a.body.agentId).not.toBe(b.body.agentId);
  });
});

describe("a child's permissions are narrowed by its parent's", () => {
  const recorded = (agentId: string) =>
    JSON.parse(getAgentRow(agentId)!.spec_json) as { permissions?: unknown };

  test("the recorded spec and the spec the fork reads both carry the parent's layers", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 3, permissions: "readonly" }) });
    const res = await call("POST", `/runs/${run.runId}/agents`, {
      parentAgentId: run.rootAgentId,
      // A child that asks for everything, and brings an empty chain to drop its parent's.
      spec: spec("w", { permissions: { default: "allow", inherited: [] } }),
    });
    expect(res.status).toBe(202);
    const perms = recorded(res.body.agentId).permissions as Record<string, unknown>;
    expect(perms.default).toBe("allow");
    expect(perms.inherited).toEqual([
      expect.objectContaining({
        default: "ask",
        restrictToTools: expect.arrayContaining(["read"]),
      }),
    ]);

    await until(() => run.root.spawns.length === 1);
    const forked = JSON.parse(readFileSync(run.root.spawns[0]!.specPath, "utf8"));
    expect(forked.permissions).toEqual(perms);
  });

  test("a grandchild inherits both ancestors, nearest first", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 3, permissions: "ask" }) });
    const child = await spawnChild(run.runId, run.rootAgentId, {
      spec: spec("c", { permissions: { default: "allow", disabledTools: ["write"] } }),
    });
    const res = await call("POST", `/runs/${run.runId}/agents`, {
      parentAgentId: child.agentId,
      spec: spec("g"),
    });
    const { inherited: chain } = recorded(res.body.agentId).permissions as {
      inherited: Array<Record<string, unknown>>;
    };
    expect(chain.map((l) => [l.default, l.disabledTools])).toEqual([
      ["allow", ["write"]],
      ["ask", []],
    ]);
  });

  test("a parent with no policy leaves the child's spec as it was, and records no narrowing", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 2 }) });
    const res = await call("POST", `/runs/${run.runId}/agents`, {
      parentAgentId: run.rootAgentId,
      spec: spec("w", { permissions: "ask" }),
    });
    expect(recorded(res.body.agentId).permissions).toBe("ask");
    expect(events(run.runId).some((e) => e.event === "agent.policy_narrowed")).toBe(false);
  });

  test("a narrowed spawn records what the child asked for and what it got, after agent.spawned", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 2, permissions: "ask" }) });
    const res = await call("POST", `/runs/${run.runId}/agents`, {
      parentAgentId: run.rootAgentId,
      spec: spec("w", { permissions: { default: "allow", inherited: [] } }),
    });
    const childId = res.body.agentId as string;
    const evs = events(run.runId).filter((e) => e.agentId === childId);
    const at = (name: string) => evs.findIndex((e) => e.event === name);
    expect(at("agent.policy_narrowed")).toBe(at("agent.spawned") + 1);
    const narrowed = evs[at("agent.policy_narrowed")] as unknown as {
      parentAgentId: string;
      requested: unknown;
      effective: { default: string; inherited: Array<{ default: string }> };
    };
    expect(narrowed.parentAgentId).toBe(run.rootAgentId);
    expect(narrowed.requested).toEqual({ default: "allow", inherited: [] });
    expect(narrowed.effective as unknown).toEqual(recorded(childId).permissions);
    expect(narrowed.effective.inherited.map((l) => l.default)).toEqual(["ask"]);
  });
});

describe("GET /agents/:id shows what governs an agent", () => {
  test("its remaining budgets and its permissions with their inherited layers", async () => {
    const run = await startRun({
      spec: spec("root", { spawnDepth: 2, maxAgents: 3, permissions: "ask" }),
    });
    const res = await call("POST", `/runs/${run.runId}/agents`, {
      parentAgentId: run.rootAgentId,
      spec: spec("w", { permissions: { default: "allow" } }),
      budget: { spawnDepth: 50, maxAgents: 50 },
    });
    const view = (await call("GET", `/agents/${res.body.agentId}`)).body;
    expect(view).toMatchObject({ spawnBudget: 1, maxAgentsBudget: 2 });
    expect(view.permissions).toMatchObject({
      default: "allow",
      inherited: [{ default: "ask" }],
    });
    expect((await call("GET", `/agents/${run.rootAgentId}`)).body).toMatchObject({
      spawnBudget: 2,
      maxAgentsBudget: 3,
      permissions: "ask",
    });
  });
});
