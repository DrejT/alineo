import type { TurnEvidence } from "@alineo-labs/rsi";
import { addSink } from "./emit";

// Only durable tool and terminal events count. Ignore partial stream updates,
// tool payloads and error text. The daemon can settle several turns in one run.
export function observeTurns(receive: (event: TurnEvidence) => void) {
  const errors = new Map<string, number>();
  const detach = addSink(({ agentId, runId, durable, type, data }) => {
    if (!agentId || !runId || !durable || !data || typeof data !== "object") return;
    if (type === "tool.ended" && "isError" in data && data.isError === true) {
      errors.set(agentId, (errors.get(agentId) ?? 0) + 1);
      return;
    }
    if (type !== "agent.ended") return;
    const toolErrors = errors.get(agentId) ?? 0;
    errors.delete(agentId);
    if (!("outcome" in data) || (data.outcome !== "success" && data.outcome !== "failed")) return;
    receive({ agentId, runId, seq: durable.seq, outcome: data.outcome, toolErrors });
  });
  return () => {
    detach();
    errors.clear();
  };
}
