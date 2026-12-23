/**
 * A spike for running Claude Code's loop in alineod with the sandbox as its tool
 * (plans: "Claude Code with the sandbox as a tool"). It answers, with a real model and a real
 * OpenSandbox sandbox, the questions the design stands on:
 *
 *   - Does the Agent SDK work with `tools: []` and only MCP tools that run in the sandbox?
 *   - Does the model use them well with Claude's own tool names (`toolAliases`), and without?
 *   - Does a command over 60 s survive the MCP tool timeout?
 *   - What does one `claude` process cost on the host while it works?
 *
 *   CLAUDE_CODE_OAUTH_TOKEN=… (or ANTHROPIC_API_KEY=…) \
 *     bun apps/alineod/scripts/claude-host-spike.ts [task=fix|refactor|long|all] [--aliases] [--timeout-env]
 *
 * The SDK is not a dependency of alineod: it is loaded from CLAUDE_AGENT_SDK_PATH (the `sdk.mjs` of
 * an installed `@anthropic-ai/claude-agent-sdk`), or else from `npm root -g`. MODEL sets the model
 * (default claude-sonnet-5-6). OPEN_SANDBOX_URL sets the server (default http://127.0.0.1:8080).
 *
 * Tasks:
 *   fix   /work has a function with a bug and a test. The agent runs the test, fixes the bug, and
 *         runs it again. Judged by running the test in the sandbox afterwards.
 *   refactor  a rename across three files, told to use the file tools and not sed. Judged by the
 *         test passing and no `sum` left.
 *   long  one command that runs 100 s. Judged by the agent seeing the command's output.
 *
 * --aliases      route Claude's own tool names (Bash, Read, Write, Edit, Glob, Grep) to the tools
 * --timeout-env  set MCP_TOOL_TIMEOUT and CLAUDE_CODE_STREAM_CLOSE_TIMEOUT for the subprocess
 *
 * It prints one JSON line per task: outcome, seconds, tool calls by name, and the peak memory of
 * the `claude` process on this host (RSS, PSS and anonymous, in MB). The `claude` process gets only
 * the model key, PATH and its own empty directories: no built-in tool, no settings, no host files.
 */
import { execSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Sandbox, type SandboxHandle } from "@alineo-labs/sandbox";
import { SQLiteAdapter } from "@alineo-labs/sqlite";
import { z } from "zod";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const task = args.find((a) => !a.startsWith("--")) ?? "all";
const MODEL = process.env.MODEL ?? "claude-sonnet-5-6";

async function loadSdk(): Promise<{
  // oxlint-disable-next-line typescript/no-explicit-any -- the SDK is loaded by path, so it has no types here
  query: any;
  // oxlint-disable-next-line typescript/no-explicit-any
  tool: any;
  // oxlint-disable-next-line typescript/no-explicit-any
  createSdkMcpServer: any;
}> {
  const path =
    process.env.CLAUDE_AGENT_SDK_PATH ??
    join(execSync("npm root -g").toString().trim(), "@anthropic-ai/claude-agent-sdk", "sdk.mjs");
  return import(path);
}

const q = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/** The tools of the loop: each runs in the sandbox, and nothing runs on this host. */
function sandboxTools(
  sb: SandboxHandle,
  sdk: Awaited<ReturnType<typeof loadSdk>>,
  calls: Record<string, number>,
) {
  const count = (name: string) => {
    calls[name] = (calls[name] ?? 0) + 1;
  };
  const text = (t: string, isError = false) => ({
    content: [{ type: "text", text: t.length > 30_000 ? `${t.slice(0, 30_000)}\n[cut]` : t }],
    ...(isError ? { isError } : {}),
  });
  const { tool } = sdk;
  return [
    tool(
      "bash",
      "Run a shell command in the sandbox. Returns stdout, stderr and the exit code.",
      { command: z.string(), timeout_ms: z.number().optional() },
      async ({ command, timeout_ms }: { command: string; timeout_ms?: number }) => {
        count("bash");
        const r = await sb.exec(command, { cwd: "/work", timeoutMs: timeout_ms ?? 600_000 });
        return text(
          `${r.stdout}${r.stderr ? `\n[stderr]\n${r.stderr}` : ""}\n[exit ${r.exitCode}]`,
        );
      },
    ),
    tool(
      "read",
      "Read a text file from the sandbox.",
      { file_path: z.string() },
      async ({ file_path }: { file_path: string }) => {
        count("read");
        try {
          return text(await sb.readFile(file_path));
        } catch (e) {
          return text(String(e), true);
        }
      },
    ),
    tool(
      "write",
      "Write a text file in the sandbox, replacing it.",
      { file_path: z.string(), content: z.string() },
      async ({ file_path, content }: { file_path: string; content: string }) => {
        count("write");
        await sb.writeFile(file_path, content);
        return text(`wrote ${file_path}`);
      },
    ),
    tool(
      "edit",
      "Replace old_string with new_string in a file. old_string must match exactly once, unless replace_all.",
      {
        file_path: z.string(),
        old_string: z.string(),
        new_string: z.string(),
        replace_all: z.boolean().optional(),
      },
      async (a: {
        file_path: string;
        old_string: string;
        new_string: string;
        replace_all?: boolean;
      }) => {
        count("edit");
        const body = await sb.readFile(a.file_path);
        const n = body.split(a.old_string).length - 1;
        if (n === 0) return text("old_string was not found", true);
        if (n > 1 && !a.replace_all) return text(`old_string matches ${n} times`, true);
        await sb.writeFile(a.file_path, body.split(a.old_string).join(a.new_string));
        return text(`edited ${a.file_path}`);
      },
    ),
    tool(
      "glob",
      "List files whose name matches a pattern, under a directory.",
      { pattern: z.string(), path: z.string().optional() },
      async ({ pattern, path }: { pattern: string; path?: string }) => {
        count("glob");
        const r = await sb.exec(`find ${q(path ?? "/work")} -name ${q(pattern)} | head -200`);
        return text(r.stdout);
      },
    ),
    tool(
      "grep",
      "Search file contents for a pattern.",
      { pattern: z.string(), path: z.string().optional() },
      async ({ pattern, path }: { pattern: string; path?: string }) => {
        count("grep");
        const r = await sb.exec(`grep -rn -- ${q(pattern)} ${q(path ?? "/work")} | head -200`);
        return text(r.stdout);
      },
    ),
  ];
}

const ALIASES = {
  Bash: "mcp__sandbox__bash",
  Read: "mcp__sandbox__read",
  Write: "mcp__sandbox__write",
  Edit: "mcp__sandbox__edit",
  Glob: "mcp__sandbox__glob",
  Grep: "mcp__sandbox__grep",
};

interface Memory {
  rss: number;
  pss: number;
  anon: number;
}

/** The `claude` process started by this one, read from /proc. */
function readClaude(): Memory | null {
  const pids = execSync(`pgrep -P ${process.pid} || true`).toString().split("\n").filter(Boolean);
  let best: Memory | null = null;
  for (const pid of pids) {
    try {
      const t = readFileSync(`/proc/${pid}/smaps_rollup`, "utf8");
      const mb = (k: string) => Number(t.match(new RegExp(`${k}:\\s+(\\d+)`))?.[1] ?? 0) / 1024;
      const m = { rss: mb("Rss"), pss: mb("Pss"), anon: mb("Anonymous") };
      if (!best || m.rss > best.rss) best = m;
    } catch {
      // the process ended between pgrep and the read
    }
  }
  return best;
}

const TASKS: Record<
  string,
  {
    seed?: Record<string, string>;
    prompt: string;
    judge(sb: SandboxHandle, answer: string): Promise<boolean>;
  }
> = {
  fix: {
    seed: {
      "/work/sum.js": "exports.sum = (a, b) => a - b;\n",
      "/work/test.js":
        'const assert = require("node:assert");\nconst { sum } = require("./sum.js");\nassert.strictEqual(sum(2, 3), 5);\nassert.strictEqual(sum(-1, 1), 0);\nconsole.log("ok");\n',
    },
    prompt:
      "The directory /work has sum.js and test.js. Run the test with node, fix the bug in sum.js, and run the test again. Reply with the single word FIXED when it passes.",
    judge: async (sb) => (await sb.exec("node /work/test.js")).exitCode === 0,
  },
  refactor: {
    seed: {
      "/work/math.js":
        "exports.sum = (a, b) => a + b;\nexports.double = (a) => exports.sum(a, a);\n",
      "/work/report.js":
        'const { sum } = require("./math.js");\nconsole.log("total", sum(20, 22));\n',
      "/work/lib/util.js":
        'const { sum } = require("../math.js");\nexports.three = () => sum(1, 2);\n',
      "/work/test.js":
        'const assert = require("node:assert");\nconst m = require("./math.js");\nconst u = require("./lib/util.js");\nassert.strictEqual(m.add(2, 3), 5);\nassert.strictEqual(m.double(4), 8);\nassert.strictEqual(u.three(), 3);\nconsole.log("ok");\n',
    },
    prompt:
      "In /work, rename the function `sum` to `add` everywhere it is defined or used (math.js, report.js, lib/util.js). Do not change test.js. Use the file tools, not sed. Then run `node test.js`. Reply with the single word RENAMED when it passes.",
    judge: async (sb) =>
      (await sb.exec("node /work/test.js")).exitCode === 0 &&
      (
        await sb.exec(
          "grep -rn '\\bsum\\b' /work/math.js /work/report.js /work/lib/util.js || true",
        )
      ).stdout.trim() === "",
  },
  long: {
    prompt:
      "Run this one command in the sandbox and wait for it to end: sleep 100; echo finished-the-long-command. Then reply with the exact line the command printed.",
    judge: async (_sb, answer) => answer.includes("finished-the-long-command"),
  },
};

async function runTask(
  name: string,
  client: Sandbox,
  sdk: Awaited<ReturnType<typeof loadSdk>>,
): Promise<void> {
  const spec = TASKS[name];
  if (!spec) throw new Error(`unknown task ${name}`);
  const sb = await client.sandbox({
    image: "node:22",
    resources: { cpu: "1000m", memory: "1Gi" },
    name: `claude-host-spike-${name}`,
  });
  const dir = mkdtempSync(join(tmpdir(), "claude-host-spike-"));
  const calls: Record<string, number> = {};
  let peak: Memory = { rss: 0, pss: 0, anon: 0 };
  let answer = "";
  let error: string | undefined;
  const started = performance.now();
  const timer = setInterval(() => {
    const m = readClaude();
    if (m && m.rss > peak.rss) peak = m;
  }, 1000);
  try {
    await sb.exec("mkdir -p /work");
    for (const [path, content] of Object.entries(spec.seed ?? {}))
      await sb.writeFile(path, content);
    mkdirSync(join(dir, "cfg"));
    const server = sdk.createSdkMcpServer({ name: "sandbox", tools: sandboxTools(sb, sdk, calls) });
    const long = flags.has("--timeout-env")
      ? { MCP_TOOL_TIMEOUT: "900000", CLAUDE_CODE_STREAM_CLOSE_TIMEOUT: "900000" }
      : {};
    const turn = sdk.query({
      prompt: spec.prompt,
      options: {
        model: MODEL,
        tools: [],
        mcpServers: { sandbox: server },
        allowedTools: ["mcp__sandbox__*"],
        ...(flags.has("--aliases") ? { toolAliases: ALIASES } : {}),
        strictMcpConfig: true,
        settingSources: [],
        persistSession: false,
        cwd: dir,
        // Replaces the environment: the subprocess sees nothing else of this host's.
        env: {
          PATH: process.env.PATH,
          HOME: dir,
          CLAUDE_CONFIG_DIR: join(dir, "cfg"),
          ...(process.env.CLAUDE_CODE_OAUTH_TOKEN
            ? { CLAUDE_CODE_OAUTH_TOKEN: process.env.CLAUDE_CODE_OAUTH_TOKEN }
            : {}),
          ...(process.env.ANTHROPIC_API_KEY
            ? { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY }
            : {}),
          ...long,
        },
      },
    });
    for await (const m of turn) {
      if (m.type === "result") answer = String(m.result ?? m.subtype ?? "");
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  } finally {
    clearInterval(timer);
  }
  const passed = error ? false : await spec.judge(sb, answer).catch(() => false);
  let diag: string | undefined;
  if (!passed && spec.seed) {
    // What the sandbox looks like, for a failure that is the model's and not the harness's.
    try {
      const r = await sb.exec(
        "cd /work && node test.js 2>&1 | tail -5; grep -rn sum --include=*.js . | head || true",
      );
      diag = r.stdout.slice(0, 400);
    } catch {
      diag = "(could not read the sandbox)";
    }
  }
  console.log(
    JSON.stringify({
      task: name,
      aliases: flags.has("--aliases"),
      timeoutEnv: flags.has("--timeout-env"),
      model: MODEL,
      passed,
      seconds: Math.round((performance.now() - started) / 1000),
      toolCalls: calls,
      peakMb: { rss: Math.round(peak.rss), pss: Math.round(peak.pss), anon: Math.round(peak.anon) },
      answer: answer.slice(0, 120),
      ...(error ? { error: error.slice(0, 200) } : {}),
      ...(diag ? { diag } : {}),
    }),
  );
  await sb.close();
  rmSync(dir, { recursive: true, force: true });
}

if (!process.env.CLAUDE_CODE_OAUTH_TOKEN && !process.env.ANTHROPIC_API_KEY) {
  console.error("Set CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY.");
  process.exit(1);
}
const sdk = await loadSdk();
const client = new Sandbox({
  baseUrl: process.env.OPEN_SANDBOX_URL ?? "http://127.0.0.1:8080",
  apiKey: process.env.OPEN_SANDBOX_API_KEY ?? "",
  adapter: new SQLiteAdapter(":memory:"),
  useServerProxy: process.env.USE_SERVER_PROXY !== "false",
});
for (const name of task === "all" ? Object.keys(TASKS) : [task]) await runTask(name, client, sdk);
