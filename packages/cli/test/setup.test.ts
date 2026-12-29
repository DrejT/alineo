import { describe, expect, test } from "bun:test";
import { chooseAgent, PROVIDERS, type SetupIo } from "../src/setup";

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

  test("other provider: the user names the key and the model", async () => {
    const other = PROVIDERS.pi.length + 1;
    const { io } = fakeIo(["1", String(other), "OPENROUTER_API_KEY", "openrouter/some-model", ""]);
    const choice = await chooseAgent(io, [], {
      interactive: true,
      env: { OPENROUTER_API_KEY: "set" },
    });
    expect(choice.spec).toMatchObject({
      model: "openrouter/some-model",
      env: { OPENROUTER_API_KEY: "${OPENROUTER_API_KEY}" },
    });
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
