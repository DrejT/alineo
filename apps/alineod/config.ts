/**
 * alineod configuration.
 *
 * Every environment variable is declared rather than read inline, so the set is knowable: the
 * docs table is generated from these declarations (`bun run env-docs`), a rename keeps working
 * through `aliases`, and a bad value is rejected at startup instead of silently becoming `NaN`.
 *
 * `loopd` / `swarmd` were taken as names elsewhere; this is `alineod`. See research/daemon.md.
 */
import { availableParallelism } from "node:os";
import { defineEnv, readEnvGroup } from "@alineo-labs/config-shared";
import { z } from "zod";

const ms = z.coerce.number().int().positive();
const path = z.string().min(1);
/** `true`/`false`/`1`/`0` — `z.coerce.boolean()` would read the string "false" as true. */
const flag = z.enum(["true", "false", "1", "0"]).transform((v) => v === "true" || v === "1");
const nonNegativeInt = z.coerce.number().int().nonnegative();

/**
 * Adaptive default for admission concurrency (admission-control.md): self-sizes per box instead
 * of encoding one VPS's number as gospel — `central-config.md`'s own incident ("four concurrent
 * forks on one vCPU left an agent unprovisioned after 325s") was exactly that mistake. Leaves one
 * core of headroom for the event loop / everything else alineod does concurrently; never below 1.
 */
const defaultAdmissionConcurrency = Math.max(1, availableParallelism() - 1);

/**
 * Warnings raised while reading the environment (deprecated names, so far).
 *
 * Collected rather than logged: this module is evaluated on import, which can happen before
 * `installLoggerFromEnv()` runs, and a warning written to a not-yet-installed logger would be
 * dropped. `server.ts` drains this once logging is up.
 */
export const configWarnings: string[] = [];

const ENV_VARS = {
  PORT: defineEnv({
    name: "ALINEOD_PORT",
    description: "HTTP + SSE listen port.",
    schema: z.coerce.number().int().positive().max(65535),
    default: 4600,
  }),
  HOSTNAME: defineEnv({
    name: "ALINEOD_HOSTNAME",
    description:
      "The address to listen on. `127.0.0.1` (the default) keeps alineod reachable only from this host. The container image sets `0.0.0.0`, which a published port needs. With no `ALINEOD_AUTH_TOKEN` and a non-loopback address, alineod refuses to start outside a container. In a container it starts only if a sandbox cannot reach the port: it probes its own port from the Docker bridge gateway and from `ALINEOD_AGENT_URL`'s host before it serves. `ALINEOD_INSECURE` turns the refusal off.",
    schema: z.string().min(1),
    default: "127.0.0.1",
  }),
  INSECURE: defineEnv({
    name: "ALINEOD_INSECURE",
    description:
      "Serve the operator API with no authentication even where something other than this host can reach it (see `ALINEOD_HOSTNAME`). Anyone who reaches the port can then start, steer and stop agents. Set it only when a firewall or a private network you control keeps everyone else out.",
    schema: flag,
    default: false,
  }),
  AUTH_TOKEN: defineEnv({
    name: "ALINEOD_AUTH_TOKEN",
    description:
      "A shared secret. When set, every request except `GET /health` must send `Authorization: Bearer <token>`, or it gets a 401. Everyone who holds the token is one tenant, so this is authentication and not isolation. Leave it empty (the default) for no authentication, which is only safe when alineod listens on a trusted interface. A deployer who needs several isolated tenants passes an `authenticate` function to `startDaemon()` (src/daemon.ts) instead.",
    schema: z.string(),
    default: "",
  }),
  AGENT_PORT: defineEnv({
    name: "ALINEOD_AGENT_PORT",
    description:
      "Port of the agent API: the small, separate listener that agents inside sandboxes call to spawn children and wait on them. It accepts only the run-scoped token alineod gives each agent it creates, never the operator token, and a token only reaches its own agent's subtree. `0` turns it off.",
    schema: z.coerce.number().int().min(0).max(65535),
    default: 4601,
  }),
  AGENT_HOSTNAME: defineEnv({
    name: "ALINEOD_AGENT_HOSTNAME",
    description:
      "Address the agent API listens on. Sandboxes must reach it, so the default is every interface. Every request needs a run-scoped agent token.",
    schema: z.string().min(1),
    default: "0.0.0.0",
  }),
  AGENT_URL: defineEnv({
    name: "ALINEOD_AGENT_URL",
    description:
      "The agent API's address as a sandbox sees it, for example `http://172.17.0.1:4601` on a Docker bridge. alineod writes it, with the agent's token, into every agent it creates (`ALINEOD_AGENT_URL`, `ALINEO_AGENT_TOKEN`), and the `alineo` CLI inside the sandbox then spawns through alineod instead of calling the sandbox provider. Empty (the default) writes nothing, and in-sandbox spawns keep the old direct path. `alineo init` sets it.",
    schema: z.string(),
    default: "",
  }),
  AGENT_TOKEN_SECRET: defineEnv({
    name: "ALINEOD_AGENT_TOKEN_SECRET",
    description:
      "Key that signs agent tokens. Empty (the default) makes a random key on first start and keeps it next to `ALINEOD_DB_PATH` (`<db>.agent-key`), so tokens survive a restart. Set it when several alineod instances share one ledger. Changing it invalidates every live agent's token.",
    schema: z.string(),
    default: "",
  }),
  SPEC_ENV_ALLOW: defineEnv({
    name: "ALINEOD_SPEC_ENV_ALLOW",
    description:
      "Which environment variables a spec may read with `${NAME}` in `AgentSpec.env`. alineod fills `${NAME}` from its own environment, so without a list any caller can write the name of a secret alineod holds into a spec and read it inside its sandbox. Give a comma list of exact names or prefixes ending in `*` (`NVIDIA_API_KEY,OPENAI_*`). `none` allows no `${NAME}` at all, so a spec carries only literal values. Empty (the default) puts no limit on specs, which is right when every caller is trusted. Set it whenever people you do not trust can create runs.",
    schema: z.string(),
    default: "",
  }),
  MAX_OPEN_RUNS: defineEnv({
    name: "ALINEOD_MAX_OPEN_RUNS",
    description:
      "Most runs one tenant may have open at once. A request to create another gets a `429` with code `LIMIT_EXCEEDED`. With no authentication every caller counts as one tenant. `0` (the default) means no limit.",
    schema: nonNegativeInt,
    default: 0,
  }),
  BOARD_MAX_POSTS_PER_AGENT: defineEnv({
    name: "ALINEOD_BOARD_MAX_POSTS_PER_AGENT",
    description:
      "Most posts one agent may put on its run's message board. Past it a post gets a `429` with code `LIMIT_EXCEEDED`. `0` means no limit.",
    schema: nonNegativeInt,
    default: 500,
  }),
  BOARD_MAX_POSTS_PER_RUN: defineEnv({
    name: "ALINEOD_BOARD_MAX_POSTS_PER_RUN",
    description:
      "Most posts one run's message board may hold, from agents and operators together. `0` means no limit.",
    schema: nonNegativeInt,
    default: 100_000,
  }),
  TASK_MAX_PER_RUN: defineEnv({
    name: "ALINEOD_TASK_MAX_PER_RUN",
    description:
      "Most tasks one run's task queue may hold, from agents and operators together. Past it adding a task gets a `429` with code `LIMIT_EXCEEDED`. `0` means no limit.",
    schema: nonNegativeInt,
    default: 2_000,
  }),
  TASK_MAX_DEPTH: defineEnv({
    name: "ALINEOD_TASK_MAX_DEPTH",
    description:
      "Most levels of the task tree: a root task is level 0, a task split from it level 1. `0` means no limit.",
    schema: nonNegativeInt,
    default: 12,
  }),
  TASK_MAX_CLAIMS_PER_AGENT: defineEnv({
    name: "ALINEOD_TASK_MAX_CLAIMS_PER_AGENT",
    description:
      "Most tasks one agent may hold at once. With the default of 1, an agent finishes, fails or releases its task before it claims another. `0` means no limit.",
    schema: nonNegativeInt,
    default: 1,
  }),
  MAX_LIVE_AGENTS: defineEnv({
    name: "ALINEOD_MAX_LIVE_AGENTS",
    description:
      "Most agents one tenant may have holding a sandbox at once, across all its runs. A finished agent keeps its sandbox until its run closes, so it still counts. A request to create or spawn another gets a `429` with code `LIMIT_EXCEEDED`. `0` (the default) means no limit.",
    schema: nonNegativeInt,
    default: 0,
  }),
  MAX_AGENTS_PER_WINDOW: defineEnv({
    name: "ALINEOD_MAX_AGENTS_PER_WINDOW",
    description:
      "Most agents one tenant may create within `ALINEOD_AGENT_WINDOW_MS`, whether or not they are still alive. This bounds how fast sandboxes are created, which is most of the cost of running agents. It does not count model tokens, which alineod does not measure. `0` (the default) means no limit.",
    schema: nonNegativeInt,
    default: 0,
  }),
  AGENT_WINDOW_MS: defineEnv({
    name: "ALINEOD_AGENT_WINDOW_MS",
    description: "The rolling window for `ALINEOD_MAX_AGENTS_PER_WINDOW`. Default one day.",
    schema: ms,
    default: 24 * 60 * 60_000,
  }),
  MAX_RUN_AGE_MS: defineEnv({
    name: "ALINEOD_MAX_RUN_AGE_MS",
    description:
      "An open run older than this is torn down, as if a client had deleted it. The ledger is kept. `0` (the default) means runs live until a client closes them.",
    schema: nonNegativeInt,
    default: 0,
  }),
  SWEEP_INTERVAL_MS: defineEnv({
    name: "ALINEOD_SWEEP_INTERVAL_MS",
    description:
      "How often alineod checks for runs past `ALINEOD_MAX_RUN_AGE_MS` and for suspended tenants whose runs must come down. The sweep runs only when a run-age limit or a suspension hook is set.",
    schema: ms,
    default: 30_000,
  }),
  TRIGGER_TICK_MS: defineEnv({
    name: "ALINEOD_TRIGGER_TICK_MS",
    description:
      "How often alineod reads which schedule triggers are due. A schedule fires at most this late. Webhook and event triggers do not wait for it.",
    schema: ms,
    default: 5_000,
  }),
  DB_PATH: defineEnv({
    name: "ALINEOD_DB_PATH",
    description:
      "alineod's own state: the append-only `ledger` plus the `agents` / `handles` projections. Separate from the SDK ledger — this one is the swarm shape, that one is per-sandbox substrate events.",
    schema: path,
    default: "./data/alineod.db",
  }),
  SDK_LEDGER_PATH: defineEnv({
    name: "ALINEOD_SDK_LEDGER_PATH",
    description:
      "The `IStorageAdapter` ledger the `alineo` SDK writes sandbox/exec/checkpoint events to. The SDK owns its schema.",
    schema: path,
    default: "./data/alineod-sdk-ledger.db",
  }),
  PI_LOOP: defineEnv({
    name: "ALINEOD_PI_LOOP",
    description:
      "Where a Pi agent's loop runs. `sandbox` (the default): Pi runs inside the agent's sandbox. `host`: alineod runs the loop, the model key stays in alineod, and the sandbox only runs the agent's tools. It is made on the first tool call, so an agent that calls no tool never gets one. Experimental. The value is recorded for each agent when it is made, so a change applies to new agents only.",
    schema: z.enum(["sandbox", "host"]),
    default: "sandbox",
  }),
  LOOP: defineEnv({
    name: "ALINEOD_LOOP",
    description:
      "Where the loop of an agent runs, for every harness that can run it in alineod (Pi and Claude Code). `sandbox` (the default): the harness runs inside the agent's sandbox. `host`: alineod runs the loop, the model credential stays in alineod, and the sandbox only runs the agent's tools. It is made on the first tool call, so an agent that calls no tool never gets one. Experimental. `ALINEOD_PI_LOOP=host` still turns it on for Pi alone. The value is recorded for each agent when it is made, so a change applies to new agents only.",
    schema: z.enum(["sandbox", "host"]),
    default: "sandbox",
  }),
  PI_SESSIONS_PATH: defineEnv({
    name: "ALINEOD_PI_SESSIONS_PATH",
    description:
      "SQLite file that holds the conversations of agents whose loop runs in alineod (`ALINEOD_PI_LOOP=host`).",
    schema: path,
    default: "./data/pi-sessions.db",
  }),
  WORK_DIR: defineEnv({
    name: "ALINEOD_WORK_DIR",
    description:
      "Working directory alineod owns. Incoming `AgentSpec` objects are written here because the SDK's `.spawn()` takes a spec path; result blobs land here too.",
    schema: path,
    default: "./data/alineod-work",
  }),
  INSTANCE_ID: defineEnv({
    name: "ALINEOD_INSTANCE_ID",
    description:
      "A stable name for this alineod, used as a folder in the backup bucket (`<prefix>/<instance id>/…`). Two instances that share one bucket need different ids. Not the random lease id: that changes on every start, and a restore onto a new machine must find the same folder.",
    schema: z
      .string()
      .min(1)
      .regex(/^[A-Za-z0-9._-]+$/, "letters, digits, dot, underscore and hyphen only"),
    default: "default",
  }),
  BACKUP_BUCKET: defineEnv({
    name: "ALINEOD_BACKUP_BUCKET",
    description:
      "S3-compatible bucket for off-box backups (S3, R2, MinIO). Setting it sends every checkpoint tarball to the bucket as well as to the host disk, and lets `scripts/backup.ts --offsite` and `scripts/restore.ts` use it. Empty (the default) keeps everything on the host, exactly as before.",
    schema: z.string(),
    default: "",
  }),
  BACKUP_PREFIX: defineEnv({
    name: "ALINEOD_BACKUP_PREFIX",
    description: "Folder inside the bucket that holds everything alineod writes there.",
    schema: z.string(),
    default: "alineod",
  }),
  BACKUP_ENDPOINT: defineEnv({
    name: "ALINEOD_BACKUP_ENDPOINT",
    description:
      "Endpoint URL of an S3-compatible service, such as `https://<account>.r2.cloudflarestorage.com` or `http://127.0.0.1:9000` for MinIO. Leave empty for AWS S3.",
    schema: z.string(),
    default: "",
  }),
  BACKUP_REGION: defineEnv({
    name: "ALINEOD_BACKUP_REGION",
    description: "Bucket region. R2 uses `auto`. Empty lets the client choose.",
    schema: z.string(),
    default: "",
  }),
  BACKUP_ACCESS_KEY_ID: defineEnv({
    name: "ALINEOD_BACKUP_ACCESS_KEY_ID",
    description:
      "Access key for the backup bucket. Use a key limited to the backup prefix. Litestream reads the same pair from `LITESTREAM_ACCESS_KEY_ID` and `LITESTREAM_SECRET_ACCESS_KEY`.",
    schema: z.string(),
    default: "",
  }),
  BACKUP_SECRET_ACCESS_KEY: defineEnv({
    name: "ALINEOD_BACKUP_SECRET_ACCESS_KEY",
    description: "Secret for the access key above.",
    schema: z.string(),
    default: "",
  }),
  REHYDRATE_CONCURRENCY: defineEnv({
    name: "ALINEOD_REHYDRATE_CONCURRENCY",
    description:
      "Max agents reconnected or restored at once when alineod starts. Restoring a container is CPU and disk heavy, like provisioning, so the default is the admission concurrency (host vCPUs minus one). Set `1` to restore one agent at a time.",
    schema: z.coerce.number().int().positive(),
    default: defaultAdmissionConcurrency,
  }),
  PROMPT_INACTIVITY_TIMEOUT_MS: defineEnv({
    name: "ALINEOD_PROMPT_INACTIVITY_MS",
    description:
      "If a driven turn's stream is silent for this long, stop reading it and follow the turn by polling Pi's state instead. The clock runs on this host, so it also ticks while the agent is paused.",
    schema: ms,
    default: 180_000,
  }),
  TURN_MAX_MS: defineEnv({
    name: "ALINEOD_TURN_MAX_MS",
    description:
      "How long catch-up follows a turn before aborting it and settling with whatever text is readable. Starts when alineod stops reading the stream, so a turn that keeps streaming is not limited by it. Counts only time the agent is NOT paused, so a pause never ends a turn.",
    schema: ms,
    default: 30 * 60_000,
  }),
  CATCH_UP_POLL_MS: defineEnv({
    name: "ALINEOD_CATCH_UP_POLL_MS",
    description: "Interval between Pi state polls while catching up on a turn.",
    schema: ms,
    default: 2_000,
  }),
  STATE_PROBE_TIMEOUT_MS: defineEnv({
    name: "ALINEOD_STATE_PROBE_TIMEOUT_MS",
    description: "Bound on one state probe — a frozen or dead bridge never answers.",
    schema: ms,
    default: 5_000,
  }),
  RESUME_BRIDGE_TIMEOUT_MS: defineEnv({
    name: "ALINEOD_RESUME_BRIDGE_TIMEOUT_MS",
    description: "How long resume waits for an agent's bridge to answer before restarting it.",
    schema: ms,
    default: 10_000,
  }),
  SUBTREE_MEMBER_TIMEOUT_MS: defineEnv({
    name: "ALINEOD_SUBTREE_MEMBER_TIMEOUT_MS",
    description:
      "Upper bound on one member's pause/resume inside a subtree operation, so one unresponsive sandbox can't stall the sweep (reported as `failed: timeout`).",
    schema: ms,
    default: 30_000,
  }),
  LEASE_TTL_MS: defineEnv({
    name: "ALINEOD_LEASE_TTL_MS",
    description:
      "How long the instance lease survives without a heartbeat. A second alineod on the same database refuses to start while the lease is live; after a crash, the next boot waits up to this long to take it over.",
    schema: ms,
    default: 15_000,
  }),
  ADMISSION_CONCURRENCY: defineEnv({
    name: "ALINEOD_ADMISSION_CONCURRENCY",
    description:
      "Max concurrent provisioning operations (Alineo.start() / parent.spawn()) this instance runs at once. Default is host vCPUs minus one, self-sized per box rather than one VPS's number encoded as gospel.",
    schema: z.coerce.number().int().positive(),
    default: defaultAdmissionConcurrency,
  }),
  ADMISSION_TIMEOUT_MS: defineEnv({
    name: "ALINEOD_ADMISSION_TIMEOUT_MS",
    description:
      "Bound on how long a spawn can wait for a free provisioning slot before failing loudly with admission_timeout, instead of hanging silently. Generous by design: provisioning itself is measured at 72-165s cold, so several queued requests ahead of one can legitimately take minutes.",
    schema: ms,
    default: 10 * 60_000,
  }),
  ADMISSION_MIN_FREE_MB: defineEnv({
    name: "ALINEOD_ADMISSION_MIN_FREE_MB",
    description:
      "Free host memory, in MiB, that must remain before alineod makes or forks a sandbox. A spawn that finds less keeps waiting until memory frees up or the agent is stopped. It does not fail for want of memory. Default `0` turns the check off. Set it only when the sandboxes run on the same host as alineod: a remote provider uses another machine's memory.",
    schema: z.coerce.number().int().nonnegative(),
    default: 0,
  }),
  ADMISSION_MEMORY_POLL_MS: defineEnv({
    name: "ALINEOD_ADMISSION_MEMORY_POLL_MS",
    description:
      "How often a spawn that waits for host memory checks it again. A spawn also records `agent.admission_memory_wait` again every `ALINEOD_ADMISSION_TIMEOUT_MS` while it waits. Applies only when `ALINEOD_ADMISSION_MIN_FREE_MB` is set.",
    schema: ms,
    default: 2_000,
  }),
  REATTACH_RETRY_DELAY_MS: defineEnv({
    name: "ALINEOD_REATTACH_RETRY_DELAY_MS",
    description:
      "On rehydrate, how long to wait before retrying a failed reattach once more before falling back to resume. Covers a transient per-sandbox hiccup (observed live: OpenSandbox briefly reported a just-checkpointed sandbox as Paused, clearing within ~1s) so it doesn't cascade into every still-pending child of that parent being marked lost.",
    schema: ms,
    default: 1_000,
  }),
  TRANSIENT_RETRY_MAX: defineEnv({
    name: "ALINEOD_TRANSIENT_RETRY_MAX",
    description:
      "How many times alineod re-sends a turn that failed with a transient model-provider error (a 429 or a 5xx that ended the turn) before it applies the agent's `onFailure` policy. These retries are not counted as failures by the circuit breaker. `0` turns them off.",
    schema: z.coerce.number().int().nonnegative(),
    default: 3,
  }),
  TRANSIENT_RETRY_BASE_MS: defineEnv({
    name: "ALINEOD_TRANSIENT_RETRY_BASE_MS",
    description:
      "First backoff before a transient retry. It doubles on each attempt, with up to 25% jitter, and is capped at `ALINEOD_TRANSIENT_RETRY_MAX_DELAY_MS`.",
    schema: ms,
    default: 2_000,
  }),
  TRANSIENT_RETRY_MAX_DELAY_MS: defineEnv({
    name: "ALINEOD_TRANSIENT_RETRY_MAX_DELAY_MS",
    description: "Upper bound on one transient-retry backoff.",
    schema: ms,
    default: 30_000,
  }),
  RSI_ENABLED: defineEnv({
    name: "ALINEOD_RSI_ENABLED",
    description:
      "Use scoped working memory to carry fixed recovery guidance across settled agent turns. Requires memory.",
    schema: flag,
    default: false,
  }),
  RSI_SCOPE: defineEnv({
    name: "ALINEOD_RSI_SCOPE",
    description:
      "Granularity for RSI recovery guidance memory: `spec` (shared within tenant + resourceId + teamId), `run`, or `agent`. Tenant isolation is always applied when a run has a tenant id.",
    schema: z.enum(["spec", "agent", "run"]),
    default: "spec",
  }),
  RSI_REQUIRE_VERIFY: defineEnv({
    name: "ALINEOD_RSI_REQUIRE_VERIFY",
    description:
      'Require an explicit verification verdict (`verify: "passed"`) before clearing an active RSI recovery lesson. When false, legacy turn-completion clearing applies.',
    schema: flag,
    default: true,
  }),
  RSI_MAX_TOKENS_PER_DAY: defineEnv({
    name: "ALINEOD_RSI_MAX_TOKENS_PER_DAY",
    description:
      "Maximum tokens RSI autonomous experiments may spend in a rolling 24-hour window. `0` means unlimited.",
    schema: nonNegativeInt,
    default: 250_000,
  }),
  RSI_MAX_CALLS_PER_DAY: defineEnv({
    name: "ALINEOD_RSI_MAX_CALLS_PER_DAY",
    description:
      "Maximum model calls RSI autonomous experiments may make in a rolling 24-hour window. `0` means unlimited.",
    schema: nonNegativeInt,
    default: 100,
  }),
  MEMORY_ENABLED: defineEnv({
    name: "ALINEOD_MEMORY_ENABLED",
    description:
      "Give every agent a durable `@alineo-labs/memory` store, scoped by the spec's `resourceId`/`teamId` (see `AgentSpec.resourceId`). A spawned child gets a copy of its parent's memory, same as `Alineo.spawn()` outside alineod. Set `false` to run agents with no memory and have the memory routes answer 501.",
    schema: flag,
    default: true,
  }),
  MEMORY_DB_PATH: defineEnv({
    name: "ALINEOD_MEMORY_DB_PATH",
    description:
      "SQLite file holding working memory and (when embeddings are configured) semantic memory. Kept apart from the ledger: memory is long-lived agent knowledge, the ledger is the swarm's audit trail, and the two have different retention.",
    schema: path,
    default: "./data/alineod-memory.db",
  }),
  MEMORY_EMBEDDINGS_URL: defineEnv({
    name: "ALINEOD_MEMORY_EMBEDDINGS_URL",
    description:
      "Full URL of an OpenAI-compatible `/v1/embeddings` endpoint. Setting it (together with `ALINEOD_MEMORY_EMBEDDINGS_MODEL`) turns semantic memory on; leaving it empty keeps working memory only, and the facts routes answer 501.",
    schema: z.string(),
    default: "",
  }),
  MEMORY_EMBEDDINGS_MODEL: defineEnv({
    name: "ALINEOD_MEMORY_EMBEDDINGS_MODEL",
    description: "Model name sent to the embeddings endpoint. Required with the URL.",
    schema: z.string(),
    default: "",
  }),
  MEMORY_EMBEDDINGS_API_KEY: defineEnv({
    name: "ALINEOD_MEMORY_EMBEDDINGS_API_KEY",
    description:
      "Bearer token for the embeddings endpoint. Empty sends no Authorization header (a local server).",
    schema: z.string(),
    default: "",
  }),
  MEMORY_EMBEDDINGS_ASYMMETRIC: defineEnv({
    name: "ALINEOD_MEMORY_EMBEDDINGS_ASYMMETRIC",
    description:
      'Send `input_type: "passage"` when storing a fact and `"query"` when recalling. Asymmetric models (NVIDIA NIM, most retrieval models) rank noticeably worse without it; a symmetric endpoint may reject the extra field, so it is opt-in.',
    schema: flag,
    default: false,
  }),
  MEMORY_EMBEDDINGS_TIMEOUT_MS: defineEnv({
    name: "ALINEOD_MEMORY_EMBEDDINGS_TIMEOUT_MS",
    description:
      "Bound on one embeddings request, so a stalled provider fails a `remember`/`recall` call instead of hanging it.",
    schema: ms,
    default: 30_000,
  }),
  MEMORY_MAX_FACTS: defineEnv({
    name: "ALINEOD_MEMORY_MAX_FACTS",
    description:
      "Keep at most this many facts per resource, dropping the oldest as new ones arrive (auto-compaction). `0` = unbounded.",
    schema: nonNegativeInt,
    default: 0,
  }),
  MEMORY_MAX_AGE_MS: defineEnv({
    name: "ALINEOD_MEMORY_MAX_AGE_MS",
    description:
      "Drop facts older than this on each auto-compaction pass. `0` = facts never expire.",
    schema: nonNegativeInt,
    default: 0,
  }),
} as const;

const env = readEnvGroup(ENV_VARS, { onWarning: (message) => configWarnings.push(message) });

if (env.RSI_ENABLED && !env.MEMORY_ENABLED) {
  configWarnings.push(
    "ALINEOD_RSI_ENABLED is true but ALINEOD_MEMORY_ENABLED is false; RSI feedback loop will be disabled until memory is enabled.",
  );
}

/** HTTP + SSE listen port. */
export const PORT = env.PORT;
export const HOSTNAME = env.HOSTNAME;
export const AUTH_TOKEN = env.AUTH_TOKEN;
export const INSECURE = env.INSECURE;
/**
 * The spec env allowlist as the app takes it: `undefined` for no limit, `[]` for none, or the names.
 */
export const SPEC_ENV_ALLOW: readonly string[] | undefined = (() => {
  const raw = env.SPEC_ENV_ALLOW.trim();
  if (raw === "") return undefined;
  if (raw.toLowerCase() === "none") return [];
  return raw
    .split(",")
    .map((n) => n.trim())
    .filter((n) => n.length > 0);
})();
export const MAX_OPEN_RUNS = env.MAX_OPEN_RUNS;
export const MAX_LIVE_AGENTS = env.MAX_LIVE_AGENTS;
export const BOARD_MAX_POSTS_PER_AGENT = env.BOARD_MAX_POSTS_PER_AGENT;
export const BOARD_MAX_POSTS_PER_RUN = env.BOARD_MAX_POSTS_PER_RUN;
export const TASK_MAX_PER_RUN = env.TASK_MAX_PER_RUN;
export const TASK_MAX_DEPTH = env.TASK_MAX_DEPTH;
export const TASK_MAX_CLAIMS_PER_AGENT = env.TASK_MAX_CLAIMS_PER_AGENT;
export const MAX_AGENTS_PER_WINDOW = env.MAX_AGENTS_PER_WINDOW;
export const AGENT_WINDOW_MS = env.AGENT_WINDOW_MS;
export const MAX_RUN_AGE_MS = env.MAX_RUN_AGE_MS;
export const SWEEP_INTERVAL_MS = env.SWEEP_INTERVAL_MS;
export const TRIGGER_TICK_MS = env.TRIGGER_TICK_MS;
export const DB_PATH = env.DB_PATH;
export const AGENT_PORT = env.AGENT_PORT;
export const AGENT_HOSTNAME = env.AGENT_HOSTNAME;
export const AGENT_URL = env.AGENT_URL;
export const AGENT_TOKEN_SECRET = env.AGENT_TOKEN_SECRET;
export const SDK_LEDGER_PATH = env.SDK_LEDGER_PATH;
export const PI_LOOP = env.PI_LOOP;
export const LOOP = env.LOOP;
export const PI_SESSIONS_PATH = env.PI_SESSIONS_PATH;
export const WORK_DIR = env.WORK_DIR;
export const INSTANCE_ID = env.INSTANCE_ID;
export const BACKUP_BUCKET = env.BACKUP_BUCKET;
export const BACKUP_PREFIX = env.BACKUP_PREFIX;
export const BACKUP_ENDPOINT = env.BACKUP_ENDPOINT;
export const BACKUP_REGION = env.BACKUP_REGION;
export const BACKUP_ACCESS_KEY_ID = env.BACKUP_ACCESS_KEY_ID;
export const BACKUP_SECRET_ACCESS_KEY = env.BACKUP_SECRET_ACCESS_KEY;
export const REHYDRATE_CONCURRENCY = env.REHYDRATE_CONCURRENCY;
export const PROMPT_INACTIVITY_TIMEOUT_MS = env.PROMPT_INACTIVITY_TIMEOUT_MS;
export const TURN_MAX_MS = env.TURN_MAX_MS;
export const CATCH_UP_POLL_MS = env.CATCH_UP_POLL_MS;
export const STATE_PROBE_TIMEOUT_MS = env.STATE_PROBE_TIMEOUT_MS;
export const RESUME_BRIDGE_TIMEOUT_MS = env.RESUME_BRIDGE_TIMEOUT_MS;
export const SUBTREE_MEMBER_TIMEOUT_MS = env.SUBTREE_MEMBER_TIMEOUT_MS;
export const LEASE_TTL_MS = env.LEASE_TTL_MS;
export const ADMISSION_CONCURRENCY = env.ADMISSION_CONCURRENCY;
export const ADMISSION_TIMEOUT_MS = env.ADMISSION_TIMEOUT_MS;
export const ADMISSION_MIN_FREE_MB = env.ADMISSION_MIN_FREE_MB;
export const ADMISSION_MEMORY_POLL_MS = env.ADMISSION_MEMORY_POLL_MS;
export const REATTACH_RETRY_DELAY_MS = env.REATTACH_RETRY_DELAY_MS;
export const TRANSIENT_RETRY_MAX = env.TRANSIENT_RETRY_MAX;
export const TRANSIENT_RETRY_BASE_MS = env.TRANSIENT_RETRY_BASE_MS;
export const TRANSIENT_RETRY_MAX_DELAY_MS = env.TRANSIENT_RETRY_MAX_DELAY_MS;
export const RSI_ENABLED = env.RSI_ENABLED;
export const RSI_SCOPE = env.RSI_SCOPE;
export const RSI_REQUIRE_VERIFY = env.RSI_REQUIRE_VERIFY;
export const RSI_MAX_TOKENS_PER_DAY = env.RSI_MAX_TOKENS_PER_DAY;
export const RSI_MAX_CALLS_PER_DAY = env.RSI_MAX_CALLS_PER_DAY;
export const MEMORY_ENABLED = env.MEMORY_ENABLED;
export const MEMORY_DB_PATH = env.MEMORY_DB_PATH;
export const MEMORY_EMBEDDINGS_URL = env.MEMORY_EMBEDDINGS_URL;
export const MEMORY_EMBEDDINGS_MODEL = env.MEMORY_EMBEDDINGS_MODEL;
export const MEMORY_EMBEDDINGS_API_KEY = env.MEMORY_EMBEDDINGS_API_KEY;
export const MEMORY_EMBEDDINGS_ASYMMETRIC = env.MEMORY_EMBEDDINGS_ASYMMETRIC;
export const MEMORY_EMBEDDINGS_TIMEOUT_MS = env.MEMORY_EMBEDDINGS_TIMEOUT_MS;
export const MEMORY_MAX_FACTS = env.MEMORY_MAX_FACTS;
export const MEMORY_MAX_AGE_MS = env.MEMORY_MAX_AGE_MS;

/**
 * Bun's socket idle timeout, in seconds. Bun.serve caps this at 255 and defaults it to ~10s —
 * far too short for SSE or a long-poll. Everything below must stay under this.
 */
export const IDLE_TIMEOUT_SECONDS = 255;

/** SSE keep-alive comment interval — must be well under IDLE_TIMEOUT_SECONDS. */
export const SSE_HEARTBEAT_MS = 10_000;

/** Cap for `GET /agents/:id/result?wait=<seconds>` long-poll — must be under IDLE_TIMEOUT_SECONDS. */
export const MAX_RESULT_WAIT_SECONDS = 240;
