/**
 * RLM fan-out through alineod: a master agent clones a repo, decides how to
 * split a task across it, and spawns child agents (via `alineo spawn` inside
 * its own sandbox) that each work on one slice from the *exact same*
 * checked-out commit, not a fresh clone each. See TASK.md for the goal handed
 * to the master (externalized as a file, not pasted into the prompt).
 *
 * The master runs as an alineod run. Inside its sandbox, `alineo spawn` sees
 * the run-scoped `ALINEO_AGENT_TOKEN` and `ALINEOD_AGENT_URL` that alineod
 * injected, and asks alineod for each child. No sandbox talks to OpenSandbox
 * directly, so every child counts against the master's budget, inherits its
 * permissions, and is in the run's ledger.
 *
 * This script is both the demo and the integration test. It inspects real
 * evidence from the sandboxes afterward rather than trusting the model's own
 * report:
 *   - alineod recorded at least one child, under the master
 *   - every child's `repo` is at the master's exact commit
 *   - a master-only secret (RLM_FANOUT_SECRET) is absent from a child's
 *     actual Pi/bridge environment (env-leak negative control)
 *   - a child's own `ALINEO_SPAWN_DEPTH` is exactly 0 (not absent)
 *   - the master never committed anything to `repo` itself (report-only)
 *
 * Run: bun examples/rlm-repo-fanout/index.ts
 * Needs: alineod with its agent API (`alineo init` sets both up), and
 *        NVIDIA_API_KEY in alineod's environment (`alineo init` passes it
 *        through from your shell).
 */
import { Alineo } from "alineo";
import { SQLiteAdapter } from "@alineo-labs/sqlite";
import { randomBytes } from "crypto";

// Relative paths below (agent specs, ledger) are resolved against this directory regardless of
// the invoking shell's CWD: `Bun.file()` resolves against `process.cwd()`.
process.chdir(import.meta.dir);

const ALINEOD = process.env.ALINEOD_URL ?? "http://localhost:4600";
const SECRET = `rlm-fanout-secret-${randomBytes(8).toString("hex")}`;
const MASTER_SPEC = "./agents/master.json";

// The host reads the sandboxes it verifies straight from OpenSandbox. That is the host, not a
// sandbox, so it is not what alineod governs. On Linux the host reaches Docker bridge IPs
// directly. Set OPEN_SANDBOX_SERVER_PROXY=true where it cannot (Docker Desktop).
const OPEN_SANDBOX = {
  serverUrl: process.env.OPEN_SANDBOX_URL ?? "http://127.0.0.1:8080",
  apiKey: process.env.OPEN_SANDBOX_API_KEY ?? "",
  useServerProxy: process.env.OPEN_SANDBOX_SERVER_PROXY === "true",
  adapterPath: ":memory:",
  agentsDir: "./agents",
  defaults: { resources: { cpu: "500m", memory: "1Gi" } },
  provider: "opensandbox",
};
const adapter = new SQLiteAdapter(":memory:");

interface AgentView {
  agentId: string;
  parentAgentId: string | null;
  sandboxId: string | null;
  outcome: string | null;
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${ALINEOD}${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`);
  return (text ? JSON.parse(text) : null) as T;
}

/** Attach to a sandbox alineod made, to inspect it. alineod still owns it and closes it. */
function inspect(sandboxId: string, name: string): Promise<Alineo> {
  return Alineo.attach(sandboxId, {
    adapter,
    name,
    config: OPEN_SANDBOX,
  });
}

interface ToolCall {
  agentId: string;
  toolCallId: string;
  toolName: string;
  args?: unknown;
  result?: unknown;
  isError?: boolean;
}

/**
 * Every tool call the run recorded, with its result, from the run's event stream. alineod
 * replays a run's persisted events from the start, so after `run.closed` this is the whole run.
 */
async function recordedToolCalls(runId: string): Promise<ToolCall[]> {
  const abort = new AbortController();
  const res = await fetch(`${ALINEOD}/runs/${runId}/events`, { signal: abort.signal });
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  const calls = new Map<string, ToolCall>();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return [...calls.values()];
      buffer += value;
      let end: number;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const event = /^event: (.*)$/m.exec(frame)?.[1];
        const data = /^data: (.*)$/m.exec(frame)?.[1];
        if (event === "run.closed") return [...calls.values()];
        if ((event === "tool.started" || event === "tool.ended") && data) {
          const ev = JSON.parse(data) as ToolCall;
          calls.set(ev.toolCallId, { ...calls.get(ev.toolCallId), ...ev });
        }
      }
    }
  } finally {
    // Close the connection itself: cancelling the reader alone leaves the socket, and the
    // process, open.
    abort.abort();
  }
}

const checks: { name: string; pass: boolean; detail?: string }[] = [];
function check(name: string, pass: boolean, detail?: string) {
  checks.push({ name, pass, detail });
  console.log(`  [${pass ? "PASS" : "FAIL"}] ${name}${detail ? ` — ${detail}` : ""}`);
}

console.log("=== Starting the master as an alineod run (spawnDepth: 1) ===\n");
// The secret is a literal value in the posted spec: alineod resolves `${NAME}` references from
// its own environment, and this one exists only in this script.
const masterSpec = JSON.parse(
  (await Bun.file(MASTER_SPEC).text()).replace("${RLM_FANOUT_SECRET}", SECRET),
) as Record<string, unknown>;
const { runId, rootAgentId } = await call<{ runId: string; rootAgentId: string }>("POST", "/runs", {
  spec: masterSpec,
});
console.log(`run ${runId}, master ${rootAgentId}: provisioning (clone, setup steps)...`);

let closed = false;
try {
  let master: AgentView;
  for (;;) {
    master = await call<AgentView>("GET", `/agents/${rootAgentId}`);
    if (master.sandboxId) break;
    if (master.outcome) throw new Error(`master ended before it was ready: ${master.outcome}`);
    await Bun.sleep(3_000);
  }
  console.log(`master sandbox: ${master.sandboxId}\n`);

  console.log("=== Prompting master (goal lives in TASK.md, not in this prompt) ===\n");
  await call("POST", `/agents/${rootAgentId}/prompt`, {
    text:
      "Read ./TASK.md in your working directory and complete the task described there. " +
      "Report a summary of what happened, including the combined patch set, when you are done.",
  });
  let result: { outcome: string | null; result?: string | null } = { outcome: null };
  const deadline = Date.now() + 30 * 60_000;
  while (!result.outcome && Date.now() < deadline) {
    result = await call("GET", `/agents/${rootAgentId}/result?wait=60`);
  }
  console.log(`master (${result.outcome ?? "still running"}):\n${result.result ?? ""}`);
  console.log("\n" + "─".repeat(60));

  // ── Independent verification ────────────────────────────────────────────
  // From what alineod recorded, not the model's summary: the agent tree, budgets, and every tool
  // call with its real result.
  console.log("\n=== Verifying evidence (not the model's self-report) ===\n");

  const tree = await call<{ agents: (AgentView & { spawnBudget: number | null })[] }>(
    "GET",
    `/runs/${runId}`,
  );
  const children = tree.agents.filter((a) => a.parentAgentId === rootAgentId);

  check(
    "alineod recorded at least one child under the master",
    children.length > 0,
    `found ${children.length}`,
  );

  // Opt-in: open each sandbox and check its files and environment directly. Needs a host that
  // can follow OpenSandbox's endpoint URLs, which the `alineo init` setup does not give a host
  // process (see ensureAlineod in packages/cli-shared/src/init.ts).
  if (process.env.INSPECT_SANDBOXES === "1") {
    const masterSb = await inspect(master.sandboxId!, "rlm-fanout-master");
    const head = (await masterSb.sandbox.exec("cd repo && git rev-parse HEAD")).stdout.trim();

    for (const c of children.filter((x) => x.sandboxId)) {
      const child = await inspect(c.sandboxId!, c.agentId);
      const childHead = (await child.sandbox.exec("cd repo && git rev-parse HEAD")).stdout.trim();
      check(`child ${c.agentId}: repo HEAD matches the master's`, childHead === head);

      // /etc/alineo-env is the exact environment the bridge started Pi with.
      const { stdout } = await child.sandbox.exec(
        `sh -c '. /etc/alineo-env 2>/dev/null; echo "SECRET=[$RLM_FANOUT_SECRET]"; echo "DEPTH=[$ALINEO_SPAWN_DEPTH]"'`,
      );

      check(
        `child ${c.agentId}: the master's secret is absent`,
        stdout.includes("SECRET=[]") && !stdout.includes(SECRET),
      );
      check(`child ${c.agentId}: ALINEO_SPAWN_DEPTH is exactly 0`, stdout.includes("DEPTH=[0]"));
    }
  }

  // Close the run, so its event stream ends with run.closed and holds every tool call.
  await call("DELETE", `/runs/${runId}`);
  closed = true;

  const calls = await recordedToolCalls(runId);
  const text = (v: unknown) => JSON.stringify(v ?? "");
  const masterCalls = calls.filter((c) => c.agentId === rootAgentId);

  check(
    "the master spawned with `alineo spawn` in its own sandbox (code, not a described plan)",
    masterCalls.some((c) => c.toolName === "bash" && text(c.args).includes("alineo spawn")),
    `${masterCalls.filter((c) => text(c.args).includes("alineo spawn")).length} spawn call(s)`,
  );

  check(
    "the master wrote no README and made no commit itself (report-only)",
    !masterCalls.some(
      (c) =>
        (["write", "edit"].includes(c.toolName) && text(c.args).includes("README.md")) ||
        text(c.args).includes("git commit"),
    ),
  );

  for (const c of children) {
    const name = `child ${c.agentId}`;

    check(`${name}: ended in success`, c.outcome === "success", c.outcome ?? "running");
    check(`${name}: has no spawn budget left (spawnDepth 0)`, c.spawnBudget === 0);

    check(
      `${name}: wrote a README, and the write succeeded`,
      calls.some(
        (t) =>
          t.agentId === c.agentId &&
          ["write", "edit"].includes(t.toolName) &&
          /README\.md/.test(text(t.args)) &&
          t.isError === false,
      ),
    );
  }

  console.log(`\n=== ${checks.filter((c) => c.pass).length}/${checks.length} checks passed ===`);
  console.log(checks.every((c) => c.pass) ? "\n✓ PASS" : "\n✗ FAIL — see checks above");
  if (!checks.every((c) => c.pass)) process.exitCode = 1;
} finally {
  if (!closed) await call("DELETE", `/runs/${runId}`).catch(() => {});
  console.log(`\nclosed ${runId}: alineod closes every sandbox in it.`);
}
