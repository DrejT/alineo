import { describe, expect, it } from "bun:test";
import { HostAgent } from "../src/engine/host";

const spec = {
  harness: "claude-code",
  model: { provider: "anthropic", id: "claude-sonnet-5-6" },
  env: { ANTHROPIC_API_KEY: "sk-test" },
};

/** A host agent whose loop plays `events`, and whose sandbox has an egress gate that counts calls. */
function agentWith(events: Array<Record<string, unknown>>, fail = false) {
  const agent = new HostAgent({ agentId: "a_host_turn", runId: "r_x", spec });
  let ended = 0;
  (agent as unknown as { ws: { box: unknown } }).ws.box = {
    egressGate: {
      endTurn: () => {
        ended++;
        return Promise.resolve();
      },
    },
  };
  (agent.adapter as unknown as { runTurn: () => AsyncGenerator }).runTurn = async function* () {
    for (const e of events) yield e;
    if (fail) throw new Error("the loop broke");
  };
  return { agent, ended: () => ended };
}

describe("the end of a turn in a loop that runs in alineod", () => {
  it("reverts a host that was approved for this turn only", async () => {
    const { agent, ended } = agentWith([
      { type: "run_start" },
      { type: "done", reason: "completed", messages: [] },
    ]);
    for await (const _ of agent.prompt("go")) void _;
    expect(ended()).toBe(1);
  });

  it("does so when the turn throws, and when the reader stops early", async () => {
    const broken = agentWith([{ type: "run_start" }], true);
    await expect(
      (async () => {
        for await (const _ of broken.agent.prompt("go")) void _;
      })(),
    ).rejects.toThrow("the loop broke");
    expect(broken.ended()).toBe(1);

    const early = agentWith([{ type: "run_start" }, { type: "text", text: "x" }]);
    for await (const _ of early.agent.prompt("go")) break;
    expect(early.ended()).toBe(1);
  });
});

describe("a sandbox that a loop in alineod gets by fork", () => {
  const prepare = (agent: HostAgent, exec: (cmd: string) => unknown) =>
    (agent as unknown as { prepare: (box: unknown) => Promise<void> }).prepare({
      sandbox: { exec: async (cmd: string) => exec(cmd) },
    });

  it("loses the env file of the parent, with its agent token", async () => {
    const agent = new HostAgent({ agentId: "a_fork_env", runId: "r_x", spec });
    const ran: string[] = [];
    await prepare(agent, (cmd) => {
      ran.push(cmd);
      return { exitCode: 0, stdout: "", stderr: "" };
    });
    expect(ran.join("\n")).toContain("rm -f /etc/alineo-env");
  });

  it("fails the fork when the file cannot be removed", async () => {
    const agent = new HostAgent({ agentId: "a_fork_env2", runId: "r_x", spec });
    await expect(
      prepare(agent, () => ({ exitCode: 1, stdout: "", stderr: "read-only" })),
    ).rejects.toThrow("could not prepare");
  });
});
