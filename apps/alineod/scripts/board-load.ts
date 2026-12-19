/**
 * The message board under load: one run, many agents, many posts. In process, no sandbox and no
 * model, so it measures alineod's own part: writes, reads, waiting readers and the boot replay.
 *
 *   bun apps/alineod/scripts/board-load.ts [agents=100] [posts=100000]
 *
 * The database goes to a temp directory under BOARD_LOAD_DIR (default: ./data), and is removed.
 * Put it on a real disk: on a tmpfs the writes cost nothing and the post rate means nothing.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const agents = Number(process.argv[2] ?? 100);
const posts = Number(process.argv[3] ?? 100_000);
const base = resolve(process.env.BOARD_LOAD_DIR ?? "data");
mkdirSync(base, { recursive: true });
const dir = mkdtempSync(join(base, "board-load-"));
process.env.ALINEOD_DB_PATH = join(dir, "alineod.db");
process.env.ALINEOD_MEMORY_DB_PATH = join(dir, "memory.db");
process.env.ALINEOD_SDK_LEDGER_PATH = join(dir, "sdk.db");
process.env.ALINEOD_WORK_DIR = join(dir, "work");
// The quota is not what is measured.
process.env.ALINEOD_BOARD_MAX_POSTS_PER_AGENT = "0";
process.env.ALINEOD_BOARD_MAX_POSTS_PER_RUN = "0";

const { emit } = await import("../src/engine/emit");
const { addPost, awaitPosts, listPosts } = await import("../src/engine/board");
const { rebuild } = await import("../src/state/projection");

const runId = "r_load";
emit(runId, null, "run.started", { runId, closeWhen: "explicit" });
const ids = Array.from({ length: agents }, (_, i) => `a_${i}`);
for (const id of ids) {
  const spec = { name: id, harness: "pi", model: "m" };
  emit(runId, id, "agent.spawned", {
    runId,
    parentAgentId: null,
    depth: 0,
    spawnIndex: 0,
    specName: id,
    spec,
  });
}

const text = "x".repeat(800);
const percentile = (times: number[], p: number) =>
  times.toSorted((a, b) => a - b)[Math.floor((times.length - 1) * p)]!.toFixed(2);

function send(i: number): number {
  const started = performance.now();
  // One post in ten names another agent.
  const mentions = i % 10 === 0 ? [ids[(i + 1) % agents]!] : [];
  addPost(runId, { agentId: ids[i % agents]!, channel: "general", text, mentions });
  return performance.now() - started;
}

const writes: number[] = [];
const started = performance.now();
for (let i = 0; i < posts; i++) {
  writes.push(send(i));
  // Let inbox delivery and timers run.
  if (i % 100 === 0) await Bun.sleep(0);
}
const seconds = (performance.now() - started) / 1000;
console.log(`${agents} agents, ${posts} posts`);
console.log(
  `write: ${Math.round(posts / seconds)} posts/s, p50 ${percentile(writes, 0.5)} ms, p99 ${percentile(writes, 0.99)} ms`,
);

const middle = listPosts(runId, { after: 0, limit: 1 }).next + posts / 2;
for (const [name, query] of [
  ["newest page", { limit: 20 }],
  ["cursor page", { after: Math.floor(middle), limit: 100 }],
  ["mentions", { after: 0, limit: 20, mentions: ids[1]! }],
  ["quiet channel", { after: 0, limit: 20, channel: "nobody" }],
] as const) {
  const times = Array.from({ length: 500 }, () => {
    const t = performance.now();
    listPosts(runId, query);
    return performance.now() - t;
  });
  console.log(`read ${name}: p50 ${percentile(times, 0.5)} ms, p99 ${percentile(times, 0.99)} ms`);
}

// Every agent waits for the next post, then one arrives.
const from = listPosts(runId, { limit: 1 }).next;
const waiting = ids.map(() => awaitPosts(runId, { after: from, limit: 20 }, 30_000));
const woke = performance.now();
send(1);
await Promise.all(waiting);
console.log(`wake ${agents} waiting readers: ${(performance.now() - woke).toFixed(1)} ms`);

const replay = performance.now();
rebuild();
console.log(`rebuild from the ledger: ${((performance.now() - replay) / 1000).toFixed(2)} s`);
console.log(`rss: ${Math.round(process.memoryUsage().rss / 1e6)} MB`);

rmSync(dir, { recursive: true, force: true });
process.exit(0);
