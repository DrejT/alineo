/**
 * F3: who started each run, who spawned each agent through the operator API, and who answered
 * each permission request.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createApp } from "../src/app";
import type { Authenticate } from "../src/auth";
import { emitHarness } from "../src/engine/emit";
import { events, spec, until } from "./helpers";
import { fakeSdk } from "./fakes";

afterEach(() => fakeSdk.reset());

const people: Authenticate = (req) => {
  const h = req.headers.get("authorization");
  if (h === "Bearer ana") return { tenantId: "acme", actor: "ana@acme.test" };
  if (h === "Bearer bo") return { tenantId: "acme", actor: "bo@acme.test" };
  if (h === "Bearer svc") return { tenantId: "acme" };
  return null;
};
const app = createApp({ authenticate: people });

async function as(token: string, method: string, path: string, body?: unknown) {
  const res = await app.handle(
    new Request(`http://alineod.test${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function startAs(token: string) {
  const res = await as(token, "POST", "/runs", { spec: spec("root", { spawnDepth: 2 }) });
  expect(res.status).toBe(202);
  const { runId, rootAgentId } = res.body as { runId: string; rootAgentId: string };
  await until(
    async () => (await as(token, "GET", `/agents/${rootAgentId}`)).body.sandboxId,
    "root to be provisioned",
  );
  return { runId, rootAgentId };
}

describe("the actor", () => {
  test("each run records who started it, and shows it in the run and the run list", async () => {
    const a = await startAs("ana");
    const b = await startAs("bo");
    const c = await startAs("svc");

    expect((await as("ana", "GET", `/runs/${a.runId}`)).body.actor).toBe("ana@acme.test");
    expect((await as("bo", "GET", `/runs/${b.runId}`)).body.actor).toBe("bo@acme.test");
    expect((await as("svc", "GET", `/runs/${c.runId}`)).body.actor).toBeNull();

    const started = (runId: string) => events(runId).find((e) => e.event === "run.started")!;
    expect(started(a.runId).actor).toBe("ana@acme.test");
    expect(started(b.runId).actor).toBe("bo@acme.test");
    expect(started(c.runId).actor).toBeUndefined();

    const list = (await as("ana", "GET", "/runs")).body.runs as Array<{
      runId: string;
      actor: unknown;
    }>;
    expect(list.find((r) => r.runId === a.runId)!.actor).toBe("ana@acme.test");
    expect(list.find((r) => r.runId === b.runId)!.actor).toBe("bo@acme.test");
  });

  test("an agent spawned through the operator API records who asked for it", async () => {
    const run = await startAs("ana");
    const res = await as("bo", "POST", `/runs/${run.runId}/agents`, {
      parentAgentId: run.rootAgentId,
      spec: spec("w"),
    });
    expect(res.status).toBe(202);
    const spawned = events(run.runId).find(
      (e) => e.event === "agent.spawned" && e.agentId === res.body.agentId,
    )!;
    expect(spawned.actor).toBe("bo@acme.test");
  });
});

describe("answering a permission request", () => {
  test("goes to the agent's harness, and the resolved event records who answered", async () => {
    const run = await startAs("ana");
    const res = await as("bo", "POST", `/agents/${run.rootAgentId}/permission`, {
      requestId: "req-1",
      decision: { kind: "reject", feedback: "not on main" },
    });
    expect(res.status).toBe(200);
    const root = fakeSdk.sandboxes.get(
      (await as("ana", "GET", `/agents/${run.rootAgentId}`)).body.sandboxId,
    )!;
    expect(root.permissionAnswers).toEqual([
      { requestId: "req-1", decision: { kind: "reject", feedback: "not on main" } },
    ]);

    // What the harness then emits on the agent's stream.
    emitHarness(run.runId, run.rootAgentId, {
      type: "permission_resolved",
      requestId: "req-1",
      decision: "reject",
    });
    const resolved = events(run.runId).filter((e) => e.event === "permission.resolved");
    expect(resolved.map((e) => [e.requestId, e.actor])).toEqual([["req-1", "bo@acme.test"]]);

    // The answerer is used once: a later event for the same id is not attributed again.
    emitHarness(run.runId, run.rootAgentId, {
      type: "permission_resolved",
      requestId: "req-1",
      decision: "reject",
    });
    expect(
      events(run.runId).filter((e) => e.event === "permission.resolved")[1]!.actor,
    ).toBeUndefined();
  });

  test("a request the harness does not know fails, and records no answerer", async () => {
    const run = await startAs("ana");
    const res = await as("ana", "POST", `/agents/${run.rootAgentId}/permission`, {
      requestId: "unknown",
      decision: { kind: "once" },
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    emitHarness(run.runId, run.rootAgentId, {
      type: "permission_resolved",
      requestId: "unknown",
      decision: "once",
    });
    const resolved = events(run.runId).find((e) => e.event === "permission.resolved")!;
    expect(resolved.actor).toBeUndefined();
  });

  test("a bad decision is refused before it reaches the agent", async () => {
    const run = await startAs("ana");
    const res = await as("ana", "POST", `/agents/${run.rootAgentId}/permission`, {
      requestId: "req-2",
      decision: { kind: "maybe" },
    });
    expect(res.status).toBe(400);
  });
});
