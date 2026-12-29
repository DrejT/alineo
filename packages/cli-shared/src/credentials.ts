/**
 * Model keys that `alineo init` asked for, kept in `~/.config/alineo/credentials` (mode 0600),
 * outside any project so that they cannot be committed by mistake.
 *
 * One `NAME=value` line for each key. A key that is already set in the environment wins over
 * the file, so `export GEMINI_API_KEY=...` in a shell still works as it did before.
 */
import { join } from "path";
import { existsSync } from "fs";
import { chmod, mkdir } from "fs/promises";
import { serverConfigDir } from "./config.js";

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function credentialsPath(): string {
  return join(serverConfigDir(), "credentials");
}

/** Parse `NAME=value` lines. Blank lines and lines that start with `#` are skipped. */
export function parseCredentials(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const name = line.slice(0, eq).trim();
    if (!NAME.test(name)) continue;
    out[name] = line.slice(eq + 1).trim();
  }
  return out;
}

export function formatCredentials(values: Record<string, string>): string {
  const lines = Object.entries(values).map(([name, value]) => `${name}=${value}`);
  return `# Model keys saved by \`alineo init\`. Keep this file private.\n${lines.join("\n")}\n`;
}

export async function readCredentials(path = credentialsPath()): Promise<Record<string, string>> {
  if (!existsSync(path)) return {};
  return parseCredentials(await Bun.file(path).text());
}

/** Add or replace one key, and keep the file readable by its owner only. */
export async function saveCredential(
  name: string,
  value: string,
  path = credentialsPath(),
): Promise<void> {
  if (!NAME.test(name)) throw new Error(`Not a valid environment variable name: ${name}`);
  if (/[\r\n]/.test(value) || value.trim() === "")
    throw new Error(`The value for ${name} is empty or has a line break`);
  const dir = join(path, "..");
  if (!existsSync(dir)) await mkdir(dir, { recursive: true, mode: 0o700 });
  const values = await readCredentials(path);
  values[name] = value.trim();
  await Bun.write(path, formatCredentials(values));
  await chmod(path, 0o600);
}

/**
 * Put every saved key that the environment does not already have into `env`. Returns the names
 * it set.
 */
export async function loadCredentialsIntoEnv(
  env: Record<string, string | undefined> = process.env,
  path = credentialsPath(),
): Promise<string[]> {
  const loaded: string[] = [];
  for (const [name, value] of Object.entries(await readCredentials(path))) {
    if (env[name] === undefined || env[name] === "") {
      env[name] = value;
      loaded.push(name);
    }
  }
  return loaded;
}
