import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveProjectAgent } from "../src/config";

const home = process.cwd();
afterEach(() => process.chdir(home));

describe("saveProjectAgent", () => {
  test("sets agent and keeps every other key as the file has it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "alineo-agent-"));
    process.chdir(dir);
    writeFileSync(
      "alineo.config.json",
      JSON.stringify({ serverUrl: "http://x", agentsDir: "./a" }),
    );
    await saveProjectAgent({ name: "one", harness: "pi", model: "m" });
    await saveProjectAgent({ name: "two", harness: "pi", model: "m" });
    expect(JSON.parse(readFileSync(join(dir, "alineo.config.json"), "utf8"))).toEqual({
      serverUrl: "http://x",
      agentsDir: "./a",
      agent: { name: "two", harness: "pi", model: "m" },
    });
  });

  test("creates the file when there is none", async () => {
    const dir = mkdtempSync(join(tmpdir(), "alineo-agent-"));
    process.chdir(dir);
    await saveProjectAgent({ name: "one" });
    expect(JSON.parse(readFileSync(join(dir, "alineo.config.json"), "utf8"))).toEqual({
      agent: { name: "one" },
    });
  });
});
