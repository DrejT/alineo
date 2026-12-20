/**
 * F3.2: an egress hold (`approval: "hold"`) answered through alineod, with the answerer recorded.
 * The SDK's gate is faked (fakes.ts): what is tested is alineod's half — the webhook route, the
 * parked question, the answer, and the ledger.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { createApp } from "../src/app";
import { createAgentApp } from "../src/agent-api";
import type { Authenticate } from "../src/auth";
import { events, spec, until } from "./helpers";
import { fakeSdk, type FakeAgent } from "./fakes";

afterEach(() => fakeSdk.reset());

const people: Authenticate = (req) =>
  req.headers.get("authorization") === "Bearer ana"
    ? { tenantId: "acme", actor: "ana@acme.test" }
    : null;
const app = createApp({ authenticate: people });
const agentApp = createAgentApp({});

async function asAna(method: string, path: string, body?: unknown) {
  const res = await app.handle(
    new Request(`http://alineod.test${path}`, {
      method,
      headers: { authorization: "Bearer ana", "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function start(): Promise<{ runId: string; agentId: string; agent: FakeAgent }> {
  const res = await asAna("POST", "/runs", { spec: spec("held") });
  const { runId, rootAgentId } = res.body as { runId: string; rootAgentId: string };
  const sandboxId = await until(
    async () => (await asAna("GET", `/agents/${rootAgentId}`)).body.sandboxId as string | null,
    "root to be provisioned",
  );
  return { runId, agentId: rootAgentId, agent: fakeSdk.sandboxes.get(sandboxId)! };
}

/** POST the sidecar's deny webhook to the URL alineod gave the agent, as the sidecar does. */
async function sidecarDenies(agent: FakeAgent, hostname: string, url = agent.egressWebhookUrl!) {
  const res = await agentApp.handle(
    new Request(url.replace("http://agents.test:4601", "http://agents.test"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ hostname, sandboxId: agent.sandboxId }),
    }),
  );
  return res.status;
}

const requested = (runId: string) =>
  events(runId).filter((e) => e.event === "permission.requested");
const resolved = (runId: string) => events(runId).filter((e) => e.event === "permission.resolved");

describe("egress holds through alineod", () => {
  test("the sidecar's webhook goes to the agent API, with the agent's own token", async () => {
    const { agent } = await start();
    expect(agent.egressWebhookUrl).toBe(
      `http://agents.test:4601/egress-deny?token=${encodeURIComponent(agent.env.ALINEO_AGENT_TOKEN as string)}`,
    );
  });

  test("a denied host is asked once, answered by a person, and the answer reaches the gate", async () => {
    const { runId, agentId, agent } = await start();
    expect(await sidecarDenies(agent, "api.github.com")).toBe(200);
    await until(() => requested(runId).length === 1, "the request to be recorded");
    expect(requested(runId)[0]).toMatchObject({
      requestId: "egress:api.github.com",
      tool: "network",
      target: "api.github.com",
    });

    const res = await asAna("POST", `/agents/${agentId}/permission`, {
      requestId: "egress:api.github.com",
      decision: { kind: "once" },
    });
    expect(res.status).toBe(200);
    await until(() => agent.egressDecisions.length === 1, "the gate to get the decision");
    expect(agent.egressDecisions).toEqual([["api.github.com", "allow-once"]]);
    expect(resolved(runId).map((e) => [e.requestId, e.decision, e.actor])).toEqual([
      ["egress:api.github.com", "once", "ana@acme.test"],
    ]);
    // Already answered: refused, and nothing reaches the gate.
    const again = await asAna("POST", `/agents/${agentId}/permission`, {
      requestId: "egress:api.github.com",
      decision: { kind: "always" },
    });
    expect(again.status).toBe(409);
    expect(agent.egressDecisions).toHaveLength(1);
  });

  test("reject denies, and a question still open when the agent ends is denied", async () => {
    const { runId, agentId, agent } = await start();
    await sidecarDenies(agent, "a.example");
    await sidecarDenies(agent, "b.example");
    await until(() => requested(runId).length === 2, "both requests");
    await asAna("POST", `/agents/${agentId}/permission`, {
      requestId: "egress:a.example",
      decision: { kind: "reject" },
    });
    await asAna("POST", `/agents/${agentId}/stop`, {});
    await until(() => agent.egressDecisions.length === 2, "both decisions");
    expect(agent.egressDecisions).toEqual([
      ["a.example", "deny"],
      ["b.example", "deny"],
    ]);
    const answers = resolved(runId).map((e) => [e.requestId, e.decision, e.actor]);
    expect(answers).toEqual([
      ["egress:a.example", "reject", "ana@acme.test"],
      ["egress:b.example", "reject", undefined],
    ]);
  });

  test("the webhook needs a valid token, and no other path takes one from the query", async () => {
    const { agent } = await start();
    expect(
      await sidecarDenies(agent, "x.example", "http://agents.test/egress-deny?token=forged"),
    ).toBe(401);
    const token = encodeURIComponent(agent.env.ALINEO_AGENT_TOKEN as string);
    const res = await agentApp.handle(new Request(`http://agents.test/agents?token=${token}`));
    expect(res.status).toBe(401);
  });
});
