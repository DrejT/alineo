/**
 * Model keys that `alineo init` asked for, kept in `~/.config/alineo/credentials` (mode 0600),
 * outside any project so that they cannot be committed by mistake.
 *
 * One `NAME=value` line for each key. A key that is already set in the environment wins over
 * the file, so `export GEMINI_API_KEY=...` in a shell still works as it did before.
 */
import { join } from "path";
import { existsSync } from "fs";
import { chmod, mkdir, open, rename, rm } from "fs/promises";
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

/**
 * Add or replace one key. The file is readable by its owner only from the moment it exists: the
 * new content goes to a temporary file that is created with mode 0600, and a rename then puts it
 * in place, so no other user can read the key at any time, and a failed write leaves the old
 * file as it was.
 */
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
  const tmp = `${path}.${process.pid}.tmp`;
  await rm(tmp, { force: true }); // left by a crash of an earlier process with this pid
  // "wx" fails if the path exists, so the mode below is always the mode the file is created with.
  const file = await open(tmp, "wx", 0o600);
  try {
    await file.writeFile(formatCredentials(values));
    await file.sync();
  } catch (err) {
    await file.close();
    await rm(tmp, { force: true });
    throw err;
  }
  await file.close();
  try {
    // The umask can only remove bits, so this is a no-op unless the file system ignores modes.
    await chmod(tmp, 0o600);
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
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
