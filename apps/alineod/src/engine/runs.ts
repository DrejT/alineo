/**
 * `POST /runs` — create a run: register the root agent immediately, provision it (sandbox
 * fork/install/checkpoint) in the background, drive the first turn once it's ready.
 *
 * Async by design (Track A hardening, 2026-09-11): `Alineo.start()` on a cold spec takes from about
 * a minute to nearly three (72-165 s measured on a one-vCPU VPS with a small spec's setup steps).
 * Blocking the HTTP request for that made every client either time out or hold a connection
 * for a minute+. The route now returns 202 the instant the row exists in the projection; the
 * caller polls `GET /runs/:id` or `GET /agents/:id` (state "provisioning" → "running"/"failed")
 * or watches `GET /runs/:id/events`.
 */
import type { CreateRunBody } from "../schema";
import { newRunId, newAgentId } from "../ids";
import { register } from "./registry";
import { sdkStart } from "./sdk";
import { emit } from "./emit";
import { promptWithInbox } from "./notify";
import { acquireAdmission } from "./admission";
import { providerOf, errorFields } from "../util";
import { getAgentRow, getRun, getRunRoot } from "../state/projection";
import { HostAgent, loopFor } from "./host";
import { withAgentIdentity } from "./agent-token";

export interface CreateRunResult {
  runId: string;
  rootAgentId: string;
  /** Always "provisioning" at return time — poll for the real state. */
  state: string;
}

export interface CreateRunOptions {
  /**
   * The run id to use instead of a new one. A trigger derives it from the fire, so a repeated
   * call after a crash names the same run. When a run with this id exists, `createRun` returns it
   * and records nothing.
   */
  runId?: string;
  /** The trigger that started the run, recorded on `run.started`. */
  triggerId?: string;
}

export function createRun(
  body: CreateRunBody,
  tenantId: string | null = null,
  actor: string | null = null,
  options: CreateRunOptions = {},
): CreateRunResult {
  if (options.runId !== undefined && getRun(options.runId)) {
    const root = getRunRoot(options.runId);
    return {
      runId: options.runId,
      rootAgentId: root?.agent_id ?? "",
      state: root?.state ?? "provisioning",
    };
  }
  const runId = options.runId ?? newRunId();
  const rootAgentId = newAgentId();

  // alineod owns the spawn-depth budget because it drives `.spawn()` from outside any sandbox
  // (the SDK's ALINEO_SPAWN_DEPTH env mechanism only applies to in-sandbox `alineo spawn`).
  const specDepth = numeric(body.spec.spawnDepth);
  const specMax = numeric(body.spec.maxAgents);
  const specName = (body.spec.name as string | undefined) ?? "agent";

  // Everything above is synchronous, no I/O — this whole function runs to completion before
  // any other request's handler gets a turn, so the row below is visible to the very next
  // GET /runs/:id even though the sandbox doesn't exist yet.
  emit(runId, null, "run.started", {
    runId,
    closeWhen: body.closeWhen,
    ...(body.allowSharedSandbox ? { allowSharedSandbox: true } : {}),
    ...(tenantId !== null ? { tenantId } : {}),
    ...(actor !== null ? { actor } : {}),
    ...(options.triggerId !== undefined ? { triggerId: options.triggerId } : {}),
  });
  emit(runId, rootAgentId, "agent.spawned", {
    parentAgentId: null,
    runId,
    specName,
    specJson: JSON.stringify(body.spec),
    depth: 0,
    spawnIndex: 0,
    sandboxId: null,
    loop: loopFor(body.spec),
    spawnBudget: body.budget?.spawnDepth ?? specDepth ?? null,
    maxAgentsBudget: body.budget?.maxAgents ?? specMax ?? null,
    // Persisted so rehydrate() can retry Alineo.start() if alineod crashes before it resolves.
    prompt: body.prompt ?? null,
  });

  void provisionRoot(runId, rootAgentId, body);

  return { runId, rootAgentId, state: "provisioning" };
}

/**
 * The slow half of creating a run: `Alineo.start()`. Exported so `rehydrate()` can re-run it
 * verbatim for a root that was still stuck here (no sandbox yet) when alineod crashed.
 */
export async function provisionRoot(
  runId: string,
  rootAgentId: string,
  body: CreateRunBody,
): Promise<void> {
  if (getAgentRow(rootAgentId)?.loop === "host") {
    startHostRoot(runId, rootAgentId, body);
    return;
  }
  const admission = await acquireAdmission(
    runId,
    rootAgentId,
    () => getAgentRow(rootAgentId)?.ended_at != null,
  );
  if (admission.outcome === "timeout") {
    emit(runId, rootAgentId, "agent.ended", {
      outcome: "admission_timeout",
      endedAt: Date.now(),
      error: "no provisioning slot became free in time",
    });
    return;
  }
  try {
    const agent = await sdkStart(body.spec, {
      runId,
      agentId: rootAgentId,
      spawnDepth: body.budget?.spawnDepth,
      maxAgents: body.budget?.maxAgents,
    });
    if (getAgentRow(rootAgentId)?.ended_at != null) {
      // Stopped (DELETE /runs/:id, the sweeper) while Alineo.start() was in flight. The run may
      // already be closed, and nothing else will ever close this sandbox.
      try {
        await agent.close();
      } catch {
        /* ignore */
      }
      emit(runId, rootAgentId, "agent.released", {
        reason: "stopped-before-provisioned",
      });
      return;
    }
    register(rootAgentId, agent);
    emit(runId, rootAgentId, "agent.provisioned", {
      sandboxId: agent.sandboxId,
      provider: providerOf(agent),
    });

    if (body.prompt) promptWithInbox(rootAgentId, body.prompt);
  } catch (err) {
    if (getAgentRow(rootAgentId)?.ended_at != null) return; // already ended (stopped)
    emit(runId, rootAgentId, "agent.ended", {
      outcome: "failed",
      endedAt: Date.now(),
      ...errorFields(err),
    });
  } finally {
    admission.release();
  }
}

/**
 * A root whose loop runs in alineod. Nothing to provision: the sandbox is made at the first tool
 * call, so the turn starts at once.
 */
function startHostRoot(runId: string, rootAgentId: string, body: CreateRunBody): void {
  try {
    const agent = new HostAgent({
      agentId: rootAgentId,
      runId,
      spec: withAgentIdentity(body.spec, runId, rootAgentId),
      spawnDepth: body.budget?.spawnDepth,
      maxAgents: body.budget?.maxAgents,
    });
    if (getAgentRow(rootAgentId)?.ended_at != null) return;
    register(rootAgentId, agent);
    if (body.prompt) promptWithInbox(rootAgentId, body.prompt);
  } catch (err) {
    if (getAgentRow(rootAgentId)?.ended_at != null) return;
    emit(runId, rootAgentId, "agent.ended", {
      outcome: "failed",
      endedAt: Date.now(),
      ...errorFields(err),
    });
  }
}

function numeric(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
