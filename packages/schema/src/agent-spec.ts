/**
 * `AgentSpec` — the JSON an agent is defined by.
 *
 * Both the documented `interface` and the `AgentSpecSchema` that validates it are kept by
 * hand, deliberately: the interface carries doc comments that `z.infer<>` would erase, and
 * they are what a reader sees on hover. `agent-spec.test.ts` asserts at the type level that
 * the two cannot drift apart, which buys the safety of a single source without the DX loss.
 *
 * `validateAgentSpec()` and `AgentSpecValidationError` stay in `@alineo-labs/agent` — they
 * are behaviour, and this package has none.
 *
 * Moved here from `@alineo-labs/agent` so that `apps/alineod` can stop modelling it as
 * `z.record(z.unknown())` and emit a real `AgentSpec` into its OpenAPI spec.
 */
import * as z from "zod";
import type { PermissionMode, PermissionPolicy } from "./permissions";

/** Renders an arbitrary invalid field value for an error message without risking "[object Object]". */
function describeValue(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    // JSON.stringify's type says it always returns string, but at runtime it returns
    // undefined for values it can't represent (function, symbol, undefined itself).
    const json = JSON.stringify(value) as string | undefined;
    if (json !== undefined) return json;
  } catch {
    // circular reference or similar -- fall through to the primitive-safe rendering below
  }
  return typeof value === "object" && value !== null
    ? Object.prototype.toString.call(value)
    : String(value);
}

/**
 * Opt-in alternative to a plain `AgentSpec.env` string value — instead of interpolating
 * straight into the container's environment, `credential` is registered with the sandbox's
 * `CredentialBroker` via `sb.credentials.set()` and injected transparently into outbound
 * requests to `host`. The sandbox process never sees the resolved value at all. Requires the
 * agent's sandbox to be created with `credentialProxy: true` — `Alineo.start()`/`.resume()`/
 * `.spawn()` set this automatically whenever `env` contains at least one binding like this.
 */
export interface CredentialEnvBinding {
  /** Host env var reference to resolve the real value from, e.g. `"${OPENAI_API_KEY}"`. */
  credential: string;
  /** FQDN or wildcard domain this credential is injected for. */
  host: string;
  /** Narrows the binding to requests whose path starts with this prefix. */
  pathPrefix?: string;
  /**
   * How the credential reaches the request. `header` adds `name: <value>`. `substitution`
   * replaces every literal `placeholder` in the listed request surfaces with the value — the
   * request must already contain `placeholder` verbatim (put it in a base URL, say). Mirrors
   * `@alineo-labs/core`'s `CredentialInjection`; `packages/agent/test/schema.test.ts` is the
   * drift check.
   */
  injection:
    | { type: "header"; name: string }
    | {
        type: "substitution";
        placeholder: string;
        in: Array<"path" | "query" | "header" | "body">;
      };
  /**
   * `"hold"` gates outbound egress to `host` behind a human decision: the agent's sandbox
   * starts with `host` denied at the egress sidecar, the first request to it pauses and
   * raises an approval request, and the host is allowed only once someone approves. Requires
   * an `onEgressRequest` handler on `Alineo.start()`. Omit for the default (the host is
   * reachable as soon as the credential is bound).
   */
  approval?: "hold";
}

/**
 * A single named setup step run inside the sandbox after Pi CLI install,
 * before the snapshot is taken. The step is a bash shell command.
 */
export interface SetupStep {
  /** Human-readable label shown in logs and included in the setup hash. */
  name: string;
  /** Shell command to run (bash). */
  run: string;
  /** If set, the command runs as `cd <cwd> && <run>`. */
  cwd?: string;
}

/**
 * JSON spec for an agent — typically loaded from an `agent.json` file on disk.
 * Pass it to `Alineo.start(spec)` — read it from disk yourself first (e.g.
 * `await Bun.file(path).json()`) if it's not already an in-memory object.
 *
 * Environment variable references in `env` values are interpolated from
 * `process.env` at load time: `"${MY_API_KEY}"` → `process.env.MY_API_KEY`.
 */
export interface AgentSpec {
  $schema?: string;
  /** Unique identifier for this agent. Used as the sandbox session name. */
  name: string;
  /** Human-readable display name. */
  title?: string;
  description?: string;
  author?: string;
  categories?: string[];
  /**
   * Agent-loop driver to run inside the sandbox: `"pi"`, `"claude-code"` or `"codex"`.
   *
   * Not `cli`: that said the driver *is* a CLI, which is true of Pi and accidental in
   * general. `claude-code` runs through the Claude Agent SDK, so `cli: "claude-code"` would
   * have read as a category error.
   */
  harness: "pi" | "claude-code" | "codex";
  /**
   * npm version specifier for the harness, e.g. `"1.2.3"`, `"^1.2.0"`, or a
   * dist-tag like `"latest"`. Passed directly to
   * `npm install -g <harness package>@<harnessVersion>`: Pi's package for `"pi"`, the Claude
   * Agent SDK for `"claude-code"`, `@openai/codex` for `"codex"`. When
   * omitted, `install()` runs the bare package name and npm resolves
   * whatever it considers latest. Included in the setup-hash cache key, so
   * changing it forces a fresh snapshot rebuild.
   */
  harnessVersion?: string;
  /**
   * AI provider passed to the CLI via `--provider`. For Pi with a direct Google
   * API key, omit this (Pi defaults to the Google Generative AI endpoint).
   */
  provider?: string;
  /**
   * Model ID passed to the CLI via `--model`. **Required.**
   *
   * This is the model the agent actually runs on, so a spec has to name it. When it was
   * optional the agent silently inherited the harness's own default, which meant a run's
   * results couldn't be attributed to a model after the fact — the same class of problem as
   * a result that reports success without having done the work.
   *
   * For Pi 0.80.x with a free Google AI Studio key, use `"gemini-flash-latest"`
   * (Pi's alias for gemini-3.5-flash via the direct Google Generative AI API).
   */
  model: string;
  /**
   * APT packages to install in the sandbox before starting the CLI.
   * Example: `["python3", "git"]`. `nodejs_22` and `nodejs` are silently ignored
   * since the base image is `node:22`.
   */
  packages?: string[];
  /**
   * Environment variables available inside the sandbox.
   * Values may reference host env vars: `{ GEMINI_API_KEY: "${GEMINI_API_KEY}" }`.
   *
   * A value can instead be a `CredentialEnvBinding` to opt that one key out of plain env-var
   * interpolation entirely — the key never becomes a container env var; its value is injected
   * transparently into matching outbound requests instead. See `CredentialEnvBinding`.
   */
  env?: Record<string, string | CredentialEnvBinding>;
  /**
   * CPU/memory/GPU resource limits for the sandbox container.
   * Falls back to defaults in `alineo.config.json` if omitted.
   */
  resources?: { cpu: string; memory: string; gpu?: string };
  /** Not read anywhere in `alineo`; has no effect on the sandbox. */
  metadata?: Record<string, string>;
  /**
   * Not read by `alineo` itself — used by `alineo add`, which fetches
   * and saves each dependency spec first, depth-first.
   */
  registryDependencies?: string[];
  /**
   * Setup steps run inside the sandbox after Pi CLI install, before the snapshot.
   * Baked into the snapshot — any change to a step invalidates the cache automatically.
   * Example: create directories, write seed files, install project dependencies.
   */
  setup?: SetupStep[];
  /**
   * Remaining budget for `Alineo.spawn()` calls made from inside this agent's sandbox.
   * Translated by `Alineo.start()`/`Alineo.resume()` into the `ALINEO_SPAWN_DEPTH` env var.
   * `Alineo.spawn()` reads that value, refuses unless it's a positive integer, and
   * force-injects `value - 1` into the spawned child — a tamper-resistant counter,
   * not something a spec or the model can hand-propagate. Omit to disable spawning
   * entirely (the default — most agents never need it).
   */
  spawnDepth?: number;
  /**
   * Remaining budget for total agents this lineage may spawn — a resource
   * ceiling, distinct from `spawnDepth`'s nesting-depth limit. Translated by
   * `Alineo.start()`/`Alineo.resume()` into the `ALINEO_MAX_AGENTS` env var and
   * force-decremented into each spawned child, the same tamper-resistant
   * pattern as `spawnDepth`. Unlike `spawnDepth`, omitting this means
   * "uncapped" for this dimension, not "spawning disabled" — `spawnDepth`
   * alone still gates whether spawning is allowed at all. Enforced
   * per-lineage only: sibling branches spawned in parallel don't share or
   * coordinate this budget with each other.
   */
  maxAgents?: number;
  /**
   * Durable team identity for this agent's `.resourceRef` — see `@alineo-labs/memory`'s
   * `ResourceRef.teamId`. Unset by default (unlike `resourceId`, which always gets
   * `spec.name` as its own default) — most agents aren't tied to a team-scoped memory.
   * `Alineo.start()`/`.resume()` also thread this into `SandboxOptions.teamId`/
   * `RestoreSnapshotOptions.teamId` so it stays consistent with the ledger, not just
   * `.resourceRef` — otherwise a team-scoped agent's own episodic history would be
   * unreachable through its own `resourceRef`, since `episodicRecall()` enforces `teamId`
   * strictly. `Alineo.spawn()` passes `SandboxHandle.fork()`'s `resourceId`/`teamId` override
   * (see its own doc comment) so a spawned child's ledger record matches its
   * `.resourceRef` too, rather than silently inheriting the parent's.
   */
  teamId?: string;
  /**
   * Durable resource identity for this agent's `.resourceRef` — see `@alineo-labs/memory`'s
   * `ResourceRef.resourceId`. Defaults to `spec.name` when unset, same as the implicit
   * behavior before this field existed.
   *
   * Exists as its own field, separate from `name`, specifically for `Alineo.spawn()`: a
   * spawned child's `.name` is overwritten to the forked sandbox's auto-generated ledger name
   * (`fork-<parent>-<id>`, used for `alineo agents` display and future fork labeling) — not
   * `childSpec.name`. Without a separate `resourceId` field, a spawned child's memory scope
   * would silently become that auto-generated name instead of the identity the spec author
   * actually declared. `Alineo.spawn()` freezes this to `childSpec.resourceId ?? childSpec.name`
   * before the rename happens, so a spawned child's memory scope is stable and predictable
   * regardless of what the ledger ends up calling the forked sandbox.
   */
  resourceId?: string;
  /**
   * Human-in-the-loop tool-call policy, enforced by a bundled Pi extension that runs on
   * every tool call before it executes. Either a mode shorthand (`"auto"` — the default,
   * never ask; `"ask"` — ask before every call; `"readonly"` — auto-allow reads, ask before
   * writes/exec) or a full `PermissionPolicy` with ordered per-tool / per-pattern rules
   * (last match wins). When set to anything other than `"auto"`, a `permission_request`
   * event is emitted on the agent stream for each gated call; resolve it with
   * `agent.resolvePermission(requestId, decision)`.
   */
  permissions?: PermissionMode | PermissionPolicy;
  /**
   * Policy for a turn that didn't finish successfully — a model/tool failure (an upstream API
   * error ending the turn) or alineod restarting mid-turn, unified under one field rather than
   * two separate half-answers to the same question. `"fail"` (the default — unchanged from
   * behavior before this field existed) settles the turn failed immediately, no hold. `"ask"`
   * holds the agent — state `"blocked"` — until an operator resolves it: `alineo prompt` to
   * retry (optionally with corrective text), `alineo stop` to give up. `"retry"` automatically
   * re-prompts up to `maxRetries` times before falling back to an `"ask"`-style hold. Supervision
   * is opt-in: every spec written before this field existed keeps settling failed immediately,
   * and a turn can have real side effects (a sent email, a `git push`), so silent auto-retry is
   * never assumed — a deployment that wants `"ask"` or `"retry"` opts in explicitly.
   */
  onFailure?: "ask" | "retry" | "fail";
  /** Required in effect when `onFailure` is `"retry"` — how many automatic re-prompts before
   *  falling back to `"ask"`. No default: an explicit number is required, not guessed. */
  maxRetries?: number;
  /**
   * Cross-turn circuit breaker, independent of `onFailure`/`maxRetries`: after this many
   * CONSECUTIVE failed turns — however they were triggered, automatic retries or an operator
   * manually re-prompting a blocked agent — the agent is forced to `"blocked"` regardless of
   * what `onFailure` says, so a declared retry budget (or a patient operator) can't turn into an
   * unbounded cost loop. Resets to zero on any turn that succeeds. Default 3.
   */
  maxConsecutiveFailures?: number;
  /**
   * Keep the agent's files and harness session on persistent volumes: one at `/workspace`, one at
   * the harness's session dir. If the container is later gone entirely, `Alineo.resume()` starts
   * a new one with the same volumes and the harness continues its session. Nothing is copied
   * after a turn. Files elsewhere in the container, including the rest of `/root`, are not kept.
   * The volumes outlive the agent; `alineo volumes prune` removes those of closed agents. Off by
   * default: the volumes use host disk until they are pruned. The name is kept from when this
   * took a per-turn tarball checkpoint.
   */
  checkpoint?: boolean;
}

/**
 * Runtime schema for `SetupStep`/`AgentSpec` above. Kept as a separate Zod schema rather than
 * generating the interfaces from it (`z.infer<>`) so the hand-written interfaces above can carry
 * full field-level JSDoc — TypeScript doesn't propagate comments through generic type inference,
 * and that documentation is load-bearing (it's what IDE hover/autocomplete shows spec authors).
 * If you add/change/remove a field on `AgentSpec`/`SetupStep`, update the matching schema field
 * here too — `packages/agent/test/schema.test.ts` is the drift check.
 */
const CredentialEnvBindingSchema = z
  .object({
    credential: z
      .string({ error: "Each credential env binding must have a 'credential' string" })
      .describe('Host env var reference that holds the value, for example "${OPENAI_API_KEY}".'),
    host: z
      .string({ error: "Each credential env binding must have a 'host' string" })
      .describe("FQDN or wildcard domain the credential is injected for."),
    pathPrefix: z
      .string()
      .optional()
      .describe("Inject only into requests whose path starts with this prefix."),
    injection: z
      .union([
        z.object({
          type: z.literal("header").describe("Add the credential as a request header."),
          name: z.string().describe("Header name, for example Authorization."),
        }),
        z.object({
          type: z
            .literal("substitution")
            .describe("Replace a placeholder in the request with the credential."),
          placeholder: z
            .string()
            .describe("Literal text in the request that the credential replaces."),
          in: z
            .array(z.enum(["path", "query", "header", "body"]))
            .min(1)
            .describe("Parts of the request where the placeholder is replaced."),
        }),
      ])
      .describe("How the credential reaches the request."),
    approval: z
      .literal("hold")
      .optional()
      .describe('"hold" keeps the host blocked until a human approves the first request.'),
  })
  .loose();

const SetupStepSchema = z
  .object({
    name: z
      .string({ error: "Each setup step must have a 'name' string" })
      .describe("Label shown in logs and included in the setup hash."),
    run: z
      .string({ error: "Each setup step must have a 'run' string" })
      .describe("Shell command to run (bash)."),
    cwd: z.string().optional().describe("If set, the command runs as `cd <cwd> && <run>`."),
  })
  .loose();

const PermissionActionSchema = z.enum(["allow", "ask", "deny", "rate_limit", "classify"]);

const PermissionRuleSchema = z
  .object({
    tool: z
      .string({ error: "Each permission rule must have a 'tool' string" })
      .describe('Tool name or glob, for example "bash" or "*".'),
    pattern: z
      .string()
      .optional()
      .describe(
        "Glob matched against the call's target: the command, path or query. Omit to match every call to the tool.",
      ),
    action: PermissionActionSchema.describe(
      "What a matching call gets: allow, ask, deny, rate_limit (allow up to `limit`, then deny) or classify (allow read-only shell commands, ask for the rest).",
    ),
    limit: z
      .object({
        count: z.number().int().positive().describe("Most calls allowed in one window."),
        windowMs: z
          .number()
          .int()
          .positive()
          .describe("Length of the rolling window in milliseconds."),
      })
      .optional()
      .describe("For rate_limit only: the ceiling and the window."),
  })
  .loose();

const NormalizedPermissionPolicySchema = z
  .object({
    default: PermissionActionSchema.describe(
      "Action when no rule matches: allow, ask, deny, rate_limit (allow up to `limit`, then deny) or classify (allow read-only shell commands, ask for the rest).",
    ),
    rules: z.array(PermissionRuleSchema).describe("Checked in order. The last matching rule wins."),
    disabledTools: z.array(z.string()).describe("Tools the agent may never call."),
    restrictToTools: z
      .array(z.string())
      .describe("If not empty, the only tools the model can see."),
  })
  .loose();

const PermissionPolicySchema = z
  .object({
    default: PermissionActionSchema.optional().describe(
      "Action when no rule matches: allow, ask, deny, rate_limit (allow up to `limit`, then deny) or classify (allow read-only shell commands, ask for the rest).",
    ),
    rules: z
      .array(PermissionRuleSchema)
      .optional()
      .describe("Checked in order. The last matching rule wins."),
    disabledTools: z.array(z.string()).optional().describe("Tools the agent may never call."),
    restrictToTools: z
      .array(z.string())
      .optional()
      .describe("If set, the only tools the model can see."),
    inherited: z
      .array(NormalizedPermissionPolicySchema)
      .optional()
      .describe(
        "Ancestor policies, nearest first. Set by alineo on spawn from the parent, never by hand. A call gets the strictest answer of this policy and every inherited one.",
      ),
  })
  .loose();

const PermissionsSchema = z.union([z.enum(["auto", "ask", "readonly"]), PermissionPolicySchema]);

/** The harnesses an agent can run on. */
export type HarnessId = "pi" | "claude-code" | "codex";

/**
 * A harness with its version pinned, as an object. `"pi"` and `{ id: "pi" }` mean the same.
 * `version` is what the top-level `harnessVersion` was.
 */
export interface HarnessRef {
  id: HarnessId;
  /** npm version specifier for the harness package, e.g. `"1.2.3"` or `"latest"`. */
  version?: string;
}

/**
 * A model with the provider that serves it, as an object. `"gpt-5-codex"` and
 * `{ id: "gpt-5-codex" }` mean the same. `provider` is what the top-level `provider` was.
 */
export interface ModelRef {
  /** For Pi, passed as `--provider`. The other harnesses have one native provider. */
  provider?: string;
  id: string;
}

/**
 * What an author may write. Same as {@link AgentSpec}, except `harness` and `model` may each be
 * an object that carries its own version or provider. `validateAgentSpec()` turns this into
 * an `AgentSpec`, which is what the runtime reads.
 *
 * The top-level `provider` and `harnessVersion` still work and are deprecated: they say which
 * harness or model they belong to only by sitting next to it.
 */
export interface AgentSpecInput extends Omit<AgentSpec, "harness" | "model"> {
  harness: HarnessId | HarnessRef;
  model: string | ModelRef;
}

/** The provider a non-Pi harness runs on. A spec that names another one is wrong. */
const NATIVE_PROVIDER: Partial<Record<HarnessId, string>> = {
  "claude-code": "anthropic",
  codex: "openai",
};

/** Turn an authored spec into the flat shape the runtime reads. Run it on a validated spec. */
export function normalizeAgentSpec(input: AgentSpecInput): AgentSpec {
  const { harness, model, ...rest } = input;
  const harnessId = typeof harness === "string" ? harness : harness.id;
  const harnessVersion =
    (typeof harness === "string" ? undefined : harness.version) ?? input.harnessVersion;
  const modelId = typeof model === "string" ? model : model.id;
  const provider = (typeof model === "string" ? undefined : model.provider) ?? input.provider;
  const out: AgentSpec = { ...rest, harness: harnessId, model: modelId };
  if (harnessVersion !== undefined) out.harnessVersion = harnessVersion;
  else delete out.harnessVersion;
  if (provider !== undefined) out.provider = provider;
  else delete out.provider;
  return out;
}

/** The deprecated top-level fields a spec still uses, and what replaces each. */
export function deprecatedSpecFields(
  input: Pick<AgentSpecInput, "provider" | "harnessVersion">,
): Array<{ field: string; use: string }> {
  const out: Array<{ field: string; use: string }> = [];
  if (input.provider !== undefined) out.push({ field: "provider", use: "model.provider" });
  if (input.harnessVersion !== undefined) {
    out.push({ field: "harnessVersion", use: "harness.version" });
  }
  return out;
}

/** The harness id inside `{ id }`, so an error names `cursor` and not `{"id":"cursor"}`. */
function harnessIdOf(input: unknown): unknown {
  return typeof input === "object" && input !== null && "id" in input ? input.id : input;
}

const HarnessIdSchema = z.enum(["pi", "claude-code", "codex"], {
  error: (issue) =>
    issue.input === undefined
      ? "Agent spec must have a 'harness' field. Supported values: pi, claude-code, codex"
      : `Unsupported harness: '${describeValue(harnessIdOf(issue.input))}'. Supported values: pi, claude-code, codex`,
});

const nonNegativeIntSpecField = (fieldName: string) =>
  z
    .number({ error: `Agent spec '${fieldName}' must be a non-negative integer if set` })
    .int(`Agent spec '${fieldName}' must be a non-negative integer if set`)
    .nonnegative(`Agent spec '${fieldName}' must be a non-negative integer if set`)
    .optional();

export const AgentSpecSchema = z
  .object({
    $schema: z.string().optional().describe("Editor hint that points at this schema."),
    name: z
      .string({
        error: (issue) =>
          issue.input === undefined
            ? "Agent spec must have a 'name' string"
            : "Agent spec 'name' must be a string",
      })
      .min(1, "Agent spec must have a 'name' string")
      .describe(
        "Unique identifier. Used as the saved filename (<name>.json) and the sandbox session name.",
      ),
    title: z.string().optional().describe("Human-readable display name."),
    description: z
      .string()
      .optional()
      .describe("Shown by `alineo list`, falling back from `title` if unset."),
    author: z.string().optional().describe("Author name and optional URL."),
    categories: z.array(z.string()).optional().describe("Tags for discovery. Informational only."),
    harness: z
      .union(
        [
          HarnessIdSchema,
          z.object({
            id: HarnessIdSchema.describe("Which harness to run."),
            version: z
              .string()
              .optional()
              .describe(
                'npm version specifier for the harness package, for example "1.2.3" or "latest".',
              ),
          }),
        ],
        {
          error: (issue) =>
            issue.input === undefined
              ? "Agent spec must have a 'harness' field. Supported values: pi, claude-code, codex"
              : `Unsupported harness: '${describeValue(harnessIdOf(issue.input))}'. Supported values: pi, claude-code, codex`,
        },
      )
      .describe(
        'Agent loop to run inside the sandbox: "pi", "claude-code" (Claude Agent SDK) or "codex". Write { "id", "version" } to pin a version.',
      ),
    harnessVersion: z
      .string()
      .optional()
      .describe("Deprecated: use harness.version. npm version specifier for the harness package."),
    provider: z
      .string()
      .optional()
      .describe(
        "Deprecated: use model.provider. claude-code runs only on anthropic and codex only on openai.",
      ),
    model: z
      .union(
        [
          z
            .string()
            .min(1, "Agent spec must have a 'model' string — name the model this agent runs on"),
          z.object({
            provider: z
              .string()
              .optional()
              .describe(
                "AI provider. For Pi, passed as --provider. claude-code runs only on anthropic and codex only on openai.",
              ),
            id: z
              .string()
              .min(1, "Agent spec 'model.id' must name the model this agent runs on")
              .describe("The model the agent runs on."),
          }),
        ],
        {
          error: (issue) =>
            issue.input === undefined
              ? "Agent spec must have a 'model' string — name the model this agent runs on"
              : "Agent spec 'model' must be a string, or an object with an 'id'",
        },
      )
      .describe(
        'The model the agent runs on. Write { "provider", "id" } to name the provider with it.',
      ),
    packages: z
      .array(z.string())
      .optional()
      .describe(
        "APT packages installed before the harness. nodejs and nodejs_22 are ignored (the base image is node:22).",
      ),
    env: z
      .record(z.string(), z.union([z.string(), CredentialEnvBindingSchema]))
      .optional()
      .describe(
        'Environment variables in the sandbox. A string can name a host variable ("${MY_API_KEY}"). A credential binding keeps the value out of the sandbox.',
      ),
    resources: z
      .object({
        cpu: z.string().describe('CPU limit, for example "1000m".'),
        memory: z.string().describe('Memory limit, for example "1Gi".'),
        gpu: z.string().optional().describe("GPU limit."),
      })
      .optional()
      .describe("Container limits. Falls back to defaults.resources in alineo.config.json."),
    metadata: z.record(z.string(), z.string()).optional().describe("Not read anywhere in alineo."),
    registryDependencies: z
      .array(z.string())
      .optional()
      .describe(
        "URLs of other agent specs. `alineo add` saves each one first, depth-first. No cycle detection.",
      ),
    setup: z
      .array(SetupStepSchema)
      .optional()
      .describe("Steps run in the sandbox after the harness install, before the snapshot."),
    spawnDepth: nonNegativeIntSpecField("spawnDepth").describe(
      "How many levels of child agents may be spawned. Omit to disable spawning.",
    ),
    maxAgents: nonNegativeIntSpecField("maxAgents").describe(
      "Most agents that may be spawned below this one. The SDK counts per lineage, alineod counts the whole subtree. Omit for no cap.",
    ),
    teamId: z.string().optional().describe("Team identity for memory."),
    resourceId: z.string().optional().describe("Resource identity for memory. Defaults to `name`."),
    permissions: PermissionsSchema.optional().describe(
      'Which tool calls need approval: "auto" (never ask), "ask", "readonly" or a full policy.',
    ),
    onFailure: z
      .enum(["ask", "retry", "fail"])
      .optional()
      .describe('What a failed turn does under alineod: "fail" (default), "ask" or "retry".'),
    maxRetries: nonNegativeIntSpecField("maxRetries").describe(
      'Automatic re-prompts when onFailure is "retry".',
    ),
    maxConsecutiveFailures: nonNegativeIntSpecField("maxConsecutiveFailures").describe(
      "Failed turns in a row before the agent is blocked. Default 3.",
    ),
    checkpoint: z
      .boolean()
      .optional()
      .describe("Keep /workspace and the harness session on persistent volumes. Off by default."),
  })
  // Unknown keys pass through untouched rather than being stripped or rejected — matches the
  // old hand-rolled validator's behavior (it only ever checked a few fields and cast the rest
  // through) and keeps forward-compat with spec fields introduced by a newer alineo version.
  .loose()
  .superRefine((spec, ctx) => {
    const harnessId = typeof spec.harness === "string" ? spec.harness : spec.harness.id;
    const nested = typeof spec.harness === "string" ? undefined : spec.harness.version;
    if (
      nested !== undefined &&
      spec.harnessVersion !== undefined &&
      nested !== spec.harnessVersion
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["harnessVersion"],
        message: `'harnessVersion' (${spec.harnessVersion}) conflicts with 'harness.version' (${nested}). Set only 'harness.version'.`,
      });
    }
    const modelProvider = typeof spec.model === "string" ? undefined : spec.model.provider;
    if (
      modelProvider !== undefined &&
      spec.provider !== undefined &&
      modelProvider !== spec.provider
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["provider"],
        message: `'provider' (${spec.provider}) conflicts with 'model.provider' (${modelProvider}). Set only 'model.provider'.`,
      });
    }
    // The other harnesses run on one provider each. Pi was the only one that read this field,
    // so for them a stray value would be ignored without a word.
    const provider = modelProvider ?? spec.provider;
    const native = NATIVE_PROVIDER[harnessId];
    if (native !== undefined && provider !== undefined && provider !== native) {
      ctx.addIssue({
        code: "custom",
        path: ["model", "provider"],
        message: `The ${harnessId} harness runs on ${native} models, but the provider is '${provider}'. Remove the provider, or use the pi harness.`,
      });
    }
  });
