import type { TurnEvidence, VerifyOutcome } from "@alineo-labs/rsi";
import { iterateAllLedger } from "../state/db";
import { replayRows } from "../state/rsi-store";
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

export interface RsiTraceRecord {
  seq: number;
  ts: number;
  runId: string;
  agentId: string | null;
  event: "rsi.guidance_applied" | "rsi.turn_verified" | "agent.ended";
  outcome?: "success" | "failed";
  verify?: VerifyOutcome;
  verifiedBy?: "verifier" | "human";
  status?: string;
  lesson?: string;
  scope?: string;
  latencyMs?: number;
  model?: string;
  specHash?: string;
  harnessVersion?: string;
  tokenIds?: number[];
}

/**
 * Export sanitized durable RSI traces from the ledger for evaluation and future
 * model-training pipelines (kettl). Never includes raw prompts, tool outputs, or secrets.
 */
export function exportRsiTraces(limit = 500): RsiTraceRecord[] {
  const rows: RsiTraceRecord[] = [];
  for (const row of iterateAllLedger()) {
    if (
      row.event !== "rsi.guidance_applied" &&
      row.event !== "rsi.turn_verified" &&
      row.event !== "agent.ended"
    ) {
      continue;
    }
    const data = parsePayload(row.payload) ?? {};
    const record: RsiTraceRecord = {
      seq: row.seq,
      ts: row.ts,
      runId: row.run_id,
      agentId: row.agent_id,
      event: row.event,
    };
    if (data.outcome === "success" || data.outcome === "failed") record.outcome = data.outcome;
    const verify = asVerify(data.verify);
    if (verify) record.verify = verify;
    if (data.verifiedBy === "verifier" || data.verifiedBy === "human") {
      record.verifiedBy = data.verifiedBy;
    }
    if (typeof data.status === "string") record.status = data.status;
    if (typeof data.lesson === "string") record.lesson = data.lesson;
    if (typeof data.scope === "string") record.scope = data.scope;
    if (typeof data.latencyMs === "number") record.latencyMs = data.latencyMs;
    if (typeof data.model === "string") record.model = data.model;
    if (typeof data.specHash === "string") record.specHash = data.specHash;
    if (typeof data.harnessVersion === "string") record.harnessVersion = data.harnessVersion;
    if (
      Array.isArray(data.tokenIds) &&
      data.tokenIds.every((id) => typeof id === "number" && Number.isSafeInteger(id) && id >= 0)
    ) {
      record.tokenIds = data.tokenIds;
    }
    rows.push(record);
  }
  return rows.slice(-Math.max(1, Math.min(limit, 5000)));
}

/**
 * Rebuild unresolved tool-error counters and replay durable turn/verification events
 * from the ledger after a daemon restart (C6).
 */
export function replayRsiFromLedger(
  receive: (event: TurnEvidence, ts: number) => void,
  seedErrors: Map<string, number>,
  afterSeq = 0,
): number {
  let replayed = 0;
  if (!afterSeq) seedErrors.clear();
  for (const row of replayRows(afterSeq)) {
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
      receive(
        {
          agentId: row.agent_id,
          runId: row.run_id,
          seq: row.seq,
          outcome: data.outcome,
          toolErrors,
          verify: "unverified",
        },
        row.ts,
      );
      replayed++;
      continue;
    }
    if (row.event === "rsi.turn_verified") {
      const verify = asVerify(data.verify);
      if (!verify) continue;
      const verifiedBy = data.verifiedBy === "human" ? "human" : "verifier";
      receive(
        {
          agentId: row.agent_id,
          runId: row.run_id,
          seq: row.seq,
          outcome: verify === "failed" ? "failed" : "success",
          toolErrors: 0,
          verify,
          verifiedBy,
          ...(typeof data.model === "string" ? { model: data.model } : {}),
          ...(typeof data.specHash === "string" ? { specHash: data.specHash } : {}),
          ...(typeof data.harnessVersion === "string"
            ? { harnessVersion: data.harnessVersion }
            : {}),
        },
        row.ts,
      );
      replayed++;
    }
  }
  return replayed;
}

// Only durable tool, terminal, and explicit verification events count. Ignore partial
// stream updates, tool payloads, and error text. The daemon can settle several turns in one run.
export function observeTurns(
  receive: (event: TurnEvidence, ts: number) => void,
  options: { replay?: boolean; initialErrors?: Map<string, number>; afterSeq?: number } = {},
) {
  const errors = options.initialErrors ?? new Map<string, number>();
  if (options.replay) {
    replayRsiFromLedger(receive, errors, options.afterSeq);
  }
  const detach = addSink(({ agentId, runId, durable, type, data, ts }) => {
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
      receive(
        {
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
        },
        ts,
      );
      return;
    }
    if (type !== "agent.ended") return;
    const toolErrors = errors.get(agentId) ?? 0;
    errors.delete(agentId);
    if (!("outcome" in data) || (data.outcome !== "success" && data.outcome !== "failed")) return;
    receive(
      {
        agentId,
        runId,
        seq: durable.seq,
        outcome: data.outcome,
        toolErrors,
        verify: "unverified",
      },
      ts,
    );
  });
  return () => {
    detach();
    errors.clear();
  };
}
