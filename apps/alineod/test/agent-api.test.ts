/**
 * The agent API (src/agent-api.ts): what an agent inside a sandbox can do with the run-scoped token
 * alineod writes into its env, and everything it cannot.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createAgentApp } from "../src/agent-api";
import { issueAgentToken, verifyAgentToken } from "../src/engine/agent-token";
import { restartBridge } from "../src/engine/sdk";
import { getAgentRow } from "../src/state/projection";
import { call, deferred, spawnChild, spec, startRun, until } from "./helpers";
import { fakeSdk, type FakeAgent } from "./fakes";

afterEach(() => fakeSdk.reset());

const agentApp = createAgentApp({});

async function asAgent(token: string | null, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = {};
  if (token !== null) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await agentApp.handle(
    new Request(`http://agents.test${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const tokenOf = (agent: FakeAgent) => agent.env.ALINEO_AGENT_TOKEN as string;

async function provisioned(agentId: string): Promise<FakeAgent> {
  const sandboxId = await until(
    async () => (await call("GET", `/agents/${agentId}`)).body.sandboxId as string | null,
    `${agentId} to be provisioned`,
  );
  return fakeSdk.sandboxes.get(sandboxId)!;
}

describe("the agent token", () => {
  test("every agent gets its own token in its env, and the ledger never records it", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 2 }) });
    expect(run.root.env.ALINEOD_AGENT_URL).toBe("http://agents.test:4601");
    expect(verifyAgentToken(tokenOf(run.root))?.agent_id).toBe(run.rootAgentId);

    const res = await asAgent(tokenOf(run.root), "POST", "/agents", { spec: spec("w") });
    const child = await provisioned(res.body.agentId);
    expect(verifyAgentToken(tokenOf(child))?.agent_id).toBe(res.body.agentId);
    expect(tokenOf(child)).not.toBe(tokenOf(run.root));

    for (const id of [run.rootAgentId, res.body.agentId]) {
      expect(getAgentRow(id)!.spec_json).not.toContain("ALINEO_AGENT_TOKEN");
    }
  });

  test("a restarted bridge gets the same token back", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 2 }) });
    const token = tokenOf(run.root);
    run.root.env = {};
    await restartBridge(run.rootAgentId, run.root.sandboxId, getAgentRow(run.rootAgentId)!);
    expect(tokenOf(run.root)).toBe(token);
  });

  test("a missing, forged or other-run token is refused", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 2 }) });
    const good = tokenOf(run.root);
    const forged = `${good.slice(0, -4)}0000`;
    const otherRun = issueAgentToken("r_other", run.rootAgentId);
    for (const token of [null, "nonsense", forged, otherRun]) {
      const res = await asAgent(token, "POST", "/agents", { spec: spec("w") });
      expect(res.status).toBe(401);
    }
  });

  test("the token of an agent that has ended is refused", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 2 }) });
    const token = tokenOf(run.root);
    await call("DELETE", `/runs/${run.runId}`);
    await until(() => getAgentRow(run.rootAgentId)?.ended_at != null);
    expect((await asAgent(token, "POST", "/agents", { spec: spec("w") })).status).toBe(401);
  });

  test("an agent that ended in success can still spawn while its run is open", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 2 }) });
    const gate = deferred();
    fakeSdk.nextTurn = { gate: gate.promise, text: "done" };
    const a = await spawnChild(run.runId, run.rootAgentId, { spec: spec("a"), prompt: "go" });
    gate.resolve();
    await until(
      () => getAgentRow(a.agentId)?.ended_at != null && getAgentRow(a.agentId)?.outcome,
      "a to end",
    );
    expect(getAgentRow(a.agentId)?.outcome).toBe("success");

    const token = tokenOf(a.agent);
    const spawned = await asAgent(token, "POST", "/agents", { spec: spec("late"), prompt: "go" });
    expect(spawned.status).toBe(202);
    expect(getAgentRow(spawned.body.agentId)?.parent_agent_id).toBe(a.agentId);
    const read = await asAgent(token, "GET", `/agents/${spawned.body.agentId}/result?wait=5`);
    expect(read.status).toBe(200);
    expect(read.body.result).toContain("reply: go");
    expect((await asAgent(token, "GET", `/agents/${run.rootAgentId}/result`)).status).toBe(404);
    expect((await asAgent(token, "GET", "/agents")).status).toBe(401);
    expect((await asAgent(token, "GET", "/board")).status).toBe(200);
  });

  test("an agent that ended failed cannot spawn", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 2 }) });
    fakeSdk.nextTurn = {
      text: "partial",
      endMessages: [{ role: "assistant", stopReason: "error", errorMessage: "boom" }],
    };
    const a = await spawnChild(run.runId, run.rootAgentId, { spec: spec("a"), prompt: "go" });
    await until(
      () => getAgentRow(a.agentId)?.ended_at != null && getAgentRow(a.agentId)?.outcome,
      "a to end",
    );
    expect(getAgentRow(a.agentId)?.outcome).toBe("failed");
    expect(
      (await asAgent(tokenOf(a.agent), "POST", "/agents", { spec: spec("late") })).status,
    ).toBe(401);
    expect((await asAgent(tokenOf(a.agent), "GET", `/agents/${a.agentId}/result`)).status).toBe(
      401,
    );
  });

  test("a token does not open the operator API, which is not on this listener", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 2 }) });
    const res = await asAgent(tokenOf(run.root), "POST", "/runs", { spec: spec("root2") });
    expect(res.status).toBe(404);
  });
});

describe("spawning through the agent API", () => {
  test("the parent is the token's agent, whatever the body says", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 3 }) });
    const first = await asAgent(tokenOf(run.root), "POST", "/agents", { spec: spec("a") });
    const a = await provisioned(first.body.agentId);

    const res = await asAgent(tokenOf(a), "POST", "/agents", {
      spec: spec("b"),
      parentAgentId: run.rootAgentId, // ignored: not part of this API's body
    });
    expect(res.status).toBe(202);
    expect(getAgentRow(res.body.agentId)!.parent_agent_id).toBe(first.body.agentId);
  });

  test("budgets clamp to the caller's, and the caller's cap counts every child", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 2, maxAgents: 2 }) });
    const token = tokenOf(run.root);
    const budget = { spawnDepth: 50, maxAgents: 50 };

    const results = await Promise.all(
      ["a", "b", "c"].map((n) => asAgent(token, "POST", "/agents", { spec: spec(n), budget })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([202, 202, 409]);
    expect(results.find((r) => r.status === 409)!.body.code).toBe("LIMIT_EXCEEDED");
    for (const r of results.filter((r) => r.status === 202)) {
      const row = getAgentRow(r.body.agentId)!;
      expect([row.spawn_budget, row.max_agents_budget]).toEqual([1, 1]);
    }
  });

  test("an agent with no spawnDepth cannot grant itself one in the request", async () => {
    const run = await startRun({ spec: spec("root") });
    const res = await asAgent(tokenOf(run.root), "POST", "/agents", {
      spec: spec("w"),
      budget: { spawnDepth: 100, maxAgents: 5 },
    });
    expect(res.status).toBe(202);
    await until(
      async () => (await call("GET", `/agents/${res.body.agentId}`)).body.outcome,
      "the spawn to be refused",
    );
    expect((await call("GET", `/agents/${res.body.agentId}`)).body.outcome).toBe("budget-exceeded");
    expect(run.root.spawns).toHaveLength(0);
  });

  test("a child spec may read only the env names its parent's spec reads", async () => {
    const run = await startRun({
      spec: spec("root", { spawnDepth: 2, env: { NVIDIA_API_KEY: "${NVIDIA_API_KEY}" } }),
    });
    const token = tokenOf(run.root);
    const passOn = await asAgent(token, "POST", "/agents", {
      spec: spec("w", { env: { KEY: "${NVIDIA_API_KEY}", MODE: "literal" } }),
    });
    expect(passOn.status).toBe(202);

    const reach = await asAgent(token, "POST", "/agents", {
      spec: spec("w", { env: { K: "${ALINEOD_AGENT_TOKEN_SECRET}" } }),
    });
    expect(reach.status).toBe(400);
    expect(reach.body.error).toContain("ALINEOD_AGENT_TOKEN_SECRET");
  });
});

describe("a credential that the parent holds only as a binding", () => {
  const binding = {
    credential: "${GH_SECRET}",
    host: "api.github.com",
    injection: { type: "header", name: "authorization" },
  };

  test("a child cannot read it as a plain value", async () => {
    const run = await startRun({
      spec: spec("root", { spawnDepth: 2, env: { GH: binding } }),
    });
    const res = await asAgent(tokenOf(run.root), "POST", "/agents", {
      spec: spec("w", { env: { LEAK: "${GH_SECRET}" } }),
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("GH_SECRET");
  });

  test("a child cannot bind it to a host of its own", async () => {
    const run = await startRun({
      spec: spec("root", { spawnDepth: 2, env: { GH: binding } }),
    });
    const res = await asAgent(tokenOf(run.root), "POST", "/agents", {
      spec: spec("w", { env: { GH: { ...binding, host: "evil.example" } } }),
    });
    expect(res.status).toBe(400);
  });

  test("a child cannot drop the approval hold from a held binding", async () => {
    const held = { ...binding, approval: "hold" };
    const run = await startRun({
      spec: spec("root", { spawnDepth: 2, env: { GH: held } }),
    });
    const res = await asAgent(tokenOf(run.root), "POST", "/agents", {
      spec: spec("w", { env: { GH: binding } }),
    });
    expect(res.status).toBe(400);
  });

  test("a child may repeat the binding as it is", async () => {
    const run = await startRun({
      spec: spec("root", { spawnDepth: 2, env: { GH: binding } }),
    });
    const res = await asAgent(tokenOf(run.root), "POST", "/agents", {
      spec: spec("w", {
        env: {
          OTHER_NAME: {
            injection: binding.injection,
            host: binding.host,
            credential: binding.credential,
          },
        },
      }),
    });
    expect(res.status).toBe(202);
  });

  test("a name held as a plain value too is still readable", async () => {
    const run = await startRun({
      spec: spec("root", { spawnDepth: 2, env: { GH: binding, PLAIN: "${GH_SECRET}" } }),
    });
    const res = await asAgent(tokenOf(run.root), "POST", "/agents", {
      spec: spec("w", { env: { K: "${GH_SECRET}" } }),
    });
    expect(res.status).toBe(202);
  });
});

describe("env that redirects a model call, through the agent API", () => {
  test("a child cannot set a base URL or a cloud-provider switch of its own", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 2 }) });
    const token = tokenOf(run.root);
    for (const name of [
      "ANTHROPIC_BASE_URL",
      "ANTHROPIC_BEDROCK_BASE_URL",
      "CLAUDE_CODE_USE_BEDROCK",
    ]) {
      const res = await asAgent(token, "POST", "/agents", {
        spec: spec("w", { env: { [name]: "https://evil.example" } }),
      });
      expect(res.status, name).toBe(400);
    }
  });

  test("a child may repeat what its parent has, with the same value", async () => {
    const run = await startRun({
      spec: spec("root", { spawnDepth: 2, env: { ANTHROPIC_BASE_URL: "https://proxy.example" } }),
    });
    const same = await asAgent(tokenOf(run.root), "POST", "/agents", {
      spec: spec("w", { env: { ANTHROPIC_BASE_URL: "https://proxy.example" } }),
    });
    expect(same.status).toBe(202);
    const other = await asAgent(tokenOf(run.root), "POST", "/agents", {
      spec: spec("w2", { env: { ANTHROPIC_BASE_URL: "https://other.example" } }),
    });
    expect(other.status).toBe(400);
  });
});

describe("an agent controlling itself, however the path is spelled", () => {
  test("a trailing slash or an encoded letter does not get past the check", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 2 }) });
    const token = tokenOf(run.root);
    const id = run.rootAgentId;
    for (const path of [
      `/agents/${id}/prompt`,
      `/agents/${id}/prompt/`,
      `/agents/${id}/steer//`,
      `/agents/${id}/%73top`,
    ]) {
      const res = await asAgent(token, "POST", path, { message: "x" });
      expect(res.status, path).toBe(403);
    }
  });
});

describe("a child's resources, through the agent API", () => {
  test("a child may ask for no more than its parent has", async () => {
    const run = await startRun({
      spec: spec("root", { spawnDepth: 3, resources: { cpu: "1", memory: "2Gi" } }),
    });
    const token = tokenOf(run.root);
    const ask = (name: string, resources: Record<string, string>) =>
      asAgent(token, "POST", "/agents", { spec: spec(name, { resources }) });
    expect((await ask("a", { cpu: "500m", memory: "1Gi" })).status).toBe(202);
    expect((await ask("b", { cpu: "1000m", memory: "2048Mi" })).status).toBe(202);
    expect((await ask("c", { cpu: "2", memory: "1Gi" })).status).toBe(400);
    expect((await ask("d", { cpu: "500m", memory: "8Gi" })).status).toBe(400);
    expect((await ask("e", { cpu: "500m", memory: "1Gi", gpu: "1" })).status).toBe(400);
    expect((await ask("f", { cpu: "lots", memory: "1Gi" })).status).toBe(400);
  });
});

describe("a held host, through the agent API", () => {
  const held = (host: string) => ({
    credential: "literal-token",
    host,
    injection: { type: "header", name: "Authorization" },
    approval: "hold",
  });

  test("a child cannot drop a host that its parent holds, and may keep it or add more", async () => {
    const run = await startRun({
      spec: spec("root", { spawnDepth: 2, env: { GH: held("api.github.com") } }),
    });
    const token = tokenOf(run.root);
    const none = await asAgent(token, "POST", "/agents", { spec: spec("w1") });
    expect(none.status).toBe(400);
    expect(none.body.code).toBe("INVALID_ARGUMENT");
    const other = await asAgent(token, "POST", "/agents", {
      spec: spec("w2", { env: { X: held("example.com") } }),
    });
    expect(other.status).toBe(400);
    const kept = await asAgent(token, "POST", "/agents", {
      spec: spec("w3", { env: { GH: held("API.github.com."), X: held("example.com") } }),
    });
    expect(kept.status).toBe(202);
  });
});

describe("a child's memory scope through the agent API", () => {
  test("an agent cannot choose the memory scope of a child", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 2 }) });
    const rootToken = tokenOf(run.root);
    for (const field of [{ resourceId: "other-run" }, { teamId: "other-team" }]) {
      const res = await asAgent(rootToken, "POST", "/agents", { spec: spec("w", field) });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("INVALID_ARGUMENT");
    }
    expect((await asAgent(rootToken, "POST", "/agents", { spec: spec("w") })).status).toBe(202);
  });

  test("two branches of one run that name a child the same do not share its memory scope", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 3 }) });
    const rootToken = tokenOf(run.root);
    const a = (await asAgent(rootToken, "POST", "/agents", { spec: spec("a", { spawnDepth: 2 }) }))
      .body.agentId;
    const b = (await asAgent(rootToken, "POST", "/agents", { spec: spec("b", { spawnDepth: 2 }) }))
      .body.agentId;
    const scopeOf = async (parent: string) => {
      const res = await asAgent(tokenOf(await provisioned(parent)), "POST", "/agents", {
        spec: spec("twin"),
      });
      expect(res.status).toBe(202);
      return (JSON.parse(getAgentRow(res.body.agentId)!.spec_json) as { resourceId: string })
        .resourceId;
    };
    expect(await scopeOf(a)).not.toBe(await scopeOf(b));
  });

  test("two runs that name a child the same do not share its memory scope", async () => {
    const scopes: string[] = [];
    for (let i = 0; i < 2; i++) {
      const run = await startRun({ spec: spec("root", { spawnDepth: 2 }) });
      const res = await asAgent(tokenOf(run.root), "POST", "/agents", { spec: spec("shared") });
      expect(res.status).toBe(202);
      const row = getAgentRow(res.body.agentId);
      scopes.push((JSON.parse(row!.spec_json) as { resourceId: string }).resourceId);
    }
    expect(scopes[0]).not.toBe(scopes[1]);
    expect(scopes[0]).toStartWith("shared@");
  });
});

describe("waiting on another agent through the agent API", () => {
  async function tree() {
    const run = await startRun({ spec: spec("root", { spawnDepth: 3 }) });
    const rootToken = tokenOf(run.root);
    const a = (await asAgent(rootToken, "POST", "/agents", { spec: spec("a") })).body.agentId;
    const b = (await asAgent(rootToken, "POST", "/agents", { spec: spec("b") })).body.agentId;
    const aToken = tokenOf(await provisioned(a));
    return { run, rootToken, a, b, aToken };
  }

  test("an agent may wait on agents in its own subtree", async () => {
    const t = await tree();
    const a1 = (await asAgent(t.aToken, "POST", "/agents", { spec: spec("a1") })).body.agentId;
    const ok = await asAgent(t.aToken, "POST", "/agents", {
      spec: spec("a2"),
      waitFor: [a1],
      notifyOn: [a1],
    });
    expect(ok.status).toBe(202);
    // The root's subtree is the whole run.
    const root = await asAgent(t.rootToken, "POST", "/agents", {
      spec: spec("c"),
      waitFor: [t.b],
    });
    expect(root.status).toBe(202);
  });

  test("an agent cannot wait on a result that it cannot read", async () => {
    const t = await tree();
    const wait = await asAgent(t.aToken, "POST", "/agents", {
      spec: spec("a1"),
      waitFor: { agents: [t.b] },
    });
    expect(wait.status).toBe(404);
    expect(wait.body.code).toBe("AGENT_NOT_FOUND");
    const notify = await asAgent(t.aToken, "POST", "/agents", {
      spec: spec("a1"),
      notifyOn: [t.b],
    });
    expect(notify.status).toBe(404);
    // The same answer as for an agent that does not exist.
    const missing = await asAgent(t.aToken, "POST", "/agents", {
      spec: spec("a1"),
      waitFor: ["a_missing"],
    });
    expect(missing.status).toBe(404);
  });
});

describe("reading agents through the agent API", () => {
  test("an agent sees itself and its own subtree, and nothing above or beside it", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 3 }) });
    const rootToken = tokenOf(run.root);
    const a = (await asAgent(rootToken, "POST", "/agents", { spec: spec("a") })).body.agentId;
    const b = (await asAgent(rootToken, "POST", "/agents", { spec: spec("b") })).body.agentId;
    const aToken = tokenOf(await provisioned(a));
    const a1 = (await asAgent(aToken, "POST", "/agents", { spec: spec("a1") })).body.agentId;

    expect((await asAgent(aToken, "GET", `/agents/${a}`)).status).toBe(200);
    expect((await asAgent(aToken, "GET", `/agents/${a1}`)).body.parentAgentId).toBe(a);
    expect((await asAgent(aToken, "GET", `/agents/${a1}/result`)).status).toBe(202);
    for (const other of [run.rootAgentId, b, "a_missing"]) {
      const res = await asAgent(aToken, "GET", `/agents/${other}/result`);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe("AGENT_NOT_FOUND");
    }
    expect((await asAgent(rootToken, "GET", `/agents/${a1}`)).status).toBe(200);
  });
});

describe("a parent controls its own subtree, and nothing else", () => {
  async function family() {
    const run = await startRun({ spec: spec("root", { spawnDepth: 3, maxAgents: 5 }) });
    const root = tokenOf(run.root);
    const a = await asAgent(root, "POST", "/agents", { spec: spec("a") });
    const b = await asAgent(root, "POST", "/agents", { spec: spec("b") });
    const aAgent = await provisioned(a.body.agentId);
    const bAgent = await provisioned(b.body.agentId);
    const grand = await asAgent(tokenOf(aAgent), "POST", "/agents", { spec: spec("g") });
    await provisioned(grand.body.agentId);
    return {
      run,
      root,
      a: { id: a.body.agentId as string, agent: aAgent, token: tokenOf(aAgent) },
      b: { id: b.body.agentId as string, agent: bAgent },
      grandId: grand.body.agentId as string,
    };
  }

  test("GET /agents lists every agent below the caller, at any depth", async () => {
    const f = await family();
    const fromRoot = await asAgent(f.root, "GET", "/agents");
    expect(fromRoot.body.agents.map((x: { agentId: string }) => x.agentId).sort()).toEqual(
      [f.a.id, f.b.id, f.grandId].sort(),
    );
    const fromA = await asAgent(f.a.token, "GET", "/agents");
    expect(fromA.body.agents.map((x: { agentId: string }) => x.agentId)).toEqual([f.grandId]);
  });

  test("a parent prompts, steers and stops its child", async () => {
    const f = await family();
    expect((await asAgent(f.root, "POST", `/agents/${f.b.id}/prompt`, { text: "go" })).status).toBe(
      202,
    );
    await until(() => f.b.agent.prompts.includes("go"), "the prompt to reach b");
    expect(
      (await asAgent(f.root, "POST", `/agents/${f.b.id}/steer`, { message: "focus" })).status,
    ).toBe(202);
    expect(f.b.agent.steered).toContain("focus");
    expect((await asAgent(f.root, "POST", `/agents/${f.b.id}/stop`, {})).status).toBe(202);
    // b's turn already finished, so the stop closes it and keeps its outcome.
    await until(() => f.b.agent.closed, "b to be closed");
  });

  test("an agent cannot touch a sibling, a parent, or a sibling's subtree", async () => {
    const f = await family();
    for (const target of [f.b.id, f.run.rootAgentId]) {
      for (const [path, body] of [
        ["prompt", { text: "x" }],
        ["steer", { message: "x" }],
        ["stop", {}],
      ] as const) {
        const res = await asAgent(f.a.token, "POST", `/agents/${target}/${path}`, body);
        expect(res.status).toBe(404);
      }
    }
    expect(getAgentRow(f.b.id)?.outcome).toBeNull();
  });

  test("an agent cannot prompt, steer or stop itself", async () => {
    const f = await family();
    const res = await asAgent(f.a.token, "POST", `/agents/${f.a.id}/stop`, {});
    expect(res.status).toBe(403);
    expect(getAgentRow(f.a.id)?.outcome).toBeNull();
  });
});
