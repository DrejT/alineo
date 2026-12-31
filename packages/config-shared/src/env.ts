import { readFileSync } from "node:fs";
import type { ZodType } from "zod";

/**
 * One declared environment variable.
 *
 * Declaring them instead of reading `process.env` inline is what makes the set knowable: the
 * docs table below is generated from these, so a variable can't exist without being documented,
 * and a rename keeps working through `aliases` instead of breaking someone's deployment.
 */
export interface EnvVarDef<T> {
  /** Canonical name, e.g. `ALINEOD_PORT`. */
  name: string;
  /** One line, used verbatim in the generated docs table. */
  description: string;
  /** Applied to the raw string. Use `z.coerce.number()` and friends for non-strings. */
  schema: ZodType<T>;
  /** Used when neither `name` nor any alias is set. */
  default: T;
  /** Older names, tried in order after `name`. Still honoured; reported via `onWarning`. */
  aliases?: readonly string[];
}

/** Identity helper that pins `T` from `default` while keeping the literal `name`. */
export function defineEnv<T>(def: EnvVarDef<T>): EnvVarDef<T> {
  return def;
}

export interface ReadEnvOptions {
  /** Defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  /** Called when a deprecated alias supplied the value. */
  onWarning?: (message: string) => void;
}

/**
 * Resolve one declared variable.
 *
 * Throws with the variable name and the offending value when parsing fails. `ALINEOD_PORT=abc`
 * used to become `NaN` via `Number(process.env.X ?? default)` and the daemon started anyway,
 * listening on a nonsense port; now it refuses to start and says why.
 */
export function readEnv<T>(def: EnvVarDef<T>, options: ReadEnvOptions = {}): T {
  const env = options.env ?? (process.env as Record<string, string | undefined>);

  let raw = env[def.name];
  let source = def.name;

  if (raw === undefined) {
    for (const alias of def.aliases ?? []) {
      if (env[alias] !== undefined) {
        raw = env[alias];
        source = alias;
        options.onWarning?.(`${alias} is deprecated; use ${def.name}`);
        break;
      }
    }
  }

  if (raw === undefined) return def.default;

  const parsed = def.schema.safeParse(raw);
  if (!parsed.success) {
    const reason = parsed.error.issues.map((issue) => issue.message).join("; ");
    throw new Error(`${source}=${JSON.stringify(raw)} is not valid: ${reason}`);
  }
  return parsed.data;
}

/** Resolve a whole group of declared variables into `{ [name]: value }`. */
export function readEnvGroup<T extends Record<string, EnvVarDef<unknown>>>(
  defs: T,
  options: ReadEnvOptions = {},
): { [K in keyof T]: T[K] extends EnvVarDef<infer V> ? V : never } {
  const out: Record<string, unknown> = {};
  for (const [key, def] of Object.entries(defs)) {
    out[key] = readEnv(def, options);
  }
  return out as { [K in keyof T]: T[K] extends EnvVarDef<infer V> ? V : never };
}

export interface ReadEnvGroupWithFileOptions extends ReadEnvOptions {
  /** Top-level JSON object key to read, e.g. `"alineod"`. */
  section: string;
  /** Default config file path; ignored when missing. */
  defaultPath: string;
  /** Optional env-var prefix stripped before camelCasing keys, e.g. `"ALINEOD_"`. */
  prefix?: string;
  /** Optional env-var name overriding `defaultPath`; a missing explicit path throws. */
  pathEnv?: string;
  /** Env-var names refused in the config file (camelCase, stripped, or full name). */
  secretEnvNames?: ReadonlySet<string>;
}

function stripEnvPrefix(envName: string, prefix?: string): string {
  return prefix !== undefined && envName.startsWith(prefix)
    ? envName.slice(prefix.length)
    : envName;
}

function envNameToConfigKey(envName: string, prefix?: string): string {
  return stripEnvPrefix(envName, prefix)
    .toLowerCase()
    .replace(/_([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

function errnoCode(err: unknown): string | undefined {
  return typeof err === "object" && err !== null && "code" in err && typeof err.code === "string"
    ? err.code
    : undefined;
}

/**
 * Resolve a declared variable group from an optional JSON config file section layered under
 * environment variables, then validate every value with `readEnvGroup`.
 *
 * Environment variables always win (including deprecated `aliases`), while secret env vars are
 * rejected outright in the file so credentials are never read from non-`0600` config files.
 */
export function readEnvGroupWithFile<T extends Record<string, EnvVarDef<unknown>>>(
  defs: T,
  options: ReadEnvGroupWithFileOptions,
): { [K in keyof T]: T[K] extends EnvVarDef<infer V> ? V : never } {
  const sourceEnv = options.env ?? process.env;
  const { section, prefix, pathEnv, onWarning } = options;

  const rawExplicitPath = pathEnv !== undefined ? sourceEnv[pathEnv]?.trim() : undefined;
  const explicitPath =
    pathEnv !== undefined && rawExplicitPath !== undefined && rawExplicitPath !== ""
      ? { envName: pathEnv, value: rawExplicitPath }
      : undefined;
  const filePath = explicitPath?.value ?? options.defaultPath;

  let text: string;
  try {
    text = readFileSync(filePath, "utf8");
  } catch (err) {
    const code = errnoCode(err);
    if (code === "ENOENT" || (explicitPath === undefined && code === "ENOTDIR")) {
      if (explicitPath !== undefined) {
        throw new Error(
          `${explicitPath.envName}=${JSON.stringify(explicitPath.value)} does not exist`,
        );
      }
      return readEnvGroup(defs, { env: sourceEnv, onWarning });
    }
    throw err;
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`${filePath} is not valid JSON: ${message}`);
  }

  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${filePath} must contain a JSON object`);
  }

  const sectionValue: unknown = Object.hasOwn(raw, section)
    ? Object.entries(raw).find(([key]) => key === section)?.[1]
    : undefined;
  if (sectionValue === undefined || sectionValue === null) {
    return readEnvGroup(defs, { env: sourceEnv, onWarning });
  }
  if (typeof sectionValue !== "object" || Array.isArray(sectionValue)) {
    throw new Error(`${filePath}: ${JSON.stringify(section)} must be a JSON object`);
  }

  const configKeyToEnv = new Map<string, EnvVarDef<unknown>>();
  for (const def of Object.values(defs)) {
    configKeyToEnv.set(envNameToConfigKey(def.name, prefix), def);
  }

  const secretKeyToEnv = new Map<string, string>();
  for (const secretName of options.secretEnvNames ?? []) {
    secretKeyToEnv.set(envNameToConfigKey(secretName, prefix), secretName);
    secretKeyToEnv.set(stripEnvPrefix(secretName, prefix), secretName);
    secretKeyToEnv.set(secretName, secretName);
  }

  const mergedEnv: Record<string, string | undefined> = { ...sourceEnv };
  for (const [key, rawValue] of Object.entries(sectionValue)) {
    const value: unknown = rawValue;
    const secretEnv = secretKeyToEnv.get(key);
    if (secretEnv !== undefined) {
      throw new Error(
        `${filePath}: "${section}.${key}" cannot be set in a config file because it is not 0600-protected; set ${secretEnv} in the environment instead`,
      );
    }

    const def = configKeyToEnv.get(key);
    if (def === undefined) {
      onWarning?.(`${filePath}: unknown key "${section}.${key}" ignored`);
      continue;
    }

    if (value === null) continue;

    let serialized: string;
    if (typeof def.default === "string") {
      if (typeof value !== "string") {
        throw new Error(`${def.name} in ${filePath} is not valid: expected string`);
      }
      serialized = value;
    } else if (typeof def.default === "number") {
      if ((typeof value !== "number" || !Number.isFinite(value)) && typeof value !== "string") {
        throw new Error(`${def.name} in ${filePath} is not valid: expected number or string`);
      }
      serialized = String(value);
    } else if (typeof def.default === "boolean") {
      if (typeof value !== "boolean" && typeof value !== "string" && value !== 0 && value !== 1) {
        throw new Error(
          `${def.name} in ${filePath} is not valid: expected boolean, 0/1, or string`,
        );
      }
      serialized = String(value);
    } else {
      throw new Error(
        `${def.name} in ${filePath} is not valid: unsupported default type ${typeof def.default}`,
      );
    }

    const envSet =
      sourceEnv[def.name] !== undefined ||
      (def.aliases ?? []).some((alias) => sourceEnv[alias] !== undefined);
    if (!envSet) {
      mergedEnv[def.name] = serialized;
    }
  }

  return readEnvGroup(defs, { env: mergedEnv, onWarning });
}

/**
 * Render declared variables as a Markdown table, so the docs page is generated from the same
 * declarations the code reads rather than maintained by hand beside them.
 */
export function envTable(defs: readonly EnvVarDef<unknown>[]): string {
  const rows = defs.map((def) => {
    const aliases = def.aliases?.length ? def.aliases.map((a) => `\`${a}\``).join(", ") : "—";
    return `| \`${def.name}\` | ${def.description} | \`${JSON.stringify(def.default)}\` | ${aliases} |`;
  });
  return ["| Variable | Description | Default | Older names |", "|---|---|---|---|", ...rows].join(
    "\n",
  );
}
