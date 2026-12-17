import type { CommandOutput, CommandStatus } from "@alineo-labs/provider";
import type { SandboxInternal } from "./internal";

export interface StartCommandOptions {
  /** Working directory inside the sandbox. */
  cwd?: string;
  /** Environment variables to set for this command. */
  env?: Record<string, string>;
  /** Kill the command after this many milliseconds. */
  timeoutMs?: number;
  /** The shell that runs the command. Defaults to the sandbox's, then to `/bin/sh`. */
  shell?: string;
  /** Ends this request, not the command: stop that with `stopCommand()`. */
  signal?: AbortSignal;
}

const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

async function channel(sb: SandboxInternal, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const ec = await sb.getExecClient(signal);
  return signal ? ec.withSignal(signal) : ec;
}

export async function startCommand(
  sb: SandboxInternal,
  cmd: string,
  opts: StartCommandOptions = {},
): Promise<string> {
  const ec = await channel(sb, opts.signal);
  return ec.startCommand({
    command: `exec ${opts.shell ?? sb.deps.shell ?? "/bin/sh"} -c ${quote(cmd)}`,
    cwd: opts.cwd,
    envs: opts.env,
    timeout: opts.timeoutMs,
  });
}

export async function commandStatus(
  sb: SandboxInternal,
  commandId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<CommandStatus | undefined> {
  return (await channel(sb, opts.signal)).getCommandStatus(commandId);
}

export async function commandOutput(
  sb: SandboxInternal,
  commandId: string,
  opts: { cursor?: number; signal?: AbortSignal } = {},
): Promise<CommandOutput> {
  return (await channel(sb, opts.signal)).readCommandOutput(commandId, opts.cursor ?? 0);
}

export async function stopCommand(sb: SandboxInternal, commandId: string): Promise<void> {
  await (await sb.getExecClient()).interruptCommand(commandId);
}
