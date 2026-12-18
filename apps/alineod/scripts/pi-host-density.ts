/**
 * How many containers, and how much memory, the same Pi workload holds with the loop in the
 * sandbox (`ALINEOD_PI_LOOP=sandbox`) and with the loop in alineod (`host`).
 *
 *   NVIDIA_API_KEY=… bun apps/alineod/scripts/pi-host-density.ts [agents=6] [rounds=1]
 *
 * PI_VERSION sets the Pi release the sandbox loop installs (default 1.2.0, the NVIDIA pin). The
 * host loop runs the pi-ai that alineod depends on. MODES=sandbox or MODES=host runs one mode.
 *
 * For each mode it starts its own alineod (temp state, port 4640), warms the setup snapshot with
 * one agent, then runs two workloads of N agents started at once:
 *   think  every agent answers in prose and runs no tool
 *   tool   every agent runs one short command
 * While a workload runs it samples, once a second, the `sandbox-*` containers (count, and memory
 * from `docker stats`) and alineod's own resident memory. It reports container-seconds, the peaks,
 * the time each agent took to settle, and failures, then deletes the runs.
 *
 * Needs a local OpenSandbox (`alineo init`) and nothing else named `sandbox-*` running.
 */
import { $ } from "bun";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const N = Number(process.argv[2] ?? 6);
const ROUNDS = Number(process.argv[3] ?? 1);
const PI_VERSION = process.env.PI_VERSION ?? "1.2.0";
const MODES = (process.env.MODES?.split(",") ?? ["sandbox", "host"]) as Array<"sandbox" | "host">;
const PORT = 4640;
const BASE = `http://127.0.0.1:${PORT}`;
const REPO = resolve(import.meta.dir, "../../..");
const MODEL = { provider: "nvidia", id: "nvidia/nemotron-3.5-lightning-30b-a3b" };

if (!process.env.NVIDIA_API_KEY) throw new Error("NVIDIA_API_KEY is required");

const spec = (name: string) => ({
  name,
  // The sandbox loop installs this Pi release. The host loop ignores the version.
  harness: { id: "pi", version: PI_VERSION },
  model: MODEL,
  env: { NVIDIA_API_KEY: "${NVIDIA_API_KEY}" },
  resources: { cpu: "500m", memory: "1Gi" },
});

const PROMPTS = {
  think: (i: number) =>
    `In four sentences, explain one trade-off of running an AI agent's loop outside its sandbox. Variant ${i}. Do not use any tool.`,
  tool: (i: number) =>
    `Use bash to run: echo density-${i} . Then reply with exactly what it printed.`,
} as const;
type Workload = keyof typeof PROMPTS;

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(BASE + path, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (res.status >= 400) throw new Error(`${method} ${path} → ${res.status}: ${text}`);
  return (text ? JSON.parse(text) : null) as T;
}

/** Parses `docker stats` memory such as "153.2MiB" or "1.1GiB" into MiB. */
function mib(text: string): number {
  const m = /([\d.]+)\s*([KMG]i?B)/.exec(text);
  if (!m) return 0;
  const n = Number(m[1]);
  return m[2].startsWith("G") ? n * 1024 : m[2].startsWith("K") ? n / 1024 : n;
}

function rssMib(pid: number): number {
  try {
    const line = readFileSync(`/proc/${pid}/status`, "utf8").match(/VmRSS:\s+(\d+) kB/);
    return line ? Number(line[1]) / 1024 : 0;
  } catch {
    return 0;
  }
}

interface Sample {
  t: number;
  containers: number;
  sandboxMib: number;
  alineodMib: number;
}

async function sample(pid: number, t0: number): Promise<Sample> {
  const ids = (await $`docker ps -q --filter name=^sandbox-`.quiet().nothrow()).stdout
    .toString()
    .trim()
    .split("\n")
    .filter(Boolean);
  let sandboxMib = 0;
  if (ids.length > 0) {
    const out = (
      await $`docker stats --no-stream --format {{.MemUsage}} ${ids}`.quiet().nothrow()
    ).stdout.toString();
    for (const line of out.split("\n")) sandboxMib += mib(line.split("/")[0] ?? "");
  }
  return {
    t: (Date.now() - t0) / 1000,
    containers: ids.length,
    sandboxMib,
    alineodMib: rssMib(pid),
  };
}

async function startDaemon(loop: "sandbox" | "host", dir: string) {
  const proc = Bun.spawn(["bun", join(REPO, "apps/alineod/server.ts")], {
    cwd: REPO,
    env: {
      ...process.env,
      ALINEOD_PI_LOOP: loop,
      ALINEOD_PORT: String(PORT),
      ALINEOD_AGENT_PORT: String(PORT + 1),
      ALINEOD_AGENT_HOSTNAME: "127.0.0.1",
      ALINEOD_DB_PATH: join(dir, "alineod.db"),
      ALINEOD_SDK_LEDGER_PATH: join(dir, "sdk-ledger.db"),
      ALINEOD_WORK_DIR: join(dir, "work"),
      ALINEOD_MEMORY_DB_PATH: join(dir, "memory.db"),
      ALINEOD_PI_SESSIONS_PATH: join(dir, "pi-sessions.db"),
    },
    stdout: Bun.file(join(dir, "alineod.log")),
    stderr: Bun.file(join(dir, "alineod.err.log")),
  });
  for (let i = 0; i < 120; i++) {
    if ((await fetch(`${BASE}/health`).catch(() => null))?.ok) return proc;
    await Bun.sleep(500);
  }
  proc.kill();
  throw new Error(`alineod (${loop}) did not start: see ${dir}`);
}

async function settle(agentId: string, timeoutS = 600): Promise<{ outcome: string; at: number }> {
  const deadline = Date.now() + timeoutS * 1000;
  while (Date.now() < deadline) {
    const r = await api<{ state: string; outcome: string }>(
      "GET",
      `/agents/${agentId}/result?wait=20`,
    );
    if (r.state === "settled") return { outcome: r.outcome, at: Date.now() };
  }
  return { outcome: "timeout", at: Date.now() };
}

interface Result {
  mode: string;
  workload: Workload;
  agents: number;
  failed: number;
  containerSeconds: number;
  peakContainers: number;
  peakSandboxMib: number;
  alineodBaseMib: number;
  peakAlineodMib: number;
  /** From the agent's start to its sandbox, for agents that got one. */
  toSandboxMedianS: number | null;
  settleMedianS: number;
  settleMaxS: number;
  wallS: number;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? 0 : s[Math.floor((s.length - 1) / 2)];
};

function toSandboxS(dir: string, agentIds: string[]): number[] {
  const db = new Database(join(dir, "alineod.db"), { readonly: true });
  try {
    const out: number[] = [];
    for (const id of agentIds) {
      const row = db
        .query<{ spawned: number | null; provisioned: number | null }, [string]>(
          `SELECT (SELECT ts FROM ledger WHERE agent_id = ?1 AND event = 'agent.spawned') AS spawned,
                  (SELECT MIN(ts) FROM ledger WHERE agent_id = ?1 AND event = 'agent.provisioned') AS provisioned`,
        )
        .get(id);
      if (row?.spawned && row.provisioned) out.push((row.provisioned - row.spawned) / 1000);
    }
    return out;
  } finally {
    db.close();
  }
}

async function workload(
  mode: string,
  pid: number,
  dir: string,
  w: Workload,
  round: number,
): Promise<Result> {
  const alineodBaseMib = rssMib(pid);
  const t0 = Date.now();
  const samples: Sample[] = [];
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      samples.push(await sample(pid, t0));
      await Bun.sleep(1000);
    }
  })();

  const runs = await Promise.all(
    Array.from({ length: N }, (_, i) =>
      api<{ runId: string; rootAgentId: string }>("POST", "/runs", {
        spec: spec(`density-${w}-${round}-${i}`),
        prompt: PROMPTS[w](i),
      }),
    ),
  );
  const ends = await Promise.all(runs.map((r) => settle(r.rootAgentId)));
  const wallS = (Date.now() - t0) / 1000;
  sampling = false;
  await sampler;

  // Container-seconds over the workload: each sample counts for the time until the next.
  let containerSeconds = 0;
  for (let i = 0; i < samples.length; i++) {
    const next = i + 1 < samples.length ? samples[i + 1].t : wallS;
    containerSeconds += samples[i].containers * Math.max(0, next - samples[i].t);
  }
  const settleS = ends.map((e) => (e.at - t0) / 1000);
  const toSandbox = toSandboxS(
    dir,
    runs.map((r) => r.rootAgentId),
  );

  for (const r of runs) await api("DELETE", `/runs/${r.runId}`).catch(() => {});
  for (let i = 0; i < 60; i++) {
    if ((await sample(pid, t0)).containers === 0) break;
    await Bun.sleep(1000);
  }

  return {
    mode,
    workload: w,
    agents: N,
    failed: ends.filter((e) => e.outcome !== "success").length,
    containerSeconds: Math.round(containerSeconds),
    peakContainers: Math.max(0, ...samples.map((s) => s.containers)),
    peakSandboxMib: Math.round(Math.max(0, ...samples.map((s) => s.sandboxMib))),
    alineodBaseMib: Math.round(alineodBaseMib),
    peakAlineodMib: Math.round(Math.max(alineodBaseMib, ...samples.map((s) => s.alineodMib))),
    toSandboxMedianS: toSandbox.length === 0 ? null : Math.round(median(toSandbox) * 10) / 10,
    settleMedianS: Math.round(median(settleS) * 10) / 10,
    settleMaxS: Math.round(Math.max(...settleS) * 10) / 10,
    wallS: Math.round(wallS * 10) / 10,
  };
}

const leftover = (await $`docker ps -q --filter name=^sandbox-`.quiet()).stdout.toString().trim();
if (leftover) throw new Error("other sandbox-* containers are running: stop them first");

const results: Result[] = [];
console.log(`agents ${N}, rounds ${ROUNDS}, sandbox-loop Pi ${PI_VERSION}, model ${MODEL.id}`);
for (const mode of MODES) {
  const dir = mkdtempSync(join(tmpdir(), `pi-host-density-${mode}-`));
  const proc = await startDaemon(mode, dir);
  try {
    console.log(`[${mode}] warming the setup snapshot`);
    const warm = await api<{ runId: string; rootAgentId: string }>("POST", "/runs", {
      spec: spec(`density-warm`),
      prompt: PROMPTS.tool(0),
    });
    const w = await settle(warm.rootAgentId);
    await api("DELETE", `/runs/${warm.runId}`).catch(() => {});
    if (w.outcome !== "success") throw new Error(`[${mode}] warm-up ended with ${w.outcome}`);
    await Bun.sleep(5000);
    for (let round = 0; round < ROUNDS; round++) {
      for (const wl of ["think", "tool"] as const) {
        const r = await workload(mode, proc.pid, dir, wl, round);
        results.push(r);
        console.log(JSON.stringify(r));
      }
    }
  } finally {
    proc.kill();
    await proc.exited;
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log(
  "\nmode     workload agents failed ctr-s peak-ctr sandbox-MiB alineod-MiB(base→peak) to-sandbox settle-med settle-max",
);
for (const r of results) {
  console.log(
    [
      r.mode.padEnd(8),
      r.workload.padEnd(8),
      String(r.agents).padStart(6),
      String(r.failed).padStart(6),
      String(r.containerSeconds).padStart(5),
      String(r.peakContainers).padStart(8),
      String(r.peakSandboxMib).padStart(11),
      `${r.alineodBaseMib}→${r.peakAlineodMib}`.padStart(22),
      (r.toSandboxMedianS === null ? "-" : `${r.toSandboxMedianS}s`).padStart(10),
      `${r.settleMedianS}s`.padStart(10),
      `${r.settleMaxS}s`.padStart(10),
    ].join(" "),
  );
}
