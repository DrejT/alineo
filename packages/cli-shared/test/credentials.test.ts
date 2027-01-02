import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadCredentialsIntoEnv,
  parseCredentials,
  readCredentials,
  saveCredential,
} from "../src/credentials";

/** The error a promise rejects with, or undefined when it resolves. */
const failure = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => undefined,
    (e: unknown) => e,
  );

const file = () => join(mkdtempSync(join(tmpdir(), "alineo-cred-")), "sub", "credentials");

describe("credentials", () => {
  test("parses NAME=value lines and skips comments and bad names", () => {
    expect(parseCredentials("# c\nA_KEY=one\n\nB=two=three\n1BAD=x\nnoequals\n")).toEqual({
      A_KEY: "one",
      B: "two=three",
    });
  });

  test("saves a key with mode 0600 and replaces it on a second save", async () => {
    const path = file();
    await saveCredential("GEMINI_API_KEY", "first", path);
    await saveCredential("NVIDIA_API_KEY", "other", path);
    await saveCredential("GEMINI_API_KEY", "second", path);
    expect(await readCredentials(path)).toEqual({
      GEMINI_API_KEY: "second",
      NVIDIA_API_KEY: "other",
    });
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  test("an existing file that others can read becomes 0600, and no temporary file is left", async () => {
    const path = file();
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "OLD_KEY=old\n");
    chmodSync(path, 0o644);
    await saveCredential("GEMINI_API_KEY", "new", path);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(await readCredentials(path)).toEqual({ OLD_KEY: "old", GEMINI_API_KEY: "new" });
    expect(readdirSync(join(path, ".."))).toEqual(["credentials"]);
  });

  test("refuses a bad name or a value with a line break", async () => {
    const path = file();
    expect(String(await failure(saveCredential("BAD-NAME", "x", path)))).toMatch(/Error/);
    expect(String(await failure(saveCredential("OK", "a\nB=c", path)))).toMatch(/Error/);
  });

  test("a key already in the environment wins over the file", async () => {
    const path = file();
    await saveCredential("A", "from-file", path);
    await saveCredential("B", "from-file", path);
    const env: Record<string, string | undefined> = { A: "from-shell" };
    expect(await loadCredentialsIntoEnv(env, path)).toEqual(["B"]);
    expect(env).toEqual({ A: "from-shell", B: "from-file" });
  });

  test("a missing file loads nothing", async () => {
    expect(await loadCredentialsIntoEnv({}, file())).toEqual([]);
  });
});
