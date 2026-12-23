import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentSnapshotStore,
  baseSnapshotName,
  computeBaseHash,
  computeSetupHash,
} from "../src/snapshots";

describe("AgentSnapshotStore provider scoping", () => {
  let dir: string;
  let path: string;
  let store: AgentSnapshotStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "alineo-snapshots-"));
    path = join(dir, "agent-snapshots.json");
    store = new AgentSnapshotStore(path);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("keeps the legacy key for OpenSandbox, so an existing file keeps working", async () => {
    writeFileSync(
      path,
      JSON.stringify({
        "root:c6ceedf9adda": {
          specName: "root",
          setupHash: "c6ceedf9adda",
          snapshotId: "snap-old",
          createdAt: 1,
        },
      }),
    );

    const record = await store.get("root", "c6ceedf9adda");
    expect(record?.snapshotId).toBe("snap-old");
  });

  it("saves an OpenSandbox record under the legacy key", async () => {
    await store.save({ specName: "root", setupHash: "h1", snapshotId: "s1", createdAt: 1 });
    const saved = JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>;
    expect(Object.keys(saved)).toEqual(["root:h1"]);
  });

  it("does not return one provider's snapshot to another", async () => {
    await store.save({
      specName: "root",
      setupHash: "h1",
      provider: "opensandbox",
      snapshotId: "os-snap",
      createdAt: 1,
    });

    expect(await store.get("root", "h1", "e2b")).toBeNull();
    expect((await store.get("root", "h1", "opensandbox"))?.snapshotId).toBe("os-snap");
  });

  it("saving for one provider does not delete another provider's record of the same spec", async () => {
    await store.save({
      specName: "root",
      setupHash: "h1",
      provider: "opensandbox",
      snapshotId: "os-snap",
      createdAt: 1,
    });
    await store.save({
      specName: "root",
      setupHash: "h1",
      provider: "e2b",
      snapshotId: "e2b-snap",
      createdAt: 2,
    });

    expect((await store.get("root", "h1", "opensandbox"))?.snapshotId).toBe("os-snap");
    expect((await store.get("root", "h1", "e2b"))?.snapshotId).toBe("e2b-snap");
  });

  it("still replaces a stale record of the same spec and provider", async () => {
    await store.save({ specName: "root", setupHash: "h1", snapshotId: "old", createdAt: 1 });
    await store.save({ specName: "root", setupHash: "h2", snapshotId: "new", createdAt: 2 });

    expect(await store.get("root", "h1")).toBeNull();
    expect((await store.get("root", "h2"))?.snapshotId).toBe("new");
  });
});

function concurrentStore(): AgentSnapshotStore {
  return new AgentSnapshotStore(join(mkdtempSync(join(tmpdir(), "snapshots-test-")), "s.json"));
}

const record = (specName: string, setupHash = "h1") => ({
  specName,
  setupHash,
  snapshotId: `snap-${specName}-${setupHash}`,
  createdAt: 1,
});

describe("AgentSnapshotStore concurrent writes", () => {
  it("keeps every record when several specs save at the same time", async () => {
    const s = concurrentStore();
    const names = Array.from({ length: 12 }, (_, i) => `spec-${i}`);

    await Promise.all(names.map((n) => s.save(record(n))));

    expect((await s.list()).map((r) => r.specName).sort()).toEqual([...names].sort());
  });

  it("a save and a delete racing do not lose the save", async () => {
    const s = concurrentStore();
    await s.save(record("old"));

    await Promise.all([s.delete("old"), s.save(record("new"))]);

    expect((await s.list()).map((r) => r.specName)).toEqual(["new"]);
  });

  it("replaces an older record for the same spec", async () => {
    const s = concurrentStore();
    await s.save(record("a", "h1"));
    await s.save(record("a", "h2"));

    expect((await s.list()).map((r) => r.setupHash)).toEqual(["h2"]);
  });

  it("keeps working after a write fails", async () => {
    const s = new AgentSnapshotStore("/proc/definitely/not/writable/s.json");
    // eslint-disable-next-line typescript/await-thenable, typescript/no-confusing-void-expression -- bun-types types `.rejects` as void
    await expect(s.save(record("a"))).rejects.toThrow();

    // The chain must not stay rejected: the next call still runs (and fails on its own merits).
    // eslint-disable-next-line typescript/await-thenable, typescript/no-confusing-void-expression -- bun-types types `.rejects` as void
    await expect(s.save(record("b"))).rejects.toThrow();
    expect(await s.get("a", "h1")).toBeNull();
  });
});

describe("AgentSnapshotStore scopes", () => {
  const path = () => join(mkdtempSync(join(tmpdir(), "snapshots-test-")), "s.json");

  it("does not return one scope's snapshot to another, or to an unscoped caller", async () => {
    const file = path();
    await new AgentSnapshotStore(file, "acme").save(record("root"));

    expect((await new AgentSnapshotStore(file, "acme").get("root", "h1"))?.snapshotId).toBe(
      "snap-root-h1",
    );
    expect(await new AgentSnapshotStore(file, "globex").get("root", "h1")).toBeNull();
    expect(await new AgentSnapshotStore(file).get("root", "h1")).toBeNull();
  });

  it("a spec name spelled like another scope's key does not reach its snapshot", async () => {
    const file = path();
    await new AgentSnapshotStore(file, "acme").save(record("root"));

    expect(await new AgentSnapshotStore(file).get("@acme:root", "h1")).toBeNull();
  });

  it("saving or deleting in one scope leaves the others alone", async () => {
    const file = path();
    const acme = new AgentSnapshotStore(file, "acme");
    const globex = new AgentSnapshotStore(file, "globex");
    await acme.save(record("root", "h1"));
    await globex.save(record("root", "h2"));
    await globex.delete("root");

    expect((await acme.get("root", "h1"))?.snapshotId).toBe("snap-root-h1");
    expect(await globex.get("root", "h2")).toBeNull();
  });
});

it("a snapshot taken before the env was kept out of it is not found again", () => {
  // The hash this spec had in those releases. Changing it back would bring their snapshots back.
  expect(computeSetupHash({ name: "root", harness: "pi", model: "m" })).not.toBe("c6ceedf9adda");
});

it("a snapshot without the spec's harness in it is not shared with agents that need it", () => {
  const spec = { name: "root", harness: "pi", model: "m" } as const;
  expect(computeSetupHash(spec, "caller")).not.toBe(computeSetupHash(spec));
  expect(computeSetupHash(spec, "pi")).toBe(computeSetupHash(spec));
});

describe("computeBaseHash", () => {
  const spec = { name: "a", harness: "claude-code", model: "m" } as const;

  it("ignores everything that runs on top of the base", () => {
    const other = {
      ...spec,
      name: "b",
      model: "other",
      packages: ["git"],
      setup: [{ name: "s", run: "echo hi" }],
    };
    expect(computeBaseHash(other)).toBe(computeBaseHash(spec));
  });

  it("changes with the harness and with its version", () => {
    expect(computeBaseHash({ ...spec, harness: "pi" })).not.toBe(computeBaseHash(spec));
    expect(computeBaseHash({ ...spec, harnessVersion: "1.2.3" })).not.toBe(computeBaseHash(spec));
    expect(computeBaseHash({ ...spec, harnessVersion: "latest" })).toBe(computeBaseHash(spec));
  });

  it("follows the harness that did the install, as the spec hash does", () => {
    expect(computeBaseHash(spec, "caller")).not.toBe(computeBaseHash(spec));
  });

  it("is never the hash of a spec", () => {
    expect(computeBaseHash(spec)).not.toBe(computeSetupHash(spec));
  });

  it("is stored under a name of its own, apart from spec names", async () => {
    const dir = mkdtempSync(join(tmpdir(), "alineo-base-"));
    try {
      const store = new AgentSnapshotStore(join(dir, "agent-snapshots.json"));
      const name = baseSnapshotName("claude-code");
      await store.save({ specName: name, setupHash: "h", snapshotId: "base-1", createdAt: 1 });
      await store.save({ specName: "a", setupHash: "h", snapshotId: "spec-1", createdAt: 1 });
      await store.delete("a");
      expect((await store.get(name, "h"))?.snapshotId).toBe("base-1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
