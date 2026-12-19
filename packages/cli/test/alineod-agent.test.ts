import { afterAll, describe, expect, test } from "bun:test";
import {
  alineodAgentEnv,
  postThroughAlineod,
  readBoardThroughAlineod,
  listThroughAlineod,
  promptThroughAlineod,
  spawnThroughAlineod,
  steerThroughAlineod,
  stopThroughAlineod,
} from "../src/alineod-agent";

const seen: Array<{ method: string; path: string; auth: string | null; body: unknown }> = [];
let resultPolls = 0;
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url);
    const body: unknown = req.method === "POST" ? ((await req.json()) as unknown) : undefined;
    seen.push({
      method: req.method,
      path: url.pathname + url.search,
      auth: req.headers.get("authorization"),
      body,
    });
    if (req.headers.get("authorization") !== "Bearer tok") {
      return Response.json({ error: "missing or invalid agent token" }, { status: 401 });
    }
    if (req.method === "POST" && url.pathname === "/agents") {
      const spec = (body as { spec: { name: string } }).spec;
      if (spec.name === "over") {
        return Response.json({ error: "limit reached", code: "LIMIT_EXCEEDED" }, { status: 409 });
      }
      return Response.json({ agentId: "a_child", state: "provisioning" }, { status: 202 });
    }
    if (req.method === "GET" && url.pathname === "/agents") {
      return Response.json({
        agents: [
          {
            agentId: "a_child",
            parentAgentId: "a_me",
            specName: "w",
            state: "idle",
            outcome: null,
          },
        ],
      });
    }
    if (req.method === "POST" && /^\/agents\/a_child\/(prompt|steer|stop)$/.test(url.pathname)) {
      return new Response(null, { status: 202 });
    }
    if (req.method === "POST" && url.pathname.startsWith("/agents/a_other/")) {
      return Response.json({ error: "no agent a_other", code: "AGENT_NOT_FOUND" }, { status: 404 });
    }
    if (url.pathname === "/agents/a_child/result") {
      resultPolls++;
      if (resultPolls < 2) return Response.json({ state: "pending" }, { status: 202 });
      return Response.json({ outcome: "success", result: "done: 42" });
    }
    if (req.method === "POST" && url.pathname === "/board") {
      return Response.json({ post: { id: 7 }, duplicate: false }, { status: 201 });
    }
    if (url.pathname === "/board") return Response.json({ posts: [], next: 7, hasMore: false });
    return new Response("not found", { status: 404 });
  },
});
afterAll(() => server.stop(true));
const api = { url: `http://localhost:${server.port}`, token: "tok" };

describe("alineodAgentEnv", () => {
  test("needs both the URL and the token", () => {
    expect(alineodAgentEnv({ ALINEOD_AGENT_URL: "http://x:4601/" })).toBeUndefined();
    expect(alineodAgentEnv({ ALINEO_AGENT_TOKEN: "t" })).toBeUndefined();
    expect(
      alineodAgentEnv({ ALINEOD_AGENT_URL: "http://x:4601/", ALINEO_AGENT_TOKEN: "t" }),
    ).toEqual({ url: "http://x:4601", token: "t" });
  });
});

describe("spawnThroughAlineod", () => {
  test("sends the spec, prompt and budget with the token, then waits for the reply", async () => {
    seen.length = 0;
    const child = await spawnThroughAlineod(
      api,
      { name: "w", harness: "pi" },
      {
        prompt: "go",
        depth: 1,
        max: 3,
      },
    );
    expect(child).toEqual({ agentId: "a_child", name: "w", reply: "done: 42", outcome: "success" });
    expect(seen[0]).toEqual({
      method: "POST",
      path: "/agents",
      auth: "Bearer tok",
      body: {
        spec: { name: "w", harness: "pi" },
        prompt: "go",
        budget: { spawnDepth: 1, maxAgents: 3 },
      },
    });
    expect(seen.slice(1).every((r) => r.path.startsWith("/agents/a_child/result?wait="))).toBe(
      true,
    );
  });

  test("without a prompt it returns as soon as the child exists", async () => {
    seen.length = 0;
    expect(await spawnThroughAlineod(api, { name: "w" }, {})).toEqual({
      agentId: "a_child",
      name: "w",
    });
    expect(seen).toHaveLength(1);
  });

  test("a refusal surfaces alineod's message and code", async () => {
    const err = await spawnThroughAlineod(api, { name: "over" }, {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("alineod refused: limit reached (LIMIT_EXCEEDED)");
  });
});

describe("controlling a child through alineod", () => {
  test("lists the agents below this one", async () => {
    const below = await listThroughAlineod(api);
    expect(below.map((a) => a.agentId)).toEqual(["a_child"]);
  });

  test("prompts a child and waits for its reply", async () => {
    seen.length = 0;
    resultPolls = 0;
    const res = await promptThroughAlineod(api, "a_child", "again");
    expect(res).toEqual({ reply: "done: 42", outcome: "success" });
    expect(seen[0]).toMatchObject({
      method: "POST",
      path: "/agents/a_child/prompt",
      auth: "Bearer tok",
      body: { text: "again" },
    });
  });

  test("steers and stops a child with the token", async () => {
    seen.length = 0;
    await steerThroughAlineod(api, "a_child", "focus");
    await stopThroughAlineod(api, "a_child");
    expect(seen.map((x) => [x.method, x.path, x.body])).toEqual([
      ["POST", "/agents/a_child/steer", { message: "focus" }],
      ["POST", "/agents/a_child/stop", {}],
    ]);
  });

  test("an agent outside this one's subtree is refused", async () => {
    const err = await stopThroughAlineod(api, "a_other").catch((e: unknown) => e);
    expect(String(err)).toContain("alineod refused: no agent a_other (AGENT_NOT_FOUND)");
  });
});

describe("the message board", () => {
  test("a post carries an idempotency key, and a read carries its query", async () => {
    seen.length = 0;
    expect((await postThroughAlineod(api, { text: "hi", mentions: ["a_x"] })).id).toBe(7);
    expect(seen[0]).toMatchObject({
      method: "POST",
      path: "/board",
      body: { text: "hi", mentions: ["a_x"] },
    });
    expect((seen[0]!.body as { idempotencyKey?: string }).idempotencyKey).toBeString();
    await readBoardThroughAlineod(api, { after: 7, wait: 30, mentionsMe: true });
    expect(seen[1]!.path).toBe("/board?after=7&wait=30&mentions=me");
  });
});
