import { flag, flagAll, numberFlag } from "./args.js";
import { alineodAgentEnv, postThroughAlineod } from "../alineod-agent.js";
import type { CliCommand } from "./types.js";

const USAGE =
  "Usage: alineo post <text> [--channel <name>] [--reply-to <id>] [--mention <agent-id>]";
const VALUE_FLAGS = new Set(["--channel", "--reply-to", "--mention", "--key"]);

export async function post(argv: string[]): Promise<void> {
  const words = argv.filter(
    (arg, i) => !arg.startsWith("--") && !VALUE_FLAGS.has(argv[i - 1] ?? ""),
  );
  if (words.length !== 1) throw new Error(`${USAGE}\nQuote the text as one argument.`);
  const api = alineodAgentEnv();
  if (!api) throw new Error("alineo post works only inside a sandbox that alineod made.");

  const sent = await postThroughAlineod(api, {
    text: words[0]!,
    channel: flag(argv, "--channel"),
    replyTo: numberFlag(argv, "--reply-to"),
    mentions: flagAll(argv, "--mention"),
    idempotencyKey: flag(argv, "--key"),
  });
  console.log(argv.includes("--json") ? JSON.stringify(sent) : `posted #${sent.id}`);
}

export const postCommand: CliCommand = {
  name: "post",
  group: "agent",
  variants: [
    { usage: "alineo post <text>", summary: "Post on your run's message board (inside alineod)" },
  ],
  run: post,
};
