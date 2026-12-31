/**
 * The swarm collaboration study (plans/30-12-2026/swarm-collaboration.md, section 4): run the same
 * inputs through several versions of a swarm on a live alineod, and record what each run cost and
 * produced, so the versions can be compared on numbers instead of impressions.
 *
 *   bun apps/alineod/scripts/swarm-study.ts <study.json> [out.jsonl]
 *
 * study.json:
 *
 *   {
 *     "alineod": "http://127.0.0.1:4600",          // or ALINEOD_URL; ALINEOD_TOKEN for auth
 *     "repeats": 3,
 *     "timeoutMinutes": 30,
 *     "arms": [
 *       { "name": "isolated", "spec": "apps/marketplace/public/agents/pr-review-swarm.json" },
 *       { "name": "board+queue", "spec": "examples/swarm-board/pr-review.json" }
 *     ],
 *     "agents": [3],                                   // maxAgents for each run (one run per value)
 *     "inputs": [
 *       { "name": "alineo#538", "prompt": "Follow /opt/review/TASK.md for https://github.com/DrejT/alineo/pull/538" }
 *     ]
 *   }
 *
 * Every (arm, agents, input, repeat) is one run, one after another, so runs do not compete for the
 * machine. Each line of out.jsonl is one run: wall time, model cost and tokens (as the harnesses
 * report them), agent count, posts by kind, tasks by state, tasks claimed more than once, duplicate
 * findings, and the root agent's reply. Confirming findings is left to a person: the reply is kept
 * so they can be checked.
 *
 * A run uses real models and real sandboxes. It costs money. Read the arms' specs first.
 */
import { appendFileSync, readFileSync } from "node:fs";

interface Arm {
  name: string;
  spec: string;
}
interface Input {
  name: string;
  prompt: string;
}
interface Study {
  alineod?: string;
  repeats?: number;
  timeoutMinutes?: number;
  arms: Arm[];
  agents?: number[];
  inputs: Input[];
}

const [studyPath, outPath = "swarm-study.jsonl"] = process.argv.slice(2);
if (!studyPath) {
  console.error("Usage: bun apps/alineod/scripts/swarm-study.ts <study.json> [out.jsonl]");
  process.exit(2);
}
const study = JSON.parse(readFileSync(studyPath, "utf8")) as Study;
const base = (study.alineod ?? process.env.ALINEOD_URL ?? "http://127.0.0.1:4600").replace(
  /\/+$/,
  "",
);
const token = process.env.ALINEOD_TOKEN;
const timeoutMs = (study.timeoutMinutes ?? 30) * 60_000;

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

interface Tree {
  agents: Array<{ agentId: string; state: string }>;
  usage?: { costUsd: number; tokens: number };
}
interface Post {
  id: number;
  kind?: string;
  text: string;
}
interface TaskPage {
  tasks: Array<{ id: number; summary: string | null; state: string }>;
  counts: Record<string, number>;
}

/** Every post of the run, by following the cursor. */
async function allPosts(runId: string): Promise<Post[]> {
  const out: Post[] = [];
  for (let after = 0; ;) {
    const page = await call<{ posts: Post[]; next: number; hasMore: boolean }>(
      "GET",
      `/runs/${runId}/board?after=${after}&limit=100`,
    );
    out.push(...page.posts);
    if (!page.hasMore || page.posts.length === 0) return out;
    after = page.next;
  }
}

/** `file:line` locations named in a text, the shape every swarm's findings use. */
function locations(text: string): string[] {
  return [...text.matchAll(/([\w./-]+\.\w+):(\d+)/g)].map((m) => `${m[1]}:${m[2]}`);
}

/** How many tasks were claimed more than once: released and claimed again, or contended. */
async function reclaimed(runId: string): Promise<number> {
  const res = await fetch(`${base}/runs/${runId}/events`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  if (!res?.ok || !res.body) return -1;
  const counts = new Map<number, number>();
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  // With no Last-Event-ID the stream replays the run from the start, then stays open for live
  // events: read what the replay sends, then stop.
  const quietFor = 1_500;
  for (;;) {
    const next = await Promise.race([
      reader.read(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), quietFor)),
    ]);
    if (next === null || next.done) break;
    buffered += decoder.decode(next.value, { stream: true });
    for (const block of buffered.split("\n\n").slice(0, -1)) {
      const event = /^event: (.+)$/m.exec(block)?.[1];
      const data = /^data: (.+)$/m.exec(block)?.[1];
      if (event === "task.claimed" && data) {
        const taskId = (JSON.parse(data) as { taskId?: number }).taskId;
        if (taskId !== undefined) counts.set(taskId, (counts.get(taskId) ?? 0) + 1);
      }
    }
    buffered = buffered.slice(buffered.lastIndexOf("\n\n") + 2);
  }
  await reader.cancel().catch(() => {});
  return [...counts.values()].filter((n) => n > 1).length;
}

async function runOnce(arm: Arm, maxAgents: number | undefined, input: Input, repeat: number) {
  const spec = JSON.parse(readFileSync(arm.spec, "utf8")) as Record<string, unknown>;
  if (maxAgents !== undefined) spec.maxAgents = maxAgents;
  const started = Date.now();
  const created = await call<{ runId: string; rootAgentId: string }>("POST", "/runs", {
    spec,
    prompt: input.prompt,
  });
  const { runId, rootAgentId } = created;
  console.log(`${arm.name} · ${maxAgents ?? "spec"} agents · ${input.name} · #${repeat}: ${runId}`);

  let result: { state: string; outcome: string | null; result: string | null } = {
    state: "pending",
    outcome: null,
    result: null,
  };
  while (Date.now() - started < timeoutMs && result.state !== "settled") {
    result = await call("GET", `/agents/${rootAgentId}/result?wait=60`);
  }
  const wallSeconds = Math.round((Date.now() - started) / 1000);

  const tree = await call<Tree>("GET", `/runs/${runId}`);
  const posts = await allPosts(runId).catch(() => [] as Post[]);
  const tasks = await call<TaskPage>("GET", `/runs/${runId}/tasks?limit=200`).catch(() => null);
  const byKind: Record<string, number> = {};
  for (const p of posts) byKind[p.kind ?? "note"] = (byKind[p.kind ?? "note"] ?? 0) + 1;

  // A finding is a duplicate when two task summaries name the same file:line.
  const seen = new Map<string, number>();
  for (const t of tasks?.tasks ?? []) {
    for (const loc of new Set(locations(t.summary ?? ""))) seen.set(loc, (seen.get(loc) ?? 0) + 1);
  }
  const duplicateFindings = [...seen.values()].filter((n) => n > 1).length;

  const record = {
    arm: arm.name,
    maxAgents: maxAgents ?? spec.maxAgents ?? null,
    input: input.name,
    repeat,
    runId,
    outcome: result.state === "settled" ? result.outcome : "timeout",
    wallSeconds,
    costUsd: tree.usage?.costUsd ?? null,
    tokens: tree.usage?.tokens ?? null,
    agents: tree.agents.length,
    posts: byKind,
    tasks: tasks?.counts ?? null,
    tasksClaimedMoreThanOnce: tasks && tasks.tasks.length > 0 ? await reclaimed(runId) : 0,
    duplicateFindings,
    reportLocations: locations(result.result ?? "").length,
    reply: result.result,
  };
  appendFileSync(outPath, JSON.stringify(record) + "\n");
  console.log(
    `  ${record.outcome} in ${wallSeconds}s, $${record.costUsd?.toFixed(2) ?? "?"}, ` +
      `${record.agents} agents, ${posts.length} posts, ${duplicateFindings} duplicate findings`,
  );
  await call("DELETE", `/runs/${runId}`).catch(() => {});
}

for (const arm of study.arms) {
  for (const maxAgents of study.agents ?? [undefined]) {
    for (const input of study.inputs) {
      for (let repeat = 1; repeat <= (study.repeats ?? 1); repeat++) {
        try {
          await runOnce(arm, maxAgents, input, repeat);
        } catch (err) {
          console.error(`  failed: ${String(err)}`);
          appendFileSync(
            outPath,
            JSON.stringify({
              arm: arm.name,
              maxAgents,
              input: input.name,
              repeat,
              error: String(err),
            }) + "\n",
          );
        }
      }
    }
  }
}
console.log(`results: ${outPath}`);
