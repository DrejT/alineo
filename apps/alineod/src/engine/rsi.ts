import { getLogger } from "@alineo-labs/logger";
import { nextHint, reflectTurn } from "@alineo-labs/rsi";
import { getAgentRow } from "../state/projection";
import { withTimeout } from "../util";
import { agentResourceRef, type MemoryStore } from "./memory";
import { observeTurns } from "./rsi-events";

const log = getLogger("alineod");
const key = "alineo.rsi.v1";
let guidance: ((id: string) => Promise<string | undefined>) | undefined;

function scope(id: string) {
  const row = getAgentRow(id);
  return row ? agentResourceRef(row.spec_json, row.spec_name) : undefined;
}

// Serialize read/modify/write by memory scope. A failure must never fail the turn.
export function startRsi(store: MemoryStore | undefined) {
  if (!store) return () => {};
  if (guidance) throw Error("RSI sink already running");
  const pending = new Map<string, Promise<void>>();
  const { working } = store;
  const detach = observeTurns((event) => {
    const ref = scope(event.agentId);
    if (!ref) return;
    const id = JSON.stringify(ref);
    const task = (pending.get(id) ?? Promise.resolve())
      .then(async () => {
        const state = reflectTurn(await working.get(ref, key), event);
        if (state) await working.set(ref, key, state);
      })
      .catch(() => {
        log.warn("RSI working memory update failed");
      })
      .finally(() => {
        if (pending.get(id) === task) pending.delete(id);
      });
    pending.set(id, task);
  });
  guidance = async (agentId) => {
    const ref = scope(agentId);
    if (!ref) return;
    await pending.get(JSON.stringify(ref));
    return nextHint(await working.get(ref, key));
  };
  return () => {
    detach();
    guidance = undefined;
  };
}

export async function guidedMessage(agentId: string, message: string) {
  if (!guidance) return message;
  const hint = await withTimeout(guidance(agentId), 150);
  return hint ? `Execution reminder: ${hint}\n\n${message}` : message;
}
