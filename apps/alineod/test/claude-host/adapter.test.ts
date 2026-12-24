import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { normalizePermissions, type HarnessEvent } from "alineo";
import { ClaudeHostAdapter, type ClaudeHostOptions } from "../../src/claude-host/adapter";
import { splitEnv } from "../../src/claude-host/env";
import { LocalComputer, temporaryDirectory, until } from "../pi-host/local-machine";
import { fakeSdk, finished, init, said, toolResult, toolUse, type Played } from "./fake-sdk";

const dir = temporaryDirectory();
afterAll(dir.remove);

let agents = 0;
function agent(
  scenario: (played: Played) => AsyncGenerator<import("alineo").SdkMessage, void>,
  options: Partial<ClaudeHostOptions> = {},
) {
  const id = `a_claude${agents++}`;
  const work = join(dir.path, `${id}-work`);
  mkdirSync(work, { recursive: true });
  const { sdk, calls } = fakeSdk(scenario);
  const adapter = new ClaudeHostAdapter({
    agentId: id,
    computer: new LocalComputer(),
    cwd: work,
    stateDir: join(dir.path, id),
    modelEnv: { ANTHROPIC_API_KEY: "sk-test" },
    sdk: () => Promise.resolve(sdk),
    ...options,
  });
  return { adapter, calls, work, id };
}

async function run(
  adapter: ClaudeHostAdapter,
  message = "go",
  turnId?: string,
): Promise<HarnessEvent[]> {
  const out: HarnessEvent[] = [];
  for await (const e of adapter.runTurn({ message, turnId })) out.push(e);
  return out;
}

const types = (events: HarnessEvent[]) => events.map((e) => e.type);

describe("ClaudeHostAdapter", () => {
  it("runs a tool in the sandbox and ends with one done", async () => {
    const { adapter } = agent(async function* (p) {
      yield init();
      yield toolUse("t1", "Bash", { command: "echo hello" });
      const r = await p.tool("Bash", { command: "echo hello" });
      yield toolResult("t1", r.text, r.isError);
      yield said("It said hello.");
      yield finished();
    });
    const events = await run(adapter);
    expect(types(events)).toEqual([
      "run_start",
      "message_start",
      "tool_start",
      "message_end",
      "tool_end",
      "message_start",
      "text",
      "message_end",
      "done",
    ]);
    expect(events.find((e) => e.type === "tool_end")).toMatchObject({
      toolName: "Bash",
      result: "hello",
      isError: false,
    });
    expect(events.at(-1)).toMatchObject({ type: "done", reason: "completed" });
    expect(await adapter.lastText()).toBe("It said hello.");
    expect(await adapter.messages()).toHaveLength(4);
  });

  it("reports a failed command to the model as an error with its exit code", async () => {
    const { adapter } = agent(async function* (p) {
      yield init();
      const r = await p.tool("Bash", { command: "echo no >&2; exit 3" });
      expect(r.isError).toBe(true);
      expect(r.text).toContain("no");
      expect(r.text).toContain("[exit code 3]");
      yield finished();
    });
    await run(adapter);
  });

  it("shows the model the end of a long output", async () => {
    const { adapter } = agent(async function* (p) {
      yield init();
      const r = await p.tool("Bash", { command: "seq 1 5000" });
      expect(r.isError).toBe(false);
      expect(r.text).toContain("[output cut");
      expect(r.text).toContain("5000");
      expect(r.text).not.toContain("\n1\n");
      yield finished();
    });
    await run(adapter);
  });

  it("ends a command that runs past its timeout", async () => {
    const { adapter } = agent(async function* (p) {
      yield init();
      const r = await p.tool("Bash", { command: "sleep 30", timeout: 200 });
      expect(r.isError).toBe(true);
      expect(r.text).toContain("timed out");
      yield finished();
    });
    await run(adapter);
  });

  it("reads, writes and edits files in the sandbox", async () => {
    const { adapter, work } = agent(async function* (p) {
      yield init();
      expect(
        (await p.tool("Write", { file_path: "a.txt", content: "one\ntwo\ntwo\n" })).isError,
      ).toBe(false);
      const read = await p.tool("Read", { file_path: "a.txt" });
      expect(read.text).toContain("     1\tone");
      const ambiguous = await p.tool("Edit", {
        file_path: "a.txt",
        old_string: "two",
        new_string: "2",
      });
      expect(ambiguous.isError).toBe(true);
      expect(ambiguous.text).toContain("matches 2 times");
      const edited = await p.tool("Edit", {
        file_path: "a.txt",
        old_string: "one",
        new_string: "1",
      });
      expect(edited.isError).toBe(false);
      const missing = await p.tool("Read", { file_path: "nope.txt" });
      expect(missing.isError).toBe(true);
      yield finished();
    });
    await run(adapter);
    expect(readFileSync(join(work, "a.txt"), "utf8")).toBe("1\ntwo\ntwo\n");
  });

  it("finds files and text with Glob and Grep", async () => {
    const { adapter } = agent(async function* (p) {
      yield init();
      await p.tool("Write", { file_path: "src/x.ts", content: "const needle = 1;\n" });
      await p.tool("Write", { file_path: "src/y.md", content: "hay\n" });
      const glob = await p.tool("Glob", { pattern: "*.ts" });
      expect(glob.text).toContain("src/x.ts");
      expect(glob.text).not.toContain("y.md");
      const grep = await p.tool("Grep", { pattern: "needle" });
      expect(grep.text).toContain("x.ts:1:const needle");
      yield finished();
    });
    await run(adapter);
  });

  it("gives the claude process only its model env, and none of alineod's own", async () => {
    process.env.ALINEOD_SECRET_FOR_TEST = "do-not-leak";
    const { adapter, calls, id } = agent(async function* () {
      yield init();
      yield finished();
    });
    await run(adapter);
    delete process.env.ALINEOD_SECRET_FOR_TEST;
    const { options } = calls[0]!;
    expect(options.env.ANTHROPIC_API_KEY).toBe("sk-test");
    expect(JSON.stringify(options.env)).not.toContain("do-not-leak");
    expect(Object.keys(options.env).sort()).toEqual(
      [
        "ANTHROPIC_API_KEY",
        "CLAUDE_CONFIG_DIR",
        "DISABLE_AUTOUPDATER",
        "DISABLE_TELEMETRY",
        "HOME",
        "PATH",
      ].sort(),
    );
    expect(options.env.HOME).toBe(join(dir.path, id, "home"));
    expect(options.cwd).toBe(join(dir.path, id, "cwd"));
    expect(options.tools).toEqual([]);
    expect(options.strictMcpConfig).toBe(true);
    expect(options.settingSources).toEqual([]);
  });

  it("refuses a tool that is not one of the sandbox's", async () => {
    const { adapter } = agent(async function* (p) {
      yield init();
      const r = await p.tool("WebFetch", { url: "http://example.com" });
      expect(r.isError).toBe(true);
      expect(r.text).toContain("not available");
      yield finished();
    });
    await run(adapter);
  });

  it("holds a call for the operator and runs it once answered", async () => {
    const { adapter } = agent(
      async function* (p) {
        yield init();
        const r = await p.tool("Bash", { command: "echo ok" });
        yield toolResult("t1", r.text, r.isError);
        yield finished();
      },
      { permissions: normalizePermissions({ mode: "ask" } as never) },
    );
    const turn = run(adapter);
    await until("the request", async () => (await adapter.listPendingPermissions()).length === 1);
    const [pending] = await adapter.listPendingPermissions();
    expect(pending).toMatchObject({ tool: "bash", target: "echo ok" });
    await adapter.resolvePermission(pending!.requestId, { kind: "once" });
    const events = await turn;
    expect(types(events)).toContain("permission_request");
    expect(types(events)).toContain("permission_resolved");
    expect(events.find((e) => e.type === "tool_end")).toMatchObject({ result: "ok" });
  });

  it("denies a call the operator declines", async () => {
    const { adapter } = agent(
      async function* (p) {
        yield init();
        const r = await p.tool("Bash", { command: "echo ok" });
        expect(r.isError).toBe(true);
        expect(r.text).toContain("declined");
        yield finished();
      },
      { permissions: normalizePermissions({ mode: "ask" } as never) },
    );
    const turn = run(adapter);
    await until("the request", async () => (await adapter.listPendingPermissions()).length === 1);
    const [pending] = await adapter.listPendingPermissions();
    await adapter.resolvePermission(pending!.requestId, { kind: "reject" });
    await turn;
  });

  it("ends an aborted turn with done aborted", async () => {
    const { adapter } = agent(async function* (p) {
      yield init();
      await new Promise((resolve) =>
        p.options.abortController.signal.addEventListener("abort", resolve),
      );
      throw new Error("aborted");
    });
    const turn = run(adapter);
    await until("the turn", () => adapter.isBusy());
    await Bun.sleep(20);
    await adapter.abort();
    const events = await turn;
    expect(events.at(-1)).toMatchObject({ type: "done", reason: "aborted" });
  });

  it("ends a failed turn with an error and one done", async () => {
    const { adapter } = agent(async function* () {
      yield init();
      throw new Error("model said no");
    });
    const events = await run(adapter);
    expect(types(events).slice(-2)).toEqual(["error", "done"]);
    expect(events.at(-1)).toMatchObject({ reason: "error" });
    expect(await adapter.messages()).toContainEqual(
      expect.objectContaining({ stopReason: "error", errorMessage: "model said no" }),
    );
  });

  it("refuses a second turn while one runs, and a steer", async () => {
    const { adapter } = agent(async function* (p) {
      yield init();
      await new Promise((resolve) =>
        p.options.abortController.signal.addEventListener("abort", resolve),
      );
      throw new Error("aborted");
    });
    const first = run(adapter);
    await until("the turn", () => adapter.isBusy());
    await expect(run(adapter)).rejects.toThrow("already running");
    await expect(adapter.steer()).rejects.toThrow("cannot take a message");
    await adapter.abort();
    await first;
  });

  it("resumes the session on the next turn, and keeps the cost", async () => {
    const { adapter, calls } = agent(async function* () {
      yield init("sess-9");
      yield {
        type: "result",
        subtype: "success",
        is_error: false,
        total_cost_usd: 0.25,
        usage: { input_tokens: 10, output_tokens: 5 },
      } as never;
    });
    await run(adapter);
    await run(adapter);
    expect(calls[0]!.options.resume).toBeUndefined();
    expect(calls[1]!.options.resume).toBe("sess-9");
    expect(await adapter.totals()).toEqual({
      cost: 0.5,
      tokens: { input: 20, output: 10, cacheRead: 0, cacheWrite: 0, total: 30 },
    });
  });

  it("reads on in a turn that a restart cut off", async () => {
    const stateDir = join(dir.path, "restart");
    const hang = async function* (p: Played): AsyncGenerator<import("alineo").SdkMessage, void> {
      yield init("sess-7");
      await new Promise((resolve) =>
        p.options.abortController.signal.addEventListener("abort", resolve),
      );
      throw new Error("aborted");
    };
    const first = agent(hang, { stateDir });
    const cut = run(first.adapter, "do the work", "turn-1");
    await until("the turn", () => first.adapter.isBusy());
    await Bun.sleep(20);
    // The daemon stops: the turn does not end, it is cut off.
    await first.adapter.close();
    await cut;
    expect(JSON.parse(readFileSync(join(stateDir, "state.json"), "utf8"))).toMatchObject({
      sessionId: "sess-7",
      turnId: "turn-1",
    });

    const second = agent(
      async function* () {
        yield init("sess-7");
        yield said("done now");
        yield finished();
      },
      { stateDir },
    );
    expect(await second.adapter.isBusy()).toBe(true);
    const events = await run(second.adapter, "do the work", "turn-1");
    expect(events.at(-1)).toMatchObject({ reason: "completed" });
    expect(second.calls[0]!.options.resume).toBe("sess-7");
    expect(second.calls[0]!.prompt).toContain("alineod restarted");
    expect(await second.adapter.isBusy()).toBe(false);
  });

  it("starts a new turn with its own message when the turn name is new", async () => {
    const { adapter, calls } = agent(async function* () {
      yield init();
      yield finished();
    });
    await run(adapter, "first", "t-a");
    await run(adapter, "second", "t-b");
    expect(calls.map((c) => c.prompt)).toEqual(["first", "second"]);
  });

  it("holds a turn for a paused agent until the resume", async () => {
    const { adapter, calls } = agent(async function* () {
      yield init();
      yield finished();
    });
    await adapter.gate.close();
    const turn = run(adapter);
    await Bun.sleep(50);
    expect(calls).toHaveLength(0);
    adapter.gate.open();
    await turn;
    expect(calls).toHaveLength(1);
  });

  it("makes its directories private to the agent", async () => {
    const { adapter, id } = agent(async function* () {
      yield init();
      yield finished();
    });
    await run(adapter);
    for (const sub of ["config", "home", "cwd"]) {
      expect(existsSync(join(dir.path, id, sub))).toBe(true);
    }
    await adapter.drop();
    expect(existsSync(join(dir.path, id))).toBe(false);
  });
});

describe("splitEnv", () => {
  it("keeps a copy of a model credential out of the sandbox's env, whatever the name", () => {
    const key = "sk-ant-api03-long-secret-value";
    const { command } = splitEnv({
      ANTHROPIC_API_KEY: key,
      X: key,
      Y: `Bearer ${key}`,
      GITHUB_TOKEN: "ghp_not_the_same",
    });
    expect(Object.keys(command)).toEqual(["GITHUB_TOKEN"]);
  });

  it("keeps model credentials out of the sandbox's env", () => {
    const { model, command } = splitEnv({
      ANTHROPIC_API_KEY: "a",
      CLAUDE_CODE_OAUTH_TOKEN: "b",
      AWS_SECRET_ACCESS_KEY: "c",
      GITHUB_TOKEN: "d",
      ALINEO_AGENT_TOKEN: "e",
    });
    expect(Object.keys(model).sort()).toEqual([
      "ANTHROPIC_API_KEY",
      "AWS_SECRET_ACCESS_KEY",
      "CLAUDE_CODE_OAUTH_TOKEN",
    ]);
    expect(Object.keys(command).sort()).toEqual(["ALINEO_AGENT_TOKEN", "GITHUB_TOKEN"]);
  });
});
