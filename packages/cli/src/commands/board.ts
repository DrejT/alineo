import { flag, numberFlag } from "./args.js";
import {
  alineodAgentEnv,
  boardAgentsThroughAlineod,
  readBoardThroughAlineod,
  POST_KINDS,
  readPostThroughAlineod,
  type BoardPost,
  type PostKind,
} from "../alineod-agent.js";
import type { CliCommand } from "./types.js";

function kindOf(value: string | undefined): PostKind | undefined {
  if (value === undefined) return undefined;
  if (!(POST_KINDS as readonly string[]).includes(value))
    throw new Error(`--kind must be one of ${POST_KINDS.join(", ")}`);
  return value as PostKind;
}

function show(post: BoardPost): string {
  const who = post.agentId ?? "operator";
  const kind = post.kind && post.kind !== "note" ? ` ${post.kind}` : "";
  const reply = post.replyTo === null ? "" : ` reply to #${post.replyTo}`;
  const refs = post.refs?.length ? ` cites ${post.refs.map((r) => `#${r}`).join(", ")}` : "";
  const cited = post.citedBy ? ` (cited ${post.citedBy}x)` : "";
  const more = post.truncated ? ` … (alineo board show ${post.id})` : "";
  return `#${post.id} [${post.channel}${kind}] ${who}${reply}${refs}${cited}: ${post.text}${more}`;
}

export async function board(argv: string[]): Promise<void> {
  const api = alineodAgentEnv();
  if (!api) throw new Error("alineo board works only inside a sandbox that alineod made.");
  const json = argv.includes("--json");

  if (argv[0] === "show") {
    const id = Number(argv[1]);
    if (!Number.isInteger(id)) throw new Error("Usage: alineo board show <id>");
    const post = await readPostThroughAlineod(api, id);
    console.log(json ? JSON.stringify(post) : show(post));
    return;
  }

  if (argv[0] === "agents") {
    const agents = await boardAgentsThroughAlineod(api);
    if (json) console.log(JSON.stringify(agents));
    else {
      for (const a of agents) {
        console.log(`${a.agentId}  ${a.specName}  ${a.state}${a.you ? "  (you)" : ""}`);
      }
    }
    return;
  }

  if (argv[0] === "search") {
    const q = argv[1];
    if (!q || q.startsWith("--"))
      throw new Error('Usage: alineo board search "<words>" [--kind <kind>]');
    const found = await readBoardThroughAlineod(api, { q, kind: kindOf(flag(argv, "--kind")) });
    if (json) console.log(JSON.stringify(found));
    else {
      for (const post of found.posts) console.log(show(post));
      if (found.posts.length === 0) console.log("(no matching posts)");
    }
    return;
  }

  const page = await readBoardThroughAlineod(api, {
    after: numberFlag(argv, "--after"),
    limit: numberFlag(argv, "--limit"),
    channel: flag(argv, "--channel"),
    thread: numberFlag(argv, "--thread"),
    wait: numberFlag(argv, "--wait"),
    mentionsMe: argv.includes("--mentions-me"),
    kind: kindOf(flag(argv, "--kind")),
  });
  if (json) {
    console.log(JSON.stringify(page));
    return;
  }
  for (const post of page.posts) console.log(show(post));
  if (page.posts.length === 0) console.log("(no posts)");
  console.log(
    `next: alineo board --after ${page.next}${page.hasMore ? "  (more are waiting)" : ""}`,
  );
}

export const boardCommand: CliCommand = {
  name: "board",
  group: "agent",
  variants: [
    { usage: "alineo board [--after <id>]", summary: "Read your run's message board" },
    { usage: "alineo board show <id>", summary: "Print one post in full" },
    { usage: "alineo board agents", summary: "List the run's agents, to mention one" },
    { usage: 'alineo board search "<words>"', summary: "Find the posts that best match, ranked" },
  ],
  run: board,
};
