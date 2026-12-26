import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { getAgentItems } from "../src/lib/agents";
import { agentPrompt, setupPrompt } from "../src/lib/prompt";

const items = getAgentItems(join(import.meta.dir, "../public/agents"));
const bySlug = (slug: string) => items.find((item) => item.slug === slug)!;

describe("agentPrompt", () => {
  test("a swarm runs through alineod and waits for the lead's result", () => {
    const prompt = agentPrompt(bySlug("pr-review-swarm"));
    expect(prompt).toContain("https://marketplace.alineo.tech/agents/pr-review-swarm.json");
    expect(prompt).toContain("POST http://127.0.0.1:4600/runs");
    expect(prompt).toContain("/result?wait=240");
    expect(prompt).toContain("DELETE http://127.0.0.1:4600/runs/<runId>");
    expect(prompt).toContain("up to 3 workers");
    expect(prompt).toContain("ANTHROPIC_API_KEY (Anthropic API key)");
    expect(prompt).toContain("Never print it");
  });

  test("a single agent runs with alineo start and names its keys", () => {
    const prompt = agentPrompt(bySlug("hello-agent"));
    expect(prompt).toContain("bunx alineo-cli start hello-agent.json --prompt");
    expect(prompt).toContain("GEMINI_API_KEY (Gemini API key)");
    expect(prompt).not.toContain("/runs");
  });

  test("every prompt shows the task first and stops on a failure", () => {
    for (const item of items) {
      const prompt = agentPrompt(item);
      expect(prompt).toContain(`Task to give it: ${item.examplePrompt}`);
      expect(prompt).toContain("ask whether I want to change it");
      expect(prompt).toContain("Do not work around it.");
    }
  });
});

test("setupPrompt lists every listing", () => {
  const prompt = setupPrompt(items);
  expect(prompt).toContain("bunx alineo-cli init");
  for (const item of items) expect(prompt).toContain(item.url);
});
