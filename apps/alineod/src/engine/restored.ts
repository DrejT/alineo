/** What alineod records when an agent comes back on a different container than the one it had. */
import type { Alineo } from "alineo";
import type { AgentRow } from "../state/projection";
import { emit } from "./emit";
import { injectInputs } from "./inputs";
import { evaluateWait, parseStoredWait } from "./waitfor";
import { providerOf } from "../util";
import { getLogger } from "@alineo-labs/logger";

const log = getLogger("alineod");

/**
 * `Alineo.reattach()` and `Alineo.resume()` both return an agent on a *different* sandbox when the
 * original container is gone entirely, not just unreachable. Every caller of either one has to
 * call this after registering the agent: the boot path (`rehydrate.ts`, both of its rungs) and
 * the live path (`restartBridge()` in `sdk.ts`). Each of the three once lacked it, and each time
 * the result was an agent whose recorded `sandbox_id` named a deleted container (#385).
 *
 * Does nothing when the agent is still on `oldSandboxId`.
 */
export async function recordIfReplaced(
  a: AgentRow,
  oldSandboxId: string,
  agent: Alineo,
): Promise<void> {
  if (agent.sandboxId === oldSandboxId) {
    log.info("reconnected to the same sandbox", { agentId: a.agent_id, sandboxId: oldSandboxId });
    return;
  }
  // The persisted row must learn about the new sandboxId -- otherwise it keeps pointing at a
  // deleted sandbox, and every future boot restores again instead of building on the one that's
  // now actually running.
  emit(a.run_id, a.agent_id, "agent.provisioned", {
    sandboxId: agent.sandboxId,
    provider: providerOf(agent),
  });
  // `provisioned` moves the persisted sandbox_id. `restored` says what the agent came back with:
  // its volumes, or a blank session. Without it the two cases look the same.
  emit(a.run_id, a.agent_id, "agent.restored", {
    oldSandboxId,
    fromVolumes: agent.restore?.fromVolumes ?? false,
  });
  log.info("container was gone, restored onto a new one", {
    agentId: a.agent_id,
    oldSandboxId,
    newSandboxId: agent.sandboxId,
  });
  // The restored container came from the shared setup snapshot, which predates this agent's
  // own waitFor inputs (/inputs/*.txt, /inputs.json) -- those live under `/`, not on the
  // agent's volumes, so the new container does not have them. Re-derive the same dependency selection the
  // original wait already settled on (evaluateWait is pure over the dependencies' own
  // already-settled handles) and re-write them, same as a brand-new child's first provision
  // does.
  const wait = parseStoredWait(a.wait_for);
  const waited = wait ? evaluateWait(wait) : null;
  if (wait && waited) await injectInputs(agent, wait, waited);
}
