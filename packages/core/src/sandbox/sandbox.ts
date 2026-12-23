import type { Volume } from "@alineo-labs/provider";
import type {
  Metrics,
  DiagnosticLog,
  DiagnosticEvent,
  FileInfo,
  NetworkRule,
  EgressPolicyStatus,
  CommandOutput,
  CommandStatus,
} from "@alineo-labs/provider";
import type { CheckpointInfo } from "../ledger";
import type { CredentialBinding, CredentialSource, CredentialResolver } from "../credentials";
import { SandboxCore } from "./core";
import * as commands from "./commands";
import type { StartCommandOptions } from "./commands";
import * as files from "./files";
import * as lifecycle from "./lifecycle";
import * as observability from "./observability";
import * as creds from "./credentials";
import * as egressRules from "./egress";

/**
 * A live sandbox container. Returned by `Sandbox.sandbox()` and `Sandbox.resume()`.
 *
 * Call `exec()` to run commands, `checkpoint()` to snapshot state, and `close()`
 * when done. Multiple sandboxes can be held simultaneously — just assign to
 * different variables.
 *
 * @example
 * ```ts
 * const sb = await client.sandbox({ image: "node:22", resources: { cpu: "500m", memory: "256Mi" } });
 * await sb.exec("npm ci");
 * await sb.checkpoint();
 * await sb.exec("npm test").pipe(process.stdout);
 * await sb.close();
 * ```
 */
export class SandboxHandle extends SandboxCore {
  /**
   * Start a command and return its id, without waiting for it to end.
   *
   * The command does not depend on this process. Keep the id, and any process that reconnects to
   * this sandbox can follow it with `commandStatus()` and `commandOutput()`, or end it with
   * `stopCommand()`. The id is lost with the container.
   *
   * Unlike `exec()`, this is not written to the ledger and not replayed by `resume()`.
   *
   * @example
   * ```ts
   * const id = await sb.startCommand("npm test", { cwd: "/workspace" });
   * const status = await sb.commandStatus(id); // { running: true }
   * ```
   */
  async startCommand(cmd: string, opts?: StartCommandOptions): Promise<string> {
    return commands.startCommand(this, cmd, opts);
  }

  /** Whether a started command still runs, and how it ended. `undefined` for an unknown id. */
  async commandStatus(
    commandId: string,
    opts?: { signal?: AbortSignal },
  ): Promise<CommandStatus | undefined> {
    return commands.commandStatus(this, commandId, opts);
  }

  /**
   * One page of a started command's output from byte `cursor` on, stdout and stderr together.
   * Pass the returned `cursor` to read what comes after it. A page can end inside a character, so
   * decode pages with one streaming `TextDecoder`.
   */
  async commandOutput(
    commandId: string,
    opts?: { cursor?: number; signal?: AbortSignal },
  ): Promise<CommandOutput> {
    return commands.commandOutput(this, commandId, opts);
  }

  /** Stop a started command and every process in its group. */
  async stopCommand(commandId: string): Promise<void> {
    return commands.stopCommand(this, commandId);
  }

  /** Write a file into the sandbox. */
  async writeFile(path: string, content: string): Promise<void> {
    return files.writeFile(this, path, content);
  }

  /** Write raw bytes into the sandbox — for binary content `writeFile`'s string-typed
   * signature isn't safe for (a gzip tarball, an image). */
  async writeFileBytes(path: string, bytes: Uint8Array): Promise<void> {
    return files.writeFileBytes(this, path, bytes);
  }

  /** Read a file from the sandbox as a UTF-8 string. */
  async readFile(path: string): Promise<string> {
    return files.readFile(this, path);
  }

  /** Read a file from the sandbox as raw bytes — for binary content `readFile`'s UTF-8
   * decode would corrupt (a gzip tarball, an image). */
  async readFileBytes(path: string): Promise<Uint8Array> {
    return files.readFileBytes(this, path);
  }

  /** Delete a file from the sandbox. */
  async deleteFile(path: string): Promise<void> {
    return files.deleteFile(this, path);
  }

  /** Move or rename a file inside the sandbox. */
  async moveFile(from: string, to: string): Promise<void> {
    return files.moveFile(this, from, to);
  }

  /** List files in a directory inside the sandbox. */
  async listDirectory(path: string, opts: { depth?: number } = {}) {
    return files.listDirectory(this, path, opts);
  }

  /** Search for files matching a glob pattern inside the sandbox. */
  async searchFiles(pattern: string, path = "/") {
    return files.searchFiles(this, pattern, path);
  }

  /** Create a directory (and parents) inside the sandbox. */
  async createDirectory(path: string): Promise<void> {
    return files.createDirectory(this, path);
  }

  /** Delete a directory inside the sandbox. */
  async deleteDirectory(path: string): Promise<void> {
    return files.deleteDirectory(this, path);
  }

  /** Return metadata for a file or directory (size, type, mode, timestamps). */
  async getFileInfo(path: string): Promise<FileInfo> {
    return files.getFileInfo(this, path);
  }

  /**
   * Replace substrings in one or more files inside the sandbox.
   *
   * More efficient than `readFile` → string replace → `writeFile` for targeted edits.
   *
   * @example
   * ```ts
   * await sb.replaceInFiles([{ path: "/app/config.json", old: "localhost", new: "0.0.0.0" }]);
   * ```
   */
  async replaceInFiles(
    replacements: Array<{ path: string; old: string; new: string }>,
  ): Promise<void> {
    return files.replaceInFiles(this, replacements);
  }

  /**
   * Copy a file from this sandbox into another sandbox.
   *
   * Reads the file as a UTF-8 string and writes it to the same path on the target.
   * Use this to move results between a fork and its origin, or between parallel sandboxes.
   *
   * @example
   * ```ts
   * await sb.transfer("/app/output.json", fork);
   * ```
   */
  async transfer(path: string, target: SandboxHandle): Promise<void> {
    const content = await this.readFile(path);
    await target.writeFile(path, content);
  }

  /**
   * Return a proxied URL and auth headers for a port inside the sandbox.
   *
   * Use this to send HTTP requests to a server running inside the sandbox.
   *
   * @example
   * ```ts
   * await sb.exec("node server.js &");
   * const { url, headers } = await sb.proxy(3000);
   * const res = await fetch(`${url}/health`, { headers });
   * ```
   */
  async proxy(port: number): Promise<{ url: string; headers: Record<string, string> }> {
    return observability.proxy(this, port);
  }

  /** Return current CPU and memory usage for this sandbox. */
  async metrics(): Promise<Metrics> {
    return observability.metrics(this);
  }

  /**
   * Register, update, revoke, and list credentials injected into this sandbox's outbound
   * requests without the sandbox process ever holding the real value. Requires the sandbox to
   * have been created with `credentialProxy: true` — every method throws `SandboxError`
   * otherwise.
   *
   * @example
   * ```ts
   * await sb.credentials.set("github", process.env.GH_TOKEN!, {
   *   host: "api.github.com",
   *   injection: { type: "header", name: "Authorization" },
   * });
   * await sb.credentials.remove("github");
   * ```
   */
  readonly credentials = {
    set: (
      name: string,
      value: string,
      binding: CredentialBinding,
      source?: CredentialSource,
    ): Promise<void> => creds.set(this, name, value, binding, source),
    patch: (
      name: string,
      changes: Partial<{ value: string; binding: CredentialBinding; source: CredentialSource }>,
    ): Promise<void> => creds.patch(this, name, changes),
    remove: (name: string): Promise<void> => creds.remove(this, name),
    listBindings: (): Promise<Array<{ name: string; binding: CredentialBinding }>> =>
      creds.listBindings(this),
  };

  /**
   * Adjust this sandbox's outbound network policy at runtime, via its egress sidecar. Only
   * meaningful when the sandbox was created with a `networkPolicy` (otherwise no sidecar is
   * attached and these calls error).
   *
   * `patch` merges rules in (an incoming rule replaces any rule with the same `target`);
   * `delete` removes rules by `target`. Both take effect on the running sidecar immediately
   * and are recorded to the ledger so `resume()`/`fork()` can re-apply a still-wanted change.
   *
   * @example
   * ```ts
   * await sb.egress.patch([{ action: "allow", target: "api.github.com" }]);
   * // …later
   * await sb.egress.delete(["api.github.com"]);
   * ```
   */
  readonly egress = {
    patch: (rules: NetworkRule[]): Promise<void> => egressRules.patch(this, rules),
    delete: (targets: string[]): Promise<void> => egressRules.remove(this, targets),
    get: (): Promise<EgressPolicyStatus> => egressRules.get(this),
  };

  /**
   * Stream real-time CPU and memory metrics from execd via SSE.
   *
   * Holds a long-lived connection — break out of the loop when done to avoid
   * leaking the connection. Takes no arguments; there is no way to cancel it
   * other than breaking out of the `for await` loop.
   *
   * @example
   * ```ts
   * for await (const m of sb.watchMetrics()) {
   *   console.log(m.cpu, m.memory);
   *   if (m.cpu > 0.9) break;
   * }
   * ```
   */
  watchMetrics(): AsyncGenerator<Metrics> {
    return observability.watchMetrics(this);
  }

  /** Return sandbox diagnostic logs (names, sizes, and optional inline content). */
  async diagnosticLogs(): Promise<DiagnosticLog[]> {
    return observability.diagnosticLogs(this);
  }

  /** Return sandbox diagnostic events (timestamps, types, and messages). */
  async diagnosticEvents(): Promise<DiagnosticEvent[]> {
    return observability.diagnosticEvents(this);
  }

  /**
   * Freeze the sandbox container. Releases compute on Kubernetes; on Docker it
   * is a cgroup freeze that preserves in-memory state.
   *
   * All pending exec calls will throw `SandboxError` until `resume()` is called.
   * `close()` remains valid on a paused sandbox.
   */
  async pause(): Promise<void> {
    return lifecycle.pause(this);
  }

  /**
   * Restore a paused sandbox to Running state. The execd endpoint is not
   * re-resolved here — `pause()` clears the cached client, so it's lazily
   * re-resolved on the next call that needs it (e.g. the next `exec()`).
   *
   * On Docker, this unfreezes the container instantly. On Kubernetes, a new pod
   * is created from the OCI snapshot — in-memory process state is not preserved.
   * Polls until the sandbox reports Running before returning.
   */
  async resume(): Promise<void> {
    return lifecycle.resume(this);
  }

  /** Return all checkpoints for this sandbox in creation order. */
  listCheckpoints(): Promise<CheckpointInfo[]> {
    return lifecycle.listCheckpoints(this);
  }

  /**
   * Snapshot the current sandbox and return a new independent `SandboxHandle` from that state.
   *
   * The original sandbox keeps running. Both operate on separate containers restored
   * from the same snapshot. Equivalent to `checkpoint()` followed by `Sandbox.restoreSnapshot()`
   * into a new sandbox, but without closing the original.
   *
   * @example
   * ```ts
   * await sb.exec("npm ci");
   * const fork = await sb.fork("after-install");
   *
   * await sb.exec("npm test");         // runs on original
   * await fork.exec("npm run build");  // runs on fork
   * ```
   *
   * @param runId  Override the forked sandbox's run-correlation ID (see `SandboxDetails.runId`)
   *   instead of inheriting this sandbox's own default.
   * @param opts.resolveCredential  Resolves values for any credentials this sandbox has bound
   *   via `sb.credentials.set()` whose source can't be resolved automatically — see
   *   `CredentialResolver`. No-op if this sandbox never bound any.
   * @param opts.credentialProxy  Force-enables the child's credential proxy even if this
   *   sandbox has nothing bound to carry over — for registering brand-new credentials on the
   *   child right after `fork()` returns.
   * @param opts.resourceId  Override the forked sandbox's resource scope instead of inheriting
   *   this sandbox's own — for a fork that's a *different* resource, not a continuation of
   *   this one's memory (see `SandboxOptions.resourceId`).
   * @param opts.teamId  Same override, for team scope (see `SandboxOptions.teamId`).
   */
  async fork(
    tag?: string,
    runId?: string,
    opts?: {
      resolveCredential?: CredentialResolver;
      credentialProxy?: boolean;
      resourceId?: string;
      teamId?: string;
      /** The child's own volumes. A snapshot does not carry volume contents. */
      volumes?: Volume[];
      /** Start from a snapshot this sandbox's `checkpoint()` already took, instead of a new one. */
      snapshotId?: string;
    },
  ): Promise<SandboxHandle> {
    return lifecycle.fork(this, tag, runId, opts);
  }

  /**
   * Capture a snapshot of the sandbox's current filesystem state.
   *
   * Writes a `checkpoint_created` event to the ledger with the snapshot ID and
   * returns the snapshot ID. Use `Sandbox.resume(sandboxId)` to restore from
   * the latest checkpoint, or pass the returned ID to `Sandbox.restoreSnapshot()`.
   */
  async checkpoint(name?: string): Promise<string> {
    return lifecycle.checkpoint(this, name);
  }

  /**
   * Delete a snapshot that `checkpoint()` of this sandbox took, to free its storage. Sandboxes
   * already started from it keep running. Returns `false` when the provider cannot delete snapshots.
   */
  async deleteCheckpoint(snapshotId: string): Promise<boolean> {
    return lifecycle.deleteCheckpoint(this, snapshotId);
  }

  /**
   * Delete the sandbox container and release its resources.
   *
   * Always call `close()` when done — even on error — to avoid leaking containers.
   * Idempotent: subsequent calls are no-ops.
   */
  async close(): Promise<void> {
    return lifecycle.close(this);
  }
}
