import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveProjectAgent } from "../src/config";

const home = process.cwd();
afterEach(() => process.chdir(home));

describe("saveProjectAgent", () => {
  test("adds to agents, sets defaultAgent, keeps every other key", async () => {
    const dir = mkdtempSync(join(tmpdir(), "alineo-agent-"));
    process.chdir(dir);
    writeFileSync(
      "alineo.config.json",
      JSON.stringify({ serverUrl: "http://x", agentsDir: "./a" }),
    );
    await saveProjectAgent("one", { name: "one", model: "a" });
    await saveProjectAgent("two", { name: "two", model: "m" });
    await saveProjectAgent("one", { name: "one", model: "b" });
    expect(JSON.parse(readFileSync(join(dir, "alineo.config.json"), "utf8"))).toEqual({
      serverUrl: "http://x",
      agentsDir: "./a",
      agents: { one: { name: "one", model: "b" }, two: { name: "two", model: "m" } },
      defaultAgent: "one",
    });
  });

  test("creates the file when there is none", async () => {
    const dir = mkdtempSync(join(tmpdir(), "alineo-agent-"));
    process.chdir(dir);
    await saveProjectAgent("one", { name: "one" });
    expect(JSON.parse(readFileSync(join(dir, "alineo.config.json"), "utf8"))).toEqual({
      agents: { one: { name: "one" } },
      defaultAgent: "one",
    });
  });
});
