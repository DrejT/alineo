/**
 * Pi's `bash` tool, for a loop that is not in the sandbox.
 *
 * The command runs in the background in the sandbox and its id is stored before anything waits for
 * it. After alineod restarts, the same call finds the id and reads on. It never starts a command
 * twice: when it cannot tell whether one started, it says so to the model.
 */
import { defineTool, type ToolExecutionResult } from "@earendil-works/pi-durable";
import { StreamDecoder } from "@earendil-works/pi-durable/env";
import { num, obj, opt, str } from "@earendil-works/pi-schema";
import { bounded, follow, MachineLost, stop, type Computer, type Machine } from "./computer";
import type { Gate } from "./gate";

export interface BashOptions {
  computer: Computer;
  gate: Gate;
  cwd: string;
  /** True while alineod shuts down. A shutdown ends the wait, not the command. */
  closing: () => boolean;
  /** Ends a command that names no timeout of its own. */
  defaultTimeoutMs?: number;
  /** Set for every command. Never the model key: the sandbox does not get it. */
  env?: Record<string, string>;
}

const LOST =
  "The sandbox was replaced while the command ran. Files in the workspace are kept if the agent " +
  "has checkpoint on. Check what finished before you run it again.";
const UNSURE =
  "The command was interrupted as it started. It may have run. Check before you run it again.";

const failure = (text: string): ToolExecutionResult => ({
  isError: true,
  output: [{ type: "text", text }],
});

export function bashTool(opts: BashOptions) {
  const { computer, gate, cwd } = opts;
  return defineTool({
    name: "bash",
    description:
      "Execute a bash command in the current working directory. Returns combined stdout and " +
      "stderr, cut to the last 2000 lines or 50KB. Redirect a longer output to a file to keep " +
      "all of it. Optionally provide a timeout in seconds.",
    parameters: obj(
      {
        command: str({ description: "Bash command to execute" }),
        timeout: opt(num({ description: "Timeout in seconds (optional)" })),
      },
      { open: true },
    ),
    outputLimits: { retain: "tail" },
    // Safe because of the two memos below, not because commands are.
    replay: "safe",
    async execute(args, api, context): Promise<ToolExecutionResult> {
      const signal = context.abortSignal;
      if (args.timeout !== undefined && !(Number.isFinite(args.timeout) && args.timeout > 0)) {
        throw new Error("Invalid timeout: must be a positive number of seconds");
      }
      const timeoutMs = args.timeout === undefined ? opts.defaultTimeoutMs : args.timeout * 1000;

      const machine = await computer.machine(signal);
      let id = await api.memo<string>("bash.id", context);
      if (id === undefined) {
        const mine = crypto.randomUUID();
        if ((await api.memo("bash.run", mine, context)) !== mine) return failure(UNSURE);
        try {
          id = await start(machine, args.command, signal);
        } catch (err) {
          if (!signal?.aborted && (await computer.isGone(machine))) return failure(LOST);
          throw err;
        }
        await api.memo("bash.id", id, context);
      }

      const decoder = new StreamDecoder();
      const commandId = id;
      try {
        const result = await follow(computer, machine, commandId, {
          gate,
          signal,
          timeoutMs,
          onBytes: (bytes) => {
            api.output(decoder.decode(bytes));
          },
        });
        api.output(decoder.decode());
        if ("timedOut" in result) {
          await stop(machine, commandId);
          throw new Error(`Command timed out after ${(timeoutMs ?? 0) / 1000} seconds`);
        }
        if (result.exitCode === 0) return {};
        return {
          isError: true,
          diagnostics: [
            {
              severity: "error",
              code: "exit_code",
              message: `Command exited with code ${result.exitCode}`,
            },
          ],
        };
      } catch (err) {
        if (err instanceof MachineLost) return failure(LOST);
        if (signal?.aborted && !opts.closing()) await stop(machine, commandId);
        throw err;
      }
    },
  });

  /**
   * The abort is not passed on: a start that is cut off may still have started, and only its id
   * can stop it. `follow` sees the abort right after.
   */
  async function start(machine: Machine, command: string, signal?: AbortSignal): Promise<string> {
    return gate.run(
      () =>
        bounded((s) =>
          machine.startCommand(command, { cwd, shell: "/bin/bash", env: opts.env, signal: s }),
        ),
      signal,
    );
  }
}
