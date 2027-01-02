import type { AgentRegistryItem } from "./agents";

/**
 * "Run in cloud": a swarm from this registry, run by the alineo dashboard (app.alineo.tech).
 *
 * The dashboard does not run the spec. Its own master agent runs on its own models and starts
 * workers with a `swarm` command, in sandboxes without this spec's setup. So the build turns the
 * lead's TASK.md from the spec into a goal for that master agent, and publishes every goal in
 * /cloud.json. The dashboard reads the goal from there: a "Run in cloud" link carries only the slug
 * and the user's input.
 */

export const APP_URL = "https://app.alineo.tech";

export interface CloudSwarm {
  slug: string;
  title: string;
  inputLabel: string;
  /** The goal for the dashboard's master agent. `{input}` marks where the user's input goes. */
  goal: string;
  /** The lead and its workers. The dashboard can cap it lower. */
  maxAgents: number;
}

const TASK_HEREDOC = /<<'ALINEO_TASK'\n([\s\S]*?)\nALINEO_TASK/;

/** The lead's task: the heredoc of the setup step that writes TASK.md. */
export function leadTask(spec: Record<string, unknown>): string | null {
  const setup = Array.isArray(spec.setup) ? (spec.setup as { run?: unknown }[]) : [];
  for (const step of setup) {
    if (typeof step.run !== "string" || !step.run.includes("TASK.md")) continue;
    const match = TASK_HEREDOC.exec(step.run);
    if (match) return match[1]!;
  }
  return null;
}

// Each rule must match the task exactly once. cloudGoal throws if one does not, so a changed task
// fails the build instead of shipping a goal that still names `alineo spawn` or /tmp files.
const RULES: { name: string; pattern: RegExp; replace: string }[] = [
  {
    name: "spawn workers",
    pattern:
      /Run all of them in ONE Bash call, in the foreground, then wait\. Set the Bash timeout to 600000 ms\. Do not use a background task, and do not end your turn until the workers finish:\s*```[\s\S]*?```\s*If the Bash call times out, read the \/tmp\/(?:part|review)\*\.json files that exist and report which workers did not finish\./,
    replace:
      'Start each worker with `swarm spawn "worker" "<worker prompt>"`, all of them before you wait for any. ' +
      "Then run `swarm wait <id>` for each worker until it is done. " +
      "If a wait times out, report which workers did not finish.",
  },
  {
    name: "read results",
    pattern: /Read every \/tmp\/\w+\*\.json\./,
    replace: "Read the result that `swarm wait` printed for each worker.",
  },
];

const PREAMBLE = `You lead a swarm from the alineo marketplace. Follow the task below.

How this run differs from the task:
- Each worker has its own sandbox. Sandboxes do not share files, so a worker gives its work back only in its final reply.
- The sandboxes do not have this swarm's tools installed. Install what a step needs (with pip, npm, apt or curl), or use an equivalent tool.
- If the run allows fewer agents than the task asks for, give the extra parts to the workers you have, or do them yourself.
- Use the browser tools for web pages and web search.

`;

/** The goal for the dashboard's master agent, with `{input}` where the user's input goes. */
export function cloudGoal(task: string): string {
  let goal = task;
  for (const rule of RULES) {
    const hits = goal.match(new RegExp(rule.pattern.source, "g"))?.length ?? 0;
    if (hits !== 1)
      throw new Error(`cloudGoal: rule "${rule.name}" matched ${hits} times, not once`);
    goal = goal.replace(rule.pattern, rule.replace);
  }
  return `${PREAMBLE}${goal.trim()}\n\nThe prompt:\n\n{input}`;
}

/** The example input, from `metadata.examplePrompt` ("Follow /opt/x/TASK.md for <input>"). */
export function exampleInput(examplePrompt: string | null): string | null {
  if (!examplePrompt) return null;
  return examplePrompt.replace(/^Follow \S+ for (?:this question: )?/, "").trim() || null;
}

export function cloudSwarm(item: AgentRegistryItem, inputLabel: string): CloudSwarm {
  if (!item.swarm) throw new Error(`${item.slug}: only a swarm can run in the cloud`);
  const task = leadTask(item.spec);
  if (!task) throw new Error(`${item.slug}: no TASK.md in the spec's setup`);
  return {
    slug: item.slug,
    title: item.title,
    inputLabel,
    goal: cloudGoal(task),
    maxAgents: item.swarm.workers + 1,
  };
}
