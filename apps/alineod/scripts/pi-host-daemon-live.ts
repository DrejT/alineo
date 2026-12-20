/**
 * alineod with `ALINEOD_PI_LOOP=host`, live, through its HTTP API. Starts its own alineod on a
 * separate port with its own state, so it can kill and restart it.
 *
 *   1. no sandbox   a turn that calls no tool settles with no sandbox made
 *   2. lazy         the next turn's tool call makes the sandbox, and records it
 *   3. restart      alineod is killed (-9) while a command runs; after the restart the turn reads
 *                   on, and the command ran once
 *   4. spawn        a child forks its parent's sandbox and reads the parent's file
 *   5. pause        a pause during a command holds the turn; the resume finishes it
 *   6. lost         the container is removed during a command; the model is told, and the next
 *                   tool call runs in a new sandbox (on the agent's volumes)
 *   8. self-spawn   the agent runs `alineo spawn self` in its sandbox; the child runs in alineod too
 *   9. waitFor      children of a parent with no sandbox; a waiting child gets its inputs lazily
 *   7. delete       deleting the runs closes every sandbox and drops the stored conversations
 *
 * From the repo root, with a local OpenSandbox (`alineo init`) and NVIDIA_API_KEY set:
 *   bun apps/alineod/scripts/pi-host-daemon-live.ts
 */
import { Database } from "bun:sqlite";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { $ } from "bun";

const PORT = Number(process.env.VERIFY_PORT ?? 4620);
const BASE = `http://127.0.0.1:${PORT}`;
const DIR = join(tmpdir(), `pi-host-daemon-live-${process.pid}`);
const REPO_ROOT = resolve(import.meta.dir, "../../..");
const MODEL = process.env.VERIFY_MODEL ?? "nvidia/nemotron-3.5-lightning-30b-a3b";

if (!process.env.NVIDIA_API_KEY) {
  console.error("NVIDIA_API_KEY is not set");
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
      ALINEOD_PI_SESSIONS_PATH: join(DIR, "pi-sessions.db"),
      ALINEOD_PI_LOOP: "host",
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
  harness: "pi",
  model: { provider: "nvidia", id: MODEL },
  env: { NVIDIA_API_KEY: "${NVIDIA_API_KEY}" },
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
  {
    const run = await api<{ runId: string; rootAgentId: string }>("POST", "/runs", {
      spec: spec("lazy"),
      prompt: "Reply with exactly the word: ready. Do not use any tool.",
    });
    runs.push(run.runId);
    const first = await result(run.rootAgentId);
    const a = await agent(run.rootAgentId);
    check(
      "a turn with no tool call settles with no sandbox",
      first.outcome === "success" && a.sandboxId === null,
      `outcome ${first.outcome}, answer ${JSON.stringify(first.result.slice(0, 40))}, sandbox ${a.sandboxId}`,
    );
    await api("POST", `/agents/${run.rootAgentId}/prompt`, {
      text: "Use bash to run: echo lazy-proof > /workspace/lazy.txt && cat /workspace/lazy.txt. Then reply with the file's content.",
    });
    await until(
      "the second turn to end",
      async () => (await agent(run.rootAgentId)).state === "done",
      200,
    );
    const b = await agent(run.rootAgentId);
    if (b.sandboxId) sandboxes.add(b.sandboxId);
    const file = b.sandboxId ? await sandboxExec(b.sandboxId, "cat /workspace/lazy.txt") : "";
    check(
      "the first tool call makes the sandbox and records it",
      b.sandboxId !== null && file.includes("lazy-proof") && b.outcome === "success",
      `sandbox ${b.sandboxId}, outcome ${b.outcome}`,
    );
    // The transcript is read from each turn's `agent_end`. Under the host adapter's own id
    // those carried no messages, and every host agent's transcript was empty.
    const transcript = await api<{
      turns: Array<{ messages: Array<{ role: string; text?: string }> }>;
    }>("GET", `/agents/${run.rootAgentId}/transcript`);
    const said = transcript.turns.flatMap((t) => t.messages);
    check(
      "the transcript has each turn's messages, with the command's output",
      said.some((m) => m.role === "tool" && (m.text ?? "").includes("lazy-proof")) &&
        said.some((m) => m.role === "assistant"),
      `messages ${said.length}`,
    );
  }

  // 3: kill alineod while a command runs.
  let parent: { runId: string; rootAgentId: string; sandboxId: string } | undefined;
  {
    const run = await api<{ runId: string; rootAgentId: string }>("POST", "/runs", {
      spec: spec("restart"),
      prompt:
        "Use bash to run exactly this one command: echo run >> /workspace/runs.txt; sleep 12; echo finished > /workspace/done.txt . Then reply with the word: over.",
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
    const end = await result(run.rootAgentId, 240);
    const ran = (await sandboxExec(sandboxId, "cat /workspace/runs.txt")).trim().split("\n");
    const done = await sandboxExec(sandboxId, "cat /workspace/done.txt 2>/dev/null");
    const a = await agent(run.rootAgentId);
    check(
      "after a kill -9 the turn reads on and the command ran once",
      end.outcome === "success" &&
        ran.length === 1 &&
        done.includes("finished") &&
        a.sandboxId === sandboxId,
      `outcome ${end.outcome}, runs ${ran.length}, answer ${JSON.stringify(end.result.slice(0, 40))}`,
    );
    parent = { ...run, sandboxId };
  }

  // 4: a child forks its parent's sandbox.
  {
    const child = await api<{ agentId: string }>("POST", `/runs/${parent.runId}/agents`, {
      parentAgentId: parent.rootAgentId,
      spec: spec("child"),
      prompt: "Use bash to run: cat /workspace/done.txt . Reply with what it printed.",
    });
    const end = await result(child.agentId);
    const c = await agent(child.agentId);
    if (c.sandboxId) sandboxes.add(c.sandboxId);
    check(
      "a child forks its parent's sandbox and sees its files",
      end.outcome === "success" &&
        c.sandboxId !== null &&
        c.sandboxId !== parent.sandboxId &&
        end.result.includes("finished"),
      `child sandbox ${c.sandboxId}, answer ${JSON.stringify(end.result.slice(0, 60))}`,
    );
  }

  // 5: pause during a command.
  {
    const run = await api<{ runId: string; rootAgentId: string }>("POST", "/runs", {
      spec: spec("pause"),
      prompt:
        "Use bash to run exactly: sleep 6; echo paused-ok > /workspace/p.txt; cat /workspace/p.txt . Then reply with what it printed.",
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

  // 6: the container is removed while a command runs.
  {
    const run = await api<{ runId: string; rootAgentId: string }>("POST", "/runs", {
      spec: spec("lost"),
      prompt: "Use bash to run: sleep 30 . Then reply with what the tool returned, in one line.",
    });
    runs.push(run.runId);
    await until("the sandbox", async () => (await agent(run.rootAgentId)).sandboxId !== null, 200);
    const lost = (await agent(run.rootAgentId)).sandboxId!;
    sandboxes.add(lost);
    await Bun.sleep(3000);
    await $`docker rm -f sandbox-${lost}`.quiet();
    const first = await result(run.rootAgentId, 240);
    await api("POST", `/agents/${run.rootAgentId}/prompt`, {
      text: "Use bash to run: echo second > /workspace/s.txt && cat /workspace/s.txt . Then reply with what it printed.",
    });
    await until(
      "the second turn to end",
      async () => (await agent(run.rootAgentId)).state === "done",
      200,
    );
    const a = await agent(run.rootAgentId);
    if (a.sandboxId) sandboxes.add(a.sandboxId);
    const file = a.sandboxId ? await sandboxExec(a.sandboxId, "cat /workspace/s.txt") : "";
    const db = new Database(join(DIR, "alineod.db"), { readonly: true });
    const restored = db
      .query<{ n: number }, [string]>(
        "SELECT COUNT(*) AS n FROM ledger WHERE agent_id = ? AND event = 'agent.restored'",
      )
      .get(run.rootAgentId)!.n;
    const told = db
      .query<{ n: number }, [string]>(
        "SELECT COUNT(*) AS n FROM ledger WHERE agent_id = ? AND event = 'tool.ended' AND payload LIKE '%sandbox was replaced%'",
      )
      .get(run.rootAgentId)!.n;
    db.close();
    check(
      "a container removed during a command: the model is told, and the next tool call gets a new sandbox",
      told === 1 &&
        a.outcome === "success" &&
        a.sandboxId !== null &&
        a.sandboxId !== lost &&
        file.includes("second") &&
        restored === 1,
      `first turn ${first.outcome}, new sandbox ${a.sandboxId}, restored events ${restored}`,
    );
  }

  // 8: the agent spawns its own child with `alineo spawn` in its sandbox.
  {
    const child = { ...spec("kid"), checkpoint: false };
    const run = await api<{ runId: string; rootAgentId: string }>("POST", "/runs", {
      spec: {
        ...spec("parent-spawns"),
        setup: [
          // alineo-cli runs as `#!/usr/bin/env bun`, and node:22 has no Bun: every spec that
          // spawns children installs it, as examples/rlm-master/agents/master.json does.
          {
            name: "bun",
            run: "curl -fsSL https://bun.sh/install | bash && ln -sf /root/.bun/bin/bun /usr/local/bin/bun",
          },
          { name: "cli", run: "npm install -g alineo-cli" },
          {
            name: "child-spec",
            run: `printf '%s' '${JSON.stringify(child)}' > /opt/child.json`,
          },
        ],
      },
      prompt:
        'Use bash to run exactly: alineo spawn self /opt/child.json --prompt "Reply with exactly the word: kid-ok" --json . Then reply with the child\'s answer.',
    });
    runs.push(run.runId);
    const end = await result(run.rootAgentId, 600);
    const root = await agent(run.rootAgentId);
    if (root.sandboxId) sandboxes.add(root.sandboxId);
    const members = await api<{ agents: Array<{ agentId: string; parentAgentId: string | null }> }>(
      "GET",
      `/runs/${run.runId}`,
    );
    const kids = members.agents.filter((a) => a.parentAgentId === run.rootAgentId);
    for (const k of kids) {
      const a = await agent(k.agentId);
      if (a.sandboxId) sandboxes.add(a.sandboxId);
    }
    const db = new Database(join(DIR, "alineod.db"), { readonly: true });
    const kidLoop = kids[0]
      ? db
          .query<{ loop: string | null }, [string]>("SELECT loop FROM agents WHERE agent_id = ?")
          .get(kids[0].agentId)?.loop
      : null;
    db.close();
    check(
      "an agent spawns its own child with alineo spawn, and the child runs in alineod too",
      end.outcome === "success" &&
        kids.length === 1 &&
        kidLoop === "host" &&
        end.result.includes("kid-ok"),
      `children ${kids.length}, child loop ${kidLoop}, answer ${JSON.stringify(end.result.slice(0, 60))}`,
    );
  }

  // 9: children of a parent with no sandbox, one waiting on the other.
  {
    const run = await api<{ runId: string; rootAgentId: string }>("POST", "/runs", {
      spec: spec("waiter-root"),
      prompt: "Reply with exactly the word: root-ok. Do not use any tool.",
    });
    runs.push(run.runId);
    await result(run.rootAgentId);
    const first = await api<{ agentId: string }>("POST", `/runs/${run.runId}/agents`, {
      parentAgentId: run.rootAgentId,
      spec: spec("first"),
      prompt: "Reply with exactly the word: first-done. Do not use any tool.",
    });
    const second = await api<{ agentId: string }>("POST", `/runs/${run.runId}/agents`, {
      parentAgentId: run.rootAgentId,
      spec: spec("second"),
      waitFor: [first.agentId],
      prompt: "Use bash to run: cat /inputs/*.txt . Then reply with what it printed.",
    });
    const a = await result(first.agentId);
    const b = await result(second.agentId);
    const fa = await agent(first.agentId);
    const fb = await agent(second.agentId);
    if (fb.sandboxId) sandboxes.add(fb.sandboxId);
    check(
      "children of a parent with no sandbox: none until a tool runs, and waitFor inputs arrive",
      a.outcome === "success" &&
        fa.sandboxId === null &&
        b.outcome === "success" &&
        fb.sandboxId !== null &&
        b.result.includes("first-done"),
      `first sandbox ${fa.sandboxId}, second sandbox ${fb.sandboxId}, answer ${JSON.stringify(b.result.slice(0, 50))}`,
    );
  }

  // 7: delete every run.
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
    const db = new Database(join(DIR, "pi-sessions.db"), { readonly: true });
    const tables = db
      .query<{ n: number }, []>("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'")
      .get()!.n;
    db.close();
    check(
      "deleting the runs closes every sandbox and drops the conversations",
      left.length === 0 && tables === 0,
      `sandboxes left ${left.length} of ${sandboxes.size}, tables left ${tables}`,
    );
  }
} catch (err) {
  check("the script ran to its end", false, err instanceof Error ? err.message : String(err));
} finally {
  await killDaemon();
  for (const id of sandboxes) await $`docker rm -f sandbox-${id}`.quiet().nothrow();
  if (results.every(([, ok]) => ok)) rmSync(DIR, { recursive: true, force: true });
  else log(`logs kept in ${DIR}`);
}

const failed = results.filter(([, ok]) => !ok).length;
log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
