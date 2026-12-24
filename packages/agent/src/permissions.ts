/**
 * Human-in-the-loop tool-call policy — the host-side half.
 *
 * `AgentSpec.permissions` (a mode string or a full policy) is normalized here into a
 * `NormalizedPermissionPolicy`, written into the sandbox at `/etc/alineo-pi.json`, and read
 * by the bundled Pi gate extension (`bridge/pi-permission-gate.ts`), which re-implements
 * the tiny matcher below inline (same duplication tradeoff `bridge/pi-bridge.ts` already makes —
 * the gate can't import from a published package it runs beside via jiti). Keep the two
 * matchers in sync; `test/permissions.test.ts` covers this one.
 */
// The policy *shapes* live in @alineo-labs/schema; what is left in this file is the
// behaviour that reads them. Re-exported so every existing import keeps working.
export type {
  NormalizedPermissionPolicy,
  PermissionAction,
  PermissionMode,
  PermissionPolicy,
  PermissionRule,
} from "@alineo-labs/schema";
import type {
  NormalizedPermissionPolicy,
  PermissionAction,
  PermissionMode,
  PermissionPolicy,
  PermissionRule,
} from "@alineo-labs/schema";

/**
 * Shorthand for the common cases:
 * - `"auto"` — never ask (the default; identical to not setting `permissions` at all)
 * - `"ask"` — ask before every tool call
 * - `"readonly"` — auto-allow the read-only tools (`read`/`grep`/`find`/`ls`), ask before
 *   `write`/`edit`/`bash`/`powershell`. Pi has no network tool — an agent reaches the
 *   network through `bash`, so `"readonly"` gates that by gating `bash`, not as a category.
 */
/** Read-only built-in tools — auto-allowed (and the entire toolset) under `"readonly"`. */
export const READ_ONLY_TOOLS = ["read", "grep", "find", "ls"] as const;

/**
 * First tokens that make a shell command a pure reader — used by the `"classify"` action
 * and by the `bash` rule `"readonly"` installs. Deliberately conservative: an unrecognised
 * command falls through to `ask`, never to `allow`.
 */
const SAFE_BASH_COMMANDS = [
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
] as const;

/** `git <sub>` combinations that only read. */
const SAFE_GIT_SUBCOMMANDS = [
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
] as const;

function expandMode(mode: PermissionMode): NormalizedPermissionPolicy | undefined {
  switch (mode) {
    case "auto":
      return undefined; // no gate loaded at all
    case "ask":
      return { default: "ask", rules: [], disabledTools: [], restrictToTools: [] };
    case "readonly":
      return {
        default: "ask",
        rules: [
          ...READ_ONLY_TOOLS.map((tool) => ({ tool, action: "allow" as const })),
          // If a caller widens restrictToTools to re-admit bash, still triage each call
          // rather than gating every one.
          { tool: "bash", action: "classify" as const },
        ],
        disabledTools: [],
        restrictToTools: [...READ_ONLY_TOOLS],
      };
  }
}

/**
 * Turn `AgentSpec.permissions` into the normalized policy the gate consumes, or `undefined`
 * when no gate is needed (unset, or `"auto"`).
 */
export function normalizePermissions(
  input: PermissionMode | PermissionPolicy | undefined,
): NormalizedPermissionPolicy | undefined {
  if (input === undefined) return undefined;
  if (typeof input === "string") return expandMode(input);
  return {
    default: input.default ?? "ask",
    rules: input.rules ?? [],
    disabledTools: input.disabledTools ?? [],
    restrictToTools: input.restrictToTools ?? [],
    ...(input.inherited && input.inherited.length > 0 ? { inherited: input.inherited } : {}),
  };
}

/** What `"auto"` means as a layer: every call allowed, every tool visible. */
const ALLOW_ALL: NormalizedPermissionPolicy = {
  default: "allow",
  rules: [],
  disabledTools: [],
  restrictToTools: [],
};

/** A policy without its inherited chain: one layer. */
function ownLayer(p: NormalizedPermissionPolicy): NormalizedPermissionPolicy {
  const { inherited: _inherited, ...own } = p;
  return own;
}

/** The policy and every inherited layer, own first. */
function layersOf(policy: NormalizedPermissionPolicy): NormalizedPermissionPolicy[] {
  return [ownLayer(policy), ...(policy.inherited ?? []).map(ownLayer)];
}

/**
 * The child's permissions, narrowed by its parent's: the child keeps its own policy, and its
 * `inherited` chain becomes the parent's own policy followed by the parent's chain. A call then
 * gets the strictest answer of all of them (`evaluatePolicy`), so a child can only tighten.
 *
 * Whatever `inherited` the child spec carried is replaced, never kept: an agent that writes its
 * child's spec cannot drop a layer. A parent with no policy (`"auto"` or unset) and no chain adds
 * nothing. A child with no policy under a parent that has one gets an allow-all own layer, so the
 * gate still loads and the parent's layers still apply.
 *
 * Idempotent: computed from the parent alone, so narrowing an already-narrowed child against the
 * same parent changes nothing.
 */
export function narrowPermissions(
  parent: PermissionMode | PermissionPolicy | undefined,
  child: PermissionMode | PermissionPolicy | undefined,
): PermissionMode | PermissionPolicy | undefined {
  const parentPolicy = normalizePermissions(parent);
  const chain = parentPolicy ? layersOf(parentPolicy) : [];
  const childPolicy = normalizePermissions(child);
  if (chain.length === 0) {
    if (childPolicy?.inherited === undefined) return child;
    return ownLayer(childPolicy);
  }
  return { ...ownLayer(childPolicy ?? ALLOW_ALL), inherited: chain };
}

/**
 * True when every layer of the policy lets the model see `tool`: no layer disables it, and every
 * layer that restricts the toolset lists it.
 */
export function toolAllowed(policy: NormalizedPermissionPolicy, tool: string): boolean {
  return layersOf(policy).every(
    (layer) =>
      !layer.disabledTools.includes(tool) &&
      (layer.restrictToTools.length === 0 || layer.restrictToTools.includes(tool)),
  );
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

/**
 * True if `seg` contains a file output redirection (`> file`, `>> file`). A `>` immediately
 * followed by `&` (`2>&1`, `>&2`) or preceded by a digit (`2>`, stderr) is a file-descriptor
 * op, not a file write. `&>file` sends both streams to a file, so it counts as a write. Linear
 * scan — no regex (ReDoS-safe).
 */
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

/**
 * Best-effort read-vs-write triage of a shell command. `true` = every sub-command is a
 * recognised pure reader with no output redirection; `false` = something needs a human.
 * Mirrored verbatim in `bridge/pi-permission-gate.ts`.
 */
export function isReadOnlyBashCommand(command: string): boolean {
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
    if ((SAFE_BASH_COMMANDS as readonly string[]).includes(cmd)) return true;
    if (cmd === "git" && (SAFE_GIT_SUBCOMMANDS as readonly string[]).includes(tokens[1] ?? "")) {
      return gitIsReadOnly(tokens[1] ?? "", tokens.slice(2));
    }
    return false;
  });
}

/** Compile a rule glob to an anchored RegExp. `*` → `.*`, `?` → `.`, everything else literal. */
function globToRegExp(glob: string): RegExp {
  const body = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${body}$`, "s");
}

function ruleMatches(rule: PermissionRule, tool: string, target: string): boolean {
  if (!globToRegExp(rule.tool).test(tool)) return false;
  if (rule.pattern !== undefined && !globToRegExp(rule.pattern).test(target)) return false;
  return true;
}

/** How strict each resolved action is. `classify` never reaches here: it resolves first. */
const STRICTNESS: Record<PermissionAction, number> = {
  allow: 0,
  classify: 0,
  rate_limit: 1,
  ask: 2,
  deny: 3,
};

/** A limit's rate per millisecond: lower is stricter. */
const rateOf = (rule?: PermissionRule) =>
  rule?.limit ? rule.limit.count / rule.limit.windowMs : Number.POSITIVE_INFINITY;

/**
 * Resolve a tool call to an action. Each layer (the policy, then each inherited one) resolves to
 * its last matching rule's action or its default, with `disabledTools` as `"deny"` and
 * `"classify"` as `"allow"` or `"ask"` (bash reader-triage; any other tool → `"ask"`). The
 * strictest wins: `deny` over `ask` over `rate_limit` over `allow`. Between two `rate_limit`
 * layers, the lower rate wins.
 */
export function evaluatePolicy(
  policy: NormalizedPermissionPolicy,
  tool: string,
  target: string,
): { action: PermissionAction; rule?: PermissionRule } {
  let best: { action: PermissionAction; rule?: PermissionRule } | undefined;
  for (const layer of layersOf(policy)) {
    const next = evaluateLayer(layer, tool, target);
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
  return best!;
}

/**
 * Every rate limit that applies to a call: one for each layer whose own answer is `rate_limit`.
 * `evaluatePolicy` names only one of them, and a child could otherwise loosen its parent's limit
 * by adding a rule with a lower rate over a longer window. Every one of them must have room.
 */
export function rateLimitsFor(
  policy: NormalizedPermissionPolicy,
  tool: string,
  target: string,
): Array<{ count: number; windowMs: number }> {
  const limits: Array<{ count: number; windowMs: number }> = [];
  for (const layer of layersOf(policy)) {
    const r = evaluateLayer(layer, tool, target);
    if (r.action === "rate_limit" && r.rule?.limit) limits.push(r.rule.limit);
  }
  return limits;
}

function evaluateLayer(
  policy: NormalizedPermissionPolicy,
  tool: string,
  target: string,
): { action: PermissionAction; rule?: PermissionRule } {
  if (policy.disabledTools.includes(tool)) return { action: "deny" };
  let match: PermissionRule | undefined;
  for (const rule of policy.rules) {
    if (ruleMatches(rule, tool, target)) match = rule;
  }
  const action = match ? match.action : policy.default;
  if (action === "classify") {
    const resolved = tool === "bash" && isReadOnlyBashCommand(target) ? "allow" : "ask";
    return { action: resolved, rule: match };
  }
  return match ? { action: match.action, rule: match } : { action: policy.default };
}
