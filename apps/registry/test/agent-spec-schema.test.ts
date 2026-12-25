import { describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentSpecSchema } from "../../../packages/schema/src/agent-spec.ts";
import {
  AGENT_SPEC_SCHEMA_PATH,
  AGENT_SPEC_SCHEMA_URL,
  agentSpecJsonSchema,
  checkAgentSpecJsonSchema,
  serializeAgentSpecJsonSchema,
  writeAgentSpecJsonSchema,
} from "../scripts/emit-spec.ts";

type JsonSchema = Record<string, unknown>;

function asObject(value: unknown, label: string): JsonSchema {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Expected JSON Schema object for ${label}`);
  }
  return value as JsonSchema;
}

describe("AgentSpec JSON Schema generator", () => {
  const serialized = serializeAgentSpecJsonSchema();
  const schema = JSON.parse(serialized) as JsonSchema;
  // The structural checks compare exact shapes, so they read the schema without its prose.
  // A property named `description` is an object, so it survives this.
  const shape = JSON.parse(serialized, (key, value: unknown) =>
    key === "description" && typeof value === "string" ? undefined : value,
  ) as JsonSchema;
  const props = asObject(shape.properties, "properties");

  test("emits valid JSON with expected draft, $id, title, and trailing newline", () => {
    expect(serialized.endsWith("\n")).toBe(true);
    expect(schema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
    expect(schema.$id).toBe(AGENT_SPEC_SCHEMA_URL);
    expect(schema.title).toBe("AgentSpec");
    expect(typeof schema.description).toBe("string");
    expect(schema.type).toBe("object");
  });

  test("requires exactly name, harness, and model", () => {
    expect(schema.required).toEqual(["name", "harness", "model"]);
    expect(schema.required).toContain("model");
  });

  test("reflects both string and object forms for harness", () => {
    const harness = asObject(props.harness, "properties.harness");
    const variants = harness.anyOf as JsonSchema[];
    expect(Array.isArray(variants)).toBe(true);
    expect(variants).toHaveLength(2);

    const stringVariant = variants[0]!;
    expect(stringVariant).toMatchObject({
      type: "string",
      enum: ["pi", "claude-code", "codex"],
    });

    const objectVariant = variants[1]!;
    expect(objectVariant.type).toBe("object");
    expect(objectVariant.required).toEqual(["id"]);
    const objProps = asObject(objectVariant.properties, "harness object properties");
    expect(objProps.id).toMatchObject({
      type: "string",
      enum: ["pi", "claude-code", "codex"],
    });
    expect(objProps.version).toMatchObject({ type: "string" });
    expect(objectVariant.additionalProperties).toBeUndefined();
  });

  test("reflects both string and object forms for model", () => {
    const model = asObject(props.model, "properties.model");
    const variants = model.anyOf as JsonSchema[];
    expect(Array.isArray(variants)).toBe(true);
    expect(variants).toHaveLength(2);

    expect(variants[0]).toMatchObject({ type: "string", minLength: 1 });
    expect(variants[1]).toMatchObject({
      type: "object",
      required: ["id"],
    });
    const objProps = asObject(variants[1]!.properties, "model object properties");
    expect(objProps.id).toMatchObject({ type: "string", minLength: 1 });
    expect(objProps.provider).toMatchObject({ type: "string" });
    expect(variants[1]!.additionalProperties).toBeUndefined();
  });

  test("reflects env string values and CredentialEnvBinding objects", () => {
    const env = asObject(props.env, "properties.env");
    expect(env.type).toBe("object");
    expect(env.propertyNames).toEqual({ type: "string" });
    const valueSchema = asObject(env.additionalProperties, "env.additionalProperties");
    const variants = valueSchema.anyOf as JsonSchema[];
    expect(variants).toHaveLength(2);
    expect(variants[0]).toEqual({ type: "string" });

    const binding = variants[1]!;
    expect(binding.required).toEqual(["credential", "host", "injection"]);
    expect(binding.additionalProperties).toEqual({});
    const bindingProps = asObject(binding.properties, "CredentialEnvBinding properties");
    expect(bindingProps.credential).toEqual({ type: "string" });
    expect(bindingProps.host).toEqual({ type: "string" });
    expect(bindingProps.pathPrefix).toEqual({ type: "string" });
    expect(bindingProps.approval).toEqual({ type: "string", const: "hold" });

    const injectionVariants = (asObject(bindingProps.injection, "injection").anyOf ??
      []) as JsonSchema[];
    expect(injectionVariants).toHaveLength(2);
    expect(injectionVariants[0]).toMatchObject({
      type: "object",
      required: ["type", "name"],
    });
    expect(asObject(injectionVariants[0]!.properties, "header injection").type).toEqual({
      type: "string",
      const: "header",
    });

    expect(injectionVariants[1]).toMatchObject({
      type: "object",
      required: ["type", "placeholder", "in"],
    });
    const subProps = asObject(injectionVariants[1]!.properties, "substitution injection");
    expect(subProps.type).toEqual({ type: "string", const: "substitution" });
    expect(subProps.in).toMatchObject({
      type: "array",
      minItems: 1,
      items: {
        type: "string",
        enum: ["path", "query", "header", "body"],
      },
    });
  });

  test("reflects permissions mode shorthand and PermissionPolicy object", () => {
    const permissions = asObject(props.permissions, "properties.permissions");
    const variants = permissions.anyOf as JsonSchema[];
    expect(variants).toHaveLength(2);
    expect(variants[0]).toEqual({
      type: "string",
      enum: ["auto", "ask", "readonly"],
    });

    const policy = variants[1]!;
    expect(policy.type).toBe("object");
    expect(policy.additionalProperties).toEqual({});
    const policyProps = asObject(policy.properties, "PermissionPolicy properties");
    expect(policyProps.default).toEqual({
      type: "string",
      enum: ["allow", "ask", "deny", "rate_limit", "classify"],
    });
    expect(policyProps.disabledTools).toEqual({ type: "array", items: { type: "string" } });
    expect(policyProps.restrictToTools).toEqual({ type: "array", items: { type: "string" } });
    expect(policyProps.inherited).toMatchObject({ type: "array" });

    const rule = asObject(asObject(policyProps.rules, "rules").items, "rules.items");
    expect(rule.required).toEqual(["tool", "action"]);
    expect(rule.additionalProperties).toEqual({});
    const ruleProps = asObject(rule.properties, "PermissionRule properties");
    const limit = asObject(ruleProps.limit, "rule.limit");
    expect(limit.required).toEqual(["count", "windowMs"]);
    const limitProps = asObject(limit.properties, "limit properties");
    expect(limitProps.count).toMatchObject({ type: "integer", exclusiveMinimum: 0 });
    expect(limitProps.windowMs).toMatchObject({ type: "integer", exclusiveMinimum: 0 });
  });

  test("reflects setup step fields and loose object behavior", () => {
    const setup = asObject(props.setup, "properties.setup");
    expect(setup.type).toBe("array");
    const step = asObject(setup.items, "setup.items");
    expect(step.required).toEqual(["name", "run"]);
    expect(step.additionalProperties).toEqual({});
    const stepProps = asObject(step.properties, "setup item properties");
    expect(stepProps.name).toEqual({ type: "string" });
    expect(stepProps.run).toEqual({ type: "string" });
    expect(stepProps.cwd).toEqual({ type: "string" });
  });

  test("reflects agent budgets, memory scope, failure policy, and checkpoint", () => {
    for (const field of ["spawnDepth", "maxAgents", "maxRetries", "maxConsecutiveFailures"]) {
      expect(props[field]).toMatchObject({
        type: "integer",
        minimum: 0,
      });
    }
    expect(props.onFailure).toEqual({
      type: "string",
      enum: ["ask", "retry", "fail"],
    });
    expect(props.checkpoint).toEqual({ type: "boolean" });
    expect(props.teamId).toEqual({ type: "string" });
    expect(props.resourceId).toEqual({ type: "string" });
  });

  test("preserves root loose behavior and matches Zod's non-strict object semantics", () => {
    expect(schema.additionalProperties).toEqual({});
    const resources = asObject(props.resources, "properties.resources");
    expect(resources.required).toEqual(["cpu", "memory"]);
    expect(resources.additionalProperties).toBeUndefined();
    expect(props.packages).toEqual({ type: "array", items: { type: "string" } });
    expect(props.metadata).toEqual({
      type: "object",
      propertyNames: { type: "string" },
      additionalProperties: { type: "string" },
    });
  });

  test("covers every field defined on AgentSpecSchema.shape", () => {
    expect(Object.keys(props).sort()).toEqual(Object.keys(AgentSpecSchema.shape).sort());
  });

  test("describes every property, so an editor can explain it on hover", () => {
    const undescribed: string[] = [];
    const walk = (node: unknown, path: string): void => {
      if (typeof node !== "object" || node === null) return;
      for (const [key, value] of Object.entries(node)) {
        if (key === "properties") {
          for (const [name, property] of Object.entries(value as Record<string, JsonSchema>)) {
            if (!property.description) undescribed.push(`${path}${name}`);
            walk(property, `${path}${name}.`);
          }
        } else walk(value, path);
      }
    };
    walk(schema, "");
    expect(undescribed).toEqual([]);
  });

  test("is deterministic across repeated calls", () => {
    expect(serializeAgentSpecJsonSchema()).toBe(serialized);
    expect(agentSpecJsonSchema()).toEqual(schema);
  });

  test("check mode detects stale and missing output without mutating disk", () => {
    const dir = mkdtempSync(join(tmpdir(), "alineo-registry-spec-"));
    try {
      const target = join(dir, "agent.json");
      expect(checkAgentSpecJsonSchema(target)).toEqual({ upToDate: false, reason: "missing" });

      writeAgentSpecJsonSchema(target);
      expect(checkAgentSpecJsonSchema(target)).toEqual({ upToDate: true });

      const staleContent = '{"stale": true}\n';
      writeFileSync(target, staleContent, "utf8");
      expect(checkAgentSpecJsonSchema(target)).toEqual({ upToDate: false, reason: "stale" });
      expect(readFileSync(target, "utf8")).toBe(staleContent);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("checked-in apps/registry/public/spec/agent.json matches generated output", () => {
    expect(checkAgentSpecJsonSchema(AGENT_SPEC_SCHEMA_PATH)).toEqual({ upToDate: true });
  });
});

describe("apps/registry/public/agents examples", () => {
  const agentsDir = join(import.meta.dir, "..", "public", "agents");
  const files = readdirSync(agentsDir)
    .filter((f) => f.endsWith(".json"))
    .sort();

  test("contains at least one example spec", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  for (const file of files) {
    test(`${file} validates against AgentSpecSchema`, () => {
      const spec = JSON.parse(readFileSync(join(agentsDir, file), "utf8")) as unknown;
      expect(() => AgentSpecSchema.parse(spec)).not.toThrow();
    });
  }
});
