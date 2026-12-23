import { describe, expect, it, vi } from "vitest";
import { SandboxHandle } from "../src/sandbox/index.ts";
import { SandboxError } from "../src/errors.ts";
import type { SandboxDeps } from "../src/sandbox/index.ts";
import type { IStorageAdapter, LedgerEntry } from "../src/ledger.ts";
import { LedgerEvent } from "../src/ledger.ts";
import { stubProvider } from "./provider-stub.ts";

function makeAdapter(): IStorageAdapter {
  return {
    append: vi.fn().mockResolvedValue(undefined),
    readAll: vi.fn().mockResolvedValue([]),
    lastCheckpoint: vi.fn().mockResolvedValue(null),
    listCheckpoints: vi.fn().mockResolvedValue([]),
    listSandboxDetails: vi.fn().mockResolvedValue([]),
    listAllSandboxDetails: vi.fn().mockResolvedValue([]),
    getSandboxDetails: vi.fn().mockResolvedValue(null),
    deleteSandbox: vi.fn().mockResolvedValue(undefined),
    getEnvironment: vi.fn().mockResolvedValue(null),
    saveEnvironment: vi.fn().mockResolvedValue(undefined),
    deleteEnvironment: vi.fn().mockResolvedValue(undefined),
    listEnvironments: vi.fn().mockResolvedValue([]),
  };
}

function makeControl(snapshotId = "snap-abc") {
  return stubProvider({
    createSnapshot: vi.fn().mockResolvedValue({ id: snapshotId }),
    getSnapshot: vi.fn().mockResolvedValue({ state: "ready" }),
    deleteSandbox: vi.fn().mockResolvedValue(undefined),
  });
}

function makeDeps(adapter: IStorageAdapter, overrides: Partial<SandboxDeps> = {}): SandboxDeps {
  return {
    provider: makeControl(),
    adapter,
    ...overrides,
  };
}

function appendedEntries(adapter: IStorageAdapter): LedgerEntry[] {
  return (adapter.append as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as LedgerEntry);
}

describe("SandboxHandle.fork()", () => {
  it("calls createSnapshot and emits checkpoint_created before invoking the fork dep", async () => {
    const adapter = makeAdapter();
    const forkedSandbox = new SandboxHandle("forked-id", "fork-sb-abc12345", makeDeps(adapter));
    const forkFn = vi.fn().mockResolvedValue(forkedSandbox);
    const control = makeControl("snap-xyz");

    const sb = new SandboxHandle("sb-1", "test", {
      provider: control,
      adapter,
      fork: forkFn,
    });

    await sb.fork();

    expect(control.createSnapshot).toHaveBeenCalledWith("sb-1");

    const entries = appendedEntries(adapter);
    const events = entries.map((e) => e.event);
    expect(events).toContain(LedgerEvent.CheckpointCreated);

    const cpEntry = entries.find((e) => e.event === LedgerEvent.CheckpointCreated);
    expect((cpEntry?.payload as { snapshotId: string } | undefined)?.snapshotId).toBe("snap-xyz");

    expect(forkFn).toHaveBeenCalledWith("snap-xyz", undefined, undefined, {
      networkPolicy: undefined,
      credentialProxy: false,
    });
  });

  it("passes the tag to the fork dep and stores it in the checkpoint payload", async () => {
    const adapter = makeAdapter();
    const forkedSandbox = new SandboxHandle("forked-id", "fork-sb-abc12345", makeDeps(adapter));
    const forkFn = vi.fn().mockResolvedValue(forkedSandbox);
    const control = makeControl("snap-tagged");

    const sb = new SandboxHandle("sb-1", "test", {
      provider: control,
      adapter,
      fork: forkFn,
    });

    await sb.fork("after-install");

    expect(forkFn).toHaveBeenCalledWith("snap-tagged", "after-install", undefined, {
      networkPolicy: undefined,
      credentialProxy: false,
    });

    const cpEntry = appendedEntries(adapter).find((e) => e.event === LedgerEvent.CheckpointCreated);
    expect((cpEntry?.payload as { name?: string } | undefined)?.name).toBe("after-install");
  });

  it("returns the SandboxHandle returned by the fork dep", async () => {
    const adapter = makeAdapter();
    const forkedSandbox = new SandboxHandle("forked-id", "fork-sb-abc12345", makeDeps(adapter));
    const forkFn = vi.fn().mockResolvedValue(forkedSandbox);

    const sb = new SandboxHandle("sb-1", "test", {
      provider: makeControl(),
      adapter,
      fork: forkFn,
    });

    const result = await sb.fork();
    expect(result).toBe(forkedSandbox);
  });

  it("throws SandboxError when no fork dep is provided", async () => {
    const adapter = makeAdapter();
    const sb = new SandboxHandle("sb-1", "test", makeDeps(adapter));

    await expect(sb.fork()).rejects.toThrow(SandboxError);
    await expect(sb.fork()).rejects.toThrow("fork() is not supported on this sandbox");
  });

  it("passes resourceId/teamId overrides through to the fork dep", async () => {
    // Without these reaching the dep, a forked child would always silently inherit
    // whatever this sandbox's own creation closed over instead of getting its own identity —
    // the bug `Alineo.spawn()` needs this override to avoid.
    const adapter = makeAdapter();
    const forkedSandbox = new SandboxHandle("forked-id", "fork-sb-abc12345", makeDeps(adapter));
    const forkFn = vi.fn().mockResolvedValue(forkedSandbox);

    const sb = new SandboxHandle("sb-1", "test", {
      provider: makeControl(),
      adapter,
      fork: forkFn,
    });

    await sb.fork(undefined, undefined, { resourceId: "child-resource", teamId: "acme" });

    expect(forkFn).toHaveBeenCalledWith("snap-abc", undefined, undefined, {
      networkPolicy: undefined,
      credentialProxy: false,
      resourceId: "child-resource",
      teamId: "acme",
    });
  });

  it("omits resourceId/teamId (undefined) when no override is given, letting the dep inherit", async () => {
    const adapter = makeAdapter();
    const forkedSandbox = new SandboxHandle("forked-id", "fork-sb-abc12345", makeDeps(adapter));
    const forkFn = vi.fn().mockResolvedValue(forkedSandbox);

    const sb = new SandboxHandle("sb-1", "test", {
      provider: makeControl(),
      adapter,
      fork: forkFn,
    });

    await sb.fork();

    const [, , , opts] = forkFn.mock.calls[0] as Parameters<NonNullable<SandboxDeps["fork"]>>;
    expect(opts?.resourceId).toBeUndefined();
    expect(opts?.teamId).toBeUndefined();
  });

  it("fires the onCheckpoint hook with the snapshot ID and tag", async () => {
    const adapter = makeAdapter();
    const forkedSandbox = new SandboxHandle("forked-id", "fork-sb-abc12345", makeDeps(adapter));
    const forkFn = vi.fn().mockResolvedValue(forkedSandbox);
    const onCheckpoint = vi.fn();

    const sb = new SandboxHandle("sb-1", "test", {
      provider: makeControl("snap-hook"),
      adapter,
      hooks: { onCheckpoint },
      fork: forkFn,
    });

    await sb.fork("my-tag");

    expect(onCheckpoint).toHaveBeenCalledWith("sb-1", "snap-hook", "my-tag");
  });

  it("boots the fork with the parent's egress policy, runtime changes included", async () => {
    const adapter = makeAdapter();
    const at = new Date().toISOString();
    (adapter.readAll as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        sandboxId: "sb-1",
        name: "test",
        seq: -1,
        event: LedgerEvent.SandboxCreated,
        payload: {
          networkPolicy: {
            defaultAction: "deny",
            egress: [
              { action: "allow", target: "api.example.com" },
              { action: "allow", target: "old.example.com" },
            ],
          },
        },
        createdAt: at,
      },
      {
        sandboxId: "sb-1",
        name: "test",
        seq: -1,
        event: LedgerEvent.EgressRuleAdded,
        payload: { rules: [{ action: "deny", target: "10.0.0.0/8" }] },
        createdAt: at,
      },
      {
        sandboxId: "sb-1",
        name: "test",
        seq: -1,
        event: LedgerEvent.EgressRuleRemoved,
        payload: { targets: ["old.example.com"] },
        createdAt: at,
      },
    ]);
    const forkedSandbox = new SandboxHandle("forked-id", "fork-sb-abc12345", makeDeps(adapter));
    const forkFn = vi.fn().mockResolvedValue(forkedSandbox);
    const sb = new SandboxHandle("sb-1", "test", {
      provider: makeControl("snap-pol"),
      adapter,
      fork: forkFn,
    });

    await sb.fork();

    const forkOpts = forkFn.mock.calls[0]![3] as { networkPolicy?: unknown };
    expect(forkOpts.networkPolicy).toEqual({
      defaultAction: "deny",
      egress: [
        { action: "deny", target: "10.0.0.0/8" },
        { action: "allow", target: "api.example.com" },
      ],
    });
  });
});

describe("SandboxHandle.fork() from an existing snapshot", () => {
  const checkpoint = (snapshotId: string): LedgerEntry => ({
    ts: 0,
    sandboxId: "sb-1",
    name: "test",
    stepIndex: -1,
    event: LedgerEvent.CheckpointCreated,
    payload: { snapshotId },
  });

  const setup = (entries: LedgerEntry[]) => {
    const adapter = makeAdapter();
    (adapter.readAll as ReturnType<typeof vi.fn>).mockResolvedValue(entries);
    const control = makeControl();
    const forkFn = vi
      .fn()
      .mockResolvedValue(new SandboxHandle("forked-id", "fork", makeDeps(adapter)));
    const sb = new SandboxHandle("sb-1", "test", { provider: control, adapter, fork: forkFn });
    return { sb, control, forkFn };
  };

  it("starts the child from it and takes no new snapshot", async () => {
    const { sb, control, forkFn } = setup([checkpoint("snap-shared")]);

    await sb.fork(undefined, undefined, { snapshotId: "snap-shared" });

    expect(control.createSnapshot).not.toHaveBeenCalled();
    expect(forkFn.mock.calls[0]?.[0]).toBe("snap-shared");
  });

  it("refuses a snapshot that is not a checkpoint of this sandbox", async () => {
    const { sb, forkFn } = setup([checkpoint("snap-mine")]);

    await expect(sb.fork(undefined, undefined, { snapshotId: "snap-other" })).rejects.toThrow(
      SandboxError,
    );
    expect(forkFn).not.toHaveBeenCalled();
  });
});

describe("SandboxHandle.deleteCheckpoint()", () => {
  const checkpointEntry = (snapshotId: string): LedgerEntry => ({
    ts: 0,
    name: "test",
    sandboxId: "sb-1",
    stepIndex: -1,
    event: LedgerEvent.CheckpointCreated,
    payload: { snapshotId },
  });

  it("deletes a snapshot that this sandbox took", async () => {
    const adapter = makeAdapter();
    (adapter.readAll as ReturnType<typeof vi.fn>).mockResolvedValue([checkpointEntry("snap-1")]);
    const deleteSnapshot = vi.fn().mockResolvedValue(undefined);
    const sb = new SandboxHandle("sb-1", "test", {
      provider: { ...makeControl(), deleteSnapshot },
      adapter,
    });
    expect(await sb.deleteCheckpoint("snap-1")).toBe(true);
    expect(deleteSnapshot).toHaveBeenCalledWith("snap-1");
  });

  it("refuses a snapshot that another sandbox took", async () => {
    const adapter = makeAdapter();
    const deleteSnapshot = vi.fn();
    const sb = new SandboxHandle("sb-1", "test", {
      provider: { ...makeControl(), deleteSnapshot },
      adapter,
    });
    await expect(sb.deleteCheckpoint("snap-x")).rejects.toBeInstanceOf(SandboxError);
    expect(deleteSnapshot).not.toHaveBeenCalled();
  });

  it("returns false when the provider cannot delete snapshots", async () => {
    const sb = new SandboxHandle("sb-1", "test", makeDeps(makeAdapter()));
    expect(await sb.deleteCheckpoint("snap-1")).toBe(false);
  });
});
