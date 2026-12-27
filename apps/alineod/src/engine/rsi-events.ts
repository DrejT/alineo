import type { TurnEvidence, VerifyOutcome } from "@alineo-labs/rsi";
import { iterateAllLedger } from "../state/db";
import { addSink } from "./emit";

export interface TurnEventHandlers {
  onTurn: (event: TurnEvidence) => void;
  onToolError?: (agentId: string, runId: string, seq: number) => void;
}

function parsePayload(raw: string | null): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function asVerify(value: unknown): VerifyOutcome | undefined {
  return value === "passed" || value === "failed" || value === "unverified" ? value : undefined;
}

/**
 * Rebuild unresolved tool-error counters and replay durable turn/verification events
 * from the ledger after a daemon restart (C6).
 */
export function replayRsiFromLedger(
  receive: (event: TurnEvidence) => void,
  seedErrors: Map<string, number>,
): number {
  let replayed = 0;
  seedErrors.clear();
  for (const row of iterateAllLedger()) {
    if (!row.agent_id) continue;
    const data = parsePayload(row.payload);
    if (!data) continue;
    if (row.event === "tool.ended" && data.isError === true) {
      seedErrors.set(row.agent_id, (seedErrors.get(row.agent_id) ?? 0) + 1);
      continue;
    }
    if (row.event === "agent.ended") {
      const toolErrors = seedErrors.get(row.agent_id) ?? 0;
      seedErrors.delete(row.agent_id);
      if (data.outcome !== "success" && data.outcome !== "failed") continue;
      receive({
        agentId: row.agent_id,
        runId: row.run_id,
        seq: row.seq,
        outcome: data.outcome,
        toolErrors,
        verify: "unverified",
      });
      replayed++;
      continue;
    }
    if (row.event === "rsi.turn_verified") {
      const verify = asVerify(data.verify);
      if (!verify) continue;
      const verifiedBy = data.verifiedBy === "human" ? "human" : "verifier";
      receive({
        agentId: row.agent_id,
        runId: row.run_id,
        seq: row.seq,
        outcome: verify === "failed" ? "failed" : "success",
        toolErrors: 0,
        verify,
        verifiedBy,
        ...(typeof data.model === "string" ? { model: data.model } : {}),
        ...(typeof data.specHash === "string" ? { specHash: data.specHash } : {}),
        ...(typeof data.harnessVersion === "string" ? { harnessVersion: data.harnessVersion } : {}),
      });
      replayed++;
    }
  }
  return replayed;
}

// Only durable tool, terminal, and explicit verification events count. Ignore partial
// stream updates, tool payloads, and error text. The daemon can settle several turns in one run.
export function observeTurns(
  receive: (event: TurnEvidence) => void,
  options: { replay?: boolean; initialErrors?: Map<string, number> } = {},
) {
  const errors = options.initialErrors ?? new Map<string, number>();
  if (options.replay) {
    replayRsiFromLedger(receive, errors);
  }
  const detach = addSink(({ agentId, runId, durable, type, data }) => {
    if (!agentId || !runId || !durable || !data || typeof data !== "object") return;
    if (type === "tool.ended" && "isError" in data && data.isError === true) {
      errors.set(agentId, (errors.get(agentId) ?? 0) + 1);
      return;
    }
    if (type === "rsi.turn_verified") {
      const record = data as Record<string, unknown>;
      const verify = asVerify(record.verify);
      if (!verify) return;
      const verifiedBy = record.verifiedBy === "human" ? "human" : "verifier";
      receive({
        agentId,
        runId,
        seq: durable.seq,
        outcome: verify === "failed" ? "failed" : "success",
        toolErrors: 0,
        verify,
        verifiedBy,
        ...(typeof record.model === "string" ? { model: record.model } : {}),
        ...(typeof record.specHash === "string" ? { specHash: record.specHash } : {}),
        ...(typeof record.harnessVersion === "string"
          ? { harnessVersion: record.harnessVersion }
          : {}),
      });
      return;
    }
    if (type !== "agent.ended") return;
    const toolErrors = errors.get(agentId) ?? 0;
    errors.delete(agentId);
    if (!("outcome" in data) || (data.outcome !== "success" && data.outcome !== "failed")) return;
    receive({
      agentId,
      runId,
      seq: durable.seq,
      outcome: data.outcome,
      toolErrors,
      verify: "unverified",
    });
  });
  return () => {
    detach();
    errors.clear();
  };
}
