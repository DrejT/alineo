/**
 * The tools of a Claude loop that runs in alineod. Each one runs in the agent's sandbox, and none
 * runs on this host. The names and inputs follow Claude Code's own `Bash`, `Read`, `Write`,
 * `Edit`, `Glob` and `Grep`, so what the model learned about them still holds.
 *
 * The sandbox can be lost and replaced while a tool runs (`Computer`). A tool never trusts what
 * the sandbox answers, and it reports a lost sandbox to the model instead of throwing.
 */
import { posix } from "node:path";
import { BACKGROUND_CONTEXT, withAbortSignal, type Context } from "@earendil-works/chord/context";
import { z } from "zod";
import { bounded, follow, MachineLost, stop, type Computer } from "../pi-host/computer";
import { SandboxEnv } from "../pi-host/env";
import type { Gate } from "../pi-host/gate";

/** What a tool gives back to the model. */
export interface ToolOutput {
  text: string;
  isError?: boolean;
}

export interface SandboxTool {
  name: string;
  description: string;
  /** The input, as the fields of a zod object (what the SDK's `tool()` takes). */
  input: z.ZodRawShape;
  run(input: Record<string, unknown>, signal: AbortSignal | undefined): Promise<ToolOutput>;
}

export interface ToolsOptions {
  agentId: string;
  computer: Computer;
  gate: Gate;
  /** Where the tools work, in the sandbox. */
  cwd: string;
  /** Set for every command. Never the model key: the sandbox does not get it. */
  env?: Record<string, string>;
  /** Ends a command that names no timeout of its own. */
  defaultTimeoutMs?: number;
  /** True while alineod shuts down. A shutdown ends the wait, not the command. */
  closing: () => boolean;
}

/** The most of a command's output the model sees. The end is kept: that is where errors are. */
const MAX_OUTPUT_CHARS = 30_000;
const MAX_LINES = 2_000;
const LOST =
  "The sandbox was replaced while the command ran. Files in the workspace are kept if the agent " +
  "has checkpoint on. Check what finished before you run it again.";

const q = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/** The end of `text`, cut at a line, with a note of what was left out. */
function tailOf(text: string): string {
  let out = text;
  const lines = out.split("\n");
  if (lines.length > MAX_LINES) out = lines.slice(-MAX_LINES).join("\n");
  if (out.length > MAX_OUTPUT_CHARS) out = out.slice(-MAX_OUTPUT_CHARS);
  if (out === text) return text;
  return `[output cut: showing the end]\n${out}`;
}

export function sandboxTools(opts: ToolsOptions): SandboxTool[] {
  const { computer, gate, cwd } = opts;
  const env = new SandboxEnv(`alineo:${opts.agentId}`, cwd, computer, gate);
  const context = (signal?: AbortSignal): Context =>
    signal ? withAbortSignal(signal, BACKGROUND_CONTEXT) : BACKGROUND_CONTEXT;
  const abs = (path: string) => (posix.isAbsolute(path) ? path : posix.join(cwd, path));

  /** Run a command in the sandbox and read it to its end. */
  async function shell(
    command: string,
    signal: AbortSignal | undefined,
    timeoutMs: number | undefined,
    where = cwd,
  ): Promise<ToolOutput> {
    const machine = await computer.machine(signal);
    let id: string;
    try {
      // The abort is not passed on: a start that is cut off may still have started, and only its
      // id can stop it. `follow` sees the abort right after.
      id = await gate.run(
        () =>
          bounded((s) =>
            machine.startCommand(command, {
              cwd: where,
              shell: "/bin/bash",
              env: opts.env,
              signal: s,
            }),
          ),
        signal,
      );
    } catch (err) {
      if (!signal?.aborted && (await computer.isGone(machine)))
        return { text: LOST, isError: true };
      throw err;
    }
    const chunks: Uint8Array[] = [];
    const decoder = new TextDecoder();
    try {
      const result = await follow(computer, machine, id, {
        gate,
        signal,
        timeoutMs,
        onBytes: (bytes) => {
          chunks.push(bytes);
        },
      });
      const output = tailOf(decoder.decode(Buffer.concat(chunks)).replace(/\n$/, ""));
      if ("timedOut" in result) {
        await stop(machine, id);
        return {
          text: `${output}\n[the command timed out after ${(timeoutMs ?? 0) / 1000} seconds]`.trim(),
          isError: true,
        };
      }
      if (result.exitCode === 0) return { text: output };
      return { text: `${output}\n[exit code ${result.exitCode}]`.trim(), isError: true };
    } catch (err) {
      if (err instanceof MachineLost) return { text: LOST, isError: true };
      if (signal?.aborted && !opts.closing()) await stop(machine, id);
      throw err;
    }
  }

  const failure = (text: string): ToolOutput => ({ text, isError: true });

  return [
    {
      name: "Bash",
      description:
        "Run a bash command in the agent's sandbox, in the working directory. Returns the " +
        "combined stdout and stderr, cut to the last 2000 lines. A non-zero exit code is reported " +
        "as an error. Give a timeout in milliseconds for a long command.",
      input: { command: z.string(), timeout: z.number().positive().optional() },
      run: (input, signal) => {
        const timeout = input.timeout as number | undefined;
        return shell(input.command as string, signal, timeout ?? opts.defaultTimeoutMs);
      },
    },
    {
      name: "Read",
      description:
        "Read a text file from the sandbox. Returns the lines with their numbers. Use offset " +
        "(first line, from 1) and limit (number of lines) for a long file.",
      input: {
        file_path: z.string(),
        offset: z.number().int().positive().optional(),
        limit: z.number().int().positive().optional(),
      },
      run: async (input, signal) => {
        const path = abs(input.file_path as string);
        const result = await env.readTextFile(path, context(signal));
        if (!result.ok) return failure(`${result.error.message}`);
        const lines = result.value.split("\n");
        if (lines.at(-1) === "") lines.pop();
        const first = ((input.offset as number | undefined) ?? 1) - 1;
        const count = (input.limit as number | undefined) ?? MAX_LINES;
        const shown = lines.slice(first, first + count);
        const body = shown.map((line, i) => `${String(first + i + 1).padStart(6)}\t${line}`);
        const more = lines.length - (first + shown.length);
        if (more > 0)
          body.push(`[${more} more lines: read on with offset ${first + shown.length + 1}]`);
        return { text: body.join("\n") };
      },
    },
    {
      name: "Write",
      description: "Write a text file in the sandbox. It replaces the file when there is one.",
      input: { file_path: z.string(), content: z.string() },
      run: async (input, signal) => {
        const path = abs(input.file_path as string);
        const result = await env.writeFile(path, input.content as string, context(signal));
        if (!result.ok) return failure(result.error.message);
        return { text: `Wrote ${path}` };
      },
    },
    {
      name: "Edit",
      description:
        "Replace old_string with new_string in a file in the sandbox. old_string must match " +
        "exactly once, unless replace_all is true. Read the file first.",
      input: {
        file_path: z.string(),
        old_string: z.string(),
        new_string: z.string(),
        replace_all: z.boolean().optional(),
      },
      run: async (input, signal) => {
        const path = abs(input.file_path as string);
        const oldText = input.old_string as string;
        const newText = input.new_string as string;
        if (oldText === "") return failure("old_string must not be empty");
        if (oldText === newText) return failure("old_string and new_string are the same");
        const ctx = context(signal);
        const read = await env.readTextFile(path, ctx);
        if (!read.ok) return failure(read.error.message);
        const parts = read.value.split(oldText);
        const matches = parts.length - 1;
        if (matches === 0) return failure("old_string was not found in the file");
        if (matches > 1 && input.replace_all !== true) {
          return failure(
            `old_string matches ${matches} times. Add more context to make it unique, or set replace_all.`,
          );
        }
        const written = await env.writeFile(path, parts.join(newText), ctx);
        if (!written.ok) return failure(written.error.message);
        return { text: `Edited ${path} (${matches} replacement${matches === 1 ? "" : "s"})` };
      },
    },
    {
      name: "Glob",
      description:
        "List the files whose path matches a glob pattern (for example `**/*.ts`), under a " +
        "directory. Returns at most 200 paths.",
      input: { pattern: z.string(), path: z.string().optional() },
      run: (input, signal) => {
        const pattern = input.pattern as string;
        const root = abs((input.path as string | undefined) ?? ".");
        // `find -path` takes `*` across slashes, which is what `**` means here.
        const match = pattern.includes("/")
          ? `-path ${q(`*/${pattern.replaceAll("**/", "*")}`)}`
          : `-name ${q(pattern)}`;
        return shell(
          `find ${q(root)} -type f ${match} -not -path '*/node_modules/*' -not -path '*/.git/*' 2>/dev/null | head -200`,
          signal,
          60_000,
        );
      },
    },
    {
      name: "Grep",
      description:
        "Search file contents for a regular expression, under a path. Returns matching lines " +
        "with their file and line number, at most 200.",
      input: { pattern: z.string(), path: z.string().optional(), glob: z.string().optional() },
      run: (input, signal) => {
        const root = abs((input.path as string | undefined) ?? ".");
        const include = input.glob ? `--include=${q(input.glob as string)}` : "";
        return shell(
          `grep -rnE ${include} --exclude-dir=node_modules --exclude-dir=.git -- ${q(input.pattern as string)} ${q(root)} | head -200`,
          signal,
          60_000,
        );
      },
    },
  ];
}
