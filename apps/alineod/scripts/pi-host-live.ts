/**
 * The pi-host loop against a live OpenSandbox: a real model turn, a restart of the loop while a
 * command runs, and a container that is removed while a command runs.
 *
 *   NVIDIA_API_KEY=... bun apps/alineod/scripts/pi-host-live.ts
 *
 * Needs `alineo init` (or another OpenSandbox on OPEN_SANDBOX_URL) and Docker on this host, for the
 * container removal. Every sandbox it makes is closed at the end.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { $ } from "bun";
import { isSandboxGone, type HarnessEvent } from "alineo";
import { Sandbox, type SandboxHandle } from "@alineo-labs/sandbox";
import { SQLiteAdapter } from "@alineo-labs/sqlite";
import { createModels } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { PiHostAdapter, type PiHostOptions } from "../src/pi-host/adapter";
import type { Computer, Machine } from "../src/pi-host/computer";
import { agentModels, selectModel } from "../src/pi-host/models";
import { SessionStore } from "../src/pi-host/storage";

const client = new Sandbox({
  baseUrl: process.env.OPEN_SANDBOX_URL ?? "http://localhost:8080",
  adapter: new SQLiteAdapter(":memory:"),
  useServerProxy: process.env.OPEN_SANDBOX_SERVER_PROXY !== "false",
});
const made: SandboxHandle[] = [];

/** A sandbox made on the first tool call, and again after the last one was removed. */
class LiveComputer implements Computer {
  current: SandboxHandle | undefined;
  private making: Promise<SandboxHandle> | undefined;

  machine(): Promise<Machine> {
    if (this.current) return Promise.resolve(this.current);
    this.making ??= client
      .sandbox({ image: "node:22", resources: { cpu: "500m", memory: "512Mi" } })
      .then(async (sb) => {
        made.push(sb);
        await sb.exec("mkdir -p /workspace");
        this.current = sb;
        this.making = undefined;
        return sb;
      });
    return this.making;
  }

  async isGone(machine: Machine): Promise<boolean> {
    try {
      await client.connect(machine.sandboxId, "pi-host-live");
      return false;
    } catch (err) {
      if (!isSandboxGone(err)) return false;
      if (this.current === machine) this.current = undefined;
      return true;
    }
  }
}

const dir = mkdtempSync(join(tmpdir(), "pi-host-live-"));
const store = new SessionStore(join(dir, "sessions.db"));
let agents = 0;
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, detail = "") => {
  results.push([name, ok, detail]);
  console.log(`${ok ? "pass" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};

function options(overrides: Partial<PiHostOptions>): PiHostOptions {
  const faux = fauxProvider({ provider: "faux", models: [{ id: "m" }] });
  const models = createModels();
  models.setProvider(faux.provider);
  return {
    agentId: `a_live${agents++}`,
    store,
    computer: new LiveComputer(),
    models,
    model: { provider: "faux", modelId: "m" },
    cwd: "/workspace",
    ...overrides,
  };
}

async function run(adapter: PiHostAdapter, message: string, turnId?: string) {
  const events: HarnessEvent[] = [];
  for await (const event of adapter.runTurn({ message, turnId })) events.push(event);
  return events;
}
const ends = (events: HarnessEvent[]) =>
  events.flatMap((e) => (e.type === "tool_end" ? [JSON.stringify(e.result)] : []));
const text = (events: HarnessEvent[]) =>
  events.flatMap((e) => (e.type === "text" ? [e.text] : [])).join("");

try {
  // 1. A real model writes and reads a file through the tools.
  const key = process.env.NVIDIA_API_KEY;
  if (key) {
    const models = agentModels({ NVIDIA_API_KEY: key });
    const model = selectModel(models, {
      provider: "nvidia",
      model: "nvidia/nemotron-3.5-lightning-30b-a3b",
    });
    const computer = new LiveComputer();
    const adapter = new PiHostAdapter(options({ models, model, computer }));
    const started = Date.now();
    const events = await run(
      adapter,
      "Use bash to run: echo pi-host-live > /workspace/proof.txt && cat /workspace/proof.txt. Then answer with the one word the file holds.",
    );
    const done = events.at(-1);
    const file = computer.current
      ? (await computer.current.exec("cat /workspace/proof.txt")).stdout
      : "";
    check(
      "a real model runs a command in the sandbox",
      done?.type === "done" && done.reason === "completed" && file.includes("pi-host-live"),
      `${Date.now() - started} ms, answer ${JSON.stringify(text(events).slice(0, 80))}`,
    );
    const env = computer.current ? (await computer.current.exec("env")).stdout : "";
    check("the model key is not in the sandbox", !env.includes(key));
    await adapter.close();
  } else {
    console.log("skip  a real model turn: NVIDIA_API_KEY is not set");
  }

  // 2. The loop restarts while a command runs. The command runs once, and its output is whole.
  {
    const computer = new LiveComputer();
    const faux = fauxProvider({ provider: "faux", models: [{ id: "m" }] });
    faux.setResponses([
      fauxAssistantMessage(
        [
          fauxToolCall("bash", {
            command: "echo x >> /workspace/runs; echo begin; sleep 4; echo end",
          }),
        ],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("finished"),
    ]);
    const models = createModels();
    models.setProvider(faux.provider);
    const opts = options({ computer, models });
    const first = new PiHostAdapter(opts);
    void run(first, "go", "t1");
    for (let i = 0; i < 300 && !computer.current; i++) await Bun.sleep(100);
    await Bun.sleep(1500);
    await first.close();
    const second = new PiHostAdapter(opts);
    const events = await run(second, "go", "t1");
    const runs = (await computer.current!.exec("cat /workspace/runs")).stdout.trim();
    const out = ends(events)[0] ?? "";
    check(
      "a restart reads on from a running command and does not run it again",
      runs === "x" && out.includes("begin") && out.includes("end") && text(events) === "finished",
      `runs=${JSON.stringify(runs)}`,
    );
    await second.close();
  }

  // 3. The container is removed while a command runs. The model is told, and the next tool call
  // gets a new sandbox.
  {
    const computer = new LiveComputer();
    const faux = fauxProvider({ provider: "faux", models: [{ id: "m" }] });
    faux.setResponses([
      fauxAssistantMessage([fauxToolCall("bash", { command: "echo begin; sleep 60" })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage([fauxToolCall("bash", { command: "hostname" })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage("ok"),
    ]);
    const models = createModels();
    models.setProvider(faux.provider);
    const adapter = new PiHostAdapter(options({ computer, models }));
    const turn = run(adapter, "go");
    for (let i = 0; i < 300 && !computer.current; i++) await Bun.sleep(100);
    await Bun.sleep(1500);
    const lost = computer.current!.sandboxId;
    await $`docker rm -f sandbox-${lost}`.quiet();
    const events = await turn;
    const [first, second] = ends(events);
    check(
      "a removed container is reported, and work goes on in a new one",
      (first ?? "").includes("sandbox was replaced") &&
        computer.current !== undefined &&
        computer.current.sandboxId !== lost &&
        !(second ?? "").includes("isError"),
      `second result ${(second ?? "").slice(0, 120)}`,
    );
    await adapter.close();
  }
} finally {
  for (const sb of made) await sb.close().catch(() => {});
  await store.close();
  rmSync(dir, { recursive: true, force: true });
}

const failed = results.filter(([, ok]) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
