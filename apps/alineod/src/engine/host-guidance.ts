/**
 * What a Pi agent's system prompt says about spawning, for an agent whose loop runs in alineod.
 *
 * In the sandbox, Pi gets this from the `alineo-cli` Pi extension (`packages/cli/pi-extension/alineo.ts`),
 * which a spec's setup copies into the sandbox. A loop in alineod loads no Pi extension, so alineod
 * adds the same text itself. Keep the two in step: that file is copied into sandboxes and cannot be
 * imported here.
 */
import { PI_MODEL_API_KEY_ENV_VARS } from "@alineo-labs/cli-shared";

const ALINEOD_SPAWN_GUIDANCE = `## Orchestrating sub-agents with alineo

You have the \`alineo\` CLI available. Your session runs inside a sandbox that
alineod manages, so you can spawn children from YOUR OWN live filesystem state
(installed packages, a checked-out repo, any files already on disk):

    alineo spawn self <child-spec.json> --prompt "<plain-English instruction>" --json

Each child starts from your exact current state, not a fresh clone. With
\`--prompt\`, the command waits for the child's answer and prints it. Run it as
an actual shell command via your bash tool, not by describing it. You decide
how many children to spawn and how to split the work. alineod enforces your
budget: \`--depth N\` / \`--max N\` can only lower the nesting depth or the
total number of agents below you, and a spawn past your budget is refused.
A child's permissions are never looser than yours.

\`alineo spawn --json\` prints the child's \`agentId\`. Use that id to manage
the agents below you:

    alineo agents                              # every agent below you, with its state
    alineo prompt <agent-id> "<message>"       # another turn; waits for the reply
    alineo steer <agent-id> "<message>"        # redirect it after its current tool call
    alineo stop <agent-id>                     # end it and close its sandbox

Only reach for spawning when a task genuinely splits into independent pieces
of real size — for something you can finish yourself in a few tool calls,
just do it directly.`;

const DEFAULT_RLM_MINDSET = `## How to approach this work: as an RLM orchestrator

Think in terms of decompose, delegate, redirect, and collect. When a task is
large enough to genuinely split into independent pieces, prefer spawning
dedicated sub-agents over doing everything yourself in one long session —
each sub-agent should get a clear, bounded slice of the work and report back a
concise result, not its full transcript. Keep your own context focused on
decomposition and integration, not on redoing what a child already did. For
small or genuinely atomic tasks, just do the work yourself — decomposition
should reflect the task's real shape, not be forced on something that
doesn't need it.`;

/**
 * The spawn guidance, when the agent can spawn: it has an agent token and a spawn budget. The RLM
 * mindset when the spec asks for it, as the extension does (`ALINEO_RLM_MASTER`, or
 * `ALINEO_RLM_SYSTEM_PROMPT` in its place).
 */
export function hostInstructions(
  env: Record<string, string>,
  spawnDepth: number | undefined,
): string | undefined {
  const parts: string[] = [];
  const canSpawn =
    Boolean(env.ALINEO_AGENT_TOKEN && env.ALINEOD_AGENT_URL) &&
    spawnDepth !== undefined &&
    spawnDepth > 0;
  if (canSpawn) parts.push(ALINEOD_SPAWN_GUIDANCE);
  if (env.ALINEO_RLM_SYSTEM_PROMPT) parts.push(env.ALINEO_RLM_SYSTEM_PROMPT);
  else if (env.ALINEO_RLM_MASTER) parts.push(DEFAULT_RLM_MINDSET);
  return parts.length > 0 ? parts.join("\n\n") : undefined;
}

const MODEL_KEYS = new Set(PI_MODEL_API_KEY_ENV_VARS);

/**
 * The env every command in the sandbox gets: the spec's env without the model keys. In the sandbox
 * a tool sees the same env it would see with Pi there (a `GITHUB_TOKEN`, the agent token for
 * `alineo spawn`), but the model key stays in alineod.
 */
export function commandEnv(env: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !MODEL_KEYS.has(name)));
}
