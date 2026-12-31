import { describe, expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { FORWARDED_KEY_ENV_VARS, PI_INIT_VERSION } from "@alineo-labs/cli-shared";
import {
  chooseAgent,
  INPUT_ENDED,
  PI_OTHER_PROVIDERS,
  PROVIDERS,
  readLines,
  type SetupIo,
} from "../src/setup";
import { specPathArg } from "../src/commands/start";

/** The error a promise rejects with, or undefined when it resolves. */
const failure = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => undefined,
    (e: unknown) => e,
  );

/** Answers questions in order, and records what was printed and saved. */
function fakeIo(answers: string[], secrets: string[] = []) {
  const printed: string[] = [];
  const asked: string[] = [];
  const io: SetupIo = {
    print: (line) => printed.push(line),
    ask: async (question, fallback) => {
      asked.push(question);
      const a = answers.shift() ?? "";
      return a === "" && fallback !== undefined ? fallback : a;
    },
    askSecret: async (question) => {
      asked.push(question);
      return secrets.shift() ?? "";
    },
  };
  return { io, printed, asked };
}

describe("chooseAgent", () => {
  test("the defaults make a Pi agent on Gemini, and a typed key is saved", async () => {
    const { io } = fakeIo(["", "", ""], ["my-gemini-key"]);
    const saved: [string, string][] = [];
    const env: Record<string, string | undefined> = {};
    const choice = await chooseAgent(io, [], {
      interactive: true,
      env,
      save: async (n, v) => void saved.push([n, v]),
    });
    expect(choice.harness).toBe("pi");
    expect(choice.newKey).toBe(true);
    expect(saved).toEqual([["GEMINI_API_KEY", "my-gemini-key"]]);
    expect(env.GEMINI_API_KEY).toBe("my-gemini-key");
    expect(choice.spec).toMatchObject({
      name: "my-agent",
      harness: "pi",
      model: "gemini-flash-latest",
      env: { GEMINI_API_KEY: "${GEMINI_API_KEY}" },
    });
  });

  test("a key in the environment is used and not asked for", async () => {
    const { io, asked } = fakeIo(["2", "1", "reviewer"]);
    const choice = await chooseAgent(io, [], {
      interactive: true,
      env: { CLAUDE_CODE_OAUTH_TOKEN: "set" },
      save: async () => {
        throw new Error("should not save");
      },
    });
    expect(asked.some((q) => q.includes("Paste"))).toBe(false);
    expect(choice.newKey).toBe(false);
    expect(choice.spec).toMatchObject({
      name: "reviewer",
      harness: "claude-code",
      model: { provider: "anthropic", id: "claude-sonnet-5-6" },
      env: { CLAUDE_CODE_OAUTH_TOKEN: "${CLAUDE_CODE_OAUTH_TOKEN}" },
    });
  });

  test("NVIDIA pins the Pi version that works with it", async () => {
    const { io } = fakeIo([]);
    const choice = await chooseAgent(io, ["--harness", "pi", "--provider", "nvidia"], {
      interactive: false,
      env: { NVIDIA_API_KEY: "set" },
    });
    expect(choice.spec).toMatchObject({ provider: "nvidia", harnessVersion: "1.2.0" });
  });

  test("a wrong menu answer is asked again", async () => {
    const { io, printed } = fakeIo(["9", "3", "1", "gpt-test", ""]);
    const choice = await chooseAgent(io, [], { interactive: true, env: { OPENAI_API_KEY: "set" } });
    expect(printed.some((l) => l.startsWith("Type a number"))).toBe(true);
    expect(choice.harness).toBe("codex");
  });

  test("Codex asks for a model id", async () => {
    const { io } = fakeIo(["3", "1", "gpt-test", ""]);
    const choice = await chooseAgent(io, [], { interactive: true, env: { OPENAI_API_KEY: "set" } });
    expect(choice.spec).toMatchObject({ harness: "codex", model: "gpt-test" });
  });

  test("other provider: the user picks a Pi provider from the list and types the model", async () => {
    const other = PROVIDERS.pi.length + 1;
    const openrouter = PI_OTHER_PROVIDERS.findIndex((p) => p.id === "openrouter") + 1;
    const { io } = fakeIo(["1", String(other), String(openrouter), "some/model", ""]);
    const choice = await chooseAgent(io, [], {
      interactive: true,
      env: { OPENROUTER_API_KEY: "set" },
    });
    expect(choice.spec).toMatchObject({
      provider: "openrouter",
      model: "some/model",
      harnessVersion: PI_INIT_VERSION,
      env: { OPENROUTER_API_KEY: "${OPENROUTER_API_KEY}" },
    });
  });

  test("a provider under Other can be named by a flag", async () => {
    const { io } = fakeIo([]);
    const choice = await chooseAgent(
      io,
      ["--harness", "pi", "--provider", "deepseek", "--model", "deepseek-chat"],
      { interactive: false, env: { DEEPSEEK_API_KEY: "set" } },
    );
    expect(choice.spec).toMatchObject({ provider: "deepseek", model: "deepseek-chat" });
  });

  test("every key that init can ask for is one that it forwards to alineod", () => {
    const offered = [...Object.values(PROVIDERS).flat(), ...PI_OTHER_PROVIDERS].map((p) => p.env);
    expect(offered.filter((env) => !FORWARDED_KEY_ENV_VARS.includes(env))).toEqual([]);
  });

  test("Pi agents pin a Pi version", () => {
    for (const p of [...PROVIDERS.pi, ...PI_OTHER_PROVIDERS])
      expect(p.extra?.harnessVersion).toBeDefined();
  });

  test("without a terminal, a missing key is an error that says what to do", async () => {
    const { io } = fakeIo([]);
    expect(
      String(
        await failure(chooseAgent(io, ["--provider", "gemini"], { interactive: false, env: {} })),
      ),
    ).toMatch(/GEMINI_API_KEY is not set/);
  });

  test("an unknown harness or provider flag is refused", async () => {
    const { io } = fakeIo([]);
    expect(
      String(await failure(chooseAgent(io, ["--harness", "x"], { interactive: false, env: {} }))),
    ).toMatch(/--harness must be one of/);
    expect(
      String(
        await failure(
          chooseAgent(io, ["--harness", "codex", "--provider", "gemini"], {
            interactive: false,
            env: {},
          }),
        ),
      ),
    ).toMatch(/--provider for codex/);
  });
});

describe("readLines", () => {
  test("reads one answer per line, and a last line without a newline", async () => {
    const input = new PassThrough();
    const lines = readLines(input);
    const first = lines.next();
    input.write("one\ntwo");
    expect(await first).toBe("one");
    const second = lines.next();
    input.end();
    expect(await second).toBe("two");
  });

  test("the end of input is an error, not an empty answer", async () => {
    const input = new PassThrough();
    const lines = readLines(input);
    const waiting = lines.next();
    input.end();
    expect(String(await failure(waiting))).toContain(INPUT_ENDED);
    expect(String(await failure(lines.next()))).toContain(INPUT_ENDED);
  });
});

describe("specPathArg", () => {
  test("a flag's value is not the spec path", () => {
    expect(specPathArg(["--prompt", "hello"])).toBe("");
    expect(specPathArg(["--prompt", "hello", "agents/a.json"])).toBe("agents/a.json");
    expect(specPathArg(["agents/a.json", "--json"])).toBe("agents/a.json");
    expect(specPathArg(["--rebuild", "--timeout", "30"])).toBe("");
  });
});
