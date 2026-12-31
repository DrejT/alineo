import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { defineEnv, readEnvGroupWithFile } from "../src/env";

const flag = z.enum(["true", "false", "1", "0"]).transform((v) => v === "true" || v === "1");

const DEFS = {
  PORT: defineEnv({
    name: "APP_PORT",
    description: "Listen port.",
    schema: z.coerce.number().int().positive(),
    default: 4000,
    aliases: ["LEGACY_APP_PORT"],
  }),
  HOST: defineEnv({
    name: "APP_HOST",
    description: "Bind host.",
    schema: z.string().min(1),
    default: "127.0.0.1",
  }),
  ENABLED: defineEnv({
    name: "APP_ENABLED",
    description: "Feature flag.",
    schema: flag,
    default: false,
  }),
  API_TOKEN: defineEnv({
    name: "APP_API_TOKEN",
    description: "Secret token.",
    schema: z.string(),
    default: "",
  }),
} as const;

const SECRETS = new Set(["APP_API_TOKEN"]);
const roots: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "alineo-env-file-"));
  roots.push(dir);
  return dir;
}

function writeConfig(dir: string, content: string): string {
  const file = join(dir, "config.json");
  writeFileSync(file, content);
  return file;
}

function errorCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    if (typeof err === "object" && err !== null && "code" in err && typeof err.code === "string") {
      return err.code;
    }
    throw err;
  }
  throw new Error("Expected function to throw");
}

afterEach(() => {
  let dir = roots.pop();
  while (dir !== undefined) {
    rmSync(dir, { recursive: true, force: true });
    dir = roots.pop();
  }
});

describe("readEnvGroupWithFile", () => {
  test("loads prefixed keys from file and lets env override without undefined clobbering", () => {
    const file = writeConfig(
      makeDir(),
      JSON.stringify({
        app: { port: 5123, host: "0.0.0.0", enabled: true },
      }),
    );

    const cfg = readEnvGroupWithFile(DEFS, {
      section: "app",
      prefix: "APP_",
      defaultPath: file,
      secretEnvNames: SECRETS,
      env: { APP_PORT: undefined, APP_HOST: "10.0.0.2" },
    });

    expect(cfg).toEqual({
      PORT: 5123,
      HOST: "10.0.0.2",
      ENABLED: true,
      API_TOKEN: "",
    });
  });

  test("gives deprecated aliases precedence over file values and emits warning", () => {
    const file = writeConfig(makeDir(), JSON.stringify({ app: { port: 5123 } }));
    const warnings: string[] = [];

    const cfg = readEnvGroupWithFile(DEFS, {
      section: "app",
      prefix: "APP_",
      defaultPath: file,
      env: { LEGACY_APP_PORT: "7777" },
      onWarning: (message) => warnings.push(message),
    });

    expect(cfg.PORT).toBe(7777);
    expect(warnings).toEqual(["LEGACY_APP_PORT is deprecated; use APP_PORT"]);
  });

  test("handles missing default path, missing explicit pathEnv, and whitespace pathEnv", () => {
    const dir = makeDir();
    const missingDefault = join(dir, "missing.json");
    const missingExplicit = join(dir, "explicit-missing.json");

    expect(
      readEnvGroupWithFile(DEFS, {
        section: "app",
        prefix: "APP_",
        defaultPath: missingDefault,
        pathEnv: "APP_CONFIG_PATH",
        env: {},
      }),
    ).toEqual({ PORT: 4000, HOST: "127.0.0.1", ENABLED: false, API_TOKEN: "" });

    expect(() =>
      readEnvGroupWithFile(DEFS, {
        section: "app",
        prefix: "APP_",
        defaultPath: missingDefault,
        pathEnv: "APP_CONFIG_PATH",
        env: { APP_CONFIG_PATH: missingExplicit },
      }),
    ).toThrow(`APP_CONFIG_PATH=${JSON.stringify(missingExplicit)} does not exist`);

    const existing = writeConfig(dir, JSON.stringify({ app: { port: 6100 } }));
    const cfg = readEnvGroupWithFile(DEFS, {
      section: "app",
      prefix: "APP_",
      defaultPath: existing,
      pathEnv: "APP_CONFIG_PATH",
      env: { APP_CONFIG_PATH: "   " },
    });
    expect(cfg.PORT).toBe(6100);
  });

  test("ignores ENOTDIR on default path but rethrows ENOTDIR on explicit pathEnv and EISDIR always", () => {
    const dir = makeDir();
    const regularFile = writeConfig(dir, JSON.stringify({ app: { port: 5000 } }));
    const enotdirPath = join(regularFile, "child.json");

    expect(
      readEnvGroupWithFile(DEFS, {
        section: "app",
        prefix: "APP_",
        defaultPath: enotdirPath,
        pathEnv: "APP_CONFIG_PATH",
        env: {},
      }).PORT,
    ).toBe(4000);

    expect(
      errorCode(() =>
        readEnvGroupWithFile(DEFS, {
          section: "app",
          prefix: "APP_",
          defaultPath: join(dir, "missing.json"),
          pathEnv: "APP_CONFIG_PATH",
          env: { APP_CONFIG_PATH: enotdirPath },
        }),
      ),
    ).toBe("ENOTDIR");

    expect(
      errorCode(() =>
        readEnvGroupWithFile(DEFS, {
          section: "app",
          prefix: "APP_",
          defaultPath: dir,
          env: {},
        }),
      ),
    ).toBe("EISDIR");
  });

  test("rejects malformed JSON, non-object roots, and non-object sections", () => {
    const dir = makeDir();

    const badJson = writeConfig(dir, "{not json");
    expect(() =>
      readEnvGroupWithFile(DEFS, { section: "app", prefix: "APP_", defaultPath: badJson, env: {} }),
    ).toThrow(`${badJson} is not valid JSON:`);

    for (const root of ["42", '"hi"', "[]"]) {
      const file = writeConfig(dir, root);
      expect(() =>
        readEnvGroupWithFile(DEFS, { section: "app", prefix: "APP_", defaultPath: file, env: {} }),
      ).toThrow(`${file} must contain a JSON object`);
    }

    for (const section of [JSON.stringify("nope"), "123", "[]"]) {
      const file = writeConfig(dir, `{"app":${section}}`);
      expect(() =>
        readEnvGroupWithFile(DEFS, { section: "app", prefix: "APP_", defaultPath: file, env: {} }),
      ).toThrow(`${file}: "app" must be a JSON object`);
    }

    const nullSection = writeConfig(dir, JSON.stringify({ app: null }));
    expect(
      readEnvGroupWithFile(DEFS, {
        section: "app",
        prefix: "APP_",
        defaultPath: nullSection,
        env: {},
      }).PORT,
    ).toBe(4000);
  });

  test("refuses secretEnvNames in all key forms without leaking the value", () => {
    const dir = makeDir();
    const secretValue = "super-secret-value-do-not-leak";

    for (const key of ["apiToken", "API_TOKEN", "APP_API_TOKEN"]) {
      const file = writeConfig(dir, JSON.stringify({ app: { [key]: secretValue } }));
      let message = "";
      try {
        readEnvGroupWithFile(DEFS, {
          section: "app",
          prefix: "APP_",
          defaultPath: file,
          secretEnvNames: SECRETS,
          env: { APP_API_TOKEN: "from-env" },
        });
      } catch (err) {
        message = err instanceof Error ? err.message : String(err);
      }
      expect(message).toContain(`"app.${key}"`);
      expect(message).toContain("APP_API_TOKEN");
      expect(message).not.toContain(secretValue);
    }

    const nullSecret = writeConfig(dir, JSON.stringify({ app: { apiToken: null } }));
    expect(() =>
      readEnvGroupWithFile(DEFS, {
        section: "app",
        prefix: "APP_",
        defaultPath: nullSecret,
        secretEnvNames: SECRETS,
        env: {},
      }),
    ).toThrow(/APP_API_TOKEN/);
  });

  test("enforces JSON types, skips null values, and ignores unknown or prototype keys", () => {
    const dir = makeDir();
    const warnings: string[] = [];

    const valid = writeConfig(
      dir,
      '{"app":{"host":null,"enabled":1,"port":"5050","extra":true,"constructor":"x","toString":"y","__proto__":{"polluted":true}}}',
    );
    const cfg = readEnvGroupWithFile(DEFS, {
      section: "app",
      prefix: "APP_",
      defaultPath: valid,
      env: {},
      onWarning: (message) => warnings.push(message),
    });

    expect(cfg).toEqual({ PORT: 5050, HOST: "127.0.0.1", ENABLED: true, API_TOKEN: "" });
    expect(warnings).toEqual([
      `${valid}: unknown key "app.extra" ignored`,
      `${valid}: unknown key "app.constructor" ignored`,
      `${valid}: unknown key "app.toString" ignored`,
      `${valid}: unknown key "app.__proto__" ignored`,
    ]);

    const badString = writeConfig(dir, JSON.stringify({ app: { host: 123 } }));
    expect(() =>
      readEnvGroupWithFile(DEFS, {
        section: "app",
        prefix: "APP_",
        defaultPath: badString,
        env: {},
      }),
    ).toThrow(`APP_HOST in ${badString} is not valid: expected string`);

    const badNumber = writeConfig(dir, JSON.stringify({ app: { port: true } }));
    expect(() =>
      readEnvGroupWithFile(DEFS, {
        section: "app",
        prefix: "APP_",
        defaultPath: badNumber,
        env: {},
      }),
    ).toThrow(`APP_PORT in ${badNumber} is not valid: expected number or string`);

    const badBool = writeConfig(dir, JSON.stringify({ app: { enabled: 2 } }));
    expect(() =>
      readEnvGroupWithFile(DEFS, {
        section: "app",
        prefix: "APP_",
        defaultPath: badBool,
        env: {},
      }),
    ).toThrow(`APP_ENABLED in ${badBool} is not valid: expected boolean, 0/1, or string`);
  });
});
