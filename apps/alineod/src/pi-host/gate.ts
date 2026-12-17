/**
 * What a pause holds back. A loop that runs in alineod is not frozen with the container, so every
 * model request and every call into the sandbox goes through its agent's gate.
 */
export class Gate {
  private closedSince: number | undefined;
  private heldMs = 0;
  private active = 0;
  private readonly opened = new Set<() => void>();
  private readonly drained = new Set<() => void>();

  /** Hold new work, and resolve once the work already let in is done. */
  close(): Promise<void> {
    this.closedSince ??= Date.now();
    if (this.active === 0) return Promise.resolve();
    return new Promise((resolve) => this.drained.add(resolve));
  }

  open(): void {
    if (this.closedSince === undefined) return;
    this.heldMs += Date.now() - this.closedSince;
    this.closedSince = undefined;
    for (const resume of [...this.opened]) resume();
  }

  /** How long the gate has been closed in all, so a command's timeout can leave it out. */
  heldFor(): number {
    return this.heldMs + (this.closedSince === undefined ? 0 : Date.now() - this.closedSince);
  }

  /** Wait until the gate is open. An abort ends the wait: a paused agent can still be stopped. */
  async pass(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    while (this.closedSince !== undefined) {
      await new Promise<void>((resolve) => {
        const done = () => {
          this.opened.delete(done);
          signal?.removeEventListener("abort", done);
          resolve();
        };
        this.opened.add(done);
        signal?.addEventListener("abort", done, { once: true });
      });
      signal?.throwIfAborted();
    }
  }

  async run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.pass(signal);
    this.active++;
    try {
      return await work();
    } finally {
      this.active--;
      if (this.active === 0) {
        for (const done of this.drained) done();
        this.drained.clear();
      }
    }
  }
}
