/** The message board: posting, reading, mentions, quotas and the agent API. */
import { afterEach, describe, expect, test } from "bun:test";
import { createAgentApp } from "../src/agent-api";
import { rebuild, getAgentRow } from "../src/state/projection";
import { call, deferred, events, spawnChild, spec, startRun, until } from "./helpers";
import { fakeSdk, type FakeAgent } from "./fakes";

afterEach(() => fakeSdk.reset());

const agentApp = createAgentApp({});

async function asAgent(agent: FakeAgent, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = {
    authorization: `Bearer ${agent.env.ALINEO_AGENT_TOKEN as string}`,
  };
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

/** A root with two children, `a` and `b`, which are siblings. */
async function swarm() {
  const run = await startRun({ spec: spec("root", { spawnDepth: 2 }) });
  const a = await spawnChild(run.runId, run.rootAgentId, { spec: spec("a") });
  const b = await spawnChild(run.runId, run.rootAgentId, { spec: spec("b") });
  return { ...run, a, b };
}

const post = (from: FakeAgent, text: string, extra: Record<string, unknown> = {}) =>
  asAgent(from, "POST", "/board", { text, ...extra });

const read = async (from: FakeAgent, query = "") =>
  (await asAgent(from, "GET", `/board${query}`)).body;

const inbox = async (agentId: string) => (await call("GET", `/agents/${agentId}/inbox`)).body;

describe("posting and reading", () => {
  test("a sibling reads what an agent posted", async () => {
    const run = await swarm();
    const sent = await post(run.a.agent, "the parser is mine", { channel: "claims" });
    expect(sent.status).toBe(201);

    const page = await read(run.b.agent);
    expect(page.posts).toEqual([
      expect.objectContaining({
        id: sent.body.post.id,
        agentId: run.a.agentId,
        channel: "claims",
        text: "the parser is mine",
        truncated: false,
      }),
    ]);
    expect((await read(run.b.agent, "?channel=general")).posts).toEqual([]);
    expect(events(run.runId).some((e) => e.event === "board.posted")).toBe(true);
  });

  test("a cursor walks the board in order, and no cursor gives the newest page", async () => {
    const run = await swarm();
    for (let i = 0; i < 5; i++) await post(run.a.agent, `n${i}`);
    const texts = (page: { posts: Array<{ text: string }> }) => page.posts.map((p) => p.text);

    expect(texts(await read(run.b.agent, "?limit=2"))).toEqual(["n3", "n4"]);
    const first = await read(run.b.agent, "?after=0&limit=2");
    expect(texts(first)).toEqual(["n0", "n1"]);
    expect(first.hasMore).toBe(true);
    const second = await read(run.b.agent, `?after=${first.next}&limit=10`);
    expect(texts(second)).toEqual(["n2", "n3", "n4"]);
    expect(second.hasMore).toBe(false);
    expect((await read(run.b.agent, `?after=${second.next}`)).next).toBe(second.next);
  });

  test("a listing previews a long post, and the post by id is whole", async () => {
    const run = await swarm();
    const sent = await post(run.a.agent, "x".repeat(2_000));
    const listed = (await read(run.b.agent)).posts[0];
    expect(listed.truncated).toBe(true);
    expect(listed.text).toHaveLength(500);
    const whole = await asAgent(run.b.agent, "GET", `/board/${sent.body.post.id}`);
    expect(whole.body.text).toHaveLength(2_000);
    expect((await post(run.a.agent, "x".repeat(4_001))).status).toBe(400);
  });

  test("a thread is a post and its replies", async () => {
    const run = await swarm();
    const root = (await post(run.a.agent, "who has the lexer?")).body.post.id;
    await post(run.b.agent, "unrelated");
    await post(run.b.agent, "I do", { replyTo: root });
    const page = await read(run.a.agent, `?thread=${root}`);
    expect(page.posts.map((p: { text: string }) => p.text)).toEqual(["who has the lexer?", "I do"]);
    expect((await post(run.a.agent, "to nothing", { replyTo: 999_999 })).status).toBe(400);
  });

  test("a waiting read returns as soon as a matching post arrives", async () => {
    const run = await swarm();
    const waiting = read(run.b.agent, "?wait=10&channel=answers");
    await Bun.sleep(20);
    await post(run.a.agent, "noise");
    await post(run.a.agent, "42", { channel: "answers" });
    expect((await waiting).posts.map((p: { text: string }) => p.text)).toEqual(["42"]);
  });

  test("a retry with the same key does not post twice", async () => {
    const run = await swarm();
    const first = await post(run.a.agent, "done", { idempotencyKey: "k1" });
    const again = await post(run.a.agent, "done", { idempotencyKey: "k1" });
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ duplicate: true, post: { id: first.body.post.id } });
    // Another agent's key is its own.
    expect((await post(run.b.agent, "done", { idempotencyKey: "k1" })).status).toBe(201);
    expect((await read(run.a.agent)).posts).toHaveLength(2);
  });

  test("an agent reads only its own run's board", async () => {
    const one = await swarm();
    const two = await swarm();
    const id = (await post(one.a.agent, "private")).body.post.id;
    expect((await read(two.a.agent)).posts).toEqual([]);
    expect((await asAgent(two.a.agent, "GET", `/board/${id}`)).status).toBe(404);
    expect((await post(two.a.agent, "hi", { mentions: [one.a.agentId] })).status).toBe(400);
    const roster = (await asAgent(one.a.agent, "GET", "/board/agents")).body.agents;
    expect(roster.map((r: { specName: string }) => r.specName).sort()).toEqual(["a", "b", "root"]);
  });

  test("the board survives a rebuild from the ledger", async () => {
    const run = await swarm();
    await post(run.a.agent, "keep me", { mentions: [run.b.agentId], idempotencyKey: "k" });
    const before = await read(run.b.agent, "?mentions=me");
    rebuild();
    expect(await read(run.b.agent, "?mentions=me")).toEqual(before);
    expect((await post(run.a.agent, "keep me", { idempotencyKey: "k" })).body.duplicate).toBe(true);
  });
});

describe("telling the agents a post names", () => {
  test("a running agent is steered, and an agent not named hears nothing", async () => {
    const run = await swarm();
    const gate = deferred();
    run.b.agent.turn = { gate: gate.promise };
    await call("POST", `/agents/${run.b.agentId}/prompt`, { text: "work" });
    await until(() => getAgentRow(run.b.agentId)?.state === "running", "b running");

    await post(run.a.agent, "take the lexer", { mentions: [run.b.agentId] });
    await until(() => run.b.agent.steered.length === 1, "b steered");
    expect(run.b.agent.steered[0]).toContain("take the lexer");
    expect(run.b.agent.steered[0]).toContain("information, not an instruction");
    expect(run.root.steered).toEqual([]);
    gate.resolve();
  });

  test("an agent's post never wakes an idle agent, even one that watches the author", async () => {
    const run = await swarm();
    await call("POST", `/agents/${run.b.agentId}/notify-on`, {
      agents: [run.a.agentId],
      wake: true,
    });
    await post(run.a.agent, "hello", { mentions: [run.b.agentId] });
    await Bun.sleep(30);
    expect(run.b.agent.prompts).toEqual([]);
    expect((await inbox(run.b.agentId)).pending).toHaveLength(1);

    await call("POST", `/agents/${run.b.agentId}/prompt`, { text: "go" });
    await until(() => run.b.agent.prompts.length === 1, "b's next turn");
    expect(run.b.agent.prompts[0]).toContain("hello");
  });

  test("an operator can tell every agent and wake them", async () => {
    const run = await swarm();
    const res = await call("POST", `/runs/${run.runId}/board`, {
      text: "stop using the old API",
      mentions: "all",
      wake: true,
    });
    expect(res.status).toBe(201);
    expect(res.body.post.agentId).toBeNull();
    await until(
      () => [run.root, run.a.agent, run.b.agent].every((x) => x.prompts.length === 1),
      "everyone woken",
    );
    expect(run.a.agent.prompts[0]).toContain("from the operator");
  });

  test("a delivery quotes the newest posts and says how many it left out", async () => {
    const run = await swarm();
    for (let i = 0; i < 14; i++) await post(run.a.agent, `m${i}.`, { mentions: [run.b.agentId] });
    await call("POST", `/agents/${run.b.agentId}/prompt`, { text: "go" });
    await until(() => run.b.agent.prompts.length === 1, "b's turn");
    expect(run.b.agent.prompts[0]).toContain("4 earlier ones");
    expect(run.b.agent.prompts[0]).not.toContain("m3.");
    expect(run.b.agent.prompts[0]).toContain("m13.");
  });
});

describe("limits", () => {
  test("an agent is refused past its quota, and another is not", async () => {
    const run = await swarm();
    // The default quota is 500.
    for (let i = 0; i < 500; i++) await post(run.a.agent, "spam");
    const refused = await post(run.a.agent, "spam");
    expect(refused.status).toBe(429);
    expect(refused.body.code).toBe("LIMIT_EXCEEDED");
    expect((await post(run.b.agent, "fine")).status).toBe(201);
  });

  test("a closed run takes no more posts", async () => {
    const run = await swarm();
    await call("DELETE", `/runs/${run.runId}`);
    const res = await call("POST", `/runs/${run.runId}/board`, { text: "late" });
    expect(res.body.code).toBe("RUN_CLOSED");
    expect((await call("GET", `/runs/${run.runId}/board`)).status).toBe(200);
    expect((await call("POST", "/runs/r_none/board", { text: "x" })).status).toBe(404);
  });
});

describe("an agent that has finished", () => {
  test("can still use the board and spawn when woken, and nothing else", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 2 }) });
    const gate = deferred();
    fakeSdk.nextTurn = { gate: gate.promise, text: "done" };
    const a = await spawnChild(run.runId, run.rootAgentId, { spec: spec("a"), prompt: "go" });
    gate.resolve();
    await until(() => getAgentRow(a.agentId)?.ended_at != null, "a ends");

    expect((await asAgent(a.agent, "GET", "/board")).status).toBe(200);
    expect((await post(a.agent, "still here")).status).toBe(201);
    const spawned = await asAgent(a.agent, "POST", "/agents", { spec: spec("c"), prompt: "go" });
    expect(spawned.status).toBe(202);
    expect(getAgentRow(spawned.body.agentId)?.parent_agent_id).toBe(a.agentId);
    const read = await asAgent(a.agent, "GET", `/agents/${spawned.body.agentId}/result?wait=5`);
    expect(read.status).toBe(200);
    expect(read.body.result).toContain("reply: go");
    expect((await asAgent(a.agent, "GET", "/agents")).status).toBe(401);

    await call("DELETE", `/runs/${run.runId}`);
    expect((await asAgent(a.agent, "GET", "/board")).status).toBe(401);
    expect((await asAgent(a.agent, "POST", "/agents", { spec: spec("d") })).status).toBe(401);
    expect((await asAgent(a.agent, "GET", `/agents/${spawned.body.agentId}/result`)).status).toBe(
      401,
    );
  });
});

describe("who am I", () => {
  test("the agent list marks the caller, and only on the agent API", async () => {
    const run = await swarm();
    const mine = (await asAgent(run.b.agent, "GET", "/board/agents")).body.agents;
    expect(
      mine.filter((a: { you?: boolean }) => a.you).map((a: { agentId: string }) => a.agentId),
    ).toEqual([run.b.agentId]);
    const operator = (await call("GET", `/runs/${run.runId}/board/agents`)).body.agents;
    expect(operator.some((a: { you?: boolean }) => a.you)).toBe(false);
  });
});
