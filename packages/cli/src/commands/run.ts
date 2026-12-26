import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import type { CliCommand } from "./types.js";
import { scanner } from "./auditor-sandbox.ts";
import { startAuditorDashboard } from "./auditor-dashboard.ts";

const packageName = "@alineo/pr-security-auditor";
const packagePath = "/swarms/alineo/pr-security-auditor/1.1.0/swarm.json";
const packageDigest = "b1ae62c1c6aff99b67ee19fe647d836c8182530c4bee0f9096852865f5848bbd";
const defaultModel = "qwen2.5-coder:0.5b";
const usage = "alineo run @alineo/pr-security-auditor [--repo <path>] [--base <ref>] [--model <name>] [--terminal]";
const rules = {
  "private-key": {
    severity: "High",
    message: "Private key header detected. Remove the key and rotate it if it was exposed.",
  },
  "plain-http": {
    severity: "Medium",
    message: "Plain HTTP URL detected. Use HTTPS for remote connections.",
  },
} as const;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["--no-optional-locks", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function loadPackage() {
  const registry = new URL(process.env.ALINEO_REGISTRY_URL ?? "https://registry.alineo.tech");
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(registry.hostname);
  if (registry.protocol !== "https:" && !(loopback && registry.protocol === "http:")) {
    throw new Error("The registry requires HTTPS or local loopback HTTP.");
  }
  const response = await fetch(new URL(packagePath, registry), {
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Registry returned HTTP ${response.status}.`);
  const manifest = (await response.text()).replaceAll("\r\n", "\n");
  const digest = createHash("sha256").update(manifest).digest("hex");
  if (digest !== packageDigest) throw new Error("Auditor package checksum mismatch.");
  // The CLI pins the exact manifest and interprets only its built-in rule IDs.
  return JSON.parse(manifest) as {
    version: string;
    runtime: { image: string };
    rules: (keyof typeof rules)[];
  };
}

async function scanInDocker(root: string, paths: string[], ruleIds: (keyof typeof rules)[], image: string) {
  if (/[,\r\n"]/.test(root)) throw new Error("Docker mount paths cannot contain commas, quotes, or newlines.");
  const context = execFileSync("docker", ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], { encoding: "utf8" }).trim();
  if (!context.startsWith("unix:///") && !context.startsWith("npipe:////./pipe/")) {
    throw new Error("The auditor requires a local Docker engine.");
  }
  const args = [
    "--host", context, "run", "--rm", "-i", "--network=none", "--read-only",
    "--cap-drop=ALL", "--security-opt=no-new-privileges", "--user=1000:1000",
    "--memory=256m", "--cpus=1", "--pids-limit=64",
    "--mount", `type=bind,source=${root},target=/repo,readonly,bind-recursive=disabled`,
    "--entrypoint", "node", image, "-e", scanner,
  ];
  const output = await new Promise<string>((resolve, reject) => {
    const docker = execFile("docker", args, { encoding: "utf8" }, (error, stdout) => {
      if (error) reject(new Error(`Docker scan failed (${error.code ?? error.signal ?? "unknown error"}).`));
      else resolve(stdout);
    });
    docker.stderr?.pipe(process.stderr, { end: false });
    docker.stdin?.on("error", reject);
    docker.stdin?.end(JSON.stringify({ paths, rules: ruleIds }));
  });
  return JSON.parse(output) as {
    scanned: number;
    matches: { name: string; line: number; rule: keyof typeof rules }[];
  };
}

async function summarize(matches: { rule: keyof typeof rules }[], model: string): Promise<string> {
  const tags = await fetch("http://127.0.0.1:11434/api/tags", {
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  }).catch(() => {
    throw new Error(`Local Ollama is unavailable. Start Ollama and run: ollama pull ${model}`);
  });
  if (!tags.ok) throw new Error(`Unable to list local models (HTTP ${tags.status}).`);
  const { models } = await tags.json() as { models: { name: string; size: number }[] };
  const tag = model.includes(":") ? model : `${model}:latest`;
  if (/(?:[:-])cloud(?:$|:)/i.test(tag) || !models.some((entry) => entry.name === tag && entry.size > 0)) {
    throw new Error(`Install the local model first: ollama pull ${model}`);
  }
  const counts = Object.fromEntries(Object.keys(rules).map((id) => [
    id, matches.filter(({ rule }) => rule === id).length,
  ]));
  const response = await fetch("http://127.0.0.1:11434/api/generate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      stream: false,
      prompt: `Summarize these security check counts in one plain-text paragraph. A private-key match is a header pattern, not proof of an active key. An HTTP match may be intentional. Do not invent findings. Counts: ${JSON.stringify(counts)}`,
      options: { temperature: 0, num_predict: 150 },
    }),
    redirect: "error",
    signal: AbortSignal.timeout(120_000),
  }).catch(() => {
    throw new Error(`Local Ollama is unavailable. Start Ollama and run: ollama pull ${model}`);
  });
  if (!response.ok) throw new Error(`Ollama returned HTTP ${response.status}. Check that ${model} is installed.`);
  const { response: summary } = await response.json() as { response?: string };
  if (!summary?.trim()) throw new Error("Ollama returned an empty summary.");
  return summary.trim().replace(/\s+/g, " ");
}

export const runCommand: CliCommand = {
  name: "run",
  group: "sdk",
  variants: [{
    usage,
    summary: "Review local Git changes with the marketplace auditor",
  }],
  async run(argv) {
    const { positionals, values } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        repo: { type: "string", default: "." },
        base: { type: "string", default: "HEAD" },
        model: { type: "string", default: defaultModel },
        terminal: { type: "boolean", default: false },
      },
    });
    if (positionals.length !== 1 || positionals[0] !== packageName) {
      throw new Error(`Usage: ${runCommand.variants[0].usage}`);
    }

    const manifest = await loadPackage();
    const root = await realpath(git(resolve(values.repo), "rev-parse", "--show-toplevel").trimEnd());
    const base = git(root, "rev-parse", "--verify", "--end-of-options", `${values.base}^{commit}`).trim();
    const changed = git(root, "diff", "--no-ext-diff", "--no-textconv", "--name-only", "--diff-filter=ACMRT", "-z", base, "--");
    const untracked = git(root, "ls-files", "--others", "--exclude-standard", "-z");
    const paths = [...new Set([...changed.split("\0"), ...untracked.split("\0")].filter(Boolean))].sort();
    const dashboard = values.terminal ? undefined : await startAuditorDashboard();
    const input = values.terminal ? createInterface({ input: process.stdin, terminal: false }) : undefined;
    const decisions = input?.[Symbol.asyncIterator]();
    if (dashboard) console.error(`Open the local approval dashboard: ${dashboard.url}`);

    async function approve(id: "sandbox" | "report", title: string, details: string) {
      const declined = id === "sandbox" ? "Sandbox start declined or approval expired." : "Report declined or approval expired.";
      if (dashboard) {
        const decision = await dashboard.approve({ id, title, details });
        if (decision.approved) return;
        throw new Error(decision.feedback ? declined + "\nFeedback: " + decision.feedback : declined);
      } else {
        console.error(`${title}\n${details}\nType approve or reject:`);
        const answer = await decisions?.next();
        if (answer?.value?.trim().toLowerCase() === "approve") return;
      }
      throw new Error(declined);
    }
    try {
      await approve(
        "sandbox",
        "Approve sandbox access",
        `Repository: ${root}\nFilesystem: read-only\nContainer network: disabled\nSummary model: ${values.model} via local Ollama`,
      );
      dashboard?.status("Scanning in Docker");
      const { scanned, matches } = await scanInDocker(root, paths, manifest.rules, manifest.runtime.image);
      const scanStatus = `Docker scanned ${scanned} changed text file(s) and found ${matches.length} potential issue(s).`;
      console.error(scanStatus);
      await approve("report", "Approve report generation", `${scanStatus}\nOnly finding counts are sent to local Ollama.`);
      dashboard?.status("Generating the report with local Ollama");
      const summary = await summarize(matches, values.model);
      const findings = matches.map(({ name, line, rule }) => {
        const label = JSON.stringify(name).replaceAll("`", "\\u0060");
        return `- **${rules[rule].severity}** \`${label}:${line}\` — ${rules[rule].message}`;
      });
      const report = [
        "# PR Security Auditor report", "",
        `- Package: \`${packageName}@${manifest.version}\``,
        `- Base commit: \`${base}\``,
        `- Changed paths: ${paths.length}`,
        `- Text files scanned: ${scanned}`,
        `- Skipped paths: ${paths.length - scanned}`,
        `- Findings: ${findings.length}`, "",
        `## Local Ollama summary (${values.model})`, "", `> ${summary}`, "",
        "## Findings", "",
        ...(findings.length ? findings : ["No findings from the configured checks."]),
      ].join("\n");
      console.log(report);
      await dashboard?.finish("Report ready", report);
    } catch (error) {
      await dashboard?.finish("Audit ended", error instanceof Error ? error.message : String(error));
      throw error;
    } finally {
      input?.close();
    }
  },
};
