import { Alineo } from "alineo";
import { existsSync } from "fs";
import { SQLiteAdapter } from "@alineo-labs/sqlite";
import { readConfig } from "@alineo-labs/cli-shared";
import { collectReply } from "../agent-prompt.js";
import { flag } from "./args.js";
import { alineodAgentEnv, promptThroughAlineod } from "../alineod-agent.js";
import type { CliCommand } from "./types.js";

/**
 * Addressed by sandbox ID, not session name — names aren't unique (re-running
 * `alineo start` on the same spec produces two sandboxes with the same name)
 * and a name-based ledger lookup can hand back a sandbox that died ungracefully
 * (crashed before its `close()` ran, expired via OpenSandbox's own TTL) since
 * nothing ever told the ledger it stopped. `Alineo.resume()`'s own `connect()`
 * call is the actual authoritative liveness check — addressing by ID means
 * that's the ONLY check, not a second opinion after an already-stale one.
 *
 * `opts.specPath` lets a caller skip `Alineo.resume()`'s own ledger lookup for
 * the spec file entirely — necessary when prompting a sandbox whose
 * `sandbox_created` event lives in a different ledger than this CLI
 * invocation's own (e.g. a child spawned via `alineo spawn` from inside
 * another sandbox).
 */
export async function prompt(
  sandboxId: string,
  message: string,
  opts: { json?: boolean; specPath?: string; timeoutSeconds?: number } = {},
): Promise<void> {
  if (!sandboxId || !message)
    throw new Error(
      "Usage: alineo prompt <sandbox-id> <message> [--spec <path>] [--timeout SECONDS] [--json]",
    );

  // Inside a sandbox alineod made: the id is an agent id, and alineod drives the turn.
  const api = alineodAgentEnv();
  if (api) {
    const { reply, outcome } = await promptThroughAlineod(api, sandboxId, message, opts);
    if (opts.json) console.log(JSON.stringify({ agentId: sandboxId, reply, outcome }, null, 2));
    else if (reply) console.log(reply);
    else console.log(`[alineo] (no final text${outcome ? `, turn ended: ${outcome}` : ""})`);
    return;
  }

  const config = await readConfig();
  const adapter = new SQLiteAdapter(config.adapterPath);
  const agent = await Alineo.resume(sandboxId, {
    adapter,
    specPath: opts.specPath,
    spec: opts.specPath ? undefined : await savedAgentFor(sandboxId, config, adapter),
  });

  const collected = await collectReply(agent, message, {
    inactivityTimeoutMs: opts.timeoutSeconds !== undefined ? opts.timeoutSeconds * 1000 : undefined,
  });

  if (opts.json) {
    console.log(
      JSON.stringify(
        {
          name: agent.name,
          sandboxId: agent.sandboxId,
          reply: collected.text,
          toolCalls: collected.toolCalls,
        },
        null,
        2,
      ),
    );
    return;
  }
  if (collected.text) {
    console.log(collected.text);
  } else if (collected.toolCalls.length > 0) {
    const names = collected.toolCalls.map((t) => t.name).join(", ");
    console.log(`[alineo] (no final text — ${collected.toolCalls.length} tool call(s): ${names})`);
  }
}

/**
 * The spec from the `agents` map of alineo.config.json that `sandboxId` was started from, when
 * no `agents/<name>.json` exists for it. Without this, `resume()` looks for `agents/<name>.json`
 * only, and an agent started with `alineo start --prompt` could not be prompted again.
 */
async function savedAgentFor(
  sandboxId: string,
  config: Awaited<ReturnType<typeof readConfig>>,
  adapter: SQLiteAdapter,
): Promise<Record<string, unknown> | undefined> {
  for (const spec of Object.values(config.agents ?? {})) {
    const name = spec.name;
    // The path `resume()` reads when it is given no spec.
    if (typeof name !== "string" || existsSync(`./agents/${name}.json`)) continue;
    if (await adapter.getSandboxDetails(name, sandboxId)) return { ...spec };
  }
  return undefined;
}

export const promptCommand: CliCommand = {
  name: "prompt",
  group: "agent",
  variants: [
    {
      usage: "alineo prompt <sandbox-id> <msg>",
      summary: "Send one prompt to a running sandbox, print the reply",
    },
  ],
  run: async (argv) => {
    const sandboxId = argv[0] ?? "";
    const message = argv.slice(1).find((a) => !a.startsWith("--")) ?? "";
    const timeoutFlag = flag(argv, "--timeout");
    await prompt(sandboxId, message, {
      json: argv.includes("--json"),
      specPath: flag(argv, "--spec"),
      timeoutSeconds: timeoutFlag !== undefined ? Number(timeoutFlag) : undefined,
    });
  },
};
