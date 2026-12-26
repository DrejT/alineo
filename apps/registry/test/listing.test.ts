import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { accessOf, getAgentItems, needsOf } from "../src/lib/agents";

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
      "site-audit-swarm",
      "research-swarm",
      "pr-security-auditor",
    ]);
    const swarm = items[0];
    expect(swarm.swarm).toEqual({ maxAgents: 4 });
    expect(swarm.needs.map((need) => need.env)).toEqual(["ANTHROPIC_API_KEY"]);
  });

  test("every listing has an example prompt for its run command", () => {
    for (const item of items) expect(item.examplePrompt).toBeTruthy();
  });
});
