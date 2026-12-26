import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { AgentSpecSchema } from "../../../packages/schema/src/agent-spec.ts";
import { getAgentItems } from "../src/lib/agents";

const directory = join(import.meta.dir, "../public/agents");

describe("marketplace registry", () => {
  test("lists exactly the downloadable AgentSpec files with their byte digests", () => {
    const items = getAgentItems(directory);
    const filenames = readdirSync(directory).filter((name) => name.endsWith(".json")).sort();
    expect(items.map(({ slug }) => `${slug}.json`).sort()).toEqual(filenames);
    for (const item of items) {
      const filename = `${item.slug}.json`;
      const bytes = readFileSync(join(directory, filename));
      expect(item.path).toBe(`/agents/${filename}`);
      expect(item.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
      expect(item.spec).toEqual(JSON.parse(bytes.toString("utf8")));
    }
  });

  test("the auditor declares its Pi gate and model credential binding in the AgentSpec", () => {
    const raw = readFileSync(join(directory, "pr-security-auditor.json"), "utf8");
    const spec = AgentSpecSchema.parse(JSON.parse(raw));
    expect(spec.harness).toBe("pi");
    expect(spec.permissions).toEqual({
      default: "deny",
      restrictToTools: ["read"],
      rules: [{ tool: "read", pattern: "/workspace/pr-review-guide.md", action: "ask" }],
    });
    expect(spec.setup?.[0]?.run).toContain("/workspace/pr-review-guide.md");
    expect(spec.env?.REVIEW_MODEL_CREDENTIAL).toMatchObject({
      credential: "${GEMINI_API_KEY}",
      host: "generativelanguage.googleapis.com",
      injection: { type: "substitution", in: ["header"] },
    });
  });
});
