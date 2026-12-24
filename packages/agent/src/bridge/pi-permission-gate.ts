/**
 * alineo permission gate — a Pi extension loaded via `-e /alineo-permission-gate.js` when
 * `AgentSpec.permissions` is set to anything other than "auto".
 *
 * It reads the normalized policy from /etc/alineo-pi.json (written by
 * `packages/agent/src/adapters/pi.ts`'s `configure()`), and:
 *   - on `session_start`, applies `restrictToTools` / `disabledTools` via Pi's
 *     `setActiveTools` so the model never sees a tool it may not use;
 *   - on every `tool_call`, decides allow / deny / rate-limit / classify / ask. An "ask"
 *     call blocks on `ctx.ui.select()` with a marker-prefixed title that `pi-bridge.ts`
 *     recognizes, holds open, and forwards to the host as a `permission_request` — resolved
 *     by a matching POST to `/permission-response`.
 *
 * The matcher here mirrors `packages/agent/src/permissions.ts` (kept in sync by hand — a
 * jiti-loaded extension can't import from the published `alineo` package it sits beside;
 * same tradeoff pi-bridge.ts already makes). `test/permissions.test.ts` covers the TS copy;
 * `test/pi-permission-gate.test.ts` covers this one.
 */
import { readFileSync } from "node:fs";
import type { GateAction, GatePolicy, GateRule } from "./wire.ts";

/** The slice of Pi's extension API the gate calls. */
interface PiExtensionApi {
  on(event: string, handler: (...args: never[]) => unknown): void;
  setActiveTools?: (tools: string[]) => void;
  getActiveTools?: () => unknown;
}

interface ToolCallEvent {
  toolName: string;
  input?: unknown;
}

interface GateContext {
  hasUI?: boolean;
  ui: { select(title: string, options: string[]): Promise<string | null | undefined> };
}

const CONFIG_FILE = process.env.ALINEO_PI_CONFIG || "/etc/alineo-pi.json";
/** Title prefix pi-bridge.ts keys on to route a select() dialog to the host instead of auto-cancelling. */
const MARKER = "ALINEO_PERM ";

/** Mirror of `permissions.ts` SAFE_BASH_COMMANDS. */
const SAFE_BASH_COMMANDS = new Set([
  "ls",
  "cat",
  "head",
  "tail",
  "grep",
  "rg",
  "egrep",
  "fgrep",
  "zgrep",
  "find",
  "pwd",
  "whoami",
  "id",
  "env",
  "printenv",
  "echo",
  "printf",
  "which",
  "type",
  "file",
  "stat",
  "wc",
  "date",
  "uname",
  "hostname",
  "df",
  "du",
  "tree",
  "basename",
  "dirname",
  "realpath",
  "readlink",
  "true",
  "false",
  "cmp",
  "diff",
  "column",
  "nl",
  "less",
  "more",
  "tac",
  "hexdump",
  "xxd",
  "od",
  "strings",
  "sha1sum",
  "sha256sum",
  "md5sum",
  "cksum",
]);
const SAFE_GIT_SUBCOMMANDS = new Set([
  "status",
  "log",
  "diff",
  "show",
  "branch",
  "remote",
  "rev-parse",
  "describe",
  "blame",
  "tag",
  "config",
  "ls-files",
  "ls-tree",
  "shortlog",
  "reflog",
  "cat-file",
  "for-each-ref",
  "whatchanged",
  "rev-list",
  "name-rev",
  "symbolic-ref",
  "count-objects",
]);

function toLayer(p: Partial<GatePolicy>): GatePolicy {
  return {
    default: p.default || "ask",
    rules: Array.isArray(p.rules) ? p.rules : [],
    disabledTools: Array.isArray(p.disabledTools) ? p.disabledTools : [],
    restrictToTools: Array.isArray(p.restrictToTools) ? p.restrictToTools : [],
  };
}

/** The policy as its layers: its own first, then each inherited one. Mirrors `layersOf`. */
function loadPolicy(): GatePolicy[] | null {
  try {
    const cfg = JSON.parse(readFileSync(CONFIG_FILE, "utf8")) as {
      permissions?: Partial<GatePolicy> | null;
    } | null;
    const p = cfg && cfg.permissions;
    if (!p || typeof p !== "object") return null;
    const inherited = Array.isArray(p.inherited) ? p.inherited : [];
    return [toLayer(p), ...inherited.filter((l) => l && typeof l === "object").map(toLayer)];
  } catch {
    return null;
  }
}

/** A path in a system `bin` directory: a command that the image ships, not one the agent wrote. */
const SYSTEM_BIN_PATH = /^\/(usr\/(local\/)?)?s?bin\/[^/]+$/;

function unquote(token: string): string {
  return token.replace(/['"\\]/g, "");
}

function startsWithAssignment(tokens: string[]): boolean {
  return tokens.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0] ?? "");
}

const WRAPPER_COMMANDS = new Set(["env", "command", "nice", "stdbuf", "time"]);

// Linear scan for a file output redirection — no regex (ReDoS-safe). A `>` next to `&`
// (`2>&1`, `>&2`) or preceded by a digit (`2>`) is an fd op, not a write. `&>file` writes a file.
function hasOutputRedirect(seg: string): boolean {
  for (let i = 0; i < seg.length; i++) {
    if (seg[i] !== ">") continue;
    let j = i + 1;
    if (seg[j] === ">") j++; // >>
    if (seg[j] === "|") j++; // >|
    if (seg[j] === "&") {
      // `>&2`, `2>&1`, `>&-` duplicate or close a descriptor. `>&file` writes a file.
      const c = seg[j + 1] ?? "";
      const end = seg[j + 2];
      // `>&2` is a descriptor. `>&2f` is a file named `2f`.
      if (((c >= "0" && c <= "9") || c === "-") && (end === undefined || /\s/.test(end))) {
        i = j;
        continue;
      }
      return true;
    }
    while (seg[j] === " " || seg[j] === "\t") j++;
    // `> /dev/null` discards. Any other target is a file, whatever descriptor the `>` has (`2>f`, `1>f`).
    const after = seg[j + 9];
    const discards =
      seg[i - 1] !== "&" &&
      seg.startsWith("/dev/null", j) &&
      (after === undefined || /\s/.test(after));
    if (discards) {
      i = j;
      continue;
    }
    return true;
  }
  return false;
}

/**
 * Shell syntax that runs a second command inside what looks like one reader: command
 * substitution (`$(…)`, backticks) and process substitution (`<(…)`, `>(…)`). Any of these makes
 * the whole command need a human, since the inner command is never checked.
 */
function hasNestedCommand(command: string): boolean {
  return /\$\(|`|<\(|>\(/.test(command);
}

/**
 * Split a command into the commands it runs. Separators are `&&`, `||`, `;`, newline, `|`, and a
 * lone `&` (background), which would otherwise let `ls & rm -rf x` pass as one `ls`. An `&` that
 * belongs to a redirect (`2>&1`, `&>file`, `>&2`) is not a separator.
 */
function splitCommands(command: string): string[] {
  return command
    .replace(/(^|[^&>])&(?![&>])/g, "$1;")
    .split(/&&|\|\||[;\n|]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Flags that turn a listed reader into something that runs or writes. */
const UNSAFE_READER_FLAGS: Record<string, readonly string[]> = {
  find: [
    "-exec",
    "-execdir",
    "-ok",
    "-okdir",
    "-delete",
    "-fprint",
    "-fprint0",
    "-fprintf",
    "-fls",
  ],
  rg: ["--pre", "--hostname-bin"],
  date: ["-s", "--set"],
  xxd: ["-r", "-revert"],
  tree: ["-o"],
  file: ["-C", "-m"],
};

/** Flags with which `git branch`, `git tag` and `git config` only read. */
const GIT_READ_FLAGS = new Set([
  "-a",
  "--all",
  "-r",
  "--remotes",
  "-v",
  "-vv",
  "--verbose",
  "-l",
  "--list",
  "--show-current",
  "--merged",
  "--no-merged",
  "--contains",
  "--no-contains",
  "--sort",
  "--format",
  "--points-at",
  "--get",
  "--get-all",
  "--get-regexp",
  "--show-origin",
  "--show-scope",
  "--name-only",
]);

/**
 * Whether `git <sub> <args>` only reads. Several listed subcommands also write: `branch -D`,
 * `tag name`, `config key value` (`core.fsmonitor` then runs a command at the next `git status`),
 * `remote add`, `reflog expire`, `symbolic-ref HEAD x`. And any `--output` writes a file.
 */
function gitIsReadOnly(sub: string, args: string[]): boolean {
  if (args.some((a) => a === "--output" || a.startsWith("--output="))) return false;
  const flagsOnly = () => args.every((a) => GIT_READ_FLAGS.has(a.split("=")[0] ?? a));
  switch (sub) {
    case "branch":
    case "tag":
      return args.length === 0 || flagsOnly();
    case "config":
      return args.length > 0 && GIT_READ_FLAGS.has(args[0] ?? "") && !args.includes("--add");
    case "remote":
      return (
        args.length === 0 ||
        (args[0] === "-v" && args.length === 1) ||
        args[0] === "show" ||
        args[0] === "get-url"
      );
    case "reflog":
      return args.length === 0 || args[0] === "show";
    case "symbolic-ref":
      return (
        args.filter((a) => !a.startsWith("-")).length <= 1 &&
        !args.some((a) => a === "-d" || a === "--delete")
      );
    default:
      return true;
  }
}

function hasUnsafeFlag(cmd: string, args: string[]): boolean {
  const flags = UNSAFE_READER_FLAGS[cmd];
  if (!flags) return false;
  // A one-letter flag may carry its value in the same word (`tree -ofile`).
  const short = (f: string) => f.length === 2 && f[0] === "-" && f[1] !== "-";
  return args.some((a) =>
    flags.some((f) => a === f || a.startsWith(`${f}=`) || (short(f) && a.startsWith(f))),
  );
}

/** Mirror of `permissions.ts` isReadOnlyBashCommand. */
function isReadOnlyBashCommand(command: string): boolean {
  if (hasNestedCommand(String(command))) return false;
  const segments = splitCommands(String(command));
  if (segments.length === 0) return false;
  return segments.every((seg) => {
    if (hasOutputRedirect(seg)) return false;
    // A quote or a backslash can hide a flag from the checks below (`find . "-exec"`), so the
    // tokens are read without them, as the shell would pass them on.
    let tokens = seg.split(/\s+/).filter(Boolean).map(unquote);
    // A variable set in front of the command can change what it runs (`GIT_EXTERNAL_DIFF=rm git diff`).
    if (startsWithAssignment(tokens)) return false;
    while (tokens.length > 1 && WRAPPER_COMMANDS.has(tokens[0])) tokens = tokens.slice(1);
    if (tokens[0] === "timeout" && tokens.length > 2) tokens = tokens.slice(2);
    if (startsWithAssignment(tokens)) return false;
    const first = tokens[0] ?? "";
    // A path with a directory names a file in the workspace, unless it is a system bin directory.
    if (first.includes("/") && !SYSTEM_BIN_PATH.test(first)) return false;
    const slash = first.lastIndexOf("/");
    const cmd = slash === -1 ? first : first.slice(slash + 1);
    if (!cmd) return false;
    if (hasUnsafeFlag(cmd, tokens.slice(1))) return false;
    // `xxd in out` writes `out`.
    if (cmd === "xxd" && tokens.slice(1).filter((t) => !t.startsWith("-")).length > 1) return false;
    if (SAFE_BASH_COMMANDS.has(cmd)) return true;
    if (cmd === "git" && SAFE_GIT_SUBCOMMANDS.has(tokens[1] || "")) {
      return gitIsReadOnly(tokens[1] || "", tokens.slice(2));
    }
    return false;
  });
}

/** Tool-specific target string, pulled from Pi's typed `event.input`. */
function targetOf(toolName: string, rawInput: unknown): string {
  if (!rawInput || typeof rawInput !== "object") return "";
  const input = rawInput as Record<string, unknown>;
  switch (toolName) {
    case "bash":
    case "powershell":
      return String(input.command ?? "");
    case "read":
    case "write":
    case "edit":
    case "ls":
      return String(input.path ?? "");
    case "grep":
      return String(input.pattern ?? input.query ?? "");
    case "find":
      return String(input.pattern ?? input.name ?? "");
    default:
      try {
        return JSON.stringify(input);
      } catch {
        return "";
      }
  }
}

function globToRegExp(glob: string): RegExp {
  const body = String(glob)
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${body}$`, "s");
}

function ruleMatches(rule: GateRule, toolName: string, target: string): boolean {
  if (!globToRegExp(rule.tool).test(toolName)) return false;
  if (
    rule.pattern !== undefined &&
    rule.pattern !== null &&
    !globToRegExp(rule.pattern).test(target)
  ) {
    return false;
  }
  return true;
}

/** Mirrors `STRICTNESS` in permissions.ts. */
const STRICTNESS: Record<GateAction, number> = {
  allow: 0,
  classify: 0,
  rate_limit: 1,
  ask: 2,
  deny: 3,
};

const rateOf = (rule: GateRule | undefined) =>
  rule && rule.limit ? rule.limit.count / rule.limit.windowMs : Number.POSITIVE_INFINITY;

/** The strictest answer of every layer. Mirrors `evaluatePolicy` in permissions.ts. */
function evaluate(
  layers: GatePolicy[],
  toolName: string,
  target: string,
): { action: GateAction; rule: GateRule | undefined } {
  let best: { action: GateAction; rule: GateRule | undefined } | undefined;
  for (const layer of layers) {
    const next = evaluateLayer(layer, toolName, target);
    if (
      !best ||
      STRICTNESS[next.action] > STRICTNESS[best.action] ||
      (next.action === "rate_limit" &&
        best.action === "rate_limit" &&
        rateOf(next.rule) < rateOf(best.rule))
    ) {
      best = next;
    }
  }
  return best || { action: "ask", rule: undefined };
}

/** Every rate limit that applies: one per layer whose own answer is `rate_limit`. Mirrors `rateLimitsFor`. */
function rateLimits(
  layers: GatePolicy[],
  toolName: string,
  target: string,
): Array<{ count: number; windowMs: number }> {
  const limits: Array<{ count: number; windowMs: number }> = [];
  for (const layer of layers) {
    const r = evaluateLayer(layer, toolName, target);
    if (r.action === "rate_limit" && r.rule && r.rule.limit) limits.push(r.rule.limit);
  }
  return limits;
}

function evaluateLayer(
  policy: GatePolicy,
  toolName: string,
  target: string,
): { action: GateAction; rule: GateRule | undefined } {
  if (policy.disabledTools.indexOf(toolName) !== -1) return { action: "deny", rule: undefined };
  let match: GateRule | undefined;
  for (const rule of policy.rules) {
    if (ruleMatches(rule, toolName, target)) match = rule;
  }
  let action = match ? match.action : policy.default;
  if (action === "classify") {
    action = toolName === "bash" && isReadOnlyBashCommand(target) ? "allow" : "ask";
  }
  return { action, rule: match };
}

/** Rolling-window rate limiter, keyed per call. Every limit must have room, and a refused call counts for none. */
const rateHits = new Map<string, number[]>();
function underLimits(limits: Array<{ count: number; windowMs: number }>, key: string): boolean {
  if (limits.length === 0) return true;
  const now = Date.now();
  const longest = Math.max(...limits.map((l) => l.windowMs));
  const hits = (rateHits.get(key) || []).filter((t) => t >= now - longest);
  const full = limits.some((l) => hits.filter((t) => t >= now - l.windowMs).length >= l.count);
  if (!full) hits.push(now);
  rateHits.set(key, hits);
  return !full;
}

/**
 * Apply `restrictToTools` (allowlist) then `disabledTools` (denylist) to the model's
 * visible toolset. Best-effort: `setActiveTools` may not exist on older Pi — the
 * `tool_call` deny backstop still covers `disabledTools` in that case.
 */
function applyToolset(pi: PiExtensionApi, layers: GatePolicy[]): void {
  if (typeof pi.setActiveTools !== "function" || typeof pi.getActiveTools !== "function") {
    return;
  }
  const current = pi.getActiveTools();
  if (!Array.isArray(current)) return;
  let active = current as string[];
  // Each layer filters what the one before left, so the result is the intersection.
  for (const policy of layers) {
    if (policy.restrictToTools.length > 0) {
      active = active.filter((t) => policy.restrictToTools.indexOf(t) !== -1);
    }
    if (policy.disabledTools.length > 0) {
      active = active.filter((t) => policy.disabledTools.indexOf(t) === -1);
    }
  }
  try {
    pi.setActiveTools(active);
  } catch {}
}

export default function (pi: PiExtensionApi): void {
  const layers = loadPolicy();
  if (!layers) return; // shouldn't happen — the extension is only loaded when a policy exists

  // Action methods (setActiveTools) can't be called during extension load — only from a
  // lifecycle hook once the runtime is up. Re-applying is idempotent (getActiveTools()
  // returns the already-filtered set), so run it on session start and before every turn
  // in case Pi re-registers tools.
  if (layers.some((l) => l.restrictToTools.length > 0 || l.disabledTools.length > 0)) {
    const apply = () => {
      applyToolset(pi, layers);
    };
    pi.on("session_start", apply);
    pi.on("before_agent_start", apply);
  }

  /** Session-scoped "always allow" memory, keyed tool + target. */
  const alwaysAllow = new Set<string>();

  pi.on("tool_call", async (event: ToolCallEvent, ctx: GateContext) => {
    const toolName = event.toolName;
    const target = targetOf(toolName, event.input);
    const key = `${toolName} ${target}`;

    if (alwaysAllow.has(key)) return undefined;

    const { action } = evaluate(layers, toolName, target);

    if (action === "allow") return undefined;
    if (action === "deny") {
      return {
        block: true,
        reason: `The operator's policy denies this tool call: ${toolName} ${target}`.trim(),
      };
    }
    if (action === "rate_limit") {
      return underLimits(rateLimits(layers, toolName, target), toolName)
        ? undefined
        : {
            block: true,
            reason: `Rate limit reached for ${toolName}. Wait before trying this again, or take a different approach.`,
          };
    }

    // action === "ask"
    if (!ctx.hasUI) {
      return {
        block: true,
        reason: "This tool call needs operator approval, but no UI is attached.",
      };
    }

    const title =
      MARKER + JSON.stringify({ tool: toolName, target, title: `Run ${toolName}: ${target}` });
    let raw: string | null | undefined;
    try {
      raw = await ctx.ui.select(title, ["decide"]);
    } catch {
      raw = undefined;
    }
    if (raw === undefined || raw === null) {
      return { block: true, reason: "Approval request was cancelled or timed out." };
    }

    let decision: { verdict?: string; scope?: string; feedback?: string };
    try {
      decision = JSON.parse(raw) as typeof decision;
    } catch {
      decision = { verdict: "reject" };
    }

    if (decision.verdict === "allow") {
      if (decision.scope === "always") alwaysAllow.add(key);
      return undefined;
    }
    return {
      block: true,
      reason: decision.feedback
        ? `The operator declined this and said: ${decision.feedback}`
        : "The operator declined this tool call.",
    };
  });
}
