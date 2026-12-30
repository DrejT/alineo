import type { CliCommand } from "./types.js";

/**
 * Every alineo subcommand's name/group/usage/summary, plus a `run` that dynamically
 * imports its implementation. The metadata here is intentionally duplicated from each
 * command file's own `xCommand` export (e.g. `initCommand` in init.ts) rather than
 * statically imported — a static import would pull in that command's full dependency
 * graph (e.g. spawn.ts drags in `alineo`, `@alineo-labs/sqlite`) on *every* CLI
 * invocation just to print help text, which measured ~3x slower for something as
 * trivial as `alineo --version`. Duplicating a couple of plain strings per command is a
 * much smaller risk than that: a mismatch would show up immediately in the printed
 * help output, unlike the old free-floating prose block that could silently drift from
 * the switch statement's actual behavior with no visual signal at all.
 *
 * Adding a command: create the command file with its own `xCommand` export (see
 * types.ts), then add one entry here whose `variants` matches it. The name has to
 * be a verb from `@alineo-labs/schema`'s `VERBS`, or one of the nouns
 * `scripts/check-vocabulary.ts` allowlists — that check is what keeps this list
 * and the rest of alineo's surfaces speaking the same language.
 */
export const commands: CliCommand[] = [
  {
    name: "init",
    group: "sdk",
    variants: [
      { usage: "alineo init", summary: "Start OpenSandbox and alineod locally via Docker" },
    ],
    run: async (argv) => (await import("./init.js")).initCommand.run(argv),
  },
  {
    name: "add",
    group: "sdk",
    variants: [
      { usage: "alineo add <url> [--name <n>]", summary: "Fetch and save an agent spec locally" },
    ],
    run: async (argv) => (await import("./add.js")).addCommand.run(argv),
  },
  {
    name: "list",
    group: "sdk",
    variants: [{ usage: "alineo list", summary: "List saved agent specs" }],
    run: async (argv) => (await import("./list.js")).listCommand.run(argv),
  },
  {
    name: "remove",
    group: "sdk",
    variants: [{ usage: "alineo remove <name>", summary: "Remove a saved agent spec" }],
    run: async (argv) => (await import("./remove.js")).removeCommand.run(argv),
  },
  {
    name: "start",
    group: "agent",
    variants: [
      {
        usage: "alineo start <spec>",
        summary: "Start a fresh agent sandbox, print its name, exit",
      },
      {
        usage: "alineo start <spec> --prompt <msg>",
        summary: "Start it, send one prompt, print the reply, exit",
      },
    ],
    run: async (argv) => (await import("./start.js")).startCommand.run(argv),
  },
  {
    name: "prompt",
    group: "agent",
    variants: [
      {
        usage: "alineo prompt <sandbox-id> <msg>",
        summary: "Send one prompt to a running sandbox, print the reply",
      },
    ],
    run: async (argv) => (await import("./prompt.js")).promptCommand.run(argv),
  },
  {
    name: "spawn",
    group: "agent",
    variants: [
      {
        usage: "alineo spawn <parent> <child-spec>",
        summary: "Spawn a child from a running session's own live sandbox",
      },
    ],
    run: async (argv) => (await import("./spawn.js")).spawnCommand.run(argv),
  },
  {
    name: "steer",
    group: "agent",
    variants: [
      {
        usage: "alineo steer <sandbox-id> <message>",
        summary: "Redirect a running session — lands at its next turn boundary, not instantly",
      },
    ],
    run: async (argv) => (await import("./steer.js")).steerCommand.run(argv),
  },
  {
    name: "post",
    group: "agent",
    variants: [
      { usage: "alineo post <text>", summary: "Post on your run's message board (inside alineod)" },
    ],
    run: async (argv) => (await import("./post.js")).postCommand.run(argv),
  },
  {
    name: "board",
    group: "agent",
    variants: [
      { usage: "alineo board [--after <id>]", summary: "Read your run's message board" },
      { usage: "alineo board show <id>", summary: "Print one post in full" },
      { usage: "alineo board agents", summary: "List the run's agents, to mention one" },
      { usage: 'alineo board search "<words>"', summary: "Find the posts that best match, ranked" },
    ],
    run: async (argv) => (await import("./board.js")).boardCommand.run(argv),
  },
  {
    name: "task",
    group: "agent",
    variants: [
      { usage: 'alineo task add "<title>"', summary: "Add a task to your run's task queue" },
      { usage: "alineo task list", summary: "List the run's tasks" },
      { usage: "alineo task claim [<id>]", summary: "Take the next ready task, or that one" },
      {
        usage: 'alineo task complete <id> "<summary>"',
        summary: "Finish your task and post the result",
      },
      { usage: 'alineo task fail <id> "<reason>"', summary: "Give up your task and say why" },
      { usage: "alineo task release <id>", summary: "Give your task back to the queue" },
    ],
    run: async (argv) => (await import("./task.js")).taskCommand.run(argv),
  },
  {
    name: "agents",
    group: "agent",
    variants: [{ usage: "alineo agents [--json]", summary: "List running agent sessions" }],
    run: async (argv) => (await import("./agents.js")).agentsCommand.run(argv),
  },
  {
    name: "stop",
    group: "agent",
    variants: [{ usage: "alineo stop <sandbox-id>", summary: "Stop a sandbox" }],
    run: async (argv) => (await import("./stop.js")).stopCommand.run(argv),
  },
  {
    name: "logs",
    group: "agent",
    variants: [
      { usage: "alineo logs <name> [--json]", summary: "Print ledger events for a session" },
    ],
    run: async (argv) => (await import("./logs.js")).logsCommand.run(argv),
  },
  {
    name: "volumes",
    group: "agent",
    variants: [
      {
        usage: "alineo volumes list [--ledger <path>]...",
        summary: "List agent volumes and whether each is in use",
      },
      {
        usage: "alineo volumes prune [--ledger <path>]... [--yes]",
        summary: "Remove the volumes of agents that were closed",
      },
    ],
    run: async (argv) => (await import("./volumes.js")).volumesCommand.run(argv),
  },
  {
    name: "telemetry",
    group: "sdk",
    variants: [
      { usage: "alineo telemetry status", summary: "Show whether telemetry is enabled" },
      { usage: "alineo telemetry enable", summary: "Enable anonymous usage telemetry" },
      { usage: "alineo telemetry disable", summary: "Disable anonymous usage telemetry" },
    ],
    run: async (argv) => (await import("./telemetry.js")).telemetryCommand.run(argv),
  },
];
