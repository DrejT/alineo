/**
 * The sandbox of an agent whose loop runs in alineod. One agent has it, or several when children
 * were spawned with `sandbox: "parent"`: they see the same files and share its network rules and
 * credentials.
 *
 * The workspace is named by its owner, the agent whose spec the sandbox is made from. The owner can
 * be released before the others, so nothing here depends on the owner still being a member.
 *
 * - The sandbox is closed when the last member leaves, not before.
 * - It is frozen only when every member is paused: a paused member holds its own loop, and the
 *   sandbox keeps running for the others.
 */
import type { Alineo } from "alineo";

export interface WorkspaceMember {
  readonly agentId: string;
  /** Record a sandbox made for this workspace, or one that replaced a lost one. */
  recordNew(box: Alineo, old: string | null): Promise<void>;
}

const workspaces = new Map<string, Workspace>();

export class Workspace {
  box: Alineo | undefined;
  making: Promise<Alineo> | undefined;
  /** The sandbox the ledger names, while there is no connection to it yet. */
  known: string | null = null;
  /** The sandbox was paused before a restart and there is no connection to it yet. */
  boxPaused = false;
  private readonly joined = new Map<string, WorkspaceMember>();
  private readonly held = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(readonly ownerId: string) {}

  static of(ownerId: string): Workspace {
    let ws = workspaces.get(ownerId);
    if (!ws) {
      ws = new Workspace(ownerId);
      workspaces.set(ownerId, ws);
    }
    return ws;
  }

  join(member: WorkspaceMember, sandboxId: string | null, paused: boolean): void {
    const first = this.joined.size === 0;
    if (!this.box) this.known ??= sandboxId;
    this.boxPaused = (first || this.boxPaused) && paused && this.known !== null;
    this.joined.set(member.agentId, member);
    if (paused) this.held.add(member.agentId);
  }

  get size(): number {
    return this.joined.size;
  }

  members(): WorkspaceMember[] {
    return [...this.joined.values()];
  }

  /** `agentId` is paused. Freezes the sandbox if every member now is. */
  async pause(agentId: string): Promise<void> {
    this.held.add(agentId);
    try {
      await this.serial(() => this.freeze());
    } catch (err) {
      this.held.delete(agentId);
      throw err;
    }
  }

  /** `agentId` runs again, so the sandbox does too. */
  async resume(agentId: string): Promise<void> {
    await this.serial(async () => {
      if (this.box?.sandbox.isPaused()) await this.box.sandbox.resume();
      this.held.delete(agentId);
    });
  }

  /** True when `agentId` was the last member: the caller then closes the sandbox. */
  async leave(agentId: string): Promise<boolean> {
    this.joined.delete(agentId);
    this.held.delete(agentId);
    if (this.joined.size === 0) {
      workspaces.delete(this.ownerId);
      return true;
    }
    // Best effort: the members left may all be paused.
    await this.serial(() => this.freeze()).catch(() => {});
    return false;
  }

  private async freeze(): Promise<void> {
    const all = () => [...this.joined.keys()].every((id) => this.held.has(id));
    if (!all()) return;
    await this.making?.catch(() => undefined);
    if (all() && !this.box?.sandbox.isPaused()) await this.box?.sandbox.pause();
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.catch(() => undefined);
    return next;
  }
}
