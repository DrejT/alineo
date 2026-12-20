/**
 * The one door through which alineod creates, restarts or reconnects an `Alineo` agent.
 *
 * Every agent has to be handed the shared memory store (`opts.memory`) and the shared SDK ledger
 * adapter, and the SDK treats both as optional: forget either and the code compiles, runs, and
 * produces an agent with no memory (or one writing to the wrong ledger) with nothing to say so.
 * That was a convention each call site had to remember. Here it is a property of the only
 * functions that exist — call sites pass what is specific to them (spec, run, budgets) and cannot
 * pass, or omit, the rest.
 *
 * `test/sdk-entrypoint.test.ts` fails the build if anything else in `src/` calls
 * `Alineo.start/resume/reattach/attach/load` directly, so a fifth call site has to come through
 * here too.
 */
import { Alineo } from "alineo";
import { getRun, type AgentRow } from "../state/projection";
import { get, register, sdkAdapter } from "./registry";
import { recordIfReplaced } from "./restored";
import { memoryOptions } from "./memory";
import { withAgentIdentity } from "./agent-token";
import { egressHandler, egressWebhookUrl } from "./egress";

/** What alineod owns, and so what a call site may not (and need not) pass. */
type Owned = "adapter" | "memory" | "snapshotScope";

/** One tenant's agents never start from a setup snapshot another tenant's spec built. */
const snapshotScope = (runId: string): string | undefined => getRun(runId)?.tenant_id ?? undefined;

/**
 * Every door also needs the agent's id: alineod writes the agent's run-scoped token into its env
 * on each of them (`withAgentIdentity`), or a resumed bridge would come back without one.
 */
type Identity = { agentId: string; runId: string };
type StartOpts = Omit<Parameters<typeof Alineo.start>[1], Owned | "runId"> & Identity;
type ResumeOpts = Omit<Parameters<typeof Alineo.resume>[1], Owned | "runId" | "spec"> &
  Identity & { spec: Record<string, unknown> };
type ReattachOpts = Omit<Parameters<typeof Alineo.reattach>[1], Owned | "runId" | "spec"> &
  Identity & { spec: Record<string, unknown> };

export function sdkStart(spec: Record<string, unknown>, { agentId, ...opts }: StartOpts) {
  return Alineo.start(
    withAgentIdentity(spec, opts.runId, agentId) as Parameters<typeof Alineo.start>[0],
    {
      // Only used when the spec holds a credential (`approval: "hold"`); see engine/egress.ts.
      onEgressRequest: egressHandler(opts.runId, agentId),
      egressWebhookUrl: egressWebhookUrl(opts.runId, agentId),
      ...opts,
      snapshotScope: snapshotScope(opts.runId),
      adapter: sdkAdapter,
      ...memoryOptions(),
    },
  );
}

export function sdkResume(sandboxId: string, { agentId, ...opts }: ResumeOpts) {
  return Alineo.resume(sandboxId, {
    ...opts,
    snapshotScope: snapshotScope(opts.runId),
    spec: withAgentIdentity(opts.spec, opts.runId, agentId),
    adapter: sdkAdapter,
    ...memoryOptions(),
  });
}

export function sdkReattach(sandboxId: string, { agentId, ...opts }: ReattachOpts) {
  return Alineo.reattach(sandboxId, {
    ...opts,
    snapshotScope: snapshotScope(opts.runId),
    spec: withAgentIdentity(opts.spec, opts.runId, agentId),
    adapter: sdkAdapter,
    ...memoryOptions(),
  });
}

/**
 * Restart a live agent's bridge in place: `resume()` it from its persisted spec and swap the new
 * handle into the registry. The one implementation behind both "the bridge stopped answering
 * mid-turn" (stream.ts) and "it didn't answer after unpausing" (pause.ts); each keeps its own
 * logging and its own policy for what a failure means, and neither can drift from the other on
 * what a restart consists of.
 *
 * If the container itself is gone, `resume()` returns the agent on a new one, and that is recorded
 * here. If the agent was stopped while this was in flight, nothing would ever close what
 * `resume()` just started, so it is closed here and the restart fails.
 */
export async function restartBridge(
  agentId: string,
  sandboxId: string,
  row: AgentRow,
): Promise<void> {
  const wasLive = get(agentId) !== undefined;
  const restarted = await sdkResume(sandboxId, {
    spec: JSON.parse(row.spec_json) as Record<string, unknown>,
    runId: row.run_id,
    agentId,
  });
  if (wasLive && !get(agentId)) {
    await restarted.close().catch(() => {});
    throw new Error("the agent was stopped while its bridge was restarting");
  }
  register(agentId, restarted);
  await recordIfReplaced(row, sandboxId, restarted);
}
