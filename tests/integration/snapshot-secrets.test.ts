/**
 * Two agents with the same spec name and setup, started by different owners with different keys.
 * The second starts from the first one's setup snapshot and must not find its secrets there.
 *
 * Needs a live OpenSandbox. No model is called: every key is fake.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Alineo, AgentSnapshotStore, snapshotsPath } from "alineo";
import { SQLiteAdapter } from "@alineo-labs/sqlite";

const SERVER = process.env.OPEN_SANDBOX_URL ?? "http://localhost:8080";
const dir = mkdtempSync(join(tmpdir(), "alineo-snapshot-secrets-"));
const config = {
  adapterPath: join(dir, "ledger.db"),
  agentsDir: dir,
  provider: "opensandbox" as const,
  serverUrl: SERVER,
  apiKey: "",
  useServerProxy: process.env.OPEN_SANDBOX_SERVER_PROXY !== "false",
  defaults: { resources: { cpu: "1000m", memory: "2Gi" } },
};

afterAll(async () => {
  for (const r of await new AgentSnapshotStore(snapshotsPath(config.adapterPath)).list()) {
    await fetch(`${SERVER}/v1/snapshots/${r.snapshotId}`, { method: "DELETE" }).catch(() => {});
  }
  rmSync(dir, { recursive: true, force: true });
});

const start = (env: Record<string, string>, snapshotScope?: string) =>
  Alineo.start(
    {
      name: "snapshot-secrets",
      harness: "pi",
      harnessVersion: "1.2.0",
      provider: "nvidia",
      model: "nvidia/nemotron-3.5-lightning-30b-a3b",
      env,
      setup: [{ name: "reads env", run: 'printf %s "$SETUP_VALUE" > /setup-saw' }],
    },
    { adapter: new SQLiteAdapter(":memory:"), config, ...(snapshotScope ? { snapshotScope } : {}) },
  );

const environ = async (agent: Alineo) =>
  (await agent.sandbox.exec("cat /proc/1/environ /etc/alineo-env | tr '\\0' '\\n'")).stdout;

test("a later agent does not see the env of the one that built its snapshot", async () => {
  const first = await start({
    NVIDIA_API_KEY: "fake-first",
    FIRST_ONLY: "canary",
    SETUP_VALUE: "v",
  });
  try {
    expect(first.fromSnapshot).toBe(false);
    // Setup steps, and the agent itself, still get the env.
    expect(await first.sandbox.readFile("/setup-saw")).toBe("v");
    expect(await environ(first)).toContain("fake-first");
  } finally {
    await first.close();
  }

  const second = await start({ NVIDIA_API_KEY: "fake-second", SETUP_VALUE: "v" });
  try {
    expect(second.fromSnapshot).toBe(true);
    const env = await environ(second);
    expect(env).toContain("fake-second");
    expect(env).not.toContain("fake-first");
    expect(env).not.toContain("canary");
  } finally {
    await second.close();
  }

  const otherOwner = await start({ NVIDIA_API_KEY: "fake-third", SETUP_VALUE: "w" }, "other-owner");
  try {
    expect(otherOwner.fromSnapshot).toBe(false);
    expect(await otherOwner.sandbox.readFile("/setup-saw")).toBe("w");
  } finally {
    await otherOwner.close();
  }
}, 600_000);
