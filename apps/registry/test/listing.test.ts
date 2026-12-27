import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { accessOf, getAgentItems, kindLabel, needsOf, relatedTo } from "../src/lib/agents";
import { runSummary } from "../src/lib/sample-run";

describe("needsOf", () => {
  test("reads ${VAR} from plain values and from credential bindings, once each", () => {
    expect(
      needsOf({
        GEMINI_API_KEY: "placeholder",
        BINDING: { credential: "${GEMINI_API_KEY}", host: "example.com" },
        TOKEN: "${CLAUDE_CODE_OAUTH_TOKEN}",
        LITERAL: "no variable here",
      }),
    ).toEqual([
      { env: "CLAUDE_CODE_OAUTH_TOKEN", label: "Claude subscription token" },
      { env: "GEMINI_API_KEY", label: "Gemini API key" },
    ]);
  });

  test("falls back to the variable name and handles a missing env", () => {
    expect(needsOf({ X: "${MY_SERVICE_KEY}" })).toEqual([
      { env: "MY_SERVICE_KEY", label: "MY_SERVICE_KEY" },
    ]);
    expect(needsOf(undefined)).toEqual([]);
  });
});

describe("accessOf", () => {
  test("no policy means the harness defaults, shell included", () => {
    const access = accessOf(undefined);
    expect(access.tone).toBe("default");
    expect(access.details[0]).toContain("including the shell");
  });

  test("restrictToTools and rules read as plain sentences", () => {
    expect(
      accessOf({
        default: "deny",
        restrictToTools: ["read"],
        rules: [{ tool: "read", pattern: "/workspace/guide.md", action: "allow" }],
      }),
    ).toEqual({
      label: "Only read",
      tone: "restricted",
      details: [
        "Only these tools exist: read.",
        "Allowed: read /workspace/guide.md.",
        "Any other call is denied.",
      ],
    });
  });
});

describe("registry listings", () => {
  const items = getAgentItems(join(import.meta.dir, "../public/agents"));

  test("featured listings come first, and the swarm reports its agent limit", () => {
    expect(items.slice(0, 4).map((item) => item.slug)).toEqual([
      "pr-review-swarm",
      "repo-audit-swarm",
      "dependency-upgrade-swarm",
      "test-writer-swarm",
    ]);
    const swarm = items[0];
    expect(swarm.swarm).toEqual({ workers: 3 });
    expect(kindLabel(swarm)).toBe("Swarm · up to 4 agents");
    expect(swarm.needs.map((need) => need.env)).toEqual(["ANTHROPIC_API_KEY"]);
  });

  test("every listing has an example prompt for its run command", () => {
    for (const item of items) expect(item.examplePrompt).toBeTruthy();
  });

  test("the site lists only swarms, and the specs that docs link stay served", () => {
    const listed = items.filter((item) => item.listed);
    expect(listed.every((item) => item.swarm)).toBe(true);
    const unlisted = items.filter((item) => !item.listed).map((item) => item.slug);
    expect(unlisted.sort()).toEqual([
      "hello-agent",
      "pr-security-auditor",
      "python-data",
      "workspace-agent",
    ]);
  });
});

describe("listing pages", () => {
  const all = getAgentItems(join(import.meta.dir, "../public/agents"));
  const items = all.filter((item) => item.listed);
  const bySlug = (slug: string) => items.find((item) => item.slug === slug)!;

  test("every listing has a long-form page in src/listings", () => {
    for (const item of items) {
      expect(existsSync(join(import.meta.dir, `../src/listings/${item.slug}.md`))).toBe(true);
    }
  });

  test("related listings share a topic first, and never include the listing itself", () => {
    const related = relatedTo(bySlug("test-writer-swarm"), items).map((item) => item.slug);
    expect(related).toHaveLength(3);
    expect(related).not.toContain("test-writer-swarm");
    // Only the dependency upgrade swarm shares the "code" topic, so it comes first.
    expect(related).toEqual(["dependency-upgrade-swarm", "pr-review-swarm", "repo-audit-swarm"]);
  });

  test("an agent is related to other agents before swarms", () => {
    const related = relatedTo(
      all.find((item) => item.slug === "hello-agent")!,
      all,
    ).map((item) => item.slug);
    expect(related).toEqual(["pr-security-auditor", "python-data", "workspace-agent"]);
  });

  test("an agent is labelled as one agent", () => {
    expect(kindLabel(all.find((item) => item.slug === "hello-agent")!)).toBe("Agent");
  });

  test("a sample run reads as agents, time and cost", () => {
    const run = {
      date: "2026-12-27",
      input: "x",
      agents: 4,
      seconds: 348,
      costUsd: 0.355,
      outcome: "ok",
    };
    expect(runSummary(run)).toBe("4 agents · 6 min · $0.35");
    expect(runSummary({ ...run, agents: 1, seconds: 42 })).toBe("1 agent · 42 s · $0.35");
  });
});
