import { Alineo } from "alineo";
import { SQLiteAdapter } from "@alineo-labs/sqlite";
import {
  ALINEOD_CONTAINER_NAME,
  checkDocker,
  containerEnvNames,
  loadCredentialsIntoEnv,
  readConfig,
  runInit,
  saveProjectAgent,
} from "@alineo-labs/cli-shared";
import { collectReply } from "../agent-prompt.js";
import { chooseAgent, confirm, terminalIo, type SetupIo } from "../setup.js";
import type { CliCommand } from "./types.js";

const FIRST_PROMPT = "Say hello and list the files in your working directory.";

/** Flags that answer a setup question. Any of them asks for the setup without a terminal. */
const SETUP_FLAGS = ["--harness", "--provider", "--model", "--name"];

export async function init(argv: string[] = []): Promise<void> {
  const terminal = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const skip = argv.includes("--no-agent");
  const flagged = SETUP_FLAGS.some((f) => argv.includes(f));
  if (skip || (!terminal && !flagged)) {
    // Scripts, CI and the MCP server's `init`: start the services only, as before.
    await runInit(console.log);
    return;
  }

  // Before the questions: a user without Docker should learn that first.
  await checkDocker();
  const io = terminalIo();
  // Saved keys count as present, so a second `init` does not ask for them again.
  await loadCredentialsIntoEnv();
  const choice = await chooseAgent(io, argv, { interactive: terminal });

  // After the questions, so that a key typed just now is forwarded to a new alineod.
  io.print("");
  await runInit(console.log);
  // init passes keys to alineod only when it creates the container. One that was running, or that
  // init started again after a stop, keeps the environment it was created with.
  const alineodEnv = await containerEnvNames(ALINEOD_CONTAINER_NAME);
  if (alineodEnv && !alineodEnv.includes(choice.env)) {
    io.print(
      `alineod was created before ${choice.env} was set, so it does not have it. Agents that you ` +
        "start with `alineo start` have it. For runs through alineod, recreate it: " +
        `\`docker rm -f ${ALINEOD_CONTAINER_NAME} && bunx alineo-cli init --no-agent\`.`,
    );
  }

  // The agent goes in alineo.config.json, so a second init replaces it and nothing is left behind.
  const configFile = await saveProjectAgent(choice.spec);
  io.print(`Saved your agent to ${configFile}.`);

  if (terminal && (await confirm(io, "\nSend your agent a first prompt now?"))) {
    const message = (await io.ask("Prompt", FIRST_PROMPT)).trim() || FIRST_PROMPT;
    const config = await readConfig();
    await firstPrompt(io, choice.spec, message, config.adapterPath);
  }

  io.print(`\nNext:\n  bunx alineo-cli start --prompt "<your prompt>"`);
  io.print("  bunx alineo-cli stop <sandbox-id>    stop the sandbox that start leaves running");
  io.print("  More agents: https://marketplace.alineo.tech");
}

/** Start the agent, send one prompt, print the reply and close the sandbox. */
async function firstPrompt(
  io: SetupIo,
  spec: Record<string, unknown>,
  message: string,
  adapterPath: string,
): Promise<void> {
  io.print("\nStarting your agent. The first start builds its sandbox, so it takes a few minutes.");
  const agent = await Alineo.start(spec, { adapter: new SQLiteAdapter(adapterPath) });
  try {
    const reply = await collectReply(agent, message);
    if (reply.text) io.print(`\n${reply.text}`);
    else if (reply.toolCalls.length > 0)
      io.print(`\n(no reply text, ${reply.toolCalls.length} tool call(s))`);
    else io.print("\n(no reply)");
  } finally {
    await agent.close();
    io.print("\nClosed the sandbox.");
  }
}

export const initCommand: CliCommand = {
  name: "init",
  group: "sdk",
  variants: [
    {
      usage: "alineo init",
      summary: "Start OpenSandbox and alineod in Docker, then set up a first agent (in a terminal)",
    },
    {
      usage:
        "alineo init --harness <pi|claude-code|codex> --provider <id> [--model <id>] [--name <n>]",
      summary: "Set up the agent without questions (the key must be in the environment)",
    },
    { usage: "alineo init --no-agent", summary: "Start OpenSandbox and alineod only" },
  ],
  run: async (argv) => {
    await init(argv);
  },
};
