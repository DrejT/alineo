import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { getAgentItems } from "../src/lib/agents";
import { cloudGoal, cloudSwarm, exampleInput, leadTask } from "../src/lib/cloud";

const swarms = getAgentItems().filter((item) => item.listed && item.swarm);
const listingsDir = join(import.meta.dir, "..", "src", "listings");

describe("cloud goals", () => {
  test("every listed swarm has a cloud input label", () => {
    for (const item of swarms) {
      const md = readFileSync(join(listingsDir, `${item.slug}.md`), "utf8");
      expect(md).toMatch(/^---\ncloud:\n {2}inputLabel: ".+"\n/);
    }
  });

  test("no listing that is not a swarm asks for the cloud", () => {
    const swarmSlugs = new Set(swarms.map((s) => s.slug));
    for (const file of readdirSync(listingsDir)) {
      const md = readFileSync(join(listingsDir, file), "utf8");
      if (/^cloud:/m.test(md)) expect(swarmSlugs.has(file.replace(/\.md$/, ""))).toBe(true);
    }
  });

  for (const item of swarms) {
    test(`${item.slug}: the goal names only what the dashboard has`, () => {
      const goal = cloudSwarm(item, "x").goal;
      // The dashboard's master starts workers with `swarm spawn`. alineo's CLI and the spec's files are not there.
      expect(goal).not.toContain("alineo spawn");
      expect(goal).not.toContain("/opt/");
      expect(goal).not.toMatch(/\/tmp\/\w+\*\.json/);
      expect(goal).toContain('swarm spawn "worker"');
      expect(goal).toContain("swarm wait <id>");
      // The user's input goes in once, at the end, so the dashboard's replace cannot hit the task text.
      expect(goal.split("{input}").length).toBe(2);
      expect(goal.endsWith("{input}")).toBe(true);
      // Under the dashboard's 12,000-character limit, with room for the input.
      expect(goal.length).toBeLessThan(11_000);
      expect(cloudSwarm(item, "x").maxAgents).toBe(item.swarm!.workers + 1);
    });
  }

  test("a changed task fails the build instead of shipping a goal with alineo spawn", () => {
    expect(() => cloudGoal("No spawn block here. Read every /tmp/part*.json.")).toThrow(
      /spawn workers/,
    );
  });

  test("only a swarm whose setup writes TASK.md can run in the cloud", () => {
    expect(leadTask({ setup: [{ run: "echo hi" }] })).toBeNull();
    const agent = getAgentItems().find((item) => !item.swarm)!;
    expect(() => cloudSwarm(agent, "x")).toThrow(/only a swarm/);
  });

  test("the example input drops the TASK.md instruction", () => {
    expect(exampleInput("Follow /opt/research/TASK.md for this question: How?")).toBe("How?");
    expect(exampleInput("Follow /opt/audit/TASK.md for https://example.com")).toBe(
      "https://example.com",
    );
    expect(exampleInput(null)).toBeNull();
  });
});
