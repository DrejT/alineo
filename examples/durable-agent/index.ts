/**
 * Durable agent — an agent's container is removed, and the agent comes back from its volumes.
 *
 * Shows, in order:
 *   1. A Pi agent with `"checkpoint": true` finishes a turn that writes a file. Its /workspace and
 *      its Pi session dir are persistent volumes, so both live outside the container.
 *   2. The container is removed with `docker rm -f`, as a reboot or a reaper would.
 *   3. `Alineo.resume()` finds the sandbox gone and provisions a new one with the same volumes.
 *      `agent.restore` is `{ fromVolumes: true }`.
 *   4. The same Pi session continues, and the agent can still read its file.
 *
 * The volumes outlive the agent. `alineo volumes prune` removes them once the agent is closed.
 *
 * Run:  cd examples/durable-agent && bun start
 * Needs: OpenSandbox running (`bunx alineo-cli init`), Docker, and NVIDIA_API_KEY in your environment.
 * Set NVIDIA_MODEL to use another model if your account no longer serves the default.
 */
import { Alineo } from "alineo";
import { SQLiteAdapter } from "@alineo-labs/sqlite";

const LEDGER = "./.alineo/ledger.db";
const adapter = new SQLiteAdapter(LEDGER);
const rule = (s: string) => console.log(`\n${"─".repeat(72)}\n${s}\n${"─".repeat(72)}`);

const spec = {
  name: "durable-agent",
  harness: "pi" as const,
  harnessVersion: "1.2.0",
  provider: "nvidia",
  model: process.env.NVIDIA_MODEL ?? "nvidia/nemotron-3.5-lightning-30b-a3b",
  env: { NVIDIA_API_KEY: "${NVIDIA_API_KEY}" },
  resources: { cpu: "1000m", memory: "2Gi" },
  checkpoint: true,
};

async function ask(agent: Alineo, text: string): Promise<string> {
  let out = "";
  for await (const ev of agent.prompt(text)) if (ev.type === "text") out += ev.text;
  return out.trim();
}

rule("1 · a turn that writes a file");
const agent = await Alineo.start(spec, { adapter });
const originalId = agent.sandboxId;
console.log(`sandbox: ${originalId}`);
console.log(`volumes: ${agent.volumes?.map((v) => `${v.claimName} at ${v.mountPath}`).join(", ")}`);
console.log(
  await ask(
    agent,
    "Use your bash tool to run `mkdir -p /workspace/work && echo durable > /workspace/work/note.txt`. " +
      "Then reply with exactly the word WRITTEN.",
  ),
);
const sessionBefore = (await agent.getState()).sessionId;
console.log(`pi session: ${sessionBefore}`);

rule("2 · remove the container (docker rm -f)");
const ids = Bun.spawnSync(["docker", "ps", "-aq", "--filter", `name=${originalId}`])
  .stdout.toString()
  .trim()
  .split("\n")
  .filter(Boolean);
Bun.spawnSync(["docker", "rm", "-f", ...ids]);
console.log(`removed ${ids.length} container(s) for ${originalId}`);

rule("3 · Alineo.resume() starts a new container on the same volumes");
const resumeStart = performance.now();
const restored = await Alineo.resume(originalId, { adapter, spec });
try {
  console.log(`resumed in:   ${Math.round(performance.now() - resumeStart)} ms`);
  console.log(`new sandbox:  ${restored.sandboxId}`);
  console.log(`restore:      ${JSON.stringify(restored.restore)}`);

  rule("4 · the same session continues");
  const sessionAfter = (await restored.getState()).sessionId;
  console.log(
    `pi session:   ${sessionAfter} (${sessionAfter === sessionBefore ? "same" : "DIFFERENT"})`,
  );
  console.log(
    await ask(
      restored,
      "Use your bash tool to run `cat /workspace/work/note.txt`. Reply with exactly what it printed.",
    ),
  );
} finally {
  await restored.close();
}
