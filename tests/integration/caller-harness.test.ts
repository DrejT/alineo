/**
 * A program that runs the agent's loop itself, and uses the sandbox for its tools only. The SDK
 * must give it a sandbox with the spec's setup and volumes, with no Pi and no env in it, through
 * the whole lifecycle: start, spawn, reattach, and a container that is lost.
 *
 * Needs a live OpenSandbox. No model is called.
 */
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Alineo, AgentSnapshotStore, FakeHarness, snapshotsPath } from "alineo";
import { SQLiteAdapter } from "@alineo-labs/sqlite";

const SERVER = process.env.OPEN_SANDBOX_URL ?? "http://localhost:8080";
const dir = mkdtempSync(join(tmpdir(), "alineo-caller-harness-"));
const adapter = new SQLiteAdapter(":memory:");
const config = {
  adapterPath: join(dir, "ledger.db"),
  agentsDir: dir,
  provider: "opensandbox" as const,
  serverUrl: SERVER,
  apiKey: "",
  useServerProxy: process.env.OPEN_SANDBOX_SERVER_PROXY !== "false",
  defaults: { resources: { cpu: "500m", memory: "512Mi" } },
};
const spec = {
  name: "caller-harness",
  harness: "pi" as const,
  model: "m",
  checkpoint: true,
  env: { SOME_SECRET: "canary" },
  setup: [{ name: "tool", run: "echo ready > /setup-ran" }],
};

const open: Alineo[] = [];
const keep = (agent: Alineo) => {
  open.push(agent);
  return agent;
};
const harness = () => new FakeHarness({ kind: "text", text: "from the caller" });

const cleanUp = async () => {
  await Promise.all(open.map((agent) => agent.close().catch(() => {})));
  for (const { claimName } of open.flatMap((agent) => agent.volumes ?? [])) {
    Bun.spawnSync(["docker", "volume", "rm", "-f", claimName]);
  }
  for (const r of await new AgentSnapshotStore(snapshotsPath(config.adapterPath)).list()) {
    await fetch(`${SERVER}/v1/snapshots/${r.snapshotId}`, { method: "DELETE" }).catch(() => {});
  }
  rmSync(dir, { recursive: true, force: true });
};

const sh = async (agent: Alineo, cmd: string) =>
  (await agent.sandbox.exec(cmd, { strict: false })).stdout.trim();

const expectToolSandbox = async (agent: Alineo) => {
  expect(await sh(agent, "cat /setup-ran")).toBe("ready");
  expect(await sh(agent, "command -v pi; ls /alineo-bridge.js /etc/alineo-env 2>/dev/null")).toBe(
    "",
  );
  expect(await sh(agent, "cat /proc/*/environ | tr '\\0' '\\n' | grep canary")).toBe("");
};

async function lifecycle() {
  const own = harness();
  const agent = keep(await Alineo.start(spec, { adapter, config, harness: own }));
  expect(agent.adapter).toBe(own);
  await expectToolSandbox(agent);

  let text = "";
  for await (const ev of agent.prompt("hi")) if (ev.type === "text") text += ev.text;
  expect(text).toBe("from the caller");

  await agent.sandbox.writeFile("/workspace/note", "kept");

  const childPath = join(dir, "child.json");
  await Bun.write(childPath, JSON.stringify({ ...spec, name: "caller-harness-child" }));
  const child = keep(await agent.spawn(childPath, { spawnDepth: 1, harness: harness() }));
  await expectToolSandbox(child);
  expect(await sh(child, "cat /workspace/note")).toBe("kept");

  const again = await Alineo.reattach(agent.sandboxId, {
    adapter,
    spec,
    config,
    harness: harness(),
  });
  expect(again.sandboxId).toBe(agent.sandboxId);

  await fetch(`${SERVER}/v1/sandboxes/${agent.sandboxId}`, { method: "DELETE" });
  await Bun.sleep(3000);
  const replaced = keep(
    await Alineo.reattach(agent.sandboxId, { adapter, spec, config, harness: harness() }),
  );
  expect(replaced.sandboxId).not.toBe(agent.sandboxId);
  expect(replaced.restore?.fromVolumes).toBe(true);
  expect(await sh(replaced, "cat /workspace/note")).toBe("kept");
  await expectToolSandbox(replaced);
}

// Cleaned up in the test and not in a hook: closing the sandboxes can take longer than bun gives one.
test("a caller's harness gets a sandbox with no agent process in it", async () => {
  await lifecycle().finally(cleanUp);
}, 300_000);
