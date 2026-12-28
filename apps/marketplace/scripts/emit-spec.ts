#!/usr/bin/env bun
/**
 * Generate the public AgentSpec JSON Schema (`apps/marketplace/public/spec/agent.json`) directly
 * from the canonical Zod definition in `packages/schema/src/agent-spec.ts`.
 *
 * Imports the source file directly (not `@alineo-labs/schema`'s built `dist/` output) so this
 * generator works in clean checkouts and during `apps/marketplace` deployments even when workspace
 * packages have not been built yet.
 *
 * Usage:
 *   bun scripts/emit-spec.ts          # write public/spec/agent.json
 *   bun scripts/emit-spec.ts --check  # verify public/spec/agent.json is up to date without writing
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as z from "zod";
import { AgentSpecSchema } from "../../../packages/schema/src/agent-spec.ts";

export const AGENT_SPEC_SCHEMA_URL = "https://marketplace.alineo.tech/spec/agent.json";
export const AGENT_SPEC_SCHEMA_PATH = join(import.meta.dir, "..", "public", "spec", "agent.json");

export function agentSpecJsonSchema(): Record<string, unknown> {
  const { $schema, ...rest } = z.toJSONSchema(AgentSpecSchema, {
    io: "input",
    target: "draft-2020-12",
  }) as Record<string, unknown>;

  return {
    $schema: $schema ?? "https://json-schema.org/draft/2020-12/schema",
    $id: AGENT_SPEC_SCHEMA_URL,
    title: "AgentSpec",
    description:
      "JSON spec for an alineo agent, fetched by `alineo add` and run by `alineo`'s Alineo.start(). " +
      "Generated from AgentSpecSchema in packages/schema/src/agent-spec.ts. " +
      "Runtime validation via validateAgentSpec() remains authoritative for cross-field refinements " +
      "(conflicting harnessVersion/harness.version or provider/model.provider, and native providers for claude-code/codex). " +
      "See https://docs.alineo.tech/docs/cli/marketplace/schema for the full field reference.",
    ...rest,
  };
}

export function serializeAgentSpecJsonSchema(): string {
  return `${JSON.stringify(agentSpecJsonSchema(), null, 2)}\n`;
}

export function writeAgentSpecJsonSchema(outputPath = AGENT_SPEC_SCHEMA_PATH): void {
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, serializeAgentSpecJsonSchema(), "utf8");
}

export function checkAgentSpecJsonSchema(outputPath = AGENT_SPEC_SCHEMA_PATH): {
  upToDate: boolean;
  reason?: "missing" | "stale";
} {
  if (!existsSync(outputPath)) {
    return { upToDate: false, reason: "missing" };
  }
  const actual = readFileSync(outputPath, "utf8").replaceAll("\r\n", "\n");
  const expected = serializeAgentSpecJsonSchema();
  if (actual !== expected) {
    return { upToDate: false, reason: "stale" };
  }
  return { upToDate: true };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const checkOnly = args.includes("--check");
  const unknownArgs = args.filter((arg) => arg !== "--check");
  if (unknownArgs.length > 0) {
    console.error(`Unknown argument(s): ${unknownArgs.join(" ")}`);
    console.error("Usage: bun scripts/emit-spec.ts [--check]");
    process.exit(1);
  }

  if (checkOnly) {
    const result = checkAgentSpecJsonSchema();
    if (!result.upToDate) {
      const state = result.reason === "missing" ? "missing" : "out of date";
      console.error(
        `apps/marketplace/public/spec/agent.json is ${state}. ` +
          "Run 'bun run --cwd apps/marketplace spec' and commit the result.",
      );
      process.exit(1);
    }
    console.log("apps/marketplace/public/spec/agent.json is up to date.");
  } else {
    writeAgentSpecJsonSchema();
    console.log(`Generated ${AGENT_SPEC_SCHEMA_PATH}`);
  }
}
