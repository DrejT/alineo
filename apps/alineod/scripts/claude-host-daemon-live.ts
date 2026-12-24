/**
 * alineod with `ALINEOD_LOOP=host` and a Claude Code agent, live, through its HTTP API. Starts its
 * own alineod on a separate port with its own state, so it can kill and restart it.
 *
 *   1. no sandbox   a turn that calls no tool settles with no sandbox made
 *   2. lazy         the next turn's tool call makes the sandbox, and records it
 *   3. no key       the sandbox's env has no model credential, and the `claude` process has no daemon env
 *   4. files        Write, Read and Edit work in the sandbox
 *   5. restart      alineod is killed (-9) while a command runs; the turn reads on
 *   6. spawn        a child forks its parent's sandbox and reads the parent's file
 *   7. pause        a pause during a command holds the turn; the resume finishes it
 *   8. delete       deleting the runs closes every sandbox and drops the stored sessions
 *
 * From the repo root, with a local OpenSandbox (`alineo init`) and a Claude credential in the
 * environment (`CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`):
 *   bun apps/alineod/scripts/claude-host-daemon-live.ts
 */
import { Database } from "bun:sqlite";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { $ } from "bun";

const PORT = Number(process.env.VERIFY_PORT ?? 4620);
const BASE = `http://127.0.0.1:${PORT}`;
const DIR = join(tmpdir(), `claude-host-daemon-live-${process.pid}`);
const REPO_ROOT = resolve(import.meta.dir, "../../..");
const MODEL = process.env.VERIFY_MODEL ?? "claude-sonnet-5-6";
const KEY = process.env.CLAUDE_CODE_OAUTH_TOKEN ? "CLAUDE_CODE_OAUTH_TOKEN" : "ANTHROPIC_API_KEY";

if (!process.env[KEY]) {
  console.error("Set CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY");
  process.exit(2);
}
mkdirSync(DIR, { recursive: true });

const t0 = Date.now();
const log = (...a: unknown[]) => console.log(`[+${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, detail = "") => {
  results.push([name, ok, detail]);
  log(`${ok ? "pass" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};

let daemon: ReturnType<typeof Bun.spawn> | undefined;
let starts = 0;

async function startDaemon(): Promise<void> {
  const label = `daemon-${++starts}`;
  daemon = Bun.spawn(["bun", join(REPO_ROOT, "apps/alineod/server.ts")], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ALINEOD_PORT: String(PORT),
      ALINEOD_AGENT_PORT: String(PORT + 1),
      // The agent API as a sandbox on the Docker bridge sees it, for `alineo spawn` in a sandbox.
      ALINEOD_AGENT_URL: `http://172.17.0.1:${PORT + 1}`,
      ALINEOD_DB_PATH: join(DIR, "alineod.db"),
      ALINEOD_SDK_LEDGER_PATH: join(DIR, "sdk-ledger.db"),
      ALINEOD_WORK_DIR: join(DIR, "work"),
      ALINEOD_MEMORY_DB_PATH: join(DIR, "memory.db"),
      ALINEOD_LOOP: "host",
      ALINEOD_LEASE_TTL_MS: "1000",
    },
    stdout: Bun.file(join(DIR, `${label}.log`)),
    stderr: Bun.file(join(DIR, `${label}.err.log`)),
  });
  for (let i = 0; i < 240; i++) {
    try {
      if ((await fetch(`${BASE}/health`)).ok) return;
    } catch {
      /* not up yet */
    }
    await Bun.sleep(500);
  }
  throw new Error(`alineod did not start; see ${DIR}/${label}.err.log`);
}

async function killDaemon(): Promise<void> {
  daemon?.kill(9);
  await daemon?.exited;
  daemon = undefined;
}

async function api<T = Record<string, unknown>>(method: string, path: string, body?: unknown) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

const spec = (name: string) => ({
  name,
  harness: "claude-code",
  model: { provider: "anthropic", id: MODEL },
  env: { [KEY]: `\${${KEY}}`, MARKER_VAR: "marker-value" },
  checkpoint: true,
  spawnDepth: 2,
});

type Agent = { state: string; sandboxId: string | null; outcome: string | null };
const agent = (id: string) => api<Agent>("GET", `/agents/${id}`);

async function result(id: string, seconds = 200): Promise<{ outcome: string; result: string }> {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    const r = await api<{ state: string; outcome: string; result: string | null }>(
      "GET",
      `/agents/${id}/result?wait=20`,
    );
    if (r.state === "settled") return { outcome: r.outcome, result: r.result ?? "" };
  }
  throw new Error(`agent ${id} did not settle`);
}

async function until(what: string, test: () => Promise<boolean>, seconds = 120): Promise<void> {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    if (await test()) return;
    await Bun.sleep(300);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const sandboxExec = async (sandboxId: string, cmd: string) =>
  (await $`docker exec sandbox-${sandboxId} sh -c ${cmd}`.quiet().nothrow()).stdout.toString();
const exists = async (sandboxId: string) =>
  (await $`docker ps -q --filter name=sandbox-${sandboxId}`.quiet()).stdout.toString().trim() !==
  "";

const runs: string[] = [];
const sandboxes = new Set<string>();

try {
  await startDaemon();

  // 1 + 2: no sandbox until a tool runs.
  const lazy = await api<{ runId: string; rootAgentId: string }>("POST", "/runs", {
    spec: spec("lazy"),
    prompt: "Reply with exactly the word: ready. Do not use any tool.",
  });
  runs.push(lazy.runId);
  {
    const first = await result(lazy.rootAgentId);
    const a = await agent(lazy.rootAgentId);
    check(
      "a turn with no tool call settles with no sandbox",
      first.outcome === "success" && a.sandboxId === null,
      `outcome ${first.outcome}, answer ${JSON.stringify(first.result.slice(0, 40))}, sandbox ${a.sandboxId}`,
    );
    await api("POST", `/agents/${lazy.rootAgentId}/prompt`, {
      text: "Use the Bash tool to run: echo lazy-proof > /workspace/lazy.txt && cat /workspace/lazy.txt. Then reply with the file's content.",
    });
    await until(
      "the second turn to end",
      async () => (await agent(lazy.rootAgentId)).state === "done",
      200,
    );
    const b = await agent(lazy.rootAgentId);
    if (b.sandboxId) sandboxes.add(b.sandboxId);
    const file = b.sandboxId ? await sandboxExec(b.sandboxId, "cat /workspace/lazy.txt") : "";
    check(
      "the first tool call makes the sandbox and records it",
      b.sandboxId !== null && file.includes("lazy-proof") && b.outcome === "success",
      `sandbox ${b.sandboxId}, outcome ${b.outcome}`,
    );
    const transcript = await api<{
      turns: Array<{ messages: Array<{ role: string; text?: string }> }>;
    }>("GET", `/agents/${lazy.rootAgentId}/transcript`);
    const said = transcript.turns.flatMap((t) => t.messages);
    check(
      "the transcript has each turn's messages, with the command's output",
      said.some((m) => (m.text ?? "").includes("lazy-proof")) &&
        said.some((m) => m.role === "assistant"),
      `messages ${said.length}`,
    );
  }

  // 3: the credential stays in alineod.
  {
    const sandboxId = (await agent(lazy.rootAgentId)).sandboxId!;
    const inside = await sandboxExec(sandboxId, "env");
    const value = process.env[KEY]!;
    check(
      "the model credential is not in the sandbox's env",
      !inside.includes(value) && !inside.includes(KEY),
      `credential name in sandbox env: ${inside.includes(KEY)}`,
    );
    await api("POST", `/agents/${lazy.rootAgentId}/prompt`, {
      text: `Use the Bash tool to run exactly: echo "marker=$MARKER_VAR credential=\${${KEY}:-none}" . Reply with what it printed.`,
    });
    await until(
      "the turn to end",
      async () => (await agent(lazy.rootAgentId)).state === "done",
      200,
    );
    const end = await result(lazy.rootAgentId);
    check(
      "a command sees the agent's own env and not the model credential",
      end.result.includes("marker=marker-value") &&
        end.result.includes("credential=none") &&
        !end.result.includes(value),
      JSON.stringify(end.result.slice(0, 80)),
    );
    const procs = (await $`ps -eo args`.quiet().nothrow()).stdout.toString();
    check("no process carries the credential on its command line", !procs.includes(value));
  }

  // 4: files.
  {
    await api("POST", `/agents/${lazy.rootAgentId}/prompt`, {
      text: "Use the Write tool to create /workspace/f.txt with the two lines alpha and beta. Then use the Edit tool to change alpha to gamma. Then use the Read tool on it. Reply with the file's content on one line.",
    });
    await until(
      "the turn to end",
      async () => (await agent(lazy.rootAgentId)).state === "done",
      200,
    );
    const sandboxId = (await agent(lazy.rootAgentId)).sandboxId!;
    const file = await sandboxExec(sandboxId, "cat /workspace/f.txt");
    check(
      "Write, Edit and Read work in the sandbox",
      file.trim().split("\n").join(",") === "gamma,beta",
      JSON.stringify(file),
    );
  }

  // 5: kill alineod while a command runs.
  let parent: { runId: string; rootAgentId: string; sandboxId: string } | undefined;
  {
    const run = await api<{ runId: string; rootAgentId: string }>("POST", "/runs", {
      spec: spec("restart"),
      prompt:
        "Use the Bash tool to run exactly this one command: echo run >> /workspace/runs.txt; sleep 12; echo finished > /workspace/done.txt . Then reply with the word: over.",
    });
    runs.push(run.runId);
    await until("the sandbox", async () => (await agent(run.rootAgentId)).sandboxId !== null, 200);
    const sandboxId = (await agent(run.rootAgentId)).sandboxId!;
    sandboxes.add(sandboxId);
    await until(
      "the command to start",
      async () =>
        (await sandboxExec(sandboxId, "cat /workspace/runs.txt 2>/dev/null")).includes("run"),
      120,
    );
    await killDaemon();
    log("killed alineod during the command");
    await Bun.sleep(2000);
    await startDaemon();
    const end = await result(run.rootAgentId, 300);
    const ran = (await sandboxExec(sandboxId, "cat /workspace/runs.txt")).trim().split("\n");
    const done = await sandboxExec(sandboxId, "cat /workspace/done.txt 2>/dev/null");
    const a = await agent(run.rootAgentId);
    check(
      "after a kill -9 the turn reads on and ends",
      end.outcome === "success" && a.sandboxId === sandboxId,
      `outcome ${end.outcome}, runs of the command ${ran.length}, done file ${JSON.stringify(done.trim())}, answer ${JSON.stringify(end.result.slice(0, 60))}`,
    );
    parent = { ...run, sandboxId };
  }

  // 6: a child forks its parent's sandbox.
  {
    const child = await api<{ agentId: string }>("POST", `/runs/${parent.runId}/agents`, {
      parentAgentId: parent.rootAgentId,
      spec: spec("child"),
      prompt: "Use the Bash tool to run: cat /workspace/runs.txt . Reply with what it printed.",
    });
    const end = await result(child.agentId);
    const c = await agent(child.agentId);
    if (c.sandboxId) sandboxes.add(c.sandboxId);
    check(
      "a child forks its parent's sandbox and sees its files",
      end.outcome === "success" &&
        c.sandboxId !== null &&
        c.sandboxId !== parent.sandboxId &&
        end.result.includes("run"),
      `child sandbox ${c.sandboxId}, answer ${JSON.stringify(end.result.slice(0, 60))}`,
    );
  }

  // 7: pause during a command.
  {
    const run = await api<{ runId: string; rootAgentId: string }>("POST", "/runs", {
      spec: spec("pause"),
      prompt:
        "Use the Bash tool to run exactly: sleep 6; echo paused-ok > /workspace/p.txt; cat /workspace/p.txt . Then reply with what it printed.",
    });
    runs.push(run.runId);
    await until("the sandbox", async () => (await agent(run.rootAgentId)).sandboxId !== null, 200);
    const sandboxId = (await agent(run.rootAgentId)).sandboxId!;
    sandboxes.add(sandboxId);
    await api("POST", `/agents/${run.rootAgentId}/pause`, {});
    const paused = (await agent(run.rootAgentId)).state;
    await Bun.sleep(12_000);
    const during = await api<{ state: string }>("GET", `/agents/${run.rootAgentId}/result`);
    await api("POST", `/agents/${run.rootAgentId}/resume`, {});
    const end = await result(run.rootAgentId);
    check(
      "a pause holds the turn and the resume finishes it",
      paused === "paused" &&
        during.state === "pending" &&
        end.outcome === "success" &&
        end.result.includes("paused-ok"),
      `state ${paused}, while paused ${during.state}, answer ${JSON.stringify(end.result.slice(0, 40))}`,
    );
  }

  // 8: delete every run.
  {
    for (const runId of runs) await api("DELETE", `/runs/${runId}`);
    // OpenSandbox removes a closed container in the background.
    let left: string[] = [...sandboxes];
    for (let i = 0; i < 30 && left.length > 0; i++) {
      await Bun.sleep(1000);
      const still: string[] = [];
      for (const id of left) if (await exists(id)) still.push(id);
      left = still;
    }
    const kept = (await $`ls ${join(DIR, "work", "claude")}`.quiet().nothrow()).stdout
      .toString()
      .trim();
    check(
      "deleting the runs closes every sandbox and drops every stored session",
      left.length === 0 && kept === "",
      `sandboxes left ${left.length}, stored sessions ${JSON.stringify(kept)}`,
    );
  }
} catch (err) {
  check("the run finished without an error", false, String(err));
} finally {
  await killDaemon();
  for (const id of sandboxes) await $`docker rm -f sandbox-${id}`.quiet().nothrow();
}

const failed = results.filter(([, ok]) => !ok);
console.log(`\n${results.length - failed.length}/${results.length} passed; logs in ${DIR}`);
process.exit(failed.length === 0 ? 0 : 1);
