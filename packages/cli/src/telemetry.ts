/**
 * `alineo` CLI usage telemetry. Anonymous, allowlisted (command name + a small per-command set
 * of boolean flag presence, never argv/paths/spec contents), default-on with an explicit
 * opt-out. Wired in at the single dispatch choke point in index.ts, not per-command -- every
 * command file in commands/ stays untouched.
 */
import { errorCodeOf } from "@alineo-labs/errors";
import { mkdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { globalConfigPath } from "@alineo-labs/cli-shared";

export interface TelemetryConfig {
  enabled: boolean;
  anonymousId: string;
  /** Epoch ms of the first-run notice; null until it's been shown once. */
  notifiedAt: number | null;
}

/** Intentionally duplicated from `apps/telemetry/db.ts`'s identical interface rather than shared
 * via a workspace package -- this CLI and that app communicate purely over the `POST /v1/events`
 * HTTP contract, with no runtime/deploy dependency in either direction. */
export interface CliTelemetryEvent {
  command: string;
  flags: Record<string, boolean>;
  /** `start`/`spawn` only -- the target spec's own `AgentSpec.provider` string (e.g. `"nvidia"`),
   * when readable. See `extractSpecProvider()`'s doc comment for why this field, not `model`. */
  specProvider?: string;
  outcome: "success" | "error";
  errorClass?: string;
  durationMs: number;
  cliVersion: string;
  osPlatform: string;
  osArch: string;
  bunVersion: string;
  isCI: boolean;
  anonymousId: string;
}

/** The deployed ingest endpoint (see apps/telemetry). Overridable via env var, same override
 * convention `@alineo-labs/otel`'s own collector URL uses -- useful for pointing at a local
 * `apps/telemetry` instance during development instead. */
const DEFAULT_TELEMETRY_ENDPOINT = "https://telemetry.alineo.tech/v1/events";
const SEND_TIMEOUT_MS = 500;

/** `ALINEO_TELEMETRY_CONFIG_PATH` is an internal test seam, not a documented user-facing setting
 * (`node:os`'s `homedir()` doesn't re-read `process.env.HOME` after its first call in a process,
 * so tests can't isolate the real `globalConfigPath()` via env mutation the way they can for
 * plain env-var-driven config elsewhere) -- defaults to the real path for every real invocation.
 * The pre-migration `telemetry.json` file sits beside this path: it is migrated from, kept only
 * to hold an opt-out for older CLIs, and removed otherwise. */
function telemetryConfigPath(): string {
  return process.env.ALINEO_TELEMETRY_CONFIG_PATH ?? globalConfigPath();
}

function legacyTelemetryConfigPath(): string {
  return join(dirname(telemetryConfigPath()), "telemetry.json");
}

function newAnonymousId(): string {
  return crypto.randomUUID();
}

function asConfigObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

async function readConfigObject(path: string): Promise<Record<string, unknown> | null> {
  const file = Bun.file(path);
  if (!(await file.exists())) return null;
  return asConfigObject(await file.json());
}

function normalizeTelemetryConfig(value: unknown): TelemetryConfig {
  const data = asConfigObject(value);
  const enabled = typeof data?.enabled === "boolean" ? data.enabled : true;
  const anonymousId =
    typeof data?.anonymousId === "string" && data.anonymousId.length > 0
      ? data.anonymousId
      : newAnonymousId();
  const notifiedAt = typeof data?.notifiedAt === "number" ? data.notifiedAt : null;
  return { enabled, anonymousId, notifiedAt };
}

export async function readTelemetryConfig(): Promise<TelemetryConfig> {
  const configPath = telemetryConfigPath();
  const config = await readConfigObject(configPath);
  if (asConfigObject(config?.telemetry) !== null) {
    const telemetry = normalizeTelemetryConfig(config?.telemetry);
    // A CLI older than the move to config.json reads and writes only telemetry.json. If the user
    // turned telemetry off with one, that opt-out wins here too.
    const legacy = await readConfigObject(legacyTelemetryConfigPath()).catch(() => null);
    if (telemetry.enabled && legacy?.enabled === false) {
      const disabled = { ...telemetry, enabled: false };
      await writeTelemetryConfig(disabled);
      return disabled;
    }
    return telemetry;
  }

  const legacyPath = legacyTelemetryConfigPath();
  const legacy = await readConfigObject(legacyPath);
  const telemetry = normalizeTelemetryConfig(legacy);
  await writeTelemetryConfig(telemetry);
  return telemetry;
}

export async function writeTelemetryConfig(config: TelemetryConfig): Promise<void> {
  const path = telemetryConfigPath();
  const existing = (await readConfigObject(path)) ?? {};
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, JSON.stringify({ ...existing, telemetry: config }, null, 2) + "\n");
  const legacyPath = legacyTelemetryConfigPath();
  if (legacyPath === path) return;
  if (!config.enabled) {
    // Keep an opt-out in telemetry.json too, so a CLI older than the move to config.json, which
    // reads only that file, does not take a missing file as a first run and send events.
    await Bun.write(legacyPath, JSON.stringify(config, null, 2) + "\n");
  } else if (await Bun.file(legacyPath).exists()) {
    await unlink(legacyPath).catch(() => {});
  }
}

/** Checked before anything else -- either env var disables telemetry with no config file read at
 * all, matching Next.js's "check the env var before any other init logic runs" ordering.
 * `DO_NOT_TRACK` is the cross-tool convention Turborepo also honors alongside its own var.
 * Exported so `commands/telemetry.ts`'s `status` output can explain *why* telemetry is off when
 * an env var is the reason, not just the persisted config's own `enabled` flag. */
export function envDisabled(): boolean {
  return !!process.env.ALINEO_TELEMETRY_DISABLED || !!process.env.DO_NOT_TRACK;
}

export async function isTelemetryDisabled(): Promise<boolean> {
  if (envDisabled()) return true;
  const config = await readTelemetryConfig();
  return !config.enabled;
}

const FIRST_RUN_NOTICE = `[alineo] Anonymous usage telemetry: which command ran, a few known flags,
success/failure, timing -- never spec contents, prompts, or file paths. Disable any time with
'alineo telemetry disable' or ALINEO_TELEMETRY_DISABLED=1.`;

async function maybePrintFirstRunNotice(config: TelemetryConfig): Promise<void> {
  if (config.notifiedAt !== null) return;
  console.error(FIRST_RUN_NOTICE);
  await writeTelemetryConfig({ ...config, notifiedAt: Date.now() });
}

/** Bounded send, not fire-and-forget, not a blocking wait -- races the POST against a short
 * timeout so an unreachable/slow endpoint never meaningfully delays a real command's exit.
 * Never throws: a failed/slow send must not surface as a CLI error. */
export async function sendTelemetryEvent(
  event: CliTelemetryEvent,
  endpointUrl: string = process.env.ALINEO_TELEMETRY_ENDPOINT ?? DEFAULT_TELEMETRY_ENDPOINT,
): Promise<void> {
  try {
    await fetch(endpointUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  } catch {
    // Unreachable endpoint, timeout, network error -- telemetry is best-effort, never a reason
    // to fail (or even warn during) a real command.
  }
}

/** Per-command allowlist of flags safe to record *presence of* -- never their values, never raw
 * argv. A flag not listed here is invisible to telemetry until someone deliberately adds it;
 * under-collecting is the only failure mode. Keys match each command's own `flag(argv, "--x")`/
 * `argv.includes("--x")` calls (see commands/start.ts, spawn.ts, prompt.ts, agents.ts, logs.ts). */
const FLAG_ALLOWLIST: Record<string, string[]> = {
  spawn: ["--prompt", "--rebuild", "--json", "--depth", "--max", "--timeout", "--run-id"],
  fork: ["--prompt", "--json", "--depth", "--max", "--timeout"],
  prompt: ["--json", "--spec", "--timeout"],
  agents: ["--json"],
  logs: ["--json"],
  init: [],
  add: [],
  list: [],
  remove: [],
  kill: [],
};

/** Presence-only booleans for whichever flags `commandName`'s own allowlist names -- never the
 * flag's value, never anything not on the list. */
function extractAllowedFlags(commandName: string, argv: string[]): Record<string, boolean> {
  const allowed = FLAG_ALLOWLIST[commandName] ?? [];
  const flags: Record<string, boolean> = {};
  for (const flagName of allowed) {
    flags[flagName.replace(/^--/, "")] = argv.includes(flagName);
  }
  return flags;
}

/** `start <spec>` and `spawn <parent> <child-spec>` take a spec file as a non-flag argv token --
 * reads just its own provider (a small, closed, non-identifying set like `"nvidia"`/`"google"`)
 * to answer "which providers actually get used." Deliberately not `model` itself (closer to free
 * text, not needed for that question) and nothing else from the spec. Never throws -- a
 * missing/unreadable spec file must never surface through telemetry into the real command.
 *
 * The token is found the way `start.ts` and `spawn.ts` find it: the first non-flag token for
 * `start`, the first one after the parent for `spawn`. This once keyed off the verbs from before
 * the rename (`spawn`/`fork`), so `start` sent no provider and `spawn` read the parent id as a
 * path. */
export async function extractSpecProvider(
  commandName: string,
  argv: string[],
): Promise<string | undefined> {
  const nonFlag = (a: string) => !a.startsWith("--");
  const specPath =
    commandName === "start"
      ? argv.find(nonFlag)
      : commandName === "spawn"
        ? argv.slice(1).find(nonFlag)
        : undefined;
  if (!specPath) return undefined;
  try {
    const spec = (await Bun.file(specPath).json()) as { provider?: unknown; model?: unknown };
    // `model.provider` is where the provider moved to. The top-level field is the old spelling.
    const nested =
      typeof spec.model === "object" && spec.model !== null
        ? (spec.model as { provider?: unknown }).provider
        : undefined;
    const provider = nested ?? spec.provider;
    return typeof provider === "string" ? provider : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What the telemetry event calls a failure. The stable alineo code when the error carries one
 * (`EXEC_NOT_READY`), so failures group by cause and survive a class rename or minification.
 * Otherwise the class name, as before. Never a message: those can hold paths and ids.
 */
function errorClassOf(err: unknown): string {
  const code = errorCodeOf(err);
  if (code) return code;
  return err instanceof Error ? err.constructor.name : "UnknownError";
}

/**
 * Wraps a single command's `run()` call: on disabled, just calls `run()` directly (zero
 * overhead, no config read even). Otherwise times the call, records outcome/errorClass, builds
 * and sends the event, prints the first-run notice if this is the first time, and always
 * re-throws whatever `run()` threw, unchanged -- telemetry must never swallow or alter a real
 * command failure.
 */
export async function withTelemetry(
  commandName: string,
  argv: string[],
  run: () => Promise<void>,
): Promise<void> {
  if (envDisabled()) {
    await run();
    return;
  }

  const config = await readTelemetryConfig();
  if (!config.enabled) {
    await run();
    return;
  }

  await maybePrintFirstRunNotice(config);

  const flags = extractAllowedFlags(commandName, argv);
  const specProvider = await extractSpecProvider(commandName, argv);
  const start = performance.now();
  let outcome: "success" | "error" = "success";
  let errorClass: string | undefined;
  try {
    await run();
  } catch (err) {
    outcome = "error";
    errorClass = errorClassOf(err);
    throw err;
  } finally {
    const { version } = await import("../package.json");
    await sendTelemetryEvent({
      command: commandName,
      flags,
      specProvider,
      outcome,
      errorClass,
      durationMs: Math.round(performance.now() - start),
      cliVersion: version,
      osPlatform: process.platform,
      osArch: process.arch,
      bunVersion: Bun.version,
      isCI: !!process.env.CI,
      anonymousId: config.anonymousId,
    });
  }
}
