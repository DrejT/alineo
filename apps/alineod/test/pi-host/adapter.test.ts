import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createModels } from "@earendil-works/pi-ai";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type FauxResponseStep,
} from "@earendil-works/pi-ai/providers/faux";
import { normalizePermissions, type AgentSpec, type HarnessEvent } from "alineo";
import { defineHarnessContract } from "../../../../packages/agent/test/harness-contract/contract";
import { PiHostAdapter, type PiHostOptions } from "../../src/pi-host/adapter";
import { agentModels, selectModel } from "../../src/pi-host/models";
import { SessionStore } from "../../src/pi-host/storage";
import { LocalComputer, temporaryDirectory, until } from "./local-machine";

const dir = temporaryDirectory();
const store = new SessionStore(join(dir.path, "sessions.db"));
const adapters: PiHostAdapter[] = [];
afterAll(async () => {
  for (const adapter of adapters) await adapter.close();
  await store.close();
  dir.remove();
});

const call = (command: string, extra: object = {}) =>
  fauxAssistantMessage([fauxToolCall("bash", { command, ...extra })], { stopReason: "toolUse" });

let agents = 0;
function agent(steps: FauxResponseStep[], options: Partial<PiHostOptions> = {}) {
  const faux = fauxProvider({ provider: "faux", models: [{ id: "m" }] });
  faux.setResponses(steps);
  const models = createModels();
  models.setProvider(faux.provider);
  const computer = new LocalComputer();
  const all: PiHostOptions = {
    agentId: `a_test${agents++}`,
    store,
    computer,
    models,
    model: { provider: "faux", modelId: "m" },
    cwd: dir.path,
    ...options,
  };
  const adapter = new PiHostAdapter(all);
  adapters.push(adapter);
  /** The same agent in a new alineod: what the old one had in memory is gone. */
  const restart = async () => {
    await adapter.close();
    const next = new PiHostAdapter(all);
    adapters.push(next);
    return next;
  };
  return { adapter, computer, faux, restart, options: all };
}

const policy = (input: AgentSpec["permissions"]) => normalizePermissions(input);

function collect(stream: AsyncIterable<HarnessEvent>) {
  const events: HarnessEvent[] = [];
  const done = (async () => {
    for await (const event of stream) events.push(event);
    return events;
  })();
  const has = (type: HarnessEvent["type"]) => events.some((event) => event.type === type);
  return { events, done, has };
}

const textOf = (events: HarnessEvent[]) =>
  events.flatMap((event) => (event.type === "text" ? [event.text] : [])).join("");
const toolEnds = (events: HarnessEvent[]) =>
  events.flatMap((event) => (event.type === "tool_end" ? [event] : []));
const resultText = (event: { result: unknown }) => JSON.stringify(event.result);

defineHarnessContract({
  name: "pi-host",
  create: (scenario) => {
    switch (scenario.kind) {
      case "text":
        return Promise.resolve(agent([fauxAssistantMessage(scenario.text)]).adapter);
      case "tool":
        return Promise.resolve(
          agent([call(`echo ${scenario.result}`), fauxAssistantMessage("done")]).adapter,
        );
      case "hang":
        return Promise.resolve(agent([call("sleep 30")]).adapter);
      case "fail":
        return Promise.resolve(
          agent([fauxAssistantMessage("", { stopReason: "error", errorMessage: scenario.message })])
            .adapter,
        );
      case "permission":
        return Promise.resolve(
          agent([call("true"), fauxAssistantMessage("done")], { permissions: policy("ask") })
            .adapter,
        );
    }
  },
  expectedCapabilities: { steer: true, permissions: true, resume: true, followUp: false },
});

describe("PiHostAdapter", () => {
  it("never asks for a sandbox when no tool is called", async () => {
    const { adapter, computer } = agent([fauxAssistantMessage("hello")]);
    const events = await collect(adapter.runTurn({ message: "hi" })).done;
    expect(textOf(events)).toBe("hello");
    expect(computer.machines.length).toBe(0);
  });

  it("gives the events a Pi turn gives, each once and in order", async () => {
    const { adapter } = agent([call("echo out; echo err >&2"), fauxAssistantMessage("done")]);
    const events = await collect(adapter.runTurn({ message: "go" })).done;
    const order = events.map((e) => e.type).filter((t) => t !== "tool_update" && t !== "text");
    expect(order).toEqual([
      "run_start",
      "turn_start",
      "message_start",
      "message_end",
      "tool_start",
      "tool_end",
      "turn_end",
      "turn_start",
      "message_start",
      "message_end",
      "turn_end",
      "done",
    ]);
    const [end] = toolEnds(events);
    expect(resultText(end)).toContain("out");
    expect(resultText(end)).toContain("err");
    const last = events.at(-1);
    const { messages } = last?.raw as { messages: { role: string }[] };
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "toolResult", "assistant"]);
  });

  it("ends a turn with that turn's messages only, with what was steered in", async () => {
    const { adapter, computer } = agent([
      fauxAssistantMessage("first"),
      call("sleep 0.5"),
      fauxAssistantMessage("second"),
    ]);
    await collect(adapter.runTurn({ message: "one" })).done;
    const turn = collect(adapter.runTurn({ message: "two" }));
    await until("the command", () => computer.current?.commands.size === 1);
    await adapter.steer("and three");
    const { messages } = (await turn.done).at(-1)?.raw as {
      messages: { role: string; content: unknown }[];
    };
    expect(messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "toolResult",
      "user",
      "assistant",
    ]);
    expect(JSON.stringify(messages[0].content)).toContain("two");
    expect(JSON.stringify(messages[3].content)).toContain("and three");
  });

  it("reads, writes and edits files in the sandbox", async () => {
    const { adapter } = agent([
      fauxAssistantMessage([fauxToolCall("write", { path: "n/a.txt", content: "one two" })], {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage(
        [fauxToolCall("edit", { path: "n/a.txt", edits: [{ oldText: "two", newText: "2" }] })],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage([fauxToolCall("read", { path: "n/a.txt" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
    ]);
    const ends = toolEnds(await collect(adapter.runTurn({ message: "go" })).done);
    expect(ends.map((e) => [e.toolName, e.isError])).toEqual([
      ["write", false],
      ["edit", false],
      ["read", false],
    ]);
    expect(resultText(ends[2])).toContain("one 2");
    expect(readFileSync(join(dir.path, "n/a.txt"), "utf8")).toBe("one 2");
  });

  it("reports a failed command to the model and goes on", async () => {
    const { adapter } = agent([call("echo why; exit 3"), fauxAssistantMessage("I see")]);
    const events = await collect(adapter.runTurn({ message: "go" })).done;
    const [end] = toolEnds(events);
    expect(end.isError).toBe(true);
    expect(resultText(end)).toContain("why");
    expect(resultText(end)).toContain("exited with code 3");
    expect(events.at(-1)).toMatchObject({ type: "done", reason: "completed" });
  });

  it("stops the command in the sandbox on an abort", async () => {
    const { adapter, computer } = agent([call("sleep 30")]);
    const turn = collect(adapter.runTurn({ message: "go" }));
    await until("the command", () => computer.current?.commands.size === 1);
    await adapter.abort();
    expect((await turn.done).at(-1)).toMatchObject({ type: "done", reason: "aborted" });
    const [command] = computer.current?.commands.values() ?? [];
    expect(await command.process.exited).not.toBe(0);
  });

  it("tells the model when a command passes its timeout, and stops it", async () => {
    const { adapter, computer } = agent([
      call("echo begun; sleep 30", { timeout: 0.3 }),
      fauxAssistantMessage("ok"),
    ]);
    const [end] = toolEnds(await collect(adapter.runTurn({ message: "go" })).done);
    expect(end.isError).toBe(true);
    expect(resultText(end)).toContain("begun");
    expect(resultText(end)).toContain("timed out after 0.3 seconds");
    const [command] = computer.current?.commands.values() ?? [];
    expect(await command.process.exited).not.toBe(0);
  });

  it("takes a message into the turn that runs", async () => {
    const seen: string[] = [];
    const { adapter, computer } = agent([
      call("sleep 0.5"),
      (context) => {
        seen.push(JSON.stringify(context.messages));
        return fauxAssistantMessage("ok");
      },
    ]);
    const turn = collect(adapter.runTurn({ message: "go" }));
    await until("the command", () => computer.current?.commands.size === 1);
    await adapter.steer("use pnpm instead");
    await turn.done;
    expect(seen[0]).toContain("use pnpm instead");
  });

  it("remembers the conversation after a restart", async () => {
    const { adapter, restart, faux } = agent([fauxAssistantMessage("I will")]);
    await collect(adapter.runTurn({ message: "remember 41" })).done;
    const next = await restart();
    let asked = "";
    faux.setResponses([
      (context) => {
        asked = JSON.stringify(context.messages);
        return fauxAssistantMessage("41");
      },
    ]);
    await collect(next.runTurn({ message: "what was it?" })).done;
    expect(asked).toContain("remember 41");
    expect(asked).toContain("I will");
  });

  it("ends a turn with the model's error as Pi does, and can be asked again", async () => {
    const { adapter, faux } = agent([
      fauxAssistantMessage("", { stopReason: "error", errorMessage: "invalid api key" }),
    ]);
    const failed = await collect(adapter.runTurn({ message: "go" })).done;
    const messages = (failed.at(-1)?.raw as { messages: object[] }).messages;
    expect(messages.at(-1)).toMatchObject({
      role: "assistant",
      stopReason: "error",
      errorMessage: "invalid api key",
    });
    faux.setResponses([fauxAssistantMessage("back")]);
    expect(textOf(await collect(adapter.runTurn({ message: "again" })).done)).toBe("back");
  });
});

describe("PiHostAdapter, when alineod restarts during a turn", () => {
  it("reads on from a command that kept running, and never runs it twice", async () => {
    const file = join(dir.path, "once");
    const { adapter, computer, restart } = agent([
      call(`echo x >> ${file}; echo begin; sleep 1; echo end`),
      fauxAssistantMessage("finished"),
    ]);
    void collect(adapter.runTurn({ message: "go", turnId: "t1" }));
    await until("the command", () => existsSync(file));
    const next = await restart();
    expect(await next.isBusy()).toBe(true);

    const events = await collect(next.runTurn({ message: "go", turnId: "t1" })).done;
    const [end] = toolEnds(events);
    expect(resultText(end)).toContain("begin");
    expect(resultText(end)).toContain("end");
    expect(textOf(events)).toBe("finished");
    expect(readFileSync(file, "utf8")).toBe("x\n");
    expect(computer.current?.started.length).toBe(1);
    expect(await next.isBusy()).toBe(false);
  });

  it("gives the answer of a turn that had already ended", async () => {
    const { adapter, restart, faux } = agent([fauxAssistantMessage("the answer")]);
    await collect(adapter.runTurn({ message: "go", turnId: "t1" })).done;
    const next = await restart();
    const events = await collect(next.runTurn({ message: "go", turnId: "t1" })).done;
    const done = events.at(-1);
    expect(done).toMatchObject({ type: "done", reason: "completed" });
    expect(JSON.stringify(done?.raw)).toContain("the answer");
    expect(faux.state.callCount).toBe(1);
  });

  it("asks for the same permission again, and takes the answer", async () => {
    const { adapter, restart } = agent([call("echo allowed"), fauxAssistantMessage("ok")], {
      permissions: policy("ask"),
    });
    const before = collect(adapter.runTurn({ message: "go", turnId: "t1" }));
    await until("the request", () => before.has("permission_request"));
    const [first] = await adapter.listPendingPermissions();

    const next = await restart();
    const after = collect(next.runTurn({ message: "go", turnId: "t1" }));
    await until("the request", () => after.has("permission_request"));
    const [second] = await next.listPendingPermissions();
    expect(second.requestId).toBe(first.requestId);
    await next.resolvePermission(second.requestId, { kind: "once" });
    expect(resultText(toolEnds(await after.done)[0])).toContain("allowed");
  });
});

describe("PiHostAdapter, when the sandbox is lost", () => {
  it("tells the model, and works on in the new one", async () => {
    const { adapter, computer } = agent([
      call("echo begin; sleep 30"),
      call("echo second"),
      fauxAssistantMessage("ok"),
    ]);
    const turn = collect(adapter.runTurn({ message: "go" }));
    await until("the output", () => turn.has("tool_update"));
    await computer.current?.lose();
    const ends = toolEnds(await turn.done);
    expect(ends[0].isError).toBe(true);
    expect(resultText(ends[0])).toContain("sandbox was replaced");
    expect(resultText(ends[1])).toContain("second");
    expect(computer.machines.length).toBe(2);
  });
});

describe("PiHostAdapter, when paused", () => {
  it("asks the model nothing and leaves the pause out of a command's timeout", async () => {
    const { adapter, computer, faux } = agent([
      call("sleep 0.4; echo done", { timeout: 0.8 }),
      fauxAssistantMessage("ok"),
    ]);
    const turn = collect(adapter.runTurn({ message: "go" }));
    await until("the command", () => computer.current?.commands.size === 1);
    await adapter.gate.close();
    await Bun.sleep(1200);
    expect(faux.state.callCount).toBe(1);
    adapter.gate.open();
    const events = await turn.done;
    expect(toolEnds(events)[0].isError).toBe(false);
    expect(textOf(events)).toBe("ok");
  });

  it("can be stopped", async () => {
    const { adapter } = agent([fauxAssistantMessage("never")]);
    await adapter.gate.close();
    const turn = collect(adapter.runTurn({ message: "go" }));
    await until("the turn", () => turn.has("run_start"));
    await Bun.sleep(50);
    await adapter.abort();
    expect((await turn.done).at(-1)).toMatchObject({ type: "done", reason: "aborted" });
  });
});

describe("PiHostAdapter permissions", () => {
  it("blocks what the policy denies and hides tools it does not list", async () => {
    let offered = "";
    const { adapter } = agent(
      [
        (context) => {
          offered = JSON.stringify(context);
          return call("rm -rf x");
        },
        fauxAssistantMessage("ok"),
      ],
      {
        permissions: policy({
          default: "allow",
          rules: [{ tool: "bash", pattern: "rm *", action: "deny" }],
          restrictToTools: ["bash", "read"],
        }),
      },
    );
    const [end] = toolEnds(await collect(adapter.runTurn({ message: "go" })).done);
    expect(end.isError).toBe(true);
    expect(resultText(end)).toContain("policy denies");
    expect(offered).toContain('"name":"read"');
    expect(offered).not.toContain('"name":"write"');
  });

  it("passes the operator's reason for a refusal to the model", async () => {
    const { adapter, computer } = agent([call("echo no"), fauxAssistantMessage("ok")], {
      permissions: policy("ask"),
    });
    const turn = collect(adapter.runTurn({ message: "go" }));
    await until("the request", () => turn.has("permission_request"));
    const [request] = await adapter.listPendingPermissions();
    await adapter.resolvePermission(request.requestId, { kind: "reject", feedback: "use sed" });
    const [end] = toolEnds(await turn.done);
    expect(resultText(end)).toContain("use sed");
    expect(computer.machines.length).toBe(0);
  });

  it("limits a tool's rate", async () => {
    const { adapter } = agent([call("true"), call("true"), fauxAssistantMessage("ok")], {
      permissions: policy({
        default: "allow",
        rules: [{ tool: "bash", action: "rate_limit", limit: { count: 1, windowMs: 60_000 } }],
      }),
    });
    const ends = toolEnds(await collect(adapter.runTurn({ message: "go" })).done);
    expect(ends.map((e) => e.isError)).toEqual([false, true]);
    expect(resultText(ends[1])).toContain("Rate limit");
  });
});

describe("agentModels", () => {
  it("uses the spec's keys and never alineod's", async () => {
    const before = process.env.NVIDIA_API_KEY;
    process.env.NVIDIA_API_KEY = "alineods-own";
    try {
      expect(await agentModels({}).getAuth("nvidia")).toBeUndefined();
      const auth = await agentModels({ NVIDIA_API_KEY: "the-specs" }).getAuth("nvidia");
      expect(auth?.auth.apiKey).toBe("the-specs");
    } finally {
      if (before === undefined) delete process.env.NVIDIA_API_KEY;
      else process.env.NVIDIA_API_KEY = before;
    }
  });

  it("finds a listed model, adds one that is not listed, and refuses ambient providers", () => {
    const models = agentModels({});
    const known = models.getModels("nvidia")[0].id;
    expect(selectModel(models, { provider: "nvidia", model: known }).modelId).toBe(known);
    const added = selectModel(models, { provider: "nvidia", model: "nvidia/not-listed-yet" });
    expect(models.getModel(added.provider, added.modelId)?.baseUrl).toBe(
      models.getModels("nvidia")[0].baseUrl,
    );
    expect(() => selectModel(models, { provider: "amazon-bedrock", model: "x" })).toThrow(
      "not supported",
    );
    expect(() => selectModel(models, { provider: "nope", model: "x" })).toThrow("unknown");
  });
});
