/**
 * Integration test: an agent whose container is gone comes back with its workspace and harness
 * session, because both live on persistent volumes (`AgentSpec.checkpoint`).
 *
 * This is the durability roadmap's M3 claim ("resumable to the last completed turn") run against
 * a real OpenSandbox, with a real `docker rm -f` of the agent's container. The unit tests fake the
 * SDK, so only this one fails if the restore path breaks for real.
 *
 * No model key is needed. A restore does not call a model: it provisions a new container with the
 * same volumes and starts the bridge. The test plants files instead of running a turn.
 *
 * Requires OpenSandbox running (alineo init or uvx opensandbox-server) and Docker, because the
 * test removes the container the way a reboot or a reaper would, and removes the volumes after.
 *
 * Run with: bun test tests/integration/volumes-restore.test.ts --timeout 600000
 */
import { Alineo } from "alineo";
import { SQLiteAdapter } from "@alineo-labs/sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DATA = mkdtempSync(join(tmpdir(), "volumes-restore-"));
const LEDGER = join(DATA, "ledger.db");

// The spec needs a model, but no turn ever runs, so the key is a dummy.
const SPEC = {
  name: "volumes-restore-test",
  harness: "pi" as const,
  harnessVersion: "1.2.0",
  provider: "nvidia",
  model: "nvidia/nemotron-3.5-lightning-30b-a3b",
  env: { NVIDIA_API_KEY: "not-used-no-turn-runs" },
  resources: { cpu: "1000m", memory: "2Gi" },
  checkpoint: true,
};

const SESSION = "/root/.pi/agent/sessions/restore-test.jsonl";
const WORKSPACE_FILE = "/workspace/app/src/index.ts";
const WORKSPACE_DEP = "/workspace/app/node_modules/pkg/index.js";
const OUTSIDE = "/root/work/outside.txt";
const WORKSPACE_TEXT = `workspace-${crypto.randomUUID()}`;
const SESSION_TEXT = `{"type":"session","id":"${crypto.randomUUID()}"}`;

const adapter = new SQLiteAdapter(LEDGER);
const live: Alineo[] = [];
const volumes = new Set<string>();

function track(agent: Alineo): Alineo {
  live.push(agent);
  for (const v of agent.volumes ?? []) volumes.add(v.claimName);
  return agent;
}

/** `docker rm -f` the container behind a sandbox id. OpenSandbox names it after the id. */
function removeContainer(sandboxId: string): void {
  const ps = Bun.spawnSync(["docker", "ps", "-aq", "--filter", `name=${sandboxId}`]);
  const ids = ps.stdout.toString().trim().split("\n").filter(Boolean);
  if (ids.length === 0) throw new Error(`no container found for sandbox ${sandboxId}`);
  const rm = Bun.spawnSync(["docker", "rm", "-f", ...ids]);
  if (rm.exitCode !== 0) throw new Error(`docker rm -f failed: ${rm.stderr.toString()}`);
}

afterAll(async () => {
  for (const agent of live) await agent.close().catch(() => {});
  // OpenSandbox keeps a volume it was told to keep. Remove the ones this test made.
  for (const name of volumes) Bun.spawnSync(["docker", "volume", "rm", "-f", name]);
  rmSync(DATA, { recursive: true, force: true });
});

describe("restore from volumes after the container is removed", () => {
  let original: Alineo;
  let restored: Alineo;

  beforeAll(async () => {
    original = track(await Alineo.start(SPEC, { adapter }));

    await original.sandbox.exec(
      `mkdir -p /workspace/app/src /workspace/app/node_modules/pkg /root/work "$(dirname ${SESSION})"`,
    );
    await original.sandbox.writeFile(SESSION, SESSION_TEXT);
    await original.sandbox.writeFile(WORKSPACE_FILE, WORKSPACE_TEXT);
    await original.sandbox.writeFile(WORKSPACE_DEP, "dep");
    await original.sandbox.writeFile(OUTSIDE, "not on a volume");

    removeContainer(original.sandboxId);
    restored = track(await Alineo.resume(original.sandboxId, { adapter, spec: SPEC }));
  }, 600_000);

  test("the agent has two volumes: workspace and the Pi session dir", () => {
    expect(original.volumes?.map((v) => v.mountPath)).toEqual([
      "/workspace",
      "/root/.pi/agent/sessions",
    ]);
  });

  test("the agent comes back on a different container, with the same volumes", () => {
    expect(restored.sandboxId).not.toBe(original.sandboxId);
    expect(restored.restore).toEqual({ fromVolumes: true });
    expect(restored.volumes).toEqual(original.volumes);
  });

  test("the Pi session file comes back", async () => {
    expect((await restored.sandbox.readFile(SESSION)).trim()).toBe(SESSION_TEXT);
  }, 30_000);

  test("all of /workspace comes back, node_modules included", async () => {
    expect((await restored.sandbox.readFile(WORKSPACE_FILE)).trim()).toBe(WORKSPACE_TEXT);
    const dep = await restored.sandbox.exec(`test -e ${WORKSPACE_DEP}`, { strict: false });
    expect(dep.exitCode).toBe(0);
  }, 30_000);

  test("a file in /root outside the session dir is not kept", async () => {
    const { exitCode } = await restored.sandbox.exec(`test -e ${OUTSIDE}`, { strict: false });
    expect(exitCode).not.toBe(0);
  }, 30_000);

  test("the bridge is running on the restored session", async () => {
    expect(await restored.getState()).toBeDefined();
  }, 30_000);
});

describe("spawn from an agent with volumes", () => {
  test("the child has its own volumes and starts from the parent's /workspace", async () => {
    const parent = track(
      await Alineo.start({ ...SPEC, name: "volumes-spawn-parent" }, { adapter }),
    );
    await parent.sandbox.exec("mkdir -p /workspace/app");
    await parent.sandbox.writeFile("/workspace/app/parent.txt", WORKSPACE_TEXT);

    const started = performance.now();
    const childSpec = join(DATA, "child.json");
    await Bun.write(childSpec, JSON.stringify({ ...SPEC, name: "volumes-spawn-child" }));
    const child = track(await parent.spawn(childSpec, { spawnDepth: 1 }));
    console.log(`spawn with workspace copy: ${Math.round(performance.now() - started)} ms`);

    expect(child.volumes).toBeDefined();
    expect(child.volumes!.map((v) => v.claimName)).not.toEqual(
      parent.volumes!.map((v) => v.claimName),
    );
    expect((await child.sandbox.readFile("/workspace/app/parent.txt")).trim()).toBe(WORKSPACE_TEXT);

    // The child's writes stay in the child.
    await child.sandbox.writeFile("/workspace/app/child.txt", "child");
    const { exitCode } = await parent.sandbox.exec("test -e /workspace/app/child.txt", {
      strict: false,
    });
    expect(exitCode).not.toBe(0);
  }, 600_000);
});

describe("spawn from an agent that was reconnected", () => {
  // A process that restarts reconnects to its agents with `reattach()` or `resume()`. Both once
  // forgot the agent's volumes, so a fork after a restart did not copy /workspace to the child.
  for (const how of ["reattach", "resume"] as const) {
    test(`after ${how}(), the child still starts from the parent's /workspace`, async () => {
      const name = `volumes-${how}-parent`;
      const first = track(await Alineo.start({ ...SPEC, name }, { adapter }));
      await first.sandbox.exec("mkdir -p /workspace/app");
      await first.sandbox.writeFile("/workspace/app/parent.txt", WORKSPACE_TEXT);

      const again = track(
        how === "reattach"
          ? await Alineo.reattach(first.sandboxId, { spec: { ...SPEC, name }, adapter })
          : await Alineo.resume(first.sandboxId, { spec: { ...SPEC, name }, adapter }),
      );
      expect(again.volumes?.map((v) => v.claimName)).toEqual(
        first.volumes!.map((v) => v.claimName),
      );

      const childSpec = join(DATA, `child-${how}.json`);
      await Bun.write(childSpec, JSON.stringify({ ...SPEC, name: `volumes-${how}-child` }));
      const child = track(await again.spawn(childSpec, { spawnDepth: 1 }));
      expect((await child.sandbox.readFile("/workspace/app/parent.txt")).trim()).toBe(
        WORKSPACE_TEXT,
      );
    }, 600_000);
  }

  test("a reconnected child still copies its /workspace to a grandchild", async () => {
    // A spawned child is filed in the ledger under its fork's name, not its spec's name. The
    // reconnect knows only the spec, so it must find the child's volumes by sandbox id.
    const parent = track(
      await Alineo.start({ ...SPEC, name: "volumes-grand-parent" }, { adapter }),
    );
    const childSpec = { ...SPEC, name: "volumes-grand-child" };
    const childPath = join(DATA, "grand-child.json");
    await Bun.write(childPath, JSON.stringify(childSpec));
    const child = track(await parent.spawn(childPath, { spawnDepth: 2 }));
    await child.sandbox.exec("mkdir -p /workspace/app");
    await child.sandbox.writeFile("/workspace/app/child.txt", WORKSPACE_TEXT);

    const again = track(await Alineo.reattach(child.sandboxId, { spec: childSpec, adapter }));
    expect(again.volumes?.map((v) => v.claimName)).toEqual(child.volumes!.map((v) => v.claimName));

    const grandPath = join(DATA, "grand-grandchild.json");
    await Bun.write(grandPath, JSON.stringify({ ...SPEC, name: "volumes-grand-grandchild" }));
    const grandchild = track(await again.spawn(grandPath, { spawnDepth: 1 }));
    expect((await grandchild.sandbox.readFile("/workspace/app/child.txt")).trim()).toBe(
      WORKSPACE_TEXT,
    );
  }, 600_000);
});

describe("restore when the volumes are gone from the host", () => {
  test("comes back blank and says so, instead of claiming a restore", async () => {
    const spec = { ...SPEC, name: "volumes-restore-missing" };
    const agent = track(await Alineo.start(spec, { adapter }));
    await agent.sandbox.writeFile("/workspace/marker.txt", "x");
    removeContainer(agent.sandboxId);
    // What a new host looks like: the ledger names volumes that are not there.
    for (const v of agent.volumes!) Bun.spawnSync(["docker", "volume", "rm", "-f", v.claimName]);

    const restored = track(await Alineo.resume(agent.sandboxId, { adapter, spec }));
    expect(restored.restore).toEqual({ fromVolumes: false });
    const { exitCode } = await restored.sandbox.exec("test -f /workspace/marker.txt", {
      strict: false,
    });
    expect(exitCode).not.toBe(0);
  }, 600_000);
});

describe("restore without volumes", () => {
  test("comes back blank, on a different container, and says so", async () => {
    const spec = { ...SPEC, name: "volumes-restore-blank", checkpoint: undefined };
    const agent = track(await Alineo.start(spec, { adapter }));
    expect(agent.volumes).toBeUndefined();
    await agent.sandbox.exec("mkdir -p /workspace");
    await agent.sandbox.writeFile("/workspace/marker.txt", "x");
    removeContainer(agent.sandboxId);

    const restored = track(await Alineo.resume(agent.sandboxId, { adapter, spec }));
    expect(restored.sandboxId).not.toBe(agent.sandboxId);
    expect(restored.restore).toEqual({ fromVolumes: false });
    const { exitCode } = await restored.sandbox.exec("test -f /workspace/marker.txt", {
      strict: false,
    });
    expect(exitCode).not.toBe(0);
  }, 600_000);
});
