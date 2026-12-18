/**
 * The file system that Pi's `read`, `write` and `edit` tools work on: the agent's sandbox.
 *
 * Only what those three tools call is here. `bash` has its own tool (`bash.ts`), because a command
 * must outlive a restart of alineod and pi-durable's own shell call cannot.
 */
import { posix } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import {
  err,
  ExecutionError,
  FileError,
  LineScanner,
  ok,
  type BinaryReader,
  type ExecutionEnv,
  type FileErrorCode,
  type FileInfo,
  type FileKind,
  type Result,
} from "@earendil-works/pi-durable/env";
import { errorMessage } from "../util";
import { bounded, follow, MachineLost, stop, type Computer, type Machine } from "./computer";
import type { Gate } from "./gate";

/**
 * The most of one file that is held in alineod. Every agent shares this process, and the sandbox
 * decides how much it sends.
 */
export const MAX_FILE_BYTES = 16 * 1024 * 1024;
/** Fails a script without it being the file's fault. */
const MAX_SCRIPT_MS = 60_000;

const KINDS: Record<string, FileKind | undefined> = {
  "regular file": "file",
  "regular empty file": "file",
  directory: "directory",
  "symbolic link": "symlink",
};

const quote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

function codeOf(message: string): FileErrorCode {
  if (message.includes("No such file")) return "not_found";
  if (message.includes("Not a directory")) return "not_directory";
  if (message.includes("Is a directory")) return "is_directory";
  if (message.includes("Permission denied")) return "permission_denied";
  if (message.includes("Not a regular file")) return "invalid";
  return "unknown";
}

/** `%F|%s|%.6Y|%n` of `stat`. The name is last: it can contain the separator. */
function parseInfo(line: string): FileInfo | undefined {
  const [kind, size, mtime, ...name] = line.replace(/\n$/, "").split("|");
  const path = name.join("|");
  const known = KINDS[kind ?? ""];
  if (!known) return undefined;
  return {
    name: posix.basename(path),
    path,
    kind: known,
    size: Number(size),
    mtimeMs: Number(mtime) * 1000,
  };
}

const STAT = "stat -c '%F|%s|%.6Y|%n'";
const REGULAR = `t=$(stat -L -c %F -- "$1") || exit 1
case "$t" in
  regular*) test -r "$1" || { echo "Permission denied"; exit 1; } ;;
  directory) echo "Is a directory"; exit 1 ;;
  *) echo "Not a regular file"; exit 1 ;;
esac`;

const refused = (what: string): Promise<Result<never, FileError>> =>
  Promise.resolve(err(new FileError("not_supported", `${what} is not supported in a sandbox`)));

export class SandboxEnv implements ExecutionEnv {
  constructor(
    /** Names the files, not the container: it stays when a lost container is replaced. */
    readonly id: string,
    public cwd: string,
    private readonly computer: Computer,
    private readonly gate: Gate,
  ) {}

  private resolve(path: string): string {
    return posix.resolve(this.cwd, path);
  }

  /** Run `work` on the sandbox, and once more on its replacement if the container was lost. */
  private async withMachine<T>(
    work: (machine: Machine) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const machine = await this.computer.machine(signal);
      try {
        return await work(machine);
      } catch (error) {
        if (attempt > 0 || signal?.aborted) throw error;
        if (!(error instanceof MachineLost) && !(await this.computer.isGone(machine))) throw error;
      }
    }
  }

  /** Every script here can run twice with the same result, so a lost container is not an error. */
  private script(
    script: string,
    args: string[],
    signal?: AbortSignal,
  ): Promise<{ exitCode: number; output: Uint8Array }> {
    const command = `export LC_ALL=C; set -- ${args.map(quote).join(" ")}; ${script}`;
    return this.withMachine(async (machine) => {
      const id = await this.gate.run(
        () =>
          bounded(
            (s) => machine.startCommand(command, { cwd: "/", shell: "/bin/bash", signal: s }),
            signal,
          ),
        signal,
      );
      const pages: Uint8Array[] = [];
      let total = 0;
      let ended = false;
      try {
        const result = await follow(this.computer, machine, id, {
          gate: this.gate,
          signal,
          timeoutMs: MAX_SCRIPT_MS,
          onBytes: (bytes) => {
            total += bytes.length;
            if (total > MAX_FILE_BYTES + 1) throw new FileError("invalid", "Too much output");
            pages.push(bytes);
          },
        });
        if ("timedOut" in result) throw new FileError("unknown", "The sandbox did not answer");
        ended = true;
        return { exitCode: result.exitCode, output: new Uint8Array(Buffer.concat(pages)) };
      } finally {
        if (!ended) void stop(machine, id);
      }
    }, signal);
  }

  private async file<T>(
    path: string,
    context: Context,
    script: string,
    args: string[],
    map: (output: Uint8Array) => T,
  ): Promise<Result<T, FileError>> {
    const signal = context.abortSignal;
    try {
      signal?.throwIfAborted();
      const { exitCode, output } = await this.script(script, args, signal);
      if (exitCode === 0) return ok(map(output));
      const message = new TextDecoder().decode(output).trim() || `exit ${exitCode}`;
      return err(new FileError(codeOf(message), message, path));
    } catch (error) {
      return err(failed(error, path, signal));
    }
  }

  absolutePath(path: string, context: Context): Promise<Result<string, FileError>> {
    if (context.abortSignal?.aborted) return Promise.resolve(err(aborted(path)));
    return Promise.resolve(ok(this.resolve(path)));
  }

  joinPath(parts: string[], context: Context): Promise<Result<string, FileError>> {
    if (context.abortSignal?.aborted) return Promise.resolve(err(aborted()));
    return Promise.resolve(ok(posix.join(...parts)));
  }

  canonicalPath(path: string, context: Context): Promise<Result<string, FileError>> {
    const at = this.resolve(path);
    return this.file(at, context, `realpath -e -- "$1"`, [at], (output) =>
      new TextDecoder().decode(output).replace(/\n$/, ""),
    );
  }

  private async stat(
    path: string,
    context: Context,
    options = "",
  ): Promise<Result<FileInfo, FileError>> {
    const result = await this.file(path, context, `${STAT} ${options} -- "$1"`, [path], (output) =>
      parseInfo(new TextDecoder().decode(output)),
    );
    if (!result.ok) return result;
    return result.value
      ? ok(result.value)
      : err(new FileError("invalid", "Unsupported kind of file", path));
  }

  fileInfo(path: string, context: Context): Promise<Result<FileInfo, FileError>> {
    return this.stat(this.resolve(path), context);
  }

  async exists(path: string, context: Context): Promise<Result<boolean, FileError>> {
    const result = await this.fileInfo(path, context);
    if (result.ok) return ok(true);
    return result.error.code === "not_found" ? ok(false) : result;
  }

  private async bytes(path: string, context: Context): Promise<Result<Uint8Array, FileError>> {
    const script = `${REGULAR}
test "$(stat -L -c %s -- "$1")" -le ${MAX_FILE_BYTES} || { echo "File too large"; exit 1; }
cat -- "$1"`;
    const result = await this.file(path, context, script, [path], (output) => output);
    if (result.ok || result.error.message !== "File too large") return result;
    return err(tooLarge(path));
  }

  async readTextFile(path: string, context: Context): Promise<Result<string, FileError>> {
    const result = await this.bytes(this.resolve(path), context);
    if (!result.ok) return result;
    return ok(new TextDecoder("utf-8", { ignoreBOM: true }).decode(result.value));
  }

  readBinaryFile(path: string, context: Context): Promise<Result<Uint8Array, FileError>> {
    return this.bytes(this.resolve(path), context);
  }

  async openBinaryReader(
    path: string,
    options: { noFollow?: boolean } | undefined,
    context: Context,
  ): Promise<Result<BinaryReader, FileError>> {
    const at = this.resolve(path);
    const opened = await this.file(
      at,
      context,
      `${options?.noFollow ? `test ! -L "$1" || { echo "Not a regular file"; exit 1; }\n` : ""}${REGULAR}
${STAT} -L -- "$1"`,
      [at],
      (output) => parseInfo(new TextDecoder().decode(output)),
    );
    if (!opened.ok) return opened;
    const size = opened.value?.size ?? 0;

    let closed = false;
    let whole: Promise<Result<Uint8Array, FileError>> | undefined;
    const usable = (c: Context) => {
      if (c.abortSignal?.aborted) return aborted(at);
      return closed ? new FileError("invalid", "The reader is closed", at) : undefined;
    };
    const load = async (c: Context) => {
      whole ??= this.bytes(at, c);
      const result = await whole;
      if (!result.ok) whole = undefined;
      return result;
    };

    return ok({
      info: async (c) => {
        const bad = usable(c);
        return bad ? err(bad) : this.stat(at, c, "-L");
      },
      read: async (offset, length, c) => {
        const bad = usable(c);
        if (bad) return err(bad);
        if (![offset, length].every((n) => Number.isInteger(n) && n >= 0)) {
          return err(new FileError("invalid", "Invalid range", at));
        }
        if (size <= MAX_FILE_BYTES) {
          const result = await load(c);
          return result.ok ? ok(result.value.slice(offset, offset + length)) : result;
        }
        if (length > MAX_FILE_BYTES) return err(tooLarge(at));
        const args = [at, String(offset + 1), String(length)];
        return this.file(at, c, `tail -c "+$2" -- "$1" | head -c "$3"`, args, (output) => output);
      },
      scanLines: async (lines, c) => {
        const bad = usable(c);
        if (bad) return err(bad);
        const result = await load(c);
        if (!result.ok) return result;
        try {
          const scanner = new LineScanner(lines.startLine, lines.endLine);
          scanner.push(result.value);
          return ok(scanner.finish());
        } catch (error) {
          return err(new FileError("invalid", errorMessage(error), at));
        }
      },
      close: () => {
        closed = true;
        whole = undefined;
        return Promise.resolve();
      },
    });
  }

  async writeFile(
    path: string,
    content: string | Uint8Array,
    context: Context,
  ): Promise<Result<void, FileError>> {
    const at = this.resolve(path);
    const signal = context.abortSignal;
    const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
    const ready = await this.file(
      at,
      context,
      `if [ -d "$1" ]; then echo "Is a directory"; exit 1; fi; mkdir -p -- "$(dirname -- "$1")"`,
      [at],
      () => undefined,
    );
    if (!ready.ok) return ready;
    try {
      await this.withMachine(
        (machine) =>
          this.gate.run(() => bounded(() => machine.writeFileBytes(at, bytes), signal), signal),
        signal,
      );
      return ok(undefined);
    } catch (error) {
      return err(failed(error, at, signal));
    }
  }

  openTextLineReader = () => refused("openTextLineReader");
  readTextLines = () => refused("readTextLines");
  appendFile = () => refused("appendFile");
  truncateFile = () => refused("truncateFile");
  flushFile = () => refused("flushFile");
  flushDir = () => refused("flushDir");
  renameFile = () => refused("renameFile");
  listDir = () => refused("listDir");
  openDirReader = () => refused("openDirReader");
  watch = () => refused("watch");
  createDir = () => refused("createDir");
  remove = () => refused("remove");
  createTempDir = () => refused("createTempDir");
  createTempFile = () => refused("createTempFile");
  exec = (): Promise<Result<never, ExecutionError>> =>
    Promise.resolve(
      err(new ExecutionError("shell_unavailable", "commands run through the bash tool")),
    );
  cleanup = () => Promise.resolve();
}

function aborted(path?: string): FileError {
  return new FileError("aborted", "Operation aborted", path);
}

function tooLarge(path: string): FileError {
  return new FileError(
    "invalid",
    `File is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB. Use bash to read a part of it, for example with sed -n or head -c.`,
    path,
  );
}

function failed(error: unknown, path: string, signal?: AbortSignal): FileError {
  if (signal?.aborted) return aborted(path);
  if (error instanceof FileError) return error;
  return new FileError(
    "unknown",
    errorMessage(error),
    path,
    error instanceof Error ? error : undefined,
  );
}
