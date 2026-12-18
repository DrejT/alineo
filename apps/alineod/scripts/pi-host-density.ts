/**
 * How many containers, and how much memory, the same Pi workload holds with the loop in the
 * sandbox (`ALINEOD_PI_LOOP=sandbox`) and with the loop in alineod (`host`).
 *
 *   NVIDIA_API_KEY=… bun apps/alineod/scripts/pi-host-density.ts [agents=6] [rounds=1]
 *
 * PI_VERSION sets the Pi release the sandbox loop installs (default 1.2.0, the NVIDIA pin). The
 * host loop runs the pi-ai that alineod depends on. MODES=sandbox or MODES=host runs one mode.
 *
 * STEPS_SANDBOX / STEPS_HOST (for example "6,12") run several agent counts per mode, in place of
 * [agents]. ALINEOD_IMAGE runs alineod from that image (host network, loopback only, as the
 * calling user) instead of this checkout; ALINEO_SERVER_URL then names the OpenSandbox. A step
 * stops early when the host's available memory falls below MIN_FREE_MIB (default 300), so the
 * run cannot push the machine into the OOM killer, and no larger step runs.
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
const IMAGE = process.env.ALINEOD_IMAGE;
const CONTAINER = "pi-host-density-alineod";
const MIN_FREE_MIB = Number(process.env.MIN_FREE_MIB ?? 300);
const steps = (name: string): number[] => process.env[name]?.split(",").map(Number) ?? [N];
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
  /** MemTotal - MemAvailable of the whole host. */
  hostUsedMib: number;
  hostFreeMib: number;
  containers: number;
  sandboxMib: number;
  alineodMib: number;
}

function hostMem(): { used: number; free: number } {
  const info = readFileSync("/proc/meminfo", "utf8");
  const kb = (key: string) => Number(new RegExp(`${key}:\\s+(\\d+) kB`).exec(info)?.[1] ?? 0);
  return { used: (kb("MemTotal") - kb("MemAvailable")) / 1024, free: kb("MemAvailable") / 1024 };
}

/** alineod's memory: its process here, or its container with ALINEOD_IMAGE. */
async function daemonMib(pid: number): Promise<number> {
  if (!IMAGE) return rssMib(pid);
  const out = (
    await $`docker stats --no-stream --format {{.MemUsage}} ${CONTAINER}`.quiet().nothrow()
  ).stdout.toString();
  return mib(out.split("/")[0] ?? "");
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
  const host = hostMem();
  return {
    t: (Date.now() - t0) / 1000,
    hostUsedMib: host.used,
    hostFreeMib: host.free,
    containers: ids.length,
    sandboxMib,
    alineodMib: await daemonMib(pid),
  };
}

interface Daemon {
  pid: number;
  stop(): Promise<void>;
}

async function startDaemon(loop: "sandbox" | "host", dir: string): Promise<Daemon> {
  if (IMAGE) return startContainer(loop, dir);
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
    if ((await fetch(`${BASE}/health`).catch(() => null))?.ok) {
      return {
        pid: proc.pid,
        stop: async () => {
          proc.kill();
          await proc.exited;
        },
      };
    }
    await Bun.sleep(500);
  }
  proc.kill();
  throw new Error(`alineod (${loop}) did not start: see ${dir}`);
}

/** alineod from ALINEOD_IMAGE, on the host network, listening on loopback only. */
async function startContainer(loop: "sandbox" | "host", dir: string): Promise<Daemon> {
  if (!IMAGE) throw new Error("ALINEOD_IMAGE is not set");
  await $`docker rm -f ${CONTAINER}`.quiet().nothrow();
  const env: Record<string, string> = {
    ALINEOD_PI_LOOP: loop,
    ALINEOD_PORT: String(PORT),
    ALINEOD_HOSTNAME: "127.0.0.1",
    ALINEOD_AGENT_PORT: String(PORT + 1),
    ALINEOD_AGENT_HOSTNAME: "127.0.0.1",
    ALINEOD_DB_PATH: "/data/alineod.db",
    ALINEOD_SDK_LEDGER_PATH: "/data/sdk-ledger.db",
    ALINEOD_WORK_DIR: "/data/work",
    ALINEOD_MEMORY_DB_PATH: "/data/memory.db",
    ALINEOD_PI_SESSIONS_PATH: "/data/pi-sessions.db",
    ALINEO_SERVER_URL: process.env.ALINEO_SERVER_URL ?? "http://127.0.0.1:8080",
    ALINEO_USE_SERVER_PROXY: "true",
    NVIDIA_API_KEY: process.env.NVIDIA_API_KEY ?? "",
  };
  const flags = Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
  const user = `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`;
  await $`docker run -d --name ${CONTAINER} --network host --user ${user} -v ${dir}:/data ${flags} ${IMAGE}`.quiet();
  const stop = async () => {
    await $`docker rm -f ${CONTAINER}`.quiet().nothrow();
  };
  for (let i = 0; i < 240; i++) {
    if ((await fetch(`${BASE}/health`).catch(() => null))?.ok) return { pid: 0, stop };
    await Bun.sleep(500);
  }
  await $`docker logs ${CONTAINER}`.nothrow();
  await stop();
  throw new Error(`alineod (${loop}) from ${IMAGE} did not start`);
}

async function settle(agentId: string, timeoutS = 1200): Promise<{ outcome: string; at: number }> {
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
  hostBaseMib: number;
  peakHostUsedMib: number;
  /** The step stopped early because the host ran low on memory. */
  memoryGuard: boolean;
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
  n: number,
): Promise<Result> {
  const alineodBaseMib = await daemonMib(pid);
  const hostBaseMib = hostMem().used;
  let memoryGuard = false;
  const t0 = Date.now();
  const samples: Sample[] = [];
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      const s = await sample(pid, t0);
      samples.push(s);
      if (s.hostFreeMib < MIN_FREE_MIB) memoryGuard = true;
      await Bun.sleep(1000);
    }
  })();

  const runs = await Promise.all(
    Array.from({ length: n }, (_, i) =>
      api<{ runId: string; rootAgentId: string }>("POST", "/runs", {
        spec: spec(`density-${w}-${round}-${i}`),
        prompt: PROMPTS[w](i),
      }),
    ),
  );
  const guarded = (async () => {
    // Ends with the workload too: a loop left waiting keeps the script from exiting.
    while (!memoryGuard && sampling) await Bun.sleep(500);
    return runs.map(() => ({ outcome: "memory-guard", at: Date.now() }));
  })();
  const ends = await Promise.race([Promise.all(runs.map((r) => settle(r.rootAgentId))), guarded]);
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
    agents: n,
    failed: ends.filter((e) => e.outcome !== "success").length,
    containerSeconds: Math.round(containerSeconds),
    peakContainers: Math.max(0, ...samples.map((s) => s.containers)),
    peakSandboxMib: Math.round(Math.max(0, ...samples.map((s) => s.sandboxMib))),
    alineodBaseMib: Math.round(alineodBaseMib),
    peakAlineodMib: Math.round(Math.max(alineodBaseMib, ...samples.map((s) => s.alineodMib))),
    hostBaseMib: Math.round(hostBaseMib),
    peakHostUsedMib: Math.round(Math.max(hostBaseMib, ...samples.map((s) => s.hostUsedMib))),
    memoryGuard,
    toSandboxMedianS: toSandbox.length === 0 ? null : Math.round(median(toSandbox) * 10) / 10,
    settleMedianS: Math.round(median(settleS) * 10) / 10,
    settleMaxS: Math.round(Math.max(...settleS) * 10) / 10,
    wallS: Math.round(wallS * 10) / 10,
  };
}

const leftover = (await $`docker ps -q --filter name=^sandbox-`.quiet()).stdout.toString().trim();
if (leftover) throw new Error("other sandbox-* containers are running: stop them first");

const results: Result[] = [];
console.log(
  `rounds ${ROUNDS}, sandbox-loop Pi ${PI_VERSION}, model ${MODEL.id}, alineod ${IMAGE ?? "this checkout"}`,
);
for (const mode of MODES) {
  const dir = mkdtempSync(join(tmpdir(), `pi-host-density-${mode}-`));
  const daemon = await startDaemon(mode, dir);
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
    step: for (const n of steps(mode === "sandbox" ? "STEPS_SANDBOX" : "STEPS_HOST")) {
      for (let round = 0; round < ROUNDS; round++) {
        for (const wl of ["think", "tool"] as const) {
          const r = await workload(mode, daemon.pid, dir, wl, round, n);
          results.push(r);
          console.log(JSON.stringify(r));
          if (r.memoryGuard) {
            console.log(`[${mode}] ${n} agents: host memory fell below ${MIN_FREE_MIB} MiB`);
            break step;
          }
        }
      }
    }
  } finally {
    await daemon.stop();
    rmSync(dir, { recursive: true, force: true });
  }
}

console.log(
  "\nmode     workload agents failed ctr-s peak-ctr sandbox-MiB alineod-MiB(base→peak) host-MiB(base→peak) to-sandbox settle-med settle-max guard",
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
      `${r.hostBaseMib}→${r.peakHostUsedMib}`.padStart(19),
      (r.toSandboxMedianS === null ? "-" : `${r.toSandboxMedianS}s`).padStart(10),
      `${r.settleMedianS}s`.padStart(10),
      `${r.settleMaxS}s`.padStart(10),
      r.memoryGuard ? "STOPPED" : "",
    ].join(" "),
  );
}
