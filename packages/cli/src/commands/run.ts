import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import type { CliCommand } from "./types.js";

const packageName = "@alineo/pr-security-auditor";
const packagePath = "/swarms/alineo/pr-security-auditor/1.0.0/swarm.json";
const packageDigest = "d2a9db3e19d9cfb8a9f6345da08378da89abb4bd37c8ae15ab1f10bdcbcbe726";
const maxFileBytes = 512 * 1024;
const rules = {
  "private-key": {
    pattern: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/,
    severity: "High",
    message: "Private key header detected. Remove the key and rotate it if it was exposed.",
  },
  "plain-http": {
    pattern: /\bhttp:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|\s|["']|$))/i,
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
  return JSON.parse(manifest) as { version: string; rules: (keyof typeof rules)[] };
}

async function readSource(root: string, path: string): Promise<string | undefined> {
  const absolute = resolve(root, path);
  if (relative(root, absolute) !== path.replaceAll("/", process.platform === "win32" ? "\\" : "/")) return;
  try {
    if (relative(root, await realpath(absolute)) !== relative(root, absolute)) return;
    const file = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > maxFileBytes) return;
      const buffer = Buffer.alloc(stat.size + 1);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      if (bytesRead !== stat.size || buffer.subarray(0, bytesRead).includes(0)) return;
      return buffer.toString("utf8", 0, bytesRead);
    } finally {
      await file.close();
    }
  } catch (error) {
    if (["ENOENT", "ELOOP", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return;
    throw error;
  }
}

export const runCommand: CliCommand = {
  name: "run",
  group: "sdk",
  variants: [{
    usage: "alineo run @alineo/pr-security-auditor [--repo <path>] [--base <ref>]",
    summary: "Review local Git changes with the marketplace auditor",
  }],
  async run(argv) {
    const { positionals, values } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { repo: { type: "string", default: "." }, base: { type: "string", default: "HEAD" } },
    });
    if (positionals.length !== 1 || positionals[0] !== packageName) {
      throw new Error(`Usage: ${runCommand.variants[0].usage}`);
    }

    const manifest = await loadPackage();
    const root = await realpath(git(resolve(values.repo), "rev-parse", "--show-toplevel").trimEnd());
    const base = git(root, "rev-parse", "--verify", "--end-of-options", `${values.base}^{commit}`).trim();
    const changed = git(root, "diff", "--no-ext-diff", "--no-textconv", "--name-only", "--diff-filter=ACMRT", "-z", base, "--");
    const untracked = git(root, "ls-files", "--others", "--exclude-standard", "-z");
    const paths = [...new Set([...(changed.split("\0")), ...(untracked.split("\0"))].filter(Boolean))].sort();
    const findings: string[] = [];
    let scanned = 0;

    for (const path of paths) {
      const source = await readSource(root, path);
      if (source === undefined) continue;
      scanned++;
      for (const [index, line] of source.split(/\r?\n/).entries()) {
        for (const id of manifest.rules) {
          const rule = rules[id];
          if (rule.pattern.test(line)) {
            const label = JSON.stringify(path).replaceAll("`", "\\u0060");
            findings.push(`- **${rule.severity}** \`${label}:${index + 1}\` — ${rule.message}`);
          }
        }
      }
    }

    console.error(`Scanned ${scanned} changed text file(s) locally and found ${findings.length} potential issue(s).`);
    console.error("Emit the security report? Type approve or reject:");
    const input = createInterface({ input: process.stdin, terminal: false });
    let decision = "";
    for await (const line of input) {
      decision = line.trim().toLowerCase();
      break;
    }
    input.close();
    if (decision !== "approve") throw new Error("Report rejected or approval not received.");

    console.log([
      "# PR Security Auditor report", "",
      `- Package: \`${packageName}@${manifest.version}\``,
      `- Base commit: \`${base}\``,
      `- Changed paths: ${paths.length}`,
      `- Text files scanned: ${scanned}`,
      `- Skipped paths: ${paths.length - scanned}`,
      `- Findings: ${findings.length}`, "",
      "## Findings", "",
      ...(findings.length ? findings : ["No findings from the configured checks."]),
    ].join("\n"));
  },
};
