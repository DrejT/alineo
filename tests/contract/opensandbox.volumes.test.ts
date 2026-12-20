import { afterAll, expect, it } from "bun:test";
import { OpenSandboxProvider, SandboxState } from "@alineo-labs/opensandbox";

/**
 * OpenSandbox only, not part of the provider contract: a `pvc` volume outlives the sandbox
 * that created it. Phase 2 of the durability plan (one workspace volume per agent, no per-turn
 * tarballs) depends on this. On the Docker runtime a `pvc` volume is a Docker named volume.
 *
 * Needs a live server, like `opensandbox.contract.test.ts`.
 */
const provider = new OpenSandboxProvider({
  baseUrl: process.env.OPEN_SANDBOX_URL ?? "http://127.0.0.1:8080",
  apiKey: process.env.OPEN_SANDBOX_API_KEY ?? "",
  useServerProxy: process.env.OPEN_SANDBOX_SERVER_PROXY !== "false",
});

const claimName = `alineo-contract-vol-${Date.now()}`;
const created: string[] = [];

async function startWithVolume(): Promise<string> {
  const sb = await provider.control.createSandbox({
    image: { uri: "python:3.11-slim" },
    entrypoint: ["sleep", "infinity"],
    timeout: 600,
    resourceLimits: { cpu: "500m", memory: "512Mi" },
    volumes: [
      {
        name: "workspace",
        mountPath: "/workspace",
        pvc: { claimName, createIfNotExists: true, deleteOnSandboxTermination: false },
      },
    ],
  });
  created.push(sb.id);
  const deadline = Date.now() + 120_000;
  while ((await provider.control.getSandbox(sb.id)).status.state !== SandboxState.Running) {
    if (Date.now() > deadline) throw new Error(`sandbox ${sb.id} never reached Running`);
    await Bun.sleep(1_000);
  }
  return sb.id;
}

async function run(sandboxId: string, command: string): Promise<string> {
  const exec = await provider.connectExec(sandboxId);
  let out = "";
  for await (const ev of exec.executeCommand({ command })) {
    if (ev.type === "stdout" && ev.text) out += ev.text;
  }
  return out;
}

afterAll(async () => {
  for (const id of created) await provider.deleteSandbox(id).catch(() => {});
  // The server does not delete a volume it was told to keep. Remove it here.
  await Bun.$`docker volume rm -f ${claimName}`.quiet().nothrow();
});

it("a pvc volume keeps its files after the sandbox that wrote them is deleted", async () => {
  const first = await startWithVolume();
  await run(first, "echo kept > /workspace/marker.txt");
  await provider.deleteSandbox(first);

  const second = await startWithVolume();
  expect(await run(second, "cat /workspace/marker.txt")).toBe("kept\n");
});
