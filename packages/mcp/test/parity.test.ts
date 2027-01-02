/**
 * The MCP server must keep up with alineod. This reads the daemon's generated OpenAPI spec and
 * fails when an operation has no tool, or when a tool cannot set a query parameter or body field
 * its operation takes. A gap is allowed only with a reason written here.
 */
import { describe, expect, it } from "bun:test";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import openapi from "../../../apps/alineod/spec/openapi.json" with { type: "json" };
import { buildServer } from "../src/server.js";
import { stubFetch } from "./fetch-stub.js";

/** operationId → the tool that calls it. */
const TOOLS: Record<string, string> = {
  createRun: "run_start",
  listRuns: "run_list",
  getRunTree: "run_get",
  deleteRun: "run_stop",
  streamRunEvents: "run_watch",
  spawnAgent: "agent_spawn",
  getAgent: "agent_get",
  promptAgent: "agent_prompt",
  steerAgent: "agent_steer",
  answerPermission: "permission_answer",
  pauseAgent: "agent_pause",
  resumeAgent: "agent_resume",
  stopAgent: "agent_stop",
  awaitAgentQuiescent: "agent_await",
  awaitRun: "run_await",
  subscribeAgentNotifications: "notify_add",
  getAgentInbox: "inbox_list",
  deliverAgentInbox: "inbox_deliver",
  listBoardPosts: "board_list",
  createBoardPost: "board_post",
  getBoardPost: "board_get",
  addTask: "task_add",
  listTasks: "task_list",
  getTask: "task_get",
  releaseTask: "task_release",
  listAgentMemory: "memory_list",
  getAgentMemoryValue: "memory_get",
  setAgentMemoryValue: "memory_set",
  deleteAgentMemoryValue: "memory_remove",
  addAgentFact: "fact_add",
  recallAgentFacts: "fact_list",
  compactAgentFacts: "compaction_start",
  getAgentTranscript: "transcript_get",
  getAgentResult: "result_get",
  createTrigger: "trigger_add",
  listTriggers: "trigger_list",
  getTrigger: "trigger_get",
  deleteTrigger: "trigger_remove",
  pauseTrigger: "trigger_pause",
  resumeTrigger: "trigger_resume",
  fireTrigger: "trigger_fire",
};

const NO_TOOL: Record<string, string> = {
  getHealth: "every tool already fails with a clear message when alineod is down",
  listBoardAgents: "run_get already returns every agent of the run",
  streamTriggerEvents: "trigger_get returns the recent fires and skips, with their reasons",
  receiveWebhook: "the sending service calls it with the secret URL; an operator has no use for it",
};

/** Fields a tool takes under another name. */
const RENAMED: Record<string, string> = { wait: "waitSeconds" };

const NO_ARGUMENT: Record<string, string> = {
  "createRun.useActiveRsiPrompt": "only the local operator selects registry prompts",
  "awaitAgentQuiescent.scope": "agent_await always waits for the subtree, the only scope there is",
};

interface Operation {
  operationId: string;
  "x-local-only"?: boolean;
  parameters?: Array<{ name: string; in: string }>;
  requestBody?: {
    content: Record<
      string,
      { schema: { properties?: Record<string, unknown>; oneOf?: unknown[] } }
    >;
  };
}

// The JSON's inferred type is one literal per route; `Operation` is what this test reads of each.
const paths: Record<string, Record<string, Operation>> = openapi.paths;
const operations = Object.values(paths).flatMap((path) => Object.values(path));

async function toolArguments(): Promise<Map<string, string[]>> {
  const server = buildServer({
    fetchImpl: stubFetch(async () => new Response(null, { status: 204 })),
  });
  const client = new Client({ name: "parity", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  const { tools } = await client.listTools();
  await client.close();
  return new Map(tools.map((t) => [t.name, Object.keys(t.inputSchema.properties ?? {})]));
}

describe("alineo-mcp covers alineod", () => {
  it("has a tool, or a reason, for every operation", () => {
    const uncovered = operations
      // Local operator controls must not become tools available to hosted agents.
      .filter((op) => !op["x-local-only"])
      .map((op) => op.operationId)
      .filter((id) => !TOOLS[id] && !NO_TOOL[id]);
    expect(uncovered).toEqual([]);
  });

  it("lets a tool set everything its operation takes", async () => {
    const args = await toolArguments();
    const missing: string[] = [];
    for (const op of operations) {
      const tool = TOOLS[op.operationId];
      if (op["x-local-only"]) expect(tool).toBeUndefined();
      if (!tool) continue;
      const names = args.get(tool);
      if (!names) {
        missing.push(`${tool} is not registered`);
        continue;
      }
      const fields = [
        ...(op.parameters ?? []).map((p) => p.name),
        ...Object.keys(op.requestBody?.content["application/json"]?.schema.properties ?? {}),
      ];
      for (const field of fields) {
        if (NO_ARGUMENT[`${op.operationId}.${field}`]) continue;
        if (!names.includes(field) && !names.includes(RENAMED[field] ?? field)) {
          missing.push(`${tool}.${field}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
