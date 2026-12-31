import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commands } from "../src/commands/registry";
import { commandHelp, wantsHelp } from "../src/help";

const CLI = join(import.meta.dir, "../src/index.ts");

describe("wantsHelp", () => {
  test("finds --help and -h anywhere before --", () => {
    expect(wantsHelp(["--help"])).toBe(true);
    expect(wantsHelp(["-h"])).toBe(true);
    expect(wantsHelp(["spec.json", "--prompt", "hi", "--help"])).toBe(true);
    expect(wantsHelp([])).toBe(false);
    expect(wantsHelp(["spec.json", "--json"])).toBe(false);
  });

  test("leaves text after -- alone", () => {
    expect(wantsHelp(["--", "-h"])).toBe(false);
    expect(wantsHelp(["--", "--help"])).toBe(false);
  });
});

test("commandHelp prints every usage form of a command", () => {
  const spawn = commands.find((c) => c.name === "spawn")!;
  const text = commandHelp(spawn);
  for (const v of spawn.variants) expect(text).toContain(v.usage);
});

// Each command runs for real if --help is not caught, so the child gets a HOME that is an empty
// temp folder and a Docker socket that does not exist: a regression fails without touching the
// machine's containers or config.
describe("<command> --help runs nothing", () => {
  for (const command of commands) {
    test(command.name, () => {
      const home = mkdtempSync(join(tmpdir(), "alineo-help-"));
      const proc = Bun.spawnSync(["bun", CLI, command.name, "--help"], {
        env: {
          PATH: process.env.PATH,
          HOME: home,
          XDG_CONFIG_HOME: join(home, ".config"),
          // Bun's transpiler otherwise creates ~/Library/Caches on macOS before the CLI runs.
          BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
          DOCKER_HOST: "unix:///nonexistent/docker.sock",
          ALINEO_TELEMETRY_DISABLED: "1",
          ALINEO_LOG_LEVEL: "silent",
        },
        cwd: home,
        timeout: 20_000,
      });
      expect(proc.exitCode).toBe(0);
      expect(proc.stdout.toString()).toContain(command.variants[0]!.usage);
      // Keep checking every path outside Bun's own directory, including Library.
      expect(readdirSync(home).filter((name) => name !== ".bun")).toEqual([]);
    });
  }
});

test("alineo --help exits 0", () => {
  const proc = Bun.spawnSync(["bun", CLI, "--help"], {
    env: { PATH: process.env.PATH, ALINEO_TELEMETRY_DISABLED: "1" },
  });
  expect(proc.exitCode).toBe(0);
  expect(proc.stdout.toString()).toContain("alineo init");
});
