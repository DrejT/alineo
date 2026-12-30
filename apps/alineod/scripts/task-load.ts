/**
 * The task queue and board search under load: one run, many agents, many tasks. In process, no
 * sandbox and no model, like board-load.ts, so it measures alineod's own part.
 *
 *   bun apps/alineod/scripts/task-load.ts [agents=100] [tasks=10000] [posts=20000]
 *
 * Every agent loops claim → complete until no task is ready, interleaved on the event loop the way
 * concurrent HTTP requests are. It reports claims per second, the claim latency, and how many
 * tasks were held by two agents at once or completed twice, which must both be 0. Then it writes
 * `posts` posts, one in four citing an earlier one, and times ranked searches.
 *
 * The database goes to a temp directory under BOARD_LOAD_DIR (default: ./data), and is removed.
 * Put it on a real disk: on a tmpfs the writes cost nothing and the rates mean nothing.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const agents = Number(process.argv[2] ?? 100);
const tasks = Number(process.argv[3] ?? 10_000);
const posts = Number(process.argv[4] ?? 20_000);
const base = resolve(process.env.BOARD_LOAD_DIR ?? "data");
mkdirSync(base, { recursive: true });
const dir = mkdtempSync(join(base, "task-load-"));
process.env.ALINEOD_DB_PATH = join(dir, "alineod.db");
process.env.ALINEOD_MEMORY_DB_PATH = join(dir, "memory.db");
process.env.ALINEOD_SDK_LEDGER_PATH = join(dir, "sdk.db");
process.env.ALINEOD_WORK_DIR = join(dir, "work");
// The quotas are not what is measured.
process.env.ALINEOD_BOARD_MAX_POSTS_PER_AGENT = "0";
process.env.ALINEOD_BOARD_MAX_POSTS_PER_RUN = "0";
process.env.ALINEOD_TASK_MAX_PER_RUN = "0";

const { emit, onEmit } = await import("../src/engine/emit");
const { addPost } = await import("../src/engine/board");
const { searchPosts } = await import("../src/engine/board-search");
const { addTask, claimTask, completeTask, listTasks } = await import("../src/engine/tasks");
const { rebuild } = await import("../src/state/projection");
const { HAS_POST_FTS } = await import("../src/state/db");

const runId = "r_load";
emit(runId, null, "run.started", { runId, closeWhen: "explicit" });
const ids = Array.from({ length: agents }, (_, i) => `a_${i}`);
for (const id of ids) {
  emit(runId, id, "agent.spawned", {
    runId,
    parentAgentId: null,
    depth: 0,
    spawnIndex: 0,
    specName: id,
    spec: { name: id, harness: "pi", model: "m" },
  });
}

const percentile = (times: number[], p: number) =>
  times.length === 0
    ? "n/a"
    : times.toSorted((a, b) => a - b)[Math.floor((times.length - 1) * p)]!.toFixed(2);

// ── the queue ───────────────────────────────────────────────────────────────

const added = performance.now();
for (let i = 0; i < tasks; i++) {
  addTask(runId, { agentId: null }, { title: `task ${i}`, detail: "", blockedBy: [] });
}
console.log(
  `${agents} agents, ${tasks} tasks: add ${Math.round(tasks / ((performance.now() - added) / 1000))} tasks/s`,
);

// Watch every claim and completion, to count a task held twice or completed twice.
const holder = new Map<number, string>();
const completedCount = new Map<number, number>();
let heldTwice = 0;
onEmit((_run, agentId, event, payload) => {
  const taskId = payload.taskId as number | undefined;
  if (taskId === undefined) return;
  if (event === "task.claimed") {
    if (holder.has(taskId)) heldTwice++;
    holder.set(taskId, agentId!);
  } else if (event === "task.completed") {
    holder.delete(taskId);
    completedCount.set(taskId, (completedCount.get(taskId) ?? 0) + 1);
  } else if (event === "task.released") holder.delete(taskId);
});

const claims: number[] = [];
async function worker(agentId: string): Promise<void> {
  for (;;) {
    const t = performance.now();
    const task = claimTask(runId, agentId);
    claims.push(performance.now() - t);
    if (!task) return;
    // Give the other agents a turn between claim and complete, as real requests would.
    await Bun.sleep(0);
    completeTask(runId, agentId, task.id, "ok");
  }
}

const started = performance.now();
await Promise.all(ids.map(worker));
const seconds = (performance.now() - started) / 1000;
const completedTwice = [...completedCount.values()].filter((n) => n > 1).length;
const { counts } = listTasks(runId, { limit: 1 });
console.log(
  `claim+complete: ${Math.round(tasks / seconds)} tasks/s, claim p50 ${percentile(claims, 0.5)} ms, ` +
    `p99 ${percentile(claims, 0.99)} ms`,
);
console.log(
  `held by two agents at once: ${heldTwice}, completed twice: ${completedTwice}, ` +
    `left open: ${counts.open}, claimed: ${counts.claimed}, completed: ${counts.completed}`,
);

// ── search ──────────────────────────────────────────────────────────────────

const words = ["parser", "lexer", "token", "cache", "auth", "schema", "retry", "timeout"];
const postIds: number[] = [];
for (let i = 0; i < posts; i++) {
  const text = `${words[i % words.length]} ${words[(i * 7) % words.length]} finding number ${i}`;
  const refs = i % 4 === 0 && postIds.length > 0 ? [postIds[(i * 13) % postIds.length]!] : [];
  const { post } = addPost(runId, {
    agentId: ids[i % agents]!,
    channel: "general",
    text,
    mentions: [],
    kind: "finding",
    refs,
  });
  postIds.push(post.id);
  if (i % 100 === 0) await Bun.sleep(0);
}
const searches = Array.from({ length: 300 }, (_, i) => {
  const t = performance.now();
  searchPosts(runId, `${words[i % words.length]} ${words[(i + 3) % words.length]}`, { limit: 8 });
  return performance.now() - t;
});
console.log(
  `search over ${posts} posts (${HAS_POST_FTS ? "FTS5" : "substring"}): p50 ${percentile(searches, 0.5)} ms, ` +
    `p99 ${percentile(searches, 0.99)} ms`,
);

const replay = performance.now();
rebuild();
console.log(`rebuild from the ledger: ${((performance.now() - replay) / 1000).toFixed(2)} s`);
console.log(`rss: ${Math.round(process.memoryUsage().rss / 1e6)} MB`);

rmSync(dir, { recursive: true, force: true });
process.exit(heldTwice === 0 && completedTwice === 0 ? 0 : 1);
