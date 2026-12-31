import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadAlineodConfig } from "../config";

const SECRET_SENTINEL = "super-secret-do-not-leak";

const ALL_SECRETS = [
  ["authToken", "ALINEOD_AUTH_TOKEN"],
  ["agentTokenSecret", "ALINEOD_AGENT_TOKEN_SECRET"],
  ["backupAccessKeyId", "ALINEOD_BACKUP_ACCESS_KEY_ID"],
  ["backupSecretAccessKey", "ALINEOD_BACKUP_SECRET_ACCESS_KEY"],
  ["memoryEmbeddingsApiKey", "ALINEOD_MEMORY_EMBEDDINGS_API_KEY"],
] as const;

describe("loadAlineodConfig", () => {
  let dir: string;
  let missingDefault: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "alineod-config-test-"));
    missingDefault = join(dir, "missing-default.json");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const writeConfig = (name: string, content: unknown): string => {
    const filePath = join(dir, name);
    writeFileSync(filePath, typeof content === "string" ? content : JSON.stringify(content));
    return filePath;
  };

  test("returns defaults with no error or warnings when the default config file is missing", () => {
    const warnings: string[] = [];
    const cfg = loadAlineodConfig({
      env: {},
      defaultConfigPath: missingDefault,
      onWarning: (message) => warnings.push(message),
    });

    expect(cfg.PORT).toBe(4600);
    expect(cfg.INSTANCE_ID).toBe("default");
    expect(cfg.MEMORY_ENABLED).toBe(true);
    expect(cfg.PROMPT_INACTIVITY_TIMEOUT_MS).toBe(180_000);
    expect(warnings).toEqual([]);
  });

  test("returns defaults with zero warnings when the config file has no alineod key", () => {
    const filePath = writeConfig("no-alineod.json", {
      serverUrl: "http://127.0.0.1:8080",
    });
    const warnings: string[] = [];
    const cfg = loadAlineodConfig({
      env: {},
      defaultConfigPath: filePath,
      onWarning: (message) => warnings.push(message),
    });

    expect(cfg.PORT).toBe(4600);
    expect(cfg.INSTANCE_ID).toBe("default");
    expect(cfg.MEMORY_ENABLED).toBe(true);
    expect(cfg.PROMPT_INACTIVITY_TIMEOUT_MS).toBe(180_000);
    expect(warnings).toEqual([]);
  });

  test("throws when ALINEOD_CONFIG_PATH points to a missing file", () => {
    const explicitPath = join(dir, "does-not-exist.json");
    expect(() =>
      loadAlineodConfig({
        env: { ALINEOD_CONFIG_PATH: explicitPath },
        defaultConfigPath: missingDefault,
      }),
    ).toThrow(/ALINEOD_CONFIG_PATH=.*does not exist/);
  });

  test("uses ALINEOD_CONFIG_PATH instead of an existing default config file", () => {
    const defaultPath = writeConfig("default.json", { alineod: { port: 5111 } });
    const explicitPath = writeConfig("explicit.json", { alineod: { port: 5222 } });
    const cfg = loadAlineodConfig({
      env: { ALINEOD_CONFIG_PATH: explicitPath },
      defaultConfigPath: defaultPath,
    });

    expect(cfg.PORT).toBe(5222);
  });

  test("reads native number, string, boolean, and mismatched-key settings from the alineod section", () => {
    const filePath = writeConfig("config.json", {
      serverUrl: "http://127.0.0.1:8080",
      alineod: {
        port: 5123,
        instanceId: "prod-1",
        memoryEnabled: false,
        promptInactivityMs: 90_000,
      },
    });
    const warnings: string[] = [];
    const cfg = loadAlineodConfig({
      env: {},
      defaultConfigPath: filePath,
      onWarning: (message) => warnings.push(message),
    });

    expect(cfg.PORT).toBe(5123);
    expect(cfg.INSTANCE_ID).toBe("prod-1");
    expect(cfg.MEMORY_ENABLED).toBe(false);
    expect(cfg.PROMPT_INACTIVITY_TIMEOUT_MS).toBe(90_000);
    expect(warnings).toEqual([]);
  });

  test("prefers explicit env vars over file values without letting undefined clobber file values", () => {
    const filePath = writeConfig("config.json", {
      alineod: {
        port: 5123,
        instanceId: "from-file",
      },
    });
    const cfg = loadAlineodConfig({
      env: {
        ALINEOD_CONFIG_PATH: filePath,
        ALINEOD_PORT: "6001",
        ALINEOD_INSTANCE_ID: undefined,
      },
      defaultConfigPath: missingDefault,
    });

    expect(cfg.PORT).toBe(6001);
    expect(cfg.INSTANCE_ID).toBe("from-file");
  });

  test.each([
    ["string for numeric port", { port: "abc" }, /ALINEOD_PORT="abc" is not valid/],
    ["out-of-range port", { port: 99_999 }, /ALINEOD_PORT="99999" is not valid/],
    ["array value", { port: [1] }, /ALINEOD_PORT in .+ is not valid: expected number or string/],
    ["object value", { port: {} }, /ALINEOD_PORT in .+ is not valid: expected number or string/],
    ["boolean for numeric port", { port: true }, /expected number or string/],
    ["non-flag number for memoryEnabled", { memoryEnabled: 2 }, /expected boolean/],
    [
      "invalid string for memoryEnabled",
      { memoryEnabled: "yes" },
      /ALINEOD_MEMORY_ENABLED="yes" is not valid/,
    ],
    ["boolean for string hostname", { hostname: true }, /expected string/],
    ["number for string instanceId", { instanceId: 123 }, /expected string/],
    ["boolean for string agentUrl", { agentUrl: false }, /expected string/],
    ["boolean for string specEnvAllow", { specEnvAllow: false }, /expected string/],
    ["number for string memoryEmbeddingsUrl", { memoryEmbeddingsUrl: 123 }, /expected string/],
    ["number for string dbPath", { dbPath: 99 }, /expected string/],
    ["boolean for string backupBucket", { backupBucket: true }, /expected string/],
  ])("rejects %s in the alineod section", (_label, alineod, pattern) => {
    const filePath = writeConfig("bad-value.json", { alineod });
    expect(() =>
      loadAlineodConfig({
        env: {},
        defaultConfigPath: filePath,
      }),
    ).toThrow(pattern);
  });

  test("accepts 0 and 1 for boolean flags in the alineod section", () => {
    const disabledPath = writeConfig("flag-zero.json", { alineod: { memoryEnabled: 0 } });
    expect(loadAlineodConfig({ env: {}, defaultConfigPath: disabledPath }).MEMORY_ENABLED).toBe(
      false,
    );

    const enabledPath = writeConfig("flag-one.json", { alineod: { memoryEnabled: 1 } });
    expect(loadAlineodConfig({ env: {}, defaultConfigPath: enabledPath }).MEMORY_ENABLED).toBe(
      true,
    );
  });

  test.each(["", "   "])(
    "falls back to defaultConfigPath when ALINEOD_CONFIG_PATH is %j",
    (explicitValue) => {
      const defaultPath = writeConfig("default.json", { alineod: { port: 5111 } });
      const cfg = loadAlineodConfig({
        env: { ALINEOD_CONFIG_PATH: explicitValue },
        defaultConfigPath: defaultPath,
      });

      expect(cfg.PORT).toBe(5111);
    },
  );

  test("rethrows ELOOP for symlink loops on default and explicit paths", () => {
    const linkA = join(dir, "a.json");
    const linkB = join(dir, "b.json");
    symlinkSync(linkB, linkA);
    symlinkSync(linkA, linkB);

    for (const options of [
      { env: {}, defaultConfigPath: linkA },
      { env: { ALINEOD_CONFIG_PATH: linkA }, defaultConfigPath: missingDefault },
    ]) {
      let thrown: unknown;
      try {
        loadAlineodConfig(options);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as { code?: unknown }).code).toBe("ELOOP");
      expect((thrown as Error).message).not.toContain("does not exist");
    }
  });

  test.each([
    ["malformed JSON", "{not valid json", /is not valid JSON/],
    ["null root", "null", /must contain a JSON object/],
    ["array root", "[]", /must contain a JSON object/],
    ["non-object alineod", { alineod: [] }, /"alineod" must be a JSON object/],
  ])("rejects %s", (_label, content, pattern) => {
    const filePath = writeConfig("bad-shape.json", content);
    expect(() =>
      loadAlineodConfig({
        env: {},
        defaultConfigPath: filePath,
      }),
    ).toThrow(pattern);
  });

  test("treats alineod: null and non-secret null properties as unset", () => {
    const nullSectionPath = writeConfig("null-section.json", { alineod: null });
    const warnings: string[] = [];
    expect(
      loadAlineodConfig({
        env: {},
        defaultConfigPath: nullSectionPath,
        onWarning: (message) => warnings.push(message),
      }).PORT,
    ).toBe(4600);

    const nullFieldPath = writeConfig("null-field.json", {
      alineod: { port: null, instanceId: null },
    });
    const cfg = loadAlineodConfig({
      env: {},
      defaultConfigPath: nullFieldPath,
      onWarning: (message) => warnings.push(message),
    });
    expect(cfg.PORT).toBe(4600);
    expect(cfg.INSTANCE_ID).toBe("default");
    expect(warnings).toEqual([]);
  });

  test("warns and ignores unknown and prototype keys", () => {
    const filePath = writeConfig(
      "unknown.json",
      '{"alineod":{"port":5123,"noSuchSetting":true,"toString":"x","constructor":"y","__proto__":{"port":1}}}',
    );
    const warnings: string[] = [];
    const cfg = loadAlineodConfig({
      env: {},
      defaultConfigPath: filePath,
      onWarning: (message) => warnings.push(message),
    });

    expect(cfg.PORT).toBe(5123);
    expect(warnings).toHaveLength(4);
    expect(warnings.some((w) => w.includes('unknown key "alineod.noSuchSetting" ignored'))).toBe(
      true,
    );
    expect(warnings.some((w) => w.includes('unknown key "alineod.toString" ignored'))).toBe(true);
    expect(warnings.some((w) => w.includes('unknown key "alineod.constructor" ignored'))).toBe(
      true,
    );
    expect(warnings.some((w) => w.includes('unknown key "alineod.__proto__" ignored'))).toBe(true);
  });

  test.each(ALL_SECRETS)(
    "refuses secret key %s without leaking its value",
    (configKey, envName) => {
      const filePath = writeConfig(`${configKey}.json`, {
        alineod: { [configKey]: SECRET_SENTINEL },
      });

      let thrown: unknown;
      try {
        loadAlineodConfig({ env: {}, defaultConfigPath: filePath });
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(Error);
      const message = thrown instanceof Error ? thrown.message : String(thrown);
      expect(message).toContain(`alineod.${configKey}`);
      expect(message).toContain(envName);
      expect(message).not.toContain(SECRET_SENTINEL);
    },
  );

  test.each(
    ALL_SECRETS.flatMap(([, envName]) => [
      [envName.replace(/^ALINEOD_/, ""), envName] as const,
      [envName, envName] as const,
    ]),
  )("refuses secret spelling %s for %s without leaking its value", (spelling, envName) => {
    const filePath = writeConfig(`${spelling}.json`, {
      alineod: { [spelling]: SECRET_SENTINEL },
    });

    let thrown: unknown;
    try {
      loadAlineodConfig({ env: {}, defaultConfigPath: filePath });
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(Error);
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    expect(message).toContain(`alineod.${spelling}`);
    expect(message).toContain(envName);
    expect(message).not.toContain(SECRET_SENTINEL);
  });

  test.each(["authToken", "AUTH_TOKEN", "ALINEOD_AUTH_TOKEN"])(
    "refuses secret spelling %s when empty, null, or also set in env",
    (spelling) => {
      for (const value of [SECRET_SENTINEL, "", null]) {
        const filePath = writeConfig("secret.json", {
          alineod: { [spelling]: value },
        });
        let thrown: unknown;
        try {
          loadAlineodConfig({
            env: { ALINEOD_AUTH_TOKEN: SECRET_SENTINEL },
            defaultConfigPath: filePath,
          });
        } catch (err) {
          thrown = err;
        }

        expect(thrown).toBeInstanceOf(Error);
        const message = thrown instanceof Error ? thrown.message : String(thrown);
        expect(message).toContain(`alineod.${spelling}`);
        expect(message).toContain("ALINEOD_AUTH_TOKEN");
        expect(message).not.toContain(SECRET_SENTINEL);
      }
    },
  );

  test("accepts ALINEOD_AUTH_TOKEN from env when it is absent from the config file", () => {
    const filePath = writeConfig("config.json", { alineod: { port: 5123 } });
    const cfg = loadAlineodConfig({
      env: { ALINEOD_AUTH_TOKEN: SECRET_SENTINEL },
      defaultConfigPath: filePath,
    });

    expect(cfg.PORT).toBe(5123);
    expect(cfg.AUTH_TOKEN).toBe(SECRET_SENTINEL);
  });
});
