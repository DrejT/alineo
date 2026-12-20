import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { symlinkSync, writeFileSync } from "node:fs";
import { $ } from "bun";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { getOrThrow, ok, type ExecutionEnv } from "@earendil-works/pi-durable/env";
import { createEnvConformance, createExpectAssertions } from "@earendil-works/pi-durable/testing";
import { MAX_FILE_BYTES, SandboxEnv } from "../../src/pi-host/env";
import { Gate } from "../../src/pi-host/gate";
import { LocalComputer, temporaryDirectory } from "./local-machine";

const dir = temporaryDirectory();
afterAll(dir.remove);

function open() {
  const computer = new LocalComputer();
  return { computer, env: new SandboxEnv("test", dir.path, computer, new Gate()) };
}

/** What the suite needs to set a case up, done on the disk. Pi's tools never call these. */
function withSetUp(env: SandboxEnv): ExecutionEnv {
  return Object.assign(env, {
    createDir: async (path: string) => {
      await mkdir(resolve(env.cwd, path), { recursive: true });
      return ok<void, never>(undefined);
    },
    // The suite makes its symbolic links this way.
    exec: async (command: string | readonly string[]) => {
      await $`${command}`.cwd(env.cwd);
      return ok<{ exitCode: number }, never>({ exitCode: 0 });
    },
  });
}

// Pi's suite covers its whole environment: these are the cases for the part Pi's tools call. Not
// "keeps reading the file it opened after a rename": a reader here reads by path.
const CASES = /^binary reader (?!keeps reading)/;
describe("Pi's environment conformance", () => {
  const cases = createEnvConformance({
    assertions: createExpectAssertions(expect),
    withEnv: async (use) => {
      const own = temporaryDirectory();
      try {
        await use(withSetUp(new SandboxEnv("test", own.path, new LocalComputer(), new Gate())));
      } finally {
        own.remove();
      }
    },
  }).filter((test) => CASES.test(test.name));

  it("still has the cases this runs", () => {
    expect(cases.length).toBeGreaterThanOrEqual(3);
  });
  for (const test of cases) it(test.name, async () => test.run(), 30_000);
});

describe("SandboxEnv", () => {
  beforeAll(() => {
    writeFileSync(join(dir.path, "small.txt"), "one\ntwo\nthree\n");
    writeFileSync(join(dir.path, "big.bin"), new Uint8Array(MAX_FILE_BYTES + 10));
    symlinkSync("small.txt", join(dir.path, "link"));
  });

  it("reads a range of a file that is too big to hold, and refuses the whole of it", async () => {
    const { env } = open();
    const reader = getOrThrow(await env.openBinaryReader("big.bin", undefined, ctx));
    const part = getOrThrow(await reader.read(MAX_FILE_BYTES, 100, ctx));
    expect(part.length).toBe(10);
    const whole = await env.readTextFile("big.bin", ctx);
    expect(whole.ok).toBe(false);
    if (!whole.ok) expect(whole.error.message).toContain("larger than 16 MB");
    const lines = await reader.scanLines({ startLine: 0 }, ctx);
    expect(lines.ok).toBe(false);
  });

  it("names the failure the way Pi's tools expect", async () => {
    const { env } = open();
    const code = async (path: string) => {
      const result = await env.readTextFile(path, ctx);
      return result.ok ? "ok" : result.error.code;
    };
    expect(await code("missing")).toBe("not_found");
    expect(await code(".")).toBe("is_directory");
    expect(await code("small.txt/x")).toBe("not_directory");
    expect(await code("/dev/null")).toBe("invalid");
    expect(await code("link")).toBe("ok");
    const refused = await env.openBinaryReader("link", { noFollow: true }, ctx);
    expect(refused.ok).toBe(false);
  });

  it("is not fooled by a path that looks like shell", async () => {
    const { env } = open();
    const path = "it's; touch pwned $(touch pwned2) `x`\n.txt";
    expect((await env.writeFile(path, "safe", ctx)).ok).toBe(true);
    expect(getOrThrow(await env.readTextFile(path, ctx))).toBe("safe");
    expect(getOrThrow(await env.exists("pwned", ctx))).toBe(false);
    expect(getOrThrow(await env.exists("pwned2", ctx))).toBe(false);
  });

  it("goes on in a new sandbox when the old one was lost", async () => {
    const { env, computer } = open();
    expect((await env.exists("small.txt", ctx)).ok).toBe(true);
    await computer.current?.lose();
    expect(getOrThrow(await env.readTextFile("small.txt", ctx))).toBe("one\ntwo\nthree\n");
    expect(computer.machines.length).toBe(2);
  });
});
