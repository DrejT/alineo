import { Alineo } from "alineo";
import { SQLiteAdapter } from "@alineo-labs/sqlite";
import { readConfig } from "@alineo-labs/cli-shared";
import { collectReply } from "../agent-prompt.js";
import { alineodAgentEnv, spawnThroughAlineod } from "../alineod-agent.js";
import { printChild } from "./spawn.js";
import { flag } from "./args.js";
import type { CliCommand } from "./types.js";

/**
 * Start a brand-new, independent agent sandbox from a spec's own snapshot —
 * unlike `alineo spawn`, which forks a running session's *live* sandbox state
 * into a child instead. This is the entry point for a fresh session (e.g. a
 * host-level Pi session starting the master of an RLM run); `alineo spawn` is
 * what a running session uses to fan out its own live state into children.
 *
 * Inside a sandbox alineod created, a new root would escape the run's budgets entirely: nothing
 * counts it, and its own spec sets its limits. So there the agent becomes a child of this one,
 * created by alineod and counted like any other, and a note says so.
 */
/** Flags of `start` that take a value, so that the value is not read as the spec path. */
const VALUE_FLAGS = new Set(["--prompt", "--depth", "--max", "--timeout", "--run-id"]);

/** The spec path: the first argument that is not a flag or a flag's value. */
export function specPathArg(argv: string[]): string {
  let skip = false;
  for (const a of argv) {
    if (skip) skip = false;
    else if (VALUE_FLAGS.has(a)) skip = true;
    else if (!a.startsWith("--")) return a;
  }
  return "";
}

/** The spec at `specPath`, or with no path the `defaultAgent` from alineo.config.json. */
async function loadSpec(specPath: string): Promise<Record<string, unknown>> {
  if (specPath) return (await Bun.file(specPath).json()) as Record<string, unknown>;
  const { agents, defaultAgent } = await readConfig();
  const spec = defaultAgent ? agents?.[defaultAgent] : undefined;
  if (!spec)
    throw new Error(
      "No spec given, and alineo.config.json has no default agent. Run `alineo init` to set " +
        "one up, or pass a spec: alineo start <spec> [--prompt <msg>]",
    );
  return { ...spec };
}

export async function start(
  specPath: string,
  opts: {
    prompt?: string;
    rebuild?: boolean;
    json?: boolean;
    depth?: number;
    max?: number;
    timeoutSeconds?: number;
    runId?: string;
  } = {},
): Promise<void> {
  const api = alineodAgentEnv();
  if (api) {
    console.error(
      "[alineo] inside an alineod run: starting this agent as a child of the current one, " +
        "so the run's budgets apply. --rebuild and --run-id have no effect here.",
    );
    const spec = await loadSpec(specPath);
    printChild(await spawnThroughAlineod(api, spec, opts), opts.json);
    return;
  }

  const config = await readConfig();
  const adapter = new SQLiteAdapter(config.adapterPath);
  // Alineo.start() no longer does its own file I/O (see #184) -- read the spec file ourselves.
  // start() validates it internally regardless, so no need to call validateAgentSpec() here too.
  const spec = await loadSpec(specPath);
  const agent = await Alineo.start(spec, {
    adapter,
    rebuild: opts.rebuild,
    spawnDepth: opts.depth,
    maxAgents: opts.max,
    runId: opts.runId,
  });

  const collected = opts.prompt
    ? await collectReply(agent, opts.prompt, {
        inactivityTimeoutMs:
          opts.timeoutSeconds !== undefined ? opts.timeoutSeconds * 1000 : undefined,
      })
    : undefined;

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          name: agent.name,
          sandboxId: agent.sandboxId,
          reply: collected?.text,
          toolCalls: collected?.toolCalls,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(`\n[alineo] session: ${agent.name}  sandbox: ${agent.sandboxId}`);
  if (collected) {
    if (collected.text) {
      console.log(`\n${collected.text}`);
    } else if (collected.toolCalls.length > 0) {
      const names = collected.toolCalls.map((t) => t.name).join(", ");
      console.log(
        `\n[alineo] (no final text — ${collected.toolCalls.length} tool call(s): ${names})`,
      );
    }
  }
}

export const startCommand: CliCommand = {
  name: "start",
  group: "agent",
  variants: [
    { usage: "alineo start <spec>", summary: "Start a fresh agent sandbox, print its name, exit" },
    {
      usage: "alineo start --prompt <msg>",
      summary: "Start the agent that `alineo init` saved in alineo.config.json, send one prompt",
    },
    {
      usage: "alineo start <spec> --prompt <msg>",
      summary: "Start it, send one prompt, print the reply, exit",
    },
  ],
  run: async (argv) => {
    const specPath = specPathArg(argv);
    const depthFlag = flag(argv, "--depth");
    const maxFlag = flag(argv, "--max");
    const timeoutFlag = flag(argv, "--timeout");
    await start(specPath, {
      prompt: flag(argv, "--prompt"),
      rebuild: argv.includes("--rebuild"),
      json: argv.includes("--json"),
      depth: depthFlag !== undefined ? Number(depthFlag) : undefined,
      max: maxFlag !== undefined ? Number(maxFlag) : undefined,
      timeoutSeconds: timeoutFlag !== undefined ? Number(timeoutFlag) : undefined,
      runId: flag(argv, "--run-id"),
    });
  },
};
