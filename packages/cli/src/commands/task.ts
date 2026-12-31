import { flag, numberFlag } from "./args.js";
import {
  addTaskThroughAlineod,
  alineodAgentEnv,
  claimTaskThroughAlineod,
  getTaskThroughAlineod,
  listTasksThroughAlineod,
  moveTaskThroughAlineod,
  type Task,
} from "../alineod-agent.js";
import type { CliCommand } from "./types.js";

const USAGE = [
  "Usage:",
  '  alineo task add "<title>" [--detail <text>] [--parent <id>] [--blocked-by <id>,<id>]',
  "  alineo task list [--state open|claimed|completed|failed] [--parent <id>] [--mine]",
  "  alineo task get <id>",
  "  alineo task claim [<id>] [--wait <seconds>]",
  "  alineo task release <id>",
  '  alineo task complete <id> "<summary>"',
  '  alineo task fail <id> "<reason>"',
].join("\n");

const VALUE_FLAGS = new Set([
  "--detail",
  "--parent",
  "--blocked-by",
  "--state",
  "--wait",
  "--limit",
  "--after",
  "--key",
]);

/** The words of argv that are not flags or flag values. */
function words(argv: string[]): string[] {
  return argv.filter((arg, i) => !arg.startsWith("--") && !VALUE_FLAGS.has(argv[i - 1] ?? ""));
}

function taskId(value: string | undefined): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 1) throw new Error(USAGE);
  return id;
}

function line(task: Task): string {
  const owner = task.owner ? ` ${task.owner}` : "";
  const parent = task.parent === null ? "" : ` (split from #${task.parent})`;
  const waits =
    task.state === "open" && !task.ready
      ? ` waits on ${task.blockedBy.map((b) => `#${b}`).join(", ")}`
      : "";
  return `#${task.id} [${task.state}${owner}] ${task.title}${parent}${waits}`;
}

function full(task: Task): string {
  const lines = [line(task)];
  if (task.detail) lines.push("", task.detail);
  if (task.summary)
    lines.push("", `${task.state === "failed" ? "Reason" : "Summary"}: ${task.summary}`);
  if (task.children > 0)
    lines.push("", `${task.children} child task(s): alineo task list --parent ${task.id}`);
  return lines.join("\n");
}

export async function task(argv: string[]): Promise<void> {
  const api = alineodAgentEnv();
  if (!api) throw new Error("alineo task works only inside a sandbox that alineod made.");
  const json = argv.includes("--json");
  const [verb, ...rest] = words(argv);
  const print = (value: unknown, text: string) => console.log(json ? JSON.stringify(value) : text);

  switch (verb) {
    case "add": {
      const title = rest[0];
      if (!title || rest.length !== 1)
        throw new Error(`${USAGE}\nQuote the title as one argument.`);
      const blockedBy = (flag(argv, "--blocked-by") ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0)
        .map(taskId);
      const added = await addTaskThroughAlineod(api, {
        title,
        detail: flag(argv, "--detail"),
        parent: numberFlag(argv, "--parent"),
        blockedBy,
        idempotencyKey: flag(argv, "--key"),
      });
      print(added, `added #${added.id}`);
      return;
    }
    case "list": {
      const page = await listTasksThroughAlineod(api, {
        state: flag(argv, "--state"),
        parent: numberFlag(argv, "--parent"),
        mine: argv.includes("--mine"),
        after: numberFlag(argv, "--after"),
        limit: numberFlag(argv, "--limit"),
      });
      if (json) {
        console.log(JSON.stringify(page));
        return;
      }
      for (const t of page.tasks) console.log(line(t));
      if (page.tasks.length === 0) console.log("(no tasks)");
      const c = page.counts;
      console.log(
        `open ${c.open} · claimed ${c.claimed} · completed ${c.completed} · failed ${c.failed}`,
      );
      return;
    }
    case "get": {
      const got = await getTaskThroughAlineod(api, taskId(rest[0]));
      print(got, full(got));
      return;
    }
    case "claim": {
      const claimed = await claimTaskThroughAlineod(api, {
        id: rest[0] === undefined ? undefined : taskId(rest[0]),
        wait: numberFlag(argv, "--wait"),
      });
      if (!claimed) {
        print(null, "no task is ready to claim");
        return;
      }
      print(claimed, `claimed ${full(claimed)}`);
      return;
    }
    case "release": {
      const released = await moveTaskThroughAlineod(api, taskId(rest[0]), "release");
      print(released, `released #${released.id}`);
      return;
    }
    case "complete": {
      const summary = rest[1];
      if (!summary || rest.length !== 2)
        throw new Error(`${USAGE}\nQuote the summary as one argument.`);
      const done = await moveTaskThroughAlineod(api, taskId(rest[0]), "complete", { summary });
      print(done, `completed #${done.id} (posted #${done.resultPost})`);
      return;
    }
    case "fail": {
      const reason = rest[1];
      if (!reason || rest.length !== 2)
        throw new Error(`${USAGE}\nQuote the reason as one argument.`);
      const failed = await moveTaskThroughAlineod(api, taskId(rest[0]), "fail", { reason });
      print(failed, `failed #${failed.id} (posted #${failed.resultPost})`);
      return;
    }
    default:
      throw new Error(USAGE);
  }
}

export const taskCommand: CliCommand = {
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
  run: task,
};
