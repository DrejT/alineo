/**
 * Prompt, steer and stop an agent: shared by the operator API (`routes/agents.ts`) and the agent
 * API (`agent-api.ts`), so a parent agent controls its children with exactly the behaviour an
 * operator gets. The agent API mounts these behind a check that the target is below the caller.
 */
import { Elysia } from "elysia";
import { PromptBody, SteerBody, StopAgentBody } from "../schema";
import { promptWithInbox } from "../engine/notify";
import { parseBody } from "./http";
import { stopAgent, stopSubtree } from "../engine/lifecycle";
import { steerAgent, steerSubtree } from "../engine/steer";
import { isHost } from "../engine/host";
import { isCatchingUp, isTurnActive } from "../engine/stream";
import { get } from "../engine/registry";
import { HttpError } from "../engine/errors";

export const controlRoutes = new Elysia()
  .post("/agents/:agentId/prompt", async ({ params, body }) => {
    const { text } = parseBody(PromptBody, body);
    const agent = get(params.agentId);
    if (!agent) throw new HttpError(409, `agent ${params.agentId} is not live`, "AGENT_NOT_LIVE");
    // A loop in alineod runs one turn at a time. A second one would fail, and take the agent with it.
    // A loop in a sandbox queues the prompt in its bridge.
    if (isHost(agent) && isTurnActive(params.agentId)) {
      throw new HttpError(
        409,
        `agent ${params.agentId} is running a turn: steer it, or prompt again when it ends`,
        "AGENT_BUSY",
      );
    }
    // Pi is still working on a turn alineod stopped streaming — a new prompt would land in the
    // middle of it. Wait for that turn's result first.
    if (isCatchingUp(params.agentId)) {
      throw new HttpError(
        409,
        `agent ${params.agentId} is still finishing its previous turn`,
        "AGENT_BUSY",
      );
    }
    promptWithInbox(params.agentId, text);
    return new Response(null, { status: 202 });
  })

  .post("/agents/:agentId/steer", async ({ params, body }) => {
    const { message, scope, idempotencyKey } = parseBody(SteerBody, body);
    if (scope === "subtree") return steerSubtree(params.agentId, message);
    await steerAgent(params.agentId, message, { idempotencyKey });
    return new Response(null, { status: 202 });
  })

  .post("/agents/:agentId/stop", async ({ params, body }) => {
    const { mode, scope, idempotencyKey } = parseBody(StopAgentBody, body ?? {});
    if (scope === "subtree") return stopSubtree(params.agentId, mode);
    await stopAgent(params.agentId, mode, { idempotencyKey });
    return new Response(null, { status: 202 });
  });
