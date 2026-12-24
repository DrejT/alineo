import { afterAll, describe, expect, it } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { WORK_DIR } from "../../config";
import { ClaudeHostAdapter } from "../../src/claude-host/adapter";
import { HostAgent, isHost, loopFor } from "../../src/engine/host";
import { PiHostAdapter } from "../../src/pi-host/adapter";

const claude = {
  harness: "claude-code",
  model: { provider: "anthropic", id: "claude-sonnet-5-6" },
  env: { ANTHROPIC_API_KEY: "sk-test", GITHUB_TOKEN: "gh-test" },
};
const pi = { harness: "pi", model: "nvidia/some-model", env: { NVIDIA_API_KEY: "nv" } };

describe("which loop an agent gets", () => {
  const off = { loop: "sandbox", piLoop: "sandbox" } as const;

  it("keeps every loop in the sandbox by default", () => {
    expect(loopFor(claude, off)).toBe("sandbox");
    expect(loopFor(pi, off)).toBe("sandbox");
  });

  it("puts a Claude loop in alineod only for ALINEOD_LOOP=host", () => {
    expect(loopFor(claude, { loop: "host", piLoop: "sandbox" })).toBe("host");
    expect(loopFor(claude, { loop: "sandbox", piLoop: "host" })).toBe("sandbox");
  });

  it("keeps ALINEOD_PI_LOOP for Pi alone, and lets ALINEOD_LOOP cover Pi too", () => {
    expect(loopFor(pi, { loop: "sandbox", piLoop: "host" })).toBe("host");
    expect(loopFor(pi, { loop: "host", piLoop: "sandbox" })).toBe("host");
  });

  it("leaves a harness that has no loop in alineod where it is", () => {
    expect(loopFor({ harness: "codex" }, { loop: "host", piLoop: "host" })).toBe("sandbox");
  });
});

describe("HostAgent with a Claude spec", () => {
  const made: HostAgent[] = [];
  afterAll(async () => {
    for (const agent of made) await agent.close();
  });

  it("runs the Claude loop, and the Pi loop for a Pi spec", () => {
    const a = new HostAgent({ agentId: "a_claude_engine", runId: "r_x", spec: claude });
    made.push(a);
    expect(isHost(a)).toBe(true);
    expect(a.adapter).toBeInstanceOf(ClaudeHostAdapter);
    const b = new HostAgent({ agentId: "a_pi_engine", runId: "r_x", spec: pi });
    made.push(b);
    expect(b.adapter).toBeInstanceOf(PiHostAdapter);
  });

  it("has no sandbox and an empty result before its first turn", async () => {
    const a = new HostAgent({ agentId: "a_claude_idle", runId: "r_x", spec: claude });
    made.push(a);
    expect(a.sandboxId).toBeNull();
    expect(await a.getLastAssistantText()).toBeNull();
    expect(await a.isBusy()).toBe(false);
    expect(await a.getSessionStats()).toMatchObject({ totalMessages: 0, cost: 0 });
  });

  it("deletes its stored session when it is released", async () => {
    const a = new HostAgent({ agentId: "a_claude_drop", runId: "r_x", spec: claude });
    // Write the state the loop keeps, as a turn would.
    await a.adapter.close();
    const dir = join(WORK_DIR, "claude", "a_claude_drop");
    await Bun.write(join(dir, "state.json"), "{}");
    expect(existsSync(dir)).toBe(true);
    await a.close();
    expect(existsSync(dir)).toBe(false);
  });
});
