import { flag, flagAll, numberFlag } from "./args.js";
import {
  alineodAgentEnv,
  POST_KINDS,
  postThroughAlineod,
  type PostKind,
} from "../alineod-agent.js";
import type { CliCommand } from "./types.js";

const USAGE =
  "Usage: alineo post <text> [--channel <name>] [--kind note|finding|failed|result|question] " +
  "[--ref <post-id>] [--reply-to <id>] [--mention <agent-id>]";
const VALUE_FLAGS = new Set(["--channel", "--kind", "--ref", "--reply-to", "--mention", "--key"]);

function kindFlag(argv: string[]): PostKind | undefined {
  const kind = flag(argv, "--kind");
  if (kind === undefined) return undefined;
  if (!(POST_KINDS as readonly string[]).includes(kind)) throw new Error(USAGE);
  return kind as PostKind;
}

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
    kind: kindFlag(argv),
    refs: flagAll(argv, "--ref").map((ref) => {
      const id = Number(ref);
      if (!Number.isInteger(id) || id < 1) throw new Error(USAGE);
      return id;
    }),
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
