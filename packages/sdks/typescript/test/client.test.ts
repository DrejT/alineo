import { describe, expect, it, vi, beforeEach } from "vitest";
import { Sandbox, type SandboxHandle } from "../src/client.ts";
import { Environment, type EnvironmentSandboxOptions } from "../src/environment.ts";
import {
  LedgerEvent,
  SandboxStatus,
  type IStorageAdapter,
  type SandboxDetails,
} from "@alineo-labs/core";

function makeAdapter(overrides: Partial<IStorageAdapter> = {}): IStorageAdapter {
  return {
    connect: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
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
    ...overrides,
  };
}

function makeClient(adapter: IStorageAdapter, opts: { maxConcurrency?: number } = {}) {
  return new Sandbox({
    baseUrl: "http://localhost:8080",
    adapter,
    ...opts,
  });
}

/**
 * Reaches Sandbox's private concurrency-semaphore internals for the tests below,
 * instead of `as any` at every call site. `_provider` is typed `unknown` because
 * tests deliberately swap in a partial fake, not a real ControlClient.
 */
interface SandboxInternals {
  _provider: unknown;
  _activeCount: number;
  _acquireSlot(): Promise<void>;
  _releaseSlot(): void;
  _buildEnvironment(name: string, opts: unknown): Promise<string>;
  _createFromSnapshot(
    snapshotId: string,
    resources: { cpu: string; memory: string; gpu?: string },
    envName: string,
    envShell?: string,
    extra?: EnvironmentSandboxOptions,
  ): Promise<SandboxHandle>;
}

function internals(client: Sandbox): SandboxInternals {
  // eslint-disable-next-line strict-ts/no-chained-type-assertions -- reaches private members, which no public type can describe
  return client as unknown as SandboxInternals;
}

// ── lazy connect ───────────────────────────────────────────────────────────

describe("Sandbox lazy connect", () => {
  it("does not call adapter.connect before first use", () => {
    const adapter = makeAdapter();
    makeClient(adapter);
    expect(adapter.connect).not.toHaveBeenCalled();
  });

  it("calls adapter.connect exactly once across concurrent first uses", async () => {
    const adapter = makeAdapter();
    const client = makeClient(adapter);
    // Trigger two concurrent first uses
    await Promise.all([client.sandboxes.list(), client.sandboxes.list()]);
    expect(adapter.connect).toHaveBeenCalledOnce();
  });
});

// ── sessions delegation ────────────────────────────────────────────────────

describe("Sandbox.sandboxes", () => {
  let adapter: IStorageAdapter;
  let client: Sandbox;

  beforeEach(() => {
    adapter = makeAdapter();
    client = makeClient(adapter);
  });

  it("sessions.list() delegates to listAllSandboxDetails()", async () => {
    const details: SandboxDetails[] = [
      {
        name: "ci",
        sandboxId: "s1",
        runId: "s1",
        status: SandboxStatus.Completed,
        startedAt: 1000,
        execCount: 2,
      },
    ];
    (adapter.listAllSandboxDetails as ReturnType<typeof vi.fn>).mockResolvedValue(details);

    const result = await client.sandboxes.list();
    expect(adapter.listAllSandboxDetails).toHaveBeenCalledWith(undefined);
    expect(result).toEqual(details);
  });

  it("sessions.list(opts) forwards opts", async () => {
    await client.sandboxes.list({ limit: 5, status: SandboxStatus.Running });
    expect(adapter.listAllSandboxDetails).toHaveBeenCalledWith({
      limit: 5,
      status: SandboxStatus.Running,
    });
  });

  it("sessions.listByName(name) delegates to listSandboxDetails(name)", async () => {
    await client.sandboxes.listByName("ci");
    expect(adapter.listSandboxDetails).toHaveBeenCalledWith("ci", undefined);
  });

  it("sessions.listByName(name, opts) forwards opts", async () => {
    await client.sandboxes.listByName("ci", { limit: 3 });
    expect(adapter.listSandboxDetails).toHaveBeenCalledWith("ci", { limit: 3 });
  });

  it("sessions.get(name, sandboxId) delegates to getSandboxDetails()", async () => {
    const details: SandboxDetails = {
      name: "ci",
      sandboxId: "s1",
      runId: "s1",
      status: SandboxStatus.Completed,
      startedAt: 1000,
      execCount: 1,
    };
    (adapter.getSandboxDetails as ReturnType<typeof vi.fn>).mockResolvedValue(details);

    const result = await client.sandboxes.get("ci", "s1");
    expect(adapter.getSandboxDetails).toHaveBeenCalledWith("ci", "s1");
    expect(result).toEqual(details);
  });

  it("sessions.get() returns null for unknown session", async () => {
    const result = await client.sandboxes.get("ci", "no-such");
    expect(result).toBeNull();
  });

  it("sessions.delete(name, sandboxId) delegates to deleteSandbox()", async () => {
    await client.sandboxes.delete("ci", "s1");
    expect(adapter.deleteSandbox).toHaveBeenCalledWith("ci", "s1");
  });
});

// ── concurrency semaphore ──────────────────────────────────────────────────

describe("Sandbox concurrency slot", () => {
  it("_acquireSlot / _releaseSlot tracks active count", async () => {
    const adapter = makeAdapter();
    const client = makeClient(adapter, { maxConcurrency: 2 });

    await internals(client)._acquireSlot();
    expect(internals(client)._activeCount).toBe(1);

    await internals(client)._acquireSlot();
    expect(internals(client)._activeCount).toBe(2);

    internals(client)._releaseSlot();
    expect(internals(client)._activeCount).toBe(1);
  });

  it("third acquire blocks until a slot is released", async () => {
    const adapter = makeAdapter();
    const client = makeClient(adapter, { maxConcurrency: 2 });

    await internals(client)._acquireSlot();
    await internals(client)._acquireSlot();

    let resolved = false;
    const pending = internals(client)
      ._acquireSlot()
      .then(() => {
        resolved = true;
      });

    // Not yet resolved — no free slot
    await Promise.resolve();
    expect(resolved).toBe(false);

    // Release one slot — pending acquire should resolve
    internals(client)._releaseSlot();
    await pending;
    expect(resolved).toBe(true);
  });

  it("no concurrency limit allows unlimited slots", async () => {
    const adapter = makeAdapter();
    const client = makeClient(adapter); // no maxConcurrency

    for (let i = 0; i < 10; i++) {
      await internals(client)._acquireSlot();
    }
    expect(internals(client)._activeCount).toBe(10);
  });
});

// ── environment factory ────────────────────────────────────────────────────

describe("Sandbox.environment()", () => {
  it("returns an Environment instance with the given name", () => {
    const client = makeClient(makeAdapter());
    const env = client.environment("py", {
      image: "debian:slim",
      resources: { cpu: "500m", memory: "256Mi" },
      setup: async () => {},
    });
    expect(env).toBeInstanceOf(Environment);
    expect(env.name).toBe("py");
  });
});

// ── Environment.info() ────────────────────────────────────────────────────

describe("Environment.info()", () => {
  it("delegates to adapter.getEnvironment and returns the record", async () => {
    const record = { name: "py", snapshotId: "snap-1", image: "debian:slim", builtAt: 1000 };
    const adapter = makeAdapter({ getEnvironment: vi.fn().mockResolvedValue(record) });
    const client = makeClient(adapter);
    const env = client.environment("py", {
      image: "debian:slim",
      resources: { cpu: "500m", memory: "256Mi" },
      setup: async () => {},
    });

    const result = await env.info();
    expect(adapter.getEnvironment).toHaveBeenCalledWith("py");
    expect(result).toEqual(record);
  });

  it("returns null when no record exists", async () => {
    const adapter = makeAdapter({ getEnvironment: vi.fn().mockResolvedValue(null) });
    const client = makeClient(adapter);
    const env = client.environment("py", {
      image: "debian:slim",
      resources: { cpu: "500m", memory: "256Mi" },
      setup: async () => {},
    });

    expect(await env.info()).toBeNull();
  });
});

// ── Environment.sandbox() with a snapshot image that is gone ───────────────

describe("Environment.sandbox() when the cached snapshot cannot be restored", () => {
  const envOpts = {
    image: "debian:slim",
    resources: { cpu: "500m", memory: "256Mi" },
    setup: async () => {},
  };
  const handle = { sandboxId: "restored" };

  function setup(restore: (snapshotId: string) => Promise<unknown>) {
    const record = { name: "py", snapshotId: "old-snap", image: "debian:slim", builtAt: 1000 };
    const client = makeClient(makeAdapter({ getEnvironment: vi.fn().mockResolvedValue(record) }));
    const inner = internals(client);
    inner._provider = { getSnapshot: vi.fn().mockResolvedValue({ state: "ready" }) };
    const create = vi.fn(restore);
    const build = vi.fn().mockResolvedValue("new-snap");
    Object.assign(inner, { _createFromSnapshot: create, _buildEnvironment: build });
    return { env: client.environment("py", envOpts), create, build };
  }

  it("rebuilds and restores from the new snapshot", async () => {
    const { env, create, build } = setup(async (id) => {
      if (id === "old-snap") throw new Error("Failed to pull image opensandbox-snapshots:old-snap");
      return handle;
    });

    expect(await env.sandbox()).toBe(handle);
    expect(build).toHaveBeenCalledOnce();
    expect(create.mock.calls.map((c) => c[0])).toEqual(["old-snap", "new-snap"]);
  });

  it("throws the rebuild error when the rebuild fails too", async () => {
    const { env, build } = setup(async () => {
      throw new Error("restore failed");
    });
    build.mockRejectedValue(new Error("build failed"));

    await expect(env.sandbox()).rejects.toThrow("build failed");
  });

  it("does not rebuild when the restore works", async () => {
    const { env, build } = setup(async () => handle);

    expect(await env.sandbox()).toBe(handle);
    expect(build).not.toHaveBeenCalled();
  });
});

// ── environments namespace ─────────────────────────────────────────────────

describe("Sandbox.environments", () => {
  it("list() delegates to adapter.listEnvironments()", async () => {
    const records = [
      { name: "py", snapshotId: "snap-1", image: "debian:slim", builtAt: 2000 },
      { name: "node", snapshotId: "snap-2", image: "node:22", builtAt: 1000 },
    ];
    const adapter = makeAdapter({ listEnvironments: vi.fn().mockResolvedValue(records) });
    const client = makeClient(adapter);

    const result = await client.environments.list();
    expect(adapter.listEnvironments).toHaveBeenCalled();
    expect(result).toEqual(records);
  });

  it("delete() delegates to adapter.deleteEnvironment()", async () => {
    const adapter = makeAdapter();
    const client = makeClient(adapter);

    await client.environments.delete("py");
    expect(adapter.deleteEnvironment).toHaveBeenCalledWith("py");
  });
});

// ── _getOrBuildEnvironment concurrency guard ──────────────────────────────

describe("Sandbox._getOrBuildEnvironment concurrency guard", () => {
  it("concurrent calls share a single build promise", async () => {
    const adapter = makeAdapter();
    const client = makeClient(adapter);

    let resolveBuild!: (id: string) => void;
    const buildPromise = new Promise<string>((r) => {
      resolveBuild = r;
    });
    const buildSpy = vi.fn().mockReturnValue(buildPromise);
    client._buildEnvironment = buildSpy;

    const opts = {
      image: "debian:slim",
      resources: { cpu: "500m", memory: "256Mi" },
      setup: async () => {},
    };

    const p1 = client._getOrBuildEnvironment("py", opts);
    const p2 = client._getOrBuildEnvironment("py", opts);

    // Both promises are the same object — build was invoked only once
    expect(buildSpy).toHaveBeenCalledTimes(1);

    resolveBuild("snap-1");
    expect(await p1).toBe("snap-1");
    expect(await p2).toBe("snap-1");
  });

  it("after a build completes, a new call starts a fresh build", async () => {
    const adapter = makeAdapter();
    const client = makeClient(adapter);

    const buildSpy = vi.fn().mockResolvedValue("snap-1");
    client._buildEnvironment = buildSpy;

    const opts = {
      image: "debian:slim",
      resources: { cpu: "500m", memory: "256Mi" },
      setup: async () => {},
    };

    await client._getOrBuildEnvironment("py", opts);
    await client._getOrBuildEnvironment("py", opts);

    expect(buildSpy).toHaveBeenCalledTimes(2);
  });
});

// ── fork() wiring ──────────────────────────────────────────────────────────
//
// `SandboxHandle.fork()` throws unless the deps object it was constructed with
// includes a `fork` closure — `client.sandbox()` and `client.resume()` always
// wire one up, but `restoreSnapshot()` and `connect()` each had their own gap
// (found live: `Alineo.spawn()`, built on top of `sb.fork()`, threw "fork() is
// not supported on this sandbox" for any agent loaded via its snapshot fast
// path, or attached to via `Alineo.attach()`). Regression coverage for both.

function makeFakeControl(overrides: Record<string, unknown> = {}) {
  return {
    id: "opensandbox",
    createSandbox: vi.fn().mockResolvedValue({ id: "new-id" }),
    getSandbox: vi.fn().mockResolvedValue({ id: "x", state: "running", nativeState: "Running" }),
    ...overrides,
  };
}

describe("Sandbox.restoreSnapshot() fork wiring", () => {
  it("wires a working fork() closure onto the restored SandboxHandle", async () => {
    const adapter = makeAdapter();
    const client = makeClient(adapter);
    internals(client)._provider = makeFakeControl();

    const sb = await client.restoreSnapshot("snap-1", "my-agent", {
      cpu: "500m",
      memory: "256Mi",
    });

    expect(typeof sb.deps.fork).toBe("function");
  });
});

describe("Sandbox.connect() fork wiring", () => {
  it("does not wire fork() when no resources are given", async () => {
    const adapter = makeAdapter();
    const client = makeClient(adapter);
    internals(client)._provider = makeFakeControl();

    const sb = await client.connect("sandbox-1", "my-agent");

    expect(sb.deps.fork).toBeUndefined();
  });

  it("wires a working fork() closure when resources are given", async () => {
    const adapter = makeAdapter();
    const client = makeClient(adapter);
    internals(client)._provider = makeFakeControl();

    const sb = await client.connect("sandbox-1", "my-agent", {
      resources: { cpu: "500m", memory: "256Mi" },
    });

    expect(typeof sb.deps.fork).toBe("function");
  });
});

describe("Sandbox.connect() paused sandboxes", () => {
  it("refuses a Paused sandbox by default", async () => {
    const client = makeClient(makeAdapter());
    internals(client)._provider = makeFakeControl({
      getSandbox: vi.fn().mockResolvedValue({ id: "x", state: "paused", nativeState: "Paused" }),
    });

    await expect(client.connect("sandbox-1", "my-agent")).rejects.toThrow(/allowPaused/);
  });

  it("connects to a Paused sandbox with allowPaused, returning a handle marked paused", async () => {
    const client = makeClient(makeAdapter());
    internals(client)._provider = makeFakeControl({
      getSandbox: vi.fn().mockResolvedValue({ id: "x", state: "paused", nativeState: "Paused" }),
    });

    const sb = await client.connect("sandbox-1", "my-agent", { allowPaused: true });

    expect(sb.isPaused()).toBe(true);
  });

  it("still refuses a sandbox that is neither Running nor Paused, even with allowPaused", async () => {
    const client = makeClient(makeAdapter());
    internals(client)._provider = makeFakeControl({
      getSandbox: vi
        .fn()
        .mockResolvedValue({ id: "x", state: "terminated", nativeState: "Terminated" }),
    });

    await expect(client.connect("sandbox-1", "my-agent", { allowPaused: true })).rejects.toThrow(
      /can only connect to Running/,
    );
  });

  it("does not mark a Running sandbox paused", async () => {
    const client = makeClient(makeAdapter());
    internals(client)._provider = makeFakeControl();

    const sb = await client.connect("sandbox-1", "my-agent", { allowPaused: true });

    expect(sb.isPaused()).toBe(false);
  });
});

// ── resourceId / teamId threading ───────────────────────────────────────────
//
// `resourceId` and `teamId` (see `SandboxOptions`) must reach the `sandbox_created` ledger
// payload on every creation path, and must be inherited (not dropped) by whatever `fork()`
// closure that path wires up — `@alineo-labs/memory`'s `episodicRecall()` depends on both
// being there. Every path below was previously untested; the `_createFromSnapshot()` pair
// specifically regression-tests a real bug where its fork closure hardcoded `resourceId:
// undefined` (and had no teamId support at all) unlike every other creation path.

function createdPayload(adapter: IStorageAdapter): Record<string, unknown> | undefined {
  const call = vi
    .mocked(adapter.append)
    .mock.calls.find(([entry]) => entry.event === "sandbox.created");
  return call?.[0].payload as Record<string, unknown> | undefined;
}

describe("Sandbox.sandbox() resourceId/teamId threading", () => {
  it("includes resourceId/teamId in the ledger payload and the fork closure", async () => {
    const adapter = makeAdapter();
    const client = makeClient(adapter);
    internals(client)._provider = makeFakeControl();

    const sb = await client.sandbox({
      image: "node:22",
      resources: { cpu: "500m", memory: "256Mi" },
      resourceId: "user-1",
      teamId: "acme",
    });
    expect(createdPayload(adapter)).toMatchObject({ resourceId: "user-1", teamId: "acme" });

    (adapter.append as ReturnType<typeof vi.fn>).mockClear();
    await sb.deps.fork!("snap-1", undefined, undefined, undefined);
    expect(createdPayload(adapter)).toMatchObject({ resourceId: "user-1", teamId: "acme" });
  });
});

describe("Sandbox.resume() resourceId/teamId threading", () => {
  it("inherits resourceId/teamId from the original sandbox_created payload", async () => {
    const adapter = makeAdapter();
    (adapter.listAllSandboxDetails as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        name: "ci",
        sandboxId: "orig",
        status: SandboxStatus.Completed,
        startedAt: 1000,
        execCount: 0,
      },
    ]);
    (adapter.readAll as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        ts: 1000,
        name: "ci",
        sandboxId: "orig",
        stepIndex: -1,
        event: "sandbox.created",
        payload: { resourceId: "user-1", teamId: "acme" },
      },
      {
        ts: 1001,
        name: "ci",
        sandboxId: "orig",
        stepIndex: -1,
        event: "sandbox.checkpoint_created",
        payload: { snapshotId: "snap-1" },
      },
    ]);
    const client = makeClient(adapter);
    internals(client)._provider = makeFakeControl();

    await client.resume("orig");
    expect(createdPayload(adapter)).toMatchObject({ resourceId: "user-1", teamId: "acme" });
  });
});

describe("capabilities are checked before a sandbox is created", () => {
  const withDescriptor = (capabilities: Record<string, unknown>) =>
    makeFakeControl({ descriptor: { id: "opensandbox", label: "x", capabilities } });

  it("refuses a networkPolicy on a provider that cannot enforce egress", async () => {
    const client = makeClient(makeAdapter());
    const fake = withDescriptor({ egress: false });
    internals(client)._provider = fake;

    await expect(
      client.sandbox({
        image: "node:22",
        resources: { cpu: "500m", memory: "256Mi" },
        networkPolicy: {
          defaultAction: "deny",
          egress: [{ action: "allow", target: "example.com" }],
        },
      }),
    ).rejects.toMatchObject({ code: "CAPABILITY_UNSUPPORTED", details: { capability: "egress" } });
    expect(fake.createSandbox).not.toHaveBeenCalled();
  });

  it("refuses credentialProxy on a provider that cannot inject credentials", async () => {
    const client = makeClient(makeAdapter());
    const fake = withDescriptor({ credentials: false });
    internals(client)._provider = fake;

    await expect(
      client.sandbox({
        image: "node:22",
        resources: { cpu: "500m", memory: "256Mi" },
        credentialProxy: true,
        networkPolicy: { defaultAction: "deny", egress: [] },
      }),
    ).rejects.toMatchObject({
      code: "CAPABILITY_UNSUPPORTED",
      details: { capability: "credentials" },
    });
    expect(fake.createSandbox).not.toHaveBeenCalled();
  });

  it("goes ahead when the capability is unverified", async () => {
    const client = makeClient(makeAdapter());
    internals(client)._provider = withDescriptor({ egress: "unverified" });

    await expect(
      client.sandbox({
        image: "node:22",
        resources: { cpu: "500m", memory: "256Mi" },
        networkPolicy: {
          defaultAction: "deny",
          egress: [{ action: "allow", target: "example.com" }],
        },
      }),
    ).resolves.toBeDefined();
  });
});

describe("provider identity on the ledger", () => {
  it("stamps the provider on every sandbox.created it writes", async () => {
    const adapter = makeAdapter();
    const client = makeClient(adapter);
    internals(client)._provider = makeFakeControl();

    await client.sandbox({ image: "node:22", resources: { cpu: "500m", memory: "256Mi" } });
    expect(createdPayload(adapter)).toMatchObject({ provider: "opensandbox" });
  });

  it("exposes the provider on the handle", async () => {
    const client = makeClient(makeAdapter());
    internals(client)._provider = makeFakeControl();

    const sb = await client.sandbox({
      image: "node:22",
      resources: { cpu: "500m", memory: "256Mi" },
    });
    expect(sb.provider).toBe("opensandbox");
  });

  it("stamps the provider on a sandbox created by resume() too", async () => {
    const adapter = makeAdapter();
    (adapter.listAllSandboxDetails as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        name: "ci",
        sandboxId: "orig",
        status: SandboxStatus.Completed,
        startedAt: 1,
        execCount: 0,
      },
    ]);
    (adapter.readAll as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        ts: 1,
        name: "ci",
        sandboxId: "orig",
        stepIndex: -1,
        event: "sandbox.created",
        payload: {},
      },
      {
        ts: 2,
        name: "ci",
        sandboxId: "orig",
        stepIndex: -1,
        event: "sandbox.checkpoint_created",
        payload: { snapshotId: "snap-1" },
      },
    ]);
    const client = makeClient(adapter);
    internals(client)._provider = makeFakeControl();

    await client.resume("orig");
    expect(createdPayload(adapter)).toMatchObject({ provider: "opensandbox" });
  });

  it("resumes a session whose sandbox.created recorded no provider (written before the field)", async () => {
    const adapter = makeAdapter();
    (adapter.listAllSandboxDetails as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        name: "ci",
        sandboxId: "orig",
        status: SandboxStatus.Completed,
        startedAt: 1,
        execCount: 0,
      },
    ]);
    (adapter.readAll as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        ts: 1,
        name: "ci",
        sandboxId: "orig",
        stepIndex: -1,
        event: "sandbox.created",
        payload: {},
      },
      {
        ts: 2,
        name: "ci",
        sandboxId: "orig",
        stepIndex: -1,
        event: "sandbox.checkpoint_created",
        payload: { snapshotId: "snap-1" },
      },
    ]);
    const client = makeClient(adapter);
    internals(client)._provider = makeFakeControl();

    await expect(client.resume("orig")).resolves.toBeDefined();
  });

  it("refuses to resume a session another provider created, with PROVIDER_MISMATCH", async () => {
    const adapter = makeAdapter();
    (adapter.listAllSandboxDetails as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        name: "ci",
        sandboxId: "orig",
        status: SandboxStatus.Completed,
        startedAt: 1,
        execCount: 0,
      },
    ]);
    (adapter.readAll as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        ts: 1,
        name: "ci",
        sandboxId: "orig",
        stepIndex: -1,
        event: "sandbox.created",
        payload: { provider: "e2b" },
      },
      {
        ts: 2,
        name: "ci",
        sandboxId: "orig",
        stepIndex: -1,
        event: "sandbox.checkpoint_created",
        payload: { snapshotId: "snap-1" },
      },
    ]);
    const client = makeClient(adapter);
    const control = makeFakeControl();
    internals(client)._provider = control;

    const err = await client.resume("orig").catch((e: unknown) => e);

    expect(err).toMatchObject({
      code: "PROVIDER_MISMATCH",
      status: 409,
      details: { provider: "e2b", configured: "opensandbox" },
    });
    // It stopped before it asked the wrong server for anything.
    expect(control.createSandbox).not.toHaveBeenCalled();
    expect(control.getSandbox).not.toHaveBeenCalled();
  });
});

describe("Sandbox.restoreSnapshot() resourceId/teamId threading", () => {
  it("includes resourceId/teamId in the ledger payload and the fork closure", async () => {
    const adapter = makeAdapter();
    const client = makeClient(adapter);
    internals(client)._provider = makeFakeControl();

    const sb = await client.restoreSnapshot(
      "snap-1",
      "my-agent",
      { cpu: "500m", memory: "256Mi" },
      undefined,
      {
        resourceId: "user-1",
        teamId: "acme",
      },
    );
    expect(createdPayload(adapter)).toMatchObject({ resourceId: "user-1", teamId: "acme" });

    (adapter.append as ReturnType<typeof vi.fn>).mockClear();
    await sb.deps.fork!("snap-2", undefined, undefined, undefined);
    expect(createdPayload(adapter)).toMatchObject({ resourceId: "user-1", teamId: "acme" });
  });
});

describe("fork closure resourceId/teamId override", () => {
  // Every fork closure inherits its parent's resourceId/teamId by default (a fork is normally
  // a continuation of the same resource's memory) — but Alineo.spawn() needs a *different*
  // resource/team identity for the child, not the parent's. This is what makes that possible:
  // forkOpts.resourceId/teamId, when given, override the inherited default instead of being
  // silently ignored.
  it("overrides the inherited resourceId/teamId when forkOpts supplies them", async () => {
    const adapter = makeAdapter();
    const client = makeClient(adapter);
    internals(client)._provider = makeFakeControl();

    const sb = await client.sandbox({
      image: "node:22",
      resources: { cpu: "500m", memory: "256Mi" },
      resourceId: "parent-resource",
      teamId: "parent-team",
    });

    (adapter.append as ReturnType<typeof vi.fn>).mockClear();
    await sb.deps.fork!("snap-child", undefined, undefined, {
      resourceId: "child-resource",
      teamId: "child-team",
    });

    expect(createdPayload(adapter)).toMatchObject({
      resourceId: "child-resource",
      teamId: "child-team",
    });
  });

  it("still inherits from the parent when forkOpts omits resourceId/teamId", async () => {
    const adapter = makeAdapter();
    const client = makeClient(adapter);
    internals(client)._provider = makeFakeControl();

    const sb = await client.sandbox({
      image: "node:22",
      resources: { cpu: "500m", memory: "256Mi" },
      resourceId: "parent-resource",
      teamId: "parent-team",
    });

    (adapter.append as ReturnType<typeof vi.fn>).mockClear();
    await sb.deps.fork!("snap-child", undefined, undefined, undefined);

    expect(createdPayload(adapter)).toMatchObject({
      resourceId: "parent-resource",
      teamId: "parent-team",
    });
  });

  it("a second-level fork with no override inherits the first fork's identity, not the grandparent's", async () => {
    const adapter = makeAdapter();
    const client = makeClient(adapter);
    internals(client)._provider = makeFakeControl();

    const parent = await client.sandbox({
      image: "node:22",
      resources: { cpu: "500m", memory: "256Mi" },
      resourceId: "grandparent-resource",
    });
    const child = await parent.deps.fork!("snap-child", undefined, undefined, {
      resourceId: "child-resource",
    });

    (adapter.append as ReturnType<typeof vi.fn>).mockClear();
    await child.deps.fork!("snap-grandchild", undefined, undefined, undefined);

    expect(createdPayload(adapter)).toMatchObject({ resourceId: "child-resource" });
  });
});

describe("Sandbox._createFromSnapshot() resourceId/teamId threading (environment path)", () => {
  it("includes resourceId/teamId in the ledger payload — previously always undefined here", async () => {
    const adapter = makeAdapter();
    const client = makeClient(adapter);
    internals(client)._provider = makeFakeControl();

    await internals(client)._createFromSnapshot(
      "snap-1",
      { cpu: "500m", memory: "256Mi" },
      "py",
      undefined,
      { resourceId: "user-1", teamId: "acme" },
    );
    expect(createdPayload(adapter)).toMatchObject({ resourceId: "user-1", teamId: "acme" });
  });

  it("wires resourceId/teamId into the fork closure instead of hardcoding undefined", async () => {
    const adapter = makeAdapter();
    const client = makeClient(adapter);
    internals(client)._provider = makeFakeControl();

    const sb = await internals(client)._createFromSnapshot(
      "snap-1",
      { cpu: "500m", memory: "256Mi" },
      "py",
      undefined,
      { resourceId: "user-1", teamId: "acme" },
    );

    (adapter.append as ReturnType<typeof vi.fn>).mockClear();
    await sb.deps.fork!("snap-2", undefined, undefined, undefined);
    expect(createdPayload(adapter)).toMatchObject({ resourceId: "user-1", teamId: "acme" });
  });

  it("leaves resourceId/teamId undefined when extra omits them", async () => {
    const adapter = makeAdapter();
    const client = makeClient(adapter);
    internals(client)._provider = makeFakeControl();

    await internals(client)._createFromSnapshot("snap-1", { cpu: "500m", memory: "256Mi" }, "py");
    const payload = createdPayload(adapter);
    expect(payload?.resourceId).toBeUndefined();
    expect(payload?.teamId).toBeUndefined();
  });
});

describe("event sinks", () => {
  function makeClientWithSink(
    adapter: IStorageAdapter,
    sink: (envelope: { type: string; data: unknown }) => void,
  ) {
    return new Sandbox({ baseUrl: "http://localhost:8080", adapter, sink });
  }

  it("receives an envelope for every event a sandbox emits", async () => {
    const adapter = makeAdapter();
    const captured: string[] = [];
    const client = makeClientWithSink(adapter, (e) => captured.push(e.type));
    internals(client)._provider = makeFakeControl();

    const sb = await client.sandbox({
      image: "node:22",
      resources: { cpu: "500m", memory: "256Mi" },
    });
    await sb.emit(LedgerEvent.SandboxClosed, -1);

    expect(captured).toContain("sandbox.created");
    expect(captured).toContain("sandbox.closed");
  });

  it("never fails a sandbox operation when the sink throws", async () => {
    // A failing export must not take out the work being exported.
    const adapter = makeAdapter();
    const client = makeClientWithSink(adapter, () => {
      throw new Error("exporter down");
    });
    internals(client)._provider = makeFakeControl();

    const sb = await client.sandbox({
      image: "node:22",
      resources: { cpu: "500m", memory: "256Mi" },
    });
    await expect(sb.emit(LedgerEvent.ExecStart, 0)).resolves.toBeUndefined();
    expect(adapter.append).toHaveBeenCalled();
  });

  it("works with no sink attached, which is the default", async () => {
    const adapter = makeAdapter();
    const client = makeClient(adapter);
    internals(client)._provider = makeFakeControl();
    const sb = await client.sandbox({
      image: "node:22",
      resources: { cpu: "500m", memory: "256Mi" },
    });
    await expect(sb.emit(LedgerEvent.ExecStart, 0)).resolves.toBeUndefined();
  });
});

// ── lifecycle cleanup / closeAll() / startup failures ──────────────────────

describe("Sandbox cleanup and closeAll()", () => {
  function makeTrackedProvider(overrides: Record<string, unknown> = {}) {
    let nextId = 0;
    const deleted: string[] = [];
    const provider = {
      id: "opensandbox",
      createSandbox: vi.fn(() => Promise.resolve({ id: `sb-${++nextId}` })),
      getSandbox: vi.fn((id: string) =>
        Promise.resolve({
          id,
          state: "running",
          nativeState: "Running",
        }),
      ),
      deleteSandbox: vi.fn((id: string) => {
        deleted.push(id);
        return Promise.resolve();
      }),
      ...overrides,
    };
    return { provider, deleted };
  }

  it("closes all sandboxes created by this client across creation paths and excludes connect()", async () => {
    const adapter = makeAdapter({
      listAllSandboxDetails: vi.fn().mockResolvedValue([
        {
          name: "ci",
          sandboxId: "orig",
          status: SandboxStatus.Completed,
          startedAt: 1,
          execCount: 0,
        },
      ]),
      readAll: vi.fn().mockResolvedValue([
        {
          ts: 1,
          name: "ci",
          sandboxId: "orig",
          stepIndex: -1,
          event: "sandbox.created",
          payload: {},
        },
        {
          ts: 2,
          name: "ci",
          sandboxId: "orig",
          stepIndex: -1,
          event: "sandbox.checkpoint_created",
          payload: { snapshotId: "snap-1" },
        },
      ]),
    });
    const client = makeClient(adapter);
    const { provider, deleted } = makeTrackedProvider();
    internals(client)._provider = provider;

    const sbDirect = await client.sandbox({
      image: "node:22",
      resources: { cpu: "500m", memory: "256Mi" },
    });
    const sbResumed = await client.resume("orig");
    const sbRestored = await client.restoreSnapshot("snap-1", "restored", {
      cpu: "500m",
      memory: "256Mi",
    });
    const sbEnv = await internals(client)._createFromSnapshot(
      "snap-1",
      { cpu: "500m", memory: "256Mi" },
      "py",
    );
    const sbFork = await sbDirect.deps.fork!("snap-2", undefined, undefined, undefined);
    const sbConnected = await client.connect("foreign-sandbox", "foreign");

    await client.closeAll();

    const expected = [
      sbDirect.sandboxId,
      sbResumed.sandboxId,
      sbRestored.sandboxId,
      sbEnv.sandboxId,
      sbFork.sandboxId,
    ].sort();
    expect([...deleted].sort()).toEqual(expected);
    expect(deleted).not.toContain(sbConnected.sandboxId);
    expect(sbConnected.isClosed()).toBe(false);

    // Idempotent: a second call deletes nothing more.
    await client.closeAll();
    expect(deleted).toHaveLength(expected.length);
  });

  it("skips already-closed sandboxes and continues closing others when one delete fails", async () => {
    const adapter = makeAdapter();
    const client = makeClient(adapter, { maxConcurrency: 3 });
    const { provider, deleted } = makeTrackedProvider({
      deleteSandbox: vi.fn((id: string) => {
        deleted.push(id);
        if (id === "sb-2") return Promise.reject(new Error("boom"));
        return Promise.resolve();
      }),
    });
    internals(client)._provider = provider;

    const sb1 = await client.sandbox({
      image: "node:22",
      resources: { cpu: "500m", memory: "256Mi" },
    });
    await client.sandbox({
      image: "node:22",
      resources: { cpu: "500m", memory: "256Mi" },
    });
    await client.sandbox({
      image: "node:22",
      resources: { cpu: "500m", memory: "256Mi" },
    });

    await sb1.close();
    expect(deleted).toEqual(["sb-1"]);

    await expect(client.closeAll()).resolves.toBeUndefined();
    expect(deleted).toEqual(["sb-1", "sb-2", "sb-3"]);
    expect(internals(client)._activeCount).toBe(0);
  });

  it("deletes sandboxes still in flight during _waitForRunning() when closeAll() runs", async () => {
    const adapter = makeAdapter();
    const client = makeClient(adapter, { maxConcurrency: 1 });
    let releasePoll!: () => void;
    const pollGate = new Promise<void>((resolve) => {
      releasePoll = resolve;
    });
    const { provider, deleted } = makeTrackedProvider({
      getSandbox: vi.fn(async (id: string) => {
        await pollGate;
        return { id, state: "terminated", nativeState: "Terminated" };
      }),
    });
    internals(client)._provider = provider;

    const createPromise = client.sandbox({
      image: "node:22",
      resources: { cpu: "500m", memory: "256Mi" },
    });

    // Wait until createSandbox() has returned and _waitForRunning() is blocked.
    await vi.waitFor(() => {
      expect(provider.getSandbox).toHaveBeenCalledWith("sb-1");
    });

    await client.closeAll();
    expect(deleted).toEqual(["sb-1"]);

    releasePoll();
    await expect(createPromise).rejects.toThrow(/Terminated/);
    expect(internals(client)._activeCount).toBe(0);
  });

  it("cleans up newly created sandbox and releases slot when sandbox() fails in _waitForRunning()", async () => {
    const adapter = makeAdapter();
    const client = makeClient(adapter, { maxConcurrency: 1 });
    const { provider, deleted } = makeTrackedProvider({
      getSandbox: vi.fn((id: string) =>
        Promise.resolve({
          id,
          state: "failed",
          nativeState: "Failed",
          message: "OOM",
        }),
      ),
    });
    internals(client)._provider = provider;

    await expect(
      client.sandbox({ image: "node:22", resources: { cpu: "500m", memory: "256Mi" } }),
    ).rejects.toThrow(/OOM/);

    expect(deleted).toEqual(["sb-1"]);
    expect(internals(client)._activeCount).toBe(0);
  });

  it("cleans up newly created sandbox when ledger append fails in sandbox(), restoreSnapshot(), _createFromSnapshot(), and fork()", async () => {
    const adapter = makeAdapter({
      append: vi.fn().mockRejectedValue(new Error("db write failed")),
    });
    const client = makeClient(adapter, { maxConcurrency: 2 });
    const { provider, deleted } = makeTrackedProvider();
    internals(client)._provider = provider;

    await expect(
      client.sandbox({ image: "node:22", resources: { cpu: "500m", memory: "256Mi" } }),
    ).rejects.toThrow("db write failed");
    await expect(
      client.restoreSnapshot("snap-1", "r", { cpu: "500m", memory: "256Mi" }),
    ).rejects.toThrow("db write failed");
    await expect(
      internals(client)._createFromSnapshot("snap-1", { cpu: "500m", memory: "256Mi" }, "py"),
    ).rejects.toThrow("db write failed");

    expect(deleted).toEqual(["sb-1", "sb-2", "sb-3"]);
    expect(internals(client)._activeCount).toBe(0);

    // Fork failure cleanup: let the parent sandbox append succeed, then fail the child's append.
    vi.mocked(adapter.append).mockResolvedValueOnce(undefined);
    const parent = await client.sandbox({
      image: "node:22",
      resources: { cpu: "500m", memory: "256Mi" },
    });
    await expect(parent.deps.fork!("snap-child", undefined, undefined, undefined)).rejects.toThrow(
      "db write failed",
    );
    expect(deleted).toEqual(["sb-1", "sb-2", "sb-3", "sb-5"]);
    expect(internals(client)._activeCount).toBe(1);
    await expect(parent.close()).rejects.toThrow("db write failed");
    expect(internals(client)._activeCount).toBe(0);
  });

  it("closes newly created sandbox and releases slot once when resume() fails during credential restore", async () => {
    const adapter = makeAdapter({
      listAllSandboxDetails: vi.fn().mockResolvedValue([
        {
          name: "ci",
          sandboxId: "orig",
          status: SandboxStatus.Completed,
          startedAt: 1,
          execCount: 0,
        },
      ]),
      readAll: vi.fn().mockResolvedValue([
        {
          ts: 1,
          name: "ci",
          sandboxId: "orig",
          stepIndex: -1,
          event: "sandbox.created",
          payload: { credentialProxy: true },
        },
        {
          ts: 2,
          name: "ci",
          sandboxId: "orig",
          stepIndex: -1,
          event: "sandbox.checkpoint_created",
          payload: { snapshotId: "snap-1" },
        },
        {
          ts: 3,
          name: "ci",
          sandboxId: "orig",
          stepIndex: -1,
          event: LedgerEvent.CredentialBound,
          payload: {
            name: "api_key",
            source: { type: "external" },
            binding: {
              host: "api.example.com",
              injection: { type: "header", name: "Authorization" },
            },
          },
        },
      ]),
    });
    const client = makeClient(adapter, { maxConcurrency: 1 });
    const { provider, deleted } = makeTrackedProvider();
    internals(client)._provider = provider;

    await expect(client.resume("orig")).rejects.toThrow(/Cannot resolve credential/);
    expect(deleted).toEqual(["sb-1"]);
    expect(internals(client)._activeCount).toBe(0);
  });

  it("does not register SIGINT or SIGTERM listeners by default", () => {
    const beforeSigint = process.listenerCount("SIGINT");
    const beforeSigterm = process.listenerCount("SIGTERM");
    makeClient(makeAdapter());
    expect(process.listenerCount("SIGINT")).toBe(beforeSigint);
    expect(process.listenerCount("SIGTERM")).toBe(beforeSigterm);
  });
});
