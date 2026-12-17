/** A `Machine` that runs commands as local processes, for tests that need no sandbox. */
import { mkdtempSync, rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Computer, Machine } from "../../src/pi-host/computer";

interface Running {
  process: Bun.Subprocess;
  log: Uint8Array[];
  ended: Promise<unknown>;
}

export class LocalMachine implements Machine {
  readonly sandboxId = crypto.randomUUID();
  readonly commands = new Map<string, Running>();
  /** What the commands were, in order. */
  readonly started: string[] = [];
  lost = false;

  private alive(): void {
    if (this.lost) throw new Error("connection refused");
  }

  startCommand(command: string, opts: { cwd?: string; shell?: string } = {}): Promise<string> {
    this.alive();
    const id = crypto.randomUUID();
    const log: Uint8Array[] = [];
    const process = Bun.spawn([opts.shell ?? "/bin/sh", "-c", command], {
      cwd: opts.cwd,
      stdout: "pipe",
      stderr: "pipe",
      detached: true,
    });
    const read = async (stream: ReadableStream<Uint8Array>) => {
      for await (const chunk of stream) log.push(chunk);
    };
    const ended = Promise.all([read(process.stdout), read(process.stderr), process.exited]);
    this.commands.set(id, { process, log, ended });
    this.started.push(command);
    return Promise.resolve(id);
  }

  async commandStatus(id: string) {
    this.alive();
    const command = this.commands.get(id);
    if (!command) return undefined;
    if (command.process.exitCode === null && command.process.signalCode === null) {
      return { running: true };
    }
    await command.ended;
    return { running: false, exitCode: command.process.exitCode ?? -1 };
  }

  commandOutput(id: string, opts: { cursor?: number } = {}) {
    this.alive();
    const all = Buffer.concat(this.commands.get(id)?.log ?? []);
    const bytes = new Uint8Array(all.subarray(opts.cursor ?? 0));
    return Promise.resolve({ bytes, cursor: all.length });
  }

  stopCommand(id: string): Promise<void> {
    this.alive();
    const command = this.commands.get(id);
    if (command && command.process.exitCode === null) {
      try {
        process.kill(-command.process.pid, "SIGKILL");
      } catch {
        // It ended by itself.
      }
    }
    return Promise.resolve();
  }

  async writeFileBytes(path: string, bytes: Uint8Array): Promise<void> {
    this.alive();
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  }

  async lose(): Promise<void> {
    for (const id of this.commands.keys()) await this.stopCommand(id);
    this.lost = true;
    this.commands.clear();
  }
}

/** Makes a machine on the first call, and a new one after the last was lost. */
export class LocalComputer implements Computer {
  readonly machines: LocalMachine[] = [];

  get current(): LocalMachine | undefined {
    return this.machines.at(-1);
  }

  machine(): Promise<LocalMachine> {
    if (!this.current || this.current.lost) this.machines.push(new LocalMachine());
    return Promise.resolve(this.machines[this.machines.length - 1]);
  }

  isGone(machine: Machine): Promise<boolean> {
    return Promise.resolve(this.machines.some((m) => m === machine && m.lost));
  }
}

export function temporaryDirectory(): { path: string; remove: () => void } {
  const path = mkdtempSync(join(tmpdir(), "alineo-pi-host-"));
  return {
    path,
    remove: () => {
      rmSync(path, { recursive: true, force: true });
    },
  };
}

export async function until(what: string, done: () => boolean | Promise<boolean>): Promise<void> {
  const limit = Date.now() + 5000;
  while (!(await done())) {
    if (Date.now() > limit) throw new Error(`waited too long for ${what}`);
    await Bun.sleep(10);
  }
}
