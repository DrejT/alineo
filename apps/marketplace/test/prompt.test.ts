import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { getAgentItems } from "../src/lib/agents";
import { agentPrompt, setupPrompt } from "../src/lib/prompt";

const items = getAgentItems(join(import.meta.dir, "../public/agents"));
const bySlug = (slug: string) => items.find((item) => item.slug === slug)!;

function numberedSteps(prompt: string): { number: number; text: string }[] {
  return prompt
    .split("\n")
    .map((line) => line.match(/^(\d+)\.\s+(.*)$/))
    .filter((match): match is RegExpMatchArray => match !== null)
    .map((match) => ({ number: Number(match[1]), text: match[2] }));
}

function expectConsecutiveSteps(steps: { number: number; text: string }[], expectedCount: number) {
  expect(steps.map((step) => step.number)).toEqual(
    Array.from({ length: expectedCount }, (_, index) => index + 1),
  );
}

describe("agentPrompt", () => {
  test("a swarm runs through alineod and waits for the lead's result", () => {
    const prompt = agentPrompt(bySlug("pr-review-swarm"));
    const steps = numberedSteps(prompt);
    expectConsecutiveSteps(steps, 8);
    expect(prompt).toContain("https://marketplace.alineo.tech/agents/pr-review-swarm.json");
    expect(steps[2].text).toContain("ANTHROPIC_API_KEY (Anthropic API key)");
    expect(steps[2].text).toContain("Do NOT ask me to paste the key into chat");
    expect(steps[2].text).toContain("docker rm -f alineo-alineod");
    expect(steps[2].text).toContain("Never print it");
    expect(steps[3].text).toContain("run `alineo init`");
    expect(steps[3].text).toContain(
      "forwards whichever supported model key env vars are set in this shell",
    );
    expect(steps[4].text).toContain("Do not change it.");
    expect(steps[5].text).toContain("POST http://127.0.0.1:4600/runs");
    expect(steps[6].text).toContain("/result?wait=240");
    expect(steps[6].text).toContain("up to 3 workers");
    expect(steps[7].text).toContain("DELETE http://127.0.0.1:4600/runs/<runId>");
  });

  test("a single agent runs with alineo start and names its keys", () => {
    const prompt = agentPrompt(bySlug("hello-agent"));
    const steps = numberedSteps(prompt);
    expectConsecutiveSteps(steps, 7);
    expect(steps[2].text).toContain("GEMINI_API_KEY (Gemini API key)");
    expect(steps[5].text).toContain("alineo start hello-agent.json --prompt");
    expect(prompt).not.toContain("/runs");
  });

  test("every prompt shows the task first and stops on a failure", () => {
    const sharedSetup = numberedSteps(setupPrompt(items));
    for (const item of items) {
      const prompt = agentPrompt(item);
      const steps = numberedSteps(prompt);
      expectConsecutiveSteps(steps, item.swarm ? 8 : 7);
      expect(prompt).toContain(`Task to give it: ${item.examplePrompt}`);
      expect(prompt).toContain("ask whether I want to change it");
      expect(prompt).toContain("Do not work around it.");
      expect(steps[0].text).toContain("npx -y skills add DrejT/alineo --skill alineo -g -y");
      expect(steps[1].text).toContain("alineo --version");
      expect(steps[1].text).toContain("npm install -g alineo-cli");
      expect(steps[1].text).toContain("npm install -g bun");
      expect(steps[0]).toEqual(sharedSetup[0]);
      expect(steps[1]).toEqual(sharedSetup[1]);
      expect(steps[3]).toEqual(sharedSetup[3]);
      if (item.needs.length) {
        expect(steps[2].text).toContain("Do NOT ask me to paste the key into chat");
        expect(steps[2].text).toContain("docker rm -f alineo-alineod");
        expect(steps[2].text).toContain("Never print it");
      } else {
        expect(steps[2].text).toBe("The spec needs no keys.");
      }
      expect(steps[4].text).toContain("Do not change it.");
    }
  });
});

test("setupPrompt lists every listing with consecutive ordered steps", () => {
  const prompt = setupPrompt(items);
  const steps = numberedSteps(prompt);
  expectConsecutiveSteps(steps, 6);
  expect(steps[0].text).toContain("skills add DrejT/alineo --skill alineo");
  expect(steps[1].text).toContain("alineo --version");
  expect(steps[2].text).toContain("Do NOT ask me to paste the key into chat");
  expect(steps[2].text).toContain("docker rm -f alineo-alineod");
  expect(steps[2].text).toContain("Never print it");
  expect(steps[3].text).toContain("run `alineo init`");
  expect(steps[3].text).toContain(
    "forwards whichever supported model key env vars are set in this shell",
  );
  expect(steps[4].text).toContain("curl -s http://127.0.0.1:4600/health");
  expect(steps[5].text).toContain("checking each spec's harness, model, and env");
  expect(steps[5].text).not.toContain("local copy");
  for (const item of items) expect(prompt).toContain(item.url);
});
