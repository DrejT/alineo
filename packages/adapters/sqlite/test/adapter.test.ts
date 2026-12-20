import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LedgerEvent, SandboxStatus, type LedgerEntry } from "@alineo-labs/core";
import { SQLiteAdapter } from "../src/adapter.ts";

function entry(overrides?: Partial<LedgerEntry>): LedgerEntry {
  return {
    ts: Date.now(),
    name: "test-session",
    sandboxId: "session-1",
    stepIndex: 0,
    event: LedgerEvent.ExecStart,
    ...overrides,
  };
}

describe("SQLiteAdapter", () => {
  let db: SQLiteAdapter;

  beforeEach(async () => {
    db = new SQLiteAdapter(":memory:");
    await db.connect();
  });

  afterEach(async () => {
    await db.close();
  });

  // ── append / readAll ────────────────────────────────────────────────────────

  describe("append / readAll", () => {
    it("stores and retrieves an entry", async () => {
      await db.append(entry({ event: LedgerEvent.ExecStart }));
      const rows = await db.readAll("test-session", "session-1");
      expect(rows).toHaveLength(1);
      expect(rows[0].event).toBe(LedgerEvent.ExecStart);
    });

    it("returns entries in ascending timestamp order", async () => {
      await db.append(entry({ ts: 2000, event: LedgerEvent.ExecComplete }));
      await db.append(entry({ ts: 1000, event: LedgerEvent.ExecStart }));
      const rows = await db.readAll("test-session", "session-1");
      expect(rows[0].ts).toBe(1000);
      expect(rows[1].ts).toBe(2000);
    });

    it("scopes to the given name and sandboxId", async () => {
      await db.append(entry({ name: "session-a", sandboxId: "s1" }));
      await db.append(entry({ name: "session-b", sandboxId: "s2" }));
      expect(await db.readAll("session-a", "s1")).toHaveLength(1);
      expect(await db.readAll("session-b", "s2")).toHaveLength(1);
      expect(await db.readAll("session-a", "s2")).toHaveLength(0);
    });

    it("serialises and deserialises JSON payload", async () => {
      await db.append(entry({ payload: { key: "value", n: 42 } }));
      const rows = await db.readAll("test-session", "session-1");
      expect(rows[0].payload).toEqual({ key: "value", n: 42 });
    });

    it("preserves null payload as undefined", async () => {
      await db.append(entry({ payload: undefined }));
      const rows = await db.readAll("test-session", "session-1");
      expect(rows[0].payload).toBeUndefined();
    });

    it("preserves the branch field", async () => {
      await db.append(entry({ branch: 2 }));
      const rows = await db.readAll("test-session", "session-1");
      expect(rows[0].branch).toBe(2);
    });

    it("returns undefined branch when not set", async () => {
      await db.append(entry());
      const rows = await db.readAll("test-session", "session-1");
      expect(rows[0].branch).toBeUndefined();
    });
  });

  // ── lastCheckpoint ──────────────────────────────────────────────────────────

  describe("lastCheckpoint", () => {
    it("returns null when no checkpoint exists", async () => {
      expect(await db.lastCheckpoint("test-session", "session-1")).toBeNull();
    });

    it("returns the most recent checkpoint_created event", async () => {
      await db.append(
        entry({
          ts: 1000,
          event: LedgerEvent.CheckpointCreated,
          payload: { snapshotId: "snap-1" },
        }),
      );
      await db.append(
        entry({
          ts: 2000,
          event: LedgerEvent.CheckpointCreated,
          payload: { snapshotId: "snap-2" },
        }),
      );
      const cp = await db.lastCheckpoint("test-session", "session-1");
      if (!cp) throw new Error("expected a checkpoint");
      expect((cp.payload as { snapshotId: string }).snapshotId).toBe("snap-2");
    });

    it("ignores non-checkpoint events", async () => {
      await db.append(entry({ event: LedgerEvent.ExecStart }));
      expect(await db.lastCheckpoint("test-session", "session-1")).toBeNull();
    });
  });

  // ── session details ─────────────────────────────────────────────────────────

  async function seedSession(
    name: string,
    sandboxId: string,
    opts: { close?: boolean; execCount?: number; payload?: Record<string, unknown> } = {},
  ) {
    const ts = Date.now();
    await db.append(
      entry({
        name,
        sandboxId,
        ts,
        stepIndex: -1,
        event: LedgerEvent.SandboxCreated,
        payload: opts.payload,
      }),
    );
    for (let i = 0; i < (opts.execCount ?? 1); i++) {
      await db.append(
        entry({ name, sandboxId, ts: ts + i + 1, stepIndex: i, event: LedgerEvent.ExecComplete }),
      );
    }
    if (opts.close) {
      await db.append(
        entry({ name, sandboxId, ts: ts + 100, stepIndex: -1, event: LedgerEvent.SandboxClosed }),
      );
    }
  }

  describe("getSandboxDetails", () => {
    it("returns null for an unknown session", async () => {
      expect(await db.getSandboxDetails("x", "no-such-session")).toBeNull();
    });

    it("returns Completed status when sandbox_closed present", async () => {
      await seedSession("sb", "s1", { close: true, execCount: 2 });
      const d = await db.getSandboxDetails("sb", "s1");
      expect(d?.status).toBe(SandboxStatus.Completed);
      expect(d?.execCount).toBe(2);
    });

    it("returns Running when no sandbox_closed event", async () => {
      await seedSession("sb", "s1", { close: false });
      const d = await db.getSandboxDetails("sb", "s1");
      expect(d?.status).toBe(SandboxStatus.Running);
    });

    it("exposes sandboxId and name", async () => {
      await seedSession("my-sb", "abc-123", { close: true });
      const d = await db.getSandboxDetails("my-sb", "abc-123");
      expect(d?.sandboxId).toBe("abc-123");
      expect(d?.name).toBe("my-sb");
      expect(d?.runId).toBe("abc-123");
      expect((d as { workflowName?: unknown } | null)?.workflowName).toBeUndefined();
    });
  });

  describe("listSandboxDetails", () => {
    it("scopes to a single name", async () => {
      await seedSession("sb-a", "s1", { close: true });
      await seedSession("sb-b", "s2", { close: true });
      const results = await db.listSandboxDetails("sb-a");
      expect(results).toHaveLength(1);
      expect(results[0].name).toBe("sb-a");
    });

    it("filters by status", async () => {
      await seedSession("sb", "s1", { close: true });
      await seedSession("sb", "s2", { close: false });
      const completed = await db.listSandboxDetails("sb", { status: SandboxStatus.Completed });
      expect(completed).toHaveLength(1);
      expect(completed[0].sandboxId).toBe("s1");
    });

    it("respects the limit option", async () => {
      await seedSession("sb", "s1", { close: true });
      await seedSession("sb", "s2", { close: true });
      expect(await db.listSandboxDetails("sb", { limit: 1 })).toHaveLength(1);
    });
  });

  describe("listAllSandboxDetails", () => {
    it("returns sessions across all names", async () => {
      await seedSession("sb-a", "s1", { close: true });
      await seedSession("sb-b", "s2", { close: true });
      expect(await db.listAllSandboxDetails()).toHaveLength(2);
    });

    it("filters by status across names", async () => {
      await seedSession("sb-a", "s1", { close: true });
      await seedSession("sb-b", "s2", { close: false });
      const running = await db.listAllSandboxDetails({ status: SandboxStatus.Running });
      expect(running).toHaveLength(1);
      expect(running[0].name).toBe("sb-b");
    });

    it("exposes resourceId from the sandbox_created payload", async () => {
      await seedSession("sb-a", "s1", { payload: { resourceId: "user-1" } });
      await seedSession("sb-b", "s2", { payload: { resourceId: "user-2" } });
      const details = await db.listAllSandboxDetails();
      expect(details.find((d) => d.sandboxId === "s1")?.resourceId).toBe("user-1");
      expect(details.find((d) => d.sandboxId === "s2")?.resourceId).toBe("user-2");
    });

    it("exposes volumes from the sandbox_created payload, and none when it recorded none", async () => {
      const volumes = [{ name: "workspace", mountPath: "/workspace", claimName: "alineo-k-ws" }];
      await seedSession("sb-a", "s1", { payload: { volumes } });
      await seedSession("sb-b", "s2");
      const details = await db.listAllSandboxDetails();
      expect(details.find((d) => d.sandboxId === "s1")?.volumes).toEqual(volumes);
      expect(details.find((d) => d.sandboxId === "s2")?.volumes).toBeUndefined();
    });

    it("filters by resourceId across names", async () => {
      await seedSession("sb-a", "s1", { payload: { resourceId: "user-1" } });
      await seedSession("sb-b", "s2", { payload: { resourceId: "user-2" } });
      const scoped = await db.listAllSandboxDetails({ resourceId: "user-1" });
      expect(scoped).toHaveLength(1);
      expect(scoped[0].sandboxId).toBe("s1");
    });

    it("exposes teamId from the sandbox_created payload, alongside resourceId", async () => {
      await seedSession("sb-a", "s1", { payload: { resourceId: "support-bot", teamId: "acme" } });
      const details = await db.listAllSandboxDetails();
      expect(details[0].resourceId).toBe("support-bot");
      expect(details[0].teamId).toBe("acme");
    });

    it("filters by teamId, distinguishing sessions that share a resourceId across teams", async () => {
      // The exact collision this field exists to prevent: two teams' sessions both named
      // after the same resourceId, distinguishable only by teamId.
      await seedSession("sb-a", "s1", { payload: { resourceId: "support-bot", teamId: "acme" } });
      await seedSession("sb-b", "s2", { payload: { resourceId: "support-bot", teamId: "globex" } });
      const acme = await db.listAllSandboxDetails({ teamId: "acme" });
      expect(acme).toHaveLength(1);
      expect(acme[0].sandboxId).toBe("s1");
    });

    it("leaves teamId undefined for a session with no teamId in its payload", async () => {
      await seedSession("sb-a", "s1", { payload: { resourceId: "user-1" } });
      const details = await db.listAllSandboxDetails();
      expect(details[0].teamId).toBeUndefined();
    });
  });

  describe("deleteSandbox", () => {
    it("removes all entries for the session", async () => {
      await seedSession("sb", "s1", { close: true });
      await db.deleteSandbox("sb", "s1");
      expect(await db.readAll("sb", "s1")).toHaveLength(0);
      expect(await db.getSandboxDetails("sb", "s1")).toBeNull();
    });

    it("does not affect other sessions", async () => {
      await seedSession("sb", "s1", { close: true });
      await seedSession("sb", "s2", { close: true });
      await db.deleteSandbox("sb", "s1");
      expect(await db.getSandboxDetails("sb", "s2")).not.toBeNull();
    });
  });

  // ── environments ────────────────────────────────────────────────────────────

  describe("environments", () => {
    it("getEnvironment returns null for unknown name", async () => {
      expect(await db.getEnvironment("no-such")).toBeNull();
    });

    it("saveEnvironment + getEnvironment round-trips all fields", async () => {
      await db.saveEnvironment({
        name: "py",
        snapshotId: "snap-1",
        image: "debian:slim",
        builtAt: 1000,
      });
      const r = await db.getEnvironment("py");
      expect(r).toEqual({ name: "py", snapshotId: "snap-1", image: "debian:slim", builtAt: 1000 });
    });

    it("saveEnvironment upserts: second write updates the record", async () => {
      await db.saveEnvironment({
        name: "py",
        snapshotId: "snap-1",
        image: "debian:slim",
        builtAt: 1000,
      });
      await db.saveEnvironment({
        name: "py",
        snapshotId: "snap-2",
        image: "debian:slim",
        builtAt: 2000,
      });
      const r = await db.getEnvironment("py");
      expect(r?.snapshotId).toBe("snap-2");
      expect(r?.builtAt).toBe(2000);
    });

    it("deleteEnvironment removes the record", async () => {
      await db.saveEnvironment({
        name: "py",
        snapshotId: "snap-1",
        image: "debian:slim",
        builtAt: 1000,
      });
      await db.deleteEnvironment("py");
      expect(await db.getEnvironment("py")).toBeNull();
    });

    it("deleteEnvironment is a no-op for unknown name", async () => {
      // bun-types types `.resolves`/`.rejects` as Matchers<unknown>, whose assertion methods
      // return void — the actual async runtime behavior isn't reflected in the type.
      // eslint-disable-next-line typescript/await-thenable, typescript/no-confusing-void-expression
      await expect(db.deleteEnvironment("no-such")).resolves.toBeUndefined();
    });

    it("listEnvironments returns all records newest-first", async () => {
      await db.saveEnvironment({
        name: "py",
        snapshotId: "snap-1",
        image: "debian:slim",
        builtAt: 1000,
      });
      await db.saveEnvironment({
        name: "node",
        snapshotId: "snap-2",
        image: "node:22",
        builtAt: 2000,
      });
      const list = await db.listEnvironments();
      expect(list).toHaveLength(2);
      expect(list[0].name).toBe("node");
      expect(list[1].name).toBe("py");
    });

    it("listEnvironments returns empty array when no environments exist", async () => {
      expect(await db.listEnvironments()).toEqual([]);
    });

    it("deleteEnvironment does not affect other records", async () => {
      await db.saveEnvironment({
        name: "py",
        snapshotId: "snap-1",
        image: "debian:slim",
        builtAt: 1000,
      });
      await db.saveEnvironment({
        name: "node",
        snapshotId: "snap-2",
        image: "node:22",
        builtAt: 2000,
      });
      await db.deleteEnvironment("py");
      expect(await db.getEnvironment("node")).not.toBeNull();
    });
  });

  describe("constructor", () => {
    it("creates missing parent directories instead of throwing SQLITE_CANTOPEN", async () => {
      const root = join(tmpdir(), `alineo-sqlite-test-${Date.now()}`);
      const dir = join(root, "nested", "path");
      const dbPath = join(dir, "ledger.db");
      expect(existsSync(dir)).toBe(false);

      const nested = new SQLiteAdapter(dbPath);
      try {
        await nested.connect();
        await nested.append(entry());
        expect(await nested.readAll("test-session", "session-1")).toHaveLength(1);
        expect(existsSync(dbPath)).toBe(true);
      } finally {
        await nested.close();
        try {
          rmSync(root, { recursive: true, force: true });
        } catch (e) {
          // Don't throw from a finally block — that would silently replace any real
          // assertion failure from the try block above with this cleanup error instead.
          const code = (e as NodeJS.ErrnoException).code;
          if (code !== "EBUSY" && code !== "EPERM") {
            console.error("temp dir cleanup failed:", e);
          }
        }
      }
    });
  });
});

describe("SQLiteAdapter durability settings", () => {
  const path = join(tmpdir(), `alineo-sqlite-sync-${process.pid}.db`);

  afterEach(() => {
    for (const suffix of ["", "-wal", "-shm"]) rmSync(path + suffix, { force: true });
  });

  it("runs a file-backed ledger in WAL with synchronous = FULL", async () => {
    const adapter = new SQLiteAdapter(path);
    await adapter.connect();
    // The pragma is per-connection, so it has to be read on the adapter's own (private) one.
    const conn = adapter["db"];
    expect(conn.query("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    expect(conn.query("PRAGMA synchronous").get()).toEqual({ synchronous: 2 });
    await adapter.close();
  });
});

describe("SQLiteAdapter provider", () => {
  let db: SQLiteAdapter;

  beforeEach(async () => {
    db = new SQLiteAdapter(":memory:");
    await db.connect();
  });

  afterEach(async () => {
    await db.close();
  });

  describe("sandbox.created provider", () => {
    const created = (sandboxId: string, payload: Record<string, unknown>) =>
      entry({
        sandboxId,
        name: `s-${sandboxId}`,
        stepIndex: -1,
        event: LedgerEvent.SandboxCreated,
        payload: { sandboxId, runId: `run-${sandboxId}`, ...payload },
      });

    it("reads the provider recorded on sandbox.created", async () => {
      await db.append(created("a", { provider: "e2b" }));
      const details = await db.getSandboxDetails("s-a", "a");
      expect(details?.provider).toBe("e2b");
    });

    it("treats a row that recorded no provider as opensandbox, with no migration", async () => {
      await db.append(created("old", {}));
      const details = await db.getSandboxDetails("s-old", "old");
      expect(details?.provider).toBe("opensandbox");
    });

    it("filters a listing by provider, applying the default to old rows", async () => {
      await db.append(created("old", {}));
      await db.append(created("os", { provider: "opensandbox" }));
      await db.append(created("e2b", { provider: "e2b" }));

      const opensandbox = await db.listAllSandboxDetails({ provider: "opensandbox" });
      expect(opensandbox.map((d) => d.sandboxId).sort()).toEqual(["old", "os"]);

      const e2b = await db.listAllSandboxDetails({ provider: "e2b" });
      expect(e2b.map((d) => d.sandboxId)).toEqual(["e2b"]);
    });
  });
});
