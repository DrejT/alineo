/** Agent routes: spawn under a run, inspect, prompt, steer, pause/resume, stop. */
import { Elysia } from "elysia";
import {
  SpawnAgentBody,
  StopAgentBody,
  PermissionBody,
  PromptBody,
  SteerBody,
  ControlScopeBody,
  NotifyOnBody,
} from "../schema";
import { deliverPending, registerNotify, withInbox } from "../engine/notify";
import { inboxOf, getAgentRow } from "../state/projection";
import { parseBody, withTimeout } from "./http";
import { spawnAgent } from "../engine/spawn";
import { stopAgent, stopSubtree } from "../engine/lifecycle";
import { steerAgent, steerSubtree } from "../engine/steer";
import { pauseAgent, resumeAgent, pauseSubtree, resumeSubtree } from "../engine/pause";
import { driveTurn, isCatchingUp } from "../engine/stream";
import { get } from "../engine/registry";
import { getAgentView } from "../state/projection";
import { HttpError } from "../engine/errors";
import { buildTranscript } from "../engine/transcript";
import { actorOf, admitSpec, limitsFor } from "../access";
import { answerPermission } from "../engine/permission";

export const agentsRoutes = new Elysia()
  .post("/runs/:runId/agents", async ({ params, body, set, request }) => {
    const parsed = parseBody(SpawnAgentBody, body);
    const spec = admitSpec(request, parsed.spec);
    const check = await limitsFor(request);
    check({ runs: 0, agents: 1 }); // no `await` between this check and spawnAgent's synchronous emit
    set.status = 202; // async — the fork (and any waitFor hold) happens in the background
    return spawnAgent(params.runId, { ...parsed, spec }, actorOf(request));
  })

  .post("/agents/:agentId/permission", async ({ params, body, request }) => {
    const parsed = parseBody(PermissionBody, body);
    await answerPermission(params.agentId, parsed, actorOf(request));
    return { agentId: params.agentId, requestId: parsed.requestId };
  })

  .get("/agents/:agentId", async ({ params }) => {
    const view = getAgentView(params.agentId);
    if (!view) throw new HttpError(404, `no agent ${params.agentId}`, "AGENT_NOT_FOUND");
    const agent = get(params.agentId);
    // Skip the live fetch outright while paused (the bridge is frozen, this would just burn
    // the timeout below every time) — and bound it regardless, since "container reports
    // running" doesn't guarantee the bridge inside it is actually still responsive.
    const sessionStats =
      agent && view.state !== "paused"
        ? await withTimeout(agent.getSessionStats(), 2_000)
        : undefined;
    return { ...view, sessionStats };
  })

  .get("/agents/:agentId/transcript", ({ params, query }) => {
    if (!getAgentRow(params.agentId))
      throw new HttpError(404, `no agent ${params.agentId}`, "AGENT_NOT_FOUND");
    return buildTranscript(params.agentId, { full: query.full === "1" });
  })

  .post("/agents/:agentId/prompt", async ({ params, body }) => {
    const { text } = parseBody(PromptBody, body);
    if (!get(params.agentId))
      throw new HttpError(409, `agent ${params.agentId} is not live`, "AGENT_NOT_LIVE");
    // Pi is still working on a turn alineod stopped streaming — a new prompt would land in the
    // middle of it. Wait for that turn's result first.
    if (isCatchingUp(params.agentId)) {
      throw new HttpError(
        409,
        `agent ${params.agentId} is still finishing its previous turn`,
        "AGENT_BUSY",
      );
    }
    void driveTurn(params.agentId, withInbox(params.agentId, text));
    return new Response(null, { status: 202 });
  })

  .post("/agents/:agentId/steer", async ({ params, body }) => {
    const { message, scope, idempotencyKey } = parseBody(SteerBody, body);
    if (scope === "subtree") return steerSubtree(params.agentId, message);
    await steerAgent(params.agentId, message, { idempotencyKey });
    return new Response(null, { status: 202 });
  })

  .post("/agents/:agentId/pause", async ({ params, body }) => {
    const { scope, idempotencyKey } = parseBody(ControlScopeBody, body ?? {});
    if (scope === "subtree") return pauseSubtree(params.agentId);
    await pauseAgent(params.agentId, { idempotencyKey });
    return new Response(null, { status: 202 });
  })

  .post("/agents/:agentId/resume", async ({ params, body }) => {
    const { scope, idempotencyKey } = parseBody(ControlScopeBody, body ?? {});
    if (scope === "subtree") return resumeSubtree(params.agentId);
    await resumeAgent(params.agentId, { idempotencyKey });
    return new Response(null, { status: 202 });
  })

  .post("/agents/:agentId/stop", async ({ params, body }) => {
    const { mode, scope, idempotencyKey } = parseBody(StopAgentBody, body ?? {});
    if (scope === "subtree") return stopSubtree(params.agentId, mode);
    await stopAgent(params.agentId, mode, { idempotencyKey });
    return new Response(null, { status: 202 });
  })

  .post("/agents/:agentId/notify-on", ({ params, body }) => {
    const { agents, wake } = parseBody(NotifyOnBody, body);
    const row = getAgentRow(params.agentId);
    if (!row) throw new HttpError(404, `no agent ${params.agentId}`, "AGENT_NOT_FOUND");
    registerNotify(row.run_id, params.agentId, agents, wake ?? false);
    return { subscribed: agents, wake: wake ?? false };
  })

  .get("/agents/:agentId/inbox", ({ params }) => {
    if (!getAgentRow(params.agentId))
      throw new HttpError(404, `no agent ${params.agentId}`, "AGENT_NOT_FOUND");
    const items = inboxOf(params.agentId).map((i) => ({
      seq: i.seq,
      kind: i.kind,
      aboutAgentId: i.about_agent_id,
      outcome: i.outcome,
      resultRef: i.result_ref,
      excerpt: i.excerpt,
      again: i.again === 1,
      state: i.state,
      deliveredAs: i.delivered_as,
    }));
    return {
      agentId: params.agentId,
      pending: items.filter((i) => i.state === "pending"),
      delivered: items.filter((i) => i.state !== "pending"),
    };
  })

  .post("/agents/:agentId/inbox/deliver", async ({ params }) => {
    if (!getAgentRow(params.agentId))
      throw new HttpError(404, `no agent ${params.agentId}`, "AGENT_NOT_FOUND");
    return { delivery: await deliverPending(params.agentId, { wake: true }) };
  });
