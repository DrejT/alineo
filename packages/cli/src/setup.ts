/**
 * The questions `alineo init` asks in a terminal: which harness, which model provider, and the
 * key for it. The answers become the `agent` in `alineo.config.json`, and the key goes to
 * `~/.config/alineo/credentials` (see `@alineo-labs/cli-shared`'s `credentials.ts`).
 *
 * Only model ids that this repo already runs are offered as defaults. For Pi, "Other provider"
 * lists the other providers that Pi `PI_INIT_VERSION` reads a key for, and the user types the
 * model id. Every key offered here is one that `init` forwards to alineod.
 */
import {
  credentialsPath,
  PI_INIT_VERSION,
  PI_PROVIDER_KEYS,
  saveCredential,
} from "@alineo-labs/cli-shared";
import { flag } from "./commands/args.js";

export type Harness = "pi" | "claude-code" | "codex";

export interface ProviderChoice {
  id: string;
  label: string;
  /** The environment variable the harness reads the key from. */
  env: string;
  /** The spec's `model`. */
  model: string | { provider: string; id: string };
  /** Extra spec fields this provider needs. */
  extra?: Record<string, unknown>;
  /** Where to get a key, shown before the key is asked for. */
  hint: string;
}

const CLAUDE_MODEL = "claude-sonnet-5-6";

export const HARNESSES: { id: Harness; label: string }[] = [
  { id: "pi", label: "Pi: open source, works with many model providers" },
  { id: "claude-code", label: "Claude Code" },
  { id: "codex", label: "Codex" },
];

export const PROVIDERS: Record<Harness, ProviderChoice[]> = {
  pi: [
    {
      id: "gemini",
      label: "Google Gemini (free tier)",
      env: "GEMINI_API_KEY",
      model: "gemini-flash-latest",
      extra: { harnessVersion: PI_INIT_VERSION },
      hint: "Get a free key at https://aistudio.google.com/apikey",
    },
    {
      id: "nvidia",
      label: "NVIDIA (free tier)",
      env: "NVIDIA_API_KEY",
      model: "nvidia/nemotron-3.5-lightning-30b-a3b",
      // Pi 1.3.0 sends a model id that the NVIDIA API answers with 404 (see the harnesses docs).
      extra: { provider: "nvidia", harnessVersion: "1.2.0" },
      hint: "Get a free key at https://build.nvidia.com",
    },
    {
      id: "claude-subscription",
      label: "Claude subscription (Pro or Max)",
      env: "ANTHROPIC_OAUTH_TOKEN",
      model: `anthropic/${CLAUDE_MODEL}`,
      extra: { harnessVersion: PI_INIT_VERSION },
      hint: "Run `claude setup-token` and paste the token it prints",
    },
    {
      id: "anthropic",
      label: "Anthropic API key",
      env: "ANTHROPIC_API_KEY",
      model: `anthropic/${CLAUDE_MODEL}`,
      extra: { harnessVersion: PI_INIT_VERSION },
      hint: "Get a key at https://console.anthropic.com/settings/keys",
    },
  ],
  "claude-code": [
    {
      id: "claude-subscription",
      label: "Claude subscription (Pro or Max)",
      env: "CLAUDE_CODE_OAUTH_TOKEN",
      model: { provider: "anthropic", id: CLAUDE_MODEL },
      hint: "Run `claude setup-token` and paste the token it prints",
    },
    {
      id: "anthropic",
      label: "Anthropic API key",
      env: "ANTHROPIC_API_KEY",
      model: { provider: "anthropic", id: CLAUDE_MODEL },
      hint: "Get a key at https://console.anthropic.com/settings/keys",
    },
  ],
  codex: [
    {
      id: "openai",
      label: "OpenAI API key (a ChatGPT plan does not work in a sandbox yet)",
      env: "OPENAI_API_KEY",
      model: "",
      hint: "Get a key at https://platform.openai.com/api-keys",
    },
  ],
};

const OTHER = "other";

/** The providers under Pi's "Other provider": the user types the model id. */
export const PI_OTHER_PROVIDERS: ProviderChoice[] = PI_PROVIDER_KEYS.map(({ provider, env }) => ({
  id: provider,
  label: `${provider} (${env})`,
  env,
  model: "",
  extra: { provider, harnessVersion: PI_INIT_VERSION },
  hint: "",
}));

/** How the setup talks to the user. The terminal version is `terminalIo()`; tests pass a fake. */
export interface SetupIo {
  print(line: string): void;
  /** Ask a question and return the answer, or `fallback` when the answer is empty. */
  ask(question: string, fallback?: string): Promise<string>;
  /** Ask for a secret without echoing it. */
  askSecret(question: string): Promise<string>;
}

export interface AgentChoice {
  harness: Harness;
  /** The agent's name, also its key in the config's `agents` map. */
  name: string;
  spec: Record<string, unknown>;
  /** The key name the spec reads. */
  env: string;
  /** Whether the user typed a new key in this run. */
  newKey: boolean;
}

async function choose<T extends { id: string; label: string }>(
  io: SetupIo,
  title: string,
  options: T[],
): Promise<T> {
  io.print(`\n${title}`);
  options.forEach((o, i) => io.print(`  ${i + 1}) ${o.label}`));
  for (;;) {
    const answer = (await io.ask(`Choose 1-${options.length}`, "1")).trim();
    const byNumber = options[Number(answer) - 1];
    const picked = byNumber ?? options.find((o) => o.id === answer);
    if (picked) return picked;
    io.print(`Type a number from 1 to ${options.length}.`);
  }
}

export async function confirm(io: SetupIo, question: string, fallback = true): Promise<boolean> {
  const answer = (await io.ask(`${question} [${fallback ? "Y/n" : "y/N"}]`, fallback ? "y" : "n"))
    .trim()
    .toLowerCase();
  return answer === "y" || answer === "yes";
}

/**
 * Ask which harness, provider and key to use, and build the agent spec. Flags answer a question
 * without asking it: `--harness`, `--provider`, `--model`, `--name`. With `interactive` false,
 * every answer must come from a flag or a default, and the key must already be in `env`.
 */
export async function chooseAgent(
  io: SetupIo,
  argv: string[],
  opts: {
    interactive: boolean;
    env?: Record<string, string | undefined>;
    save?: (name: string, value: string) => Promise<void>;
  },
): Promise<AgentChoice> {
  const env = opts.env ?? process.env;
  const save = opts.save ?? ((name, value) => saveCredential(name, value));

  const harnessFlag = flag(argv, "--harness");
  let harness: Harness;
  if (harnessFlag) {
    if (!HARNESSES.some((h) => h.id === harnessFlag))
      throw new Error(`--harness must be one of: ${HARNESSES.map((h) => h.id).join(", ")}`);
    harness = harnessFlag as Harness;
  } else if (opts.interactive) {
    harness = (await choose(io, "Which harness should your agent run?", HARNESSES)).id;
  } else {
    harness = "pi";
  }

  const options: ProviderChoice[] = PROVIDERS[harness];
  // A flag can name any provider, the ones under "Other" too.
  const flaggable = harness === "pi" ? [...options, ...PI_OTHER_PROVIDERS] : options;
  const providerFlag = flag(argv, "--provider");
  let provider: ProviderChoice;
  if (providerFlag) {
    const found = flaggable.find((p) => p.id === providerFlag);
    if (!found)
      throw new Error(
        `--provider for ${harness} must be one of: ${flaggable.map((p) => p.id).join(", ")}`,
      );
    provider = found;
  } else if (opts.interactive) {
    const menu = harness === "pi" ? [...options, { id: OTHER, label: "Other provider" }] : options;
    const picked = await choose(io, "Which model provider?", menu);
    provider =
      picked.id === OTHER
        ? await choose(
            io,
            "Which provider? Pi reads the key from the name in brackets.",
            PI_OTHER_PROVIDERS,
          )
        : (picked as ProviderChoice);
  } else {
    provider = options[0]!;
  }

  let model = flag(argv, "--model") ?? provider.model;
  if (model === "") {
    if (!opts.interactive)
      throw new Error(`--model is required for ${harness} with ${provider.id}`);
    model = (
      await io.ask(
        harness === "codex"
          ? "Model id (one that your OpenAI key can use)"
          : `Model id, as Pi names it for ${provider.id}`,
      )
    ).trim();
    if (!model) throw new Error("A model id is required");
  }

  // The key: from the environment (a shell export or the credentials file), or typed now.
  let newKey = false;
  const present = env[provider.env];
  if (present) {
    io.print(`\nUsing ${provider.env} from your environment.`);
  } else {
    if (!opts.interactive)
      throw new Error(
        `${provider.env} is not set. Export it, or run \`alineo init\` in a terminal to type it.`,
      );
    if (provider.hint) io.print(`\n${provider.hint}`);
    const value = (await io.askSecret(`Paste your ${provider.env}`)).trim();
    if (!value) throw new Error(`No value given for ${provider.env}`);
    await save(provider.env, value);
    env[provider.env] = value;
    newKey = true;
    io.print(`Saved ${provider.env} to ${credentialsPath()} (readable only by you).`);
  }

  const name =
    flag(argv, "--name") ??
    (opts.interactive ? (await io.ask("Agent name", "my-agent")).trim() : "my-agent");
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name))
    throw new Error("The agent name may use only lowercase letters, digits and hyphens");

  const spec: Record<string, unknown> = {
    $schema: "https://marketplace.alineo.tech/spec/agent.json",
    name,
    description: `Made by alineo init: ${harness} with ${provider.label}.`,
    harness,
    model,
    ...(provider.extra ?? {}),
    packages: ["git", "python3"],
    env: { [provider.env]: `\${${provider.env}}` },
    resources: { cpu: "1000m", memory: "2Gi" },
  };
  return { harness, name, spec, env: provider.env, newKey };
}

/** Prompts over the process's stdin and stdout. */
export function terminalIo(): SetupIo {
  const lines = readLines();
  return {
    print: (line) => console.log(line),
    ask: async (question, fallback) => {
      // A question that already shows its choices (`[Y/n]`) does not show the fallback again.
      const shown = fallback && !question.endsWith("]") ? ` [${fallback}]` : "";
      process.stdout.write(`${question}${shown}: `);
      const answer = await lines.next();
      return answer.trim() === "" && fallback !== undefined ? fallback : answer;
    },
    askSecret: async (question) => {
      const value = await readHidden(`${question} (input hidden): `);
      process.stdout.write("\n");
      return value;
    },
  };
}

/** The error when input ends (Ctrl-D, or a closed pipe) before setup has its answers. */
export const INPUT_ENDED = "Input ended before setup finished. Run `alineo init` again.";

/**
 * Line reader over a stream that keeps its place between questions. When the stream ends, a
 * last line with no newline is still an answer. After that, every question fails with
 * `INPUT_ENDED`, so setup stops with an error and does not go on with half its answers.
 */
export function readLines(input: NodeJS.ReadableStream = process.stdin): {
  next(): Promise<string>;
} {
  const decoder = new TextDecoder();
  let buffer = "";
  let ended = false;
  const waiting: { resolve: (line: string) => void; reject: (err: Error) => void }[] = [];
  let listening = false;
  const stop = () => {
    input.off("data", onData);
    input.off("end", onEnd);
    input.pause();
    listening = false;
  };
  const onData = (chunk: Buffer) => {
    buffer += decoder.decode(chunk);
    let nl: number;
    while ((nl = buffer.indexOf("\n")) !== -1 && waiting.length > 0) {
      const line = buffer.slice(0, nl).replace(/\r$/, "");
      buffer = buffer.slice(nl + 1);
      waiting.shift()?.resolve(line);
    }
    if (waiting.length === 0) stop();
  };
  const onEnd = () => {
    ended = true;
    stop();
    if (buffer !== "" && waiting.length > 0) {
      waiting.shift()?.resolve(buffer.replace(/\r$/, ""));
      buffer = "";
    }
    for (const w of waiting.splice(0)) w.reject(new Error(INPUT_ENDED));
  };
  return {
    next: () =>
      new Promise((resolve, reject) => {
        const nl = buffer.indexOf("\n");
        if (nl !== -1) {
          const line = buffer.slice(0, nl).replace(/\r$/, "");
          buffer = buffer.slice(nl + 1);
          resolve(line);
          return;
        }
        if (ended) {
          if (buffer !== "") {
            resolve(buffer.replace(/\r$/, ""));
            buffer = "";
          } else reject(new Error(INPUT_ENDED));
          return;
        }
        waiting.push({ resolve, reject });
        if (!listening) {
          listening = true;
          input.on("data", onData);
          input.on("end", onEnd);
          input.resume();
        }
      }),
  };
}

/**
 * Show `prompt` and read one line from a TTY with echo off. Ctrl-C stops the process. Ctrl-D,
 * or the end of input, fails with `INPUT_ENDED`.
 */
function readHidden(prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    let value = "";
    const wasRaw = stdin.isRaw;
    // Echo off before the prompt shows, so that nothing typed after it is echoed.
    stdin.setRawMode(true);
    process.stdout.write(prompt);
    stdin.resume();
    const onData = (chunk: Buffer) => {
      for (const ch of chunk.toString("utf8")) {
        if (ch === "\u0003") {
          stdin.setRawMode(wasRaw);
          process.stdout.write("\n");
          process.exit(130);
        } else if (ch === "\u0004") {
          stdin.off("data", onData);
          stdin.setRawMode(wasRaw);
          stdin.pause();
          reject(new Error(INPUT_ENDED));
          return;
        } else if (ch === "\r" || ch === "\n") {
          stdin.off("data", onData);
          stdin.setRawMode(wasRaw);
          stdin.pause();
          resolve(value);
          return;
        } else if (ch === "\u007f" || ch === "\b") {
          value = value.slice(0, -1);
        } else {
          value += ch;
        }
      }
    };
    stdin.on("data", onData);
  });
}
