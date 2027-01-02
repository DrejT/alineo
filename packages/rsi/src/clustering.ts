// P0: Failure clustering and opportunity detection.
// Uses strictly structured failure metadata (never raw model/tool output or secrets).
import type { TurnEvidence } from "./feedback";
import { sha256Hex } from "./registry";

export type FailureKind = "tool-error" | "verify-failed" | "turn-failed";

export interface FailureCluster {
  clusterId: string;
  kind: FailureKind;
  signature: string;
  specName: string;
  count: number;
  distinctRuns: string[];
  firstSeenAt: number;
  lastSeenAt: number;
  /** Global daemon ledger position, persisted with the count. */
  lastSeq?: number;
  model?: string;
}

export interface Opportunity {
  opportunityId: string;
  clusterId: string;
  specName: string;
  kind: FailureKind;
  priorityScore: number;
  occurrences: number;
  distinctRuns: number;
  recommendedAction: "strategy-check" | "instruction-revision" | "human-investigation";
  summary: string;
}

export interface ClusterObservation {
  specName: string;
  evidence: TurnEvidence;
  ts?: number;
}

export interface OpportunityPolicy {
  minOccurrences: number;
  minDistinctRuns: number;
}

export const DEFAULT_OPPORTUNITY_POLICY: OpportunityPolicy = {
  minOccurrences: 2,
  minDistinctRuns: 1,
};

function classifyFailure(ev: TurnEvidence): FailureKind | undefined {
  if (ev.toolErrors > 0) return "tool-error";
  if (ev.verify === "failed") return "verify-failed";
  if (ev.outcome === "failed") return "turn-failed";
  return undefined;
}

function signatureFor(specName: string, kind: FailureKind, ev: TurnEvidence): string {
  const bucket =
    kind === "tool-error"
      ? ev.toolErrors >= 3
        ? "many"
        : String(ev.toolErrors)
      : kind === "verify-failed"
        ? (ev.verifiedBy ?? "verifier")
        : "runtime";
  return `${specName}:${kind}:${bucket}`;
}

export class FailureClusterer {
  private readonly clusters = new Map<string, FailureCluster>();

  constructor(initial: FailureCluster[] = []) {
    for (const c of initial) this.clusters.set(c.clusterId, structuredClone(c));
  }

  observe(obs: ClusterObservation): FailureCluster | undefined {
    const kind = classifyFailure(obs.evidence);
    if (!kind) return undefined;
    const ts = obs.ts ?? Date.now();
    const signature = signatureFor(obs.specName, kind, obs.evidence);
    const clusterId = `clu_${sha256Hex(signature).slice(0, 12)}`;
    const existing = this.clusters.get(clusterId);
    if (existing) {
      // Older persisted clusters predate sequence tracking. Their last observation
      // time is the only available boundary until a new event records a sequence.
      if (
        existing.lastSeq === undefined
          ? ts <= existing.lastSeenAt
          : existing.lastSeq >= obs.evidence.seq
      )
        return undefined;
      const runs = existing.distinctRuns.includes(obs.evidence.runId)
        ? existing.distinctRuns
        : [...existing.distinctRuns.slice(-49), obs.evidence.runId];
      const updated: FailureCluster = {
        ...existing,
        count: existing.count + 1,
        lastSeq: obs.evidence.seq,
        distinctRuns: runs,
        lastSeenAt: Math.max(existing.lastSeenAt, ts),
        ...(obs.evidence.model ? { model: obs.evidence.model } : {}),
      };
      this.clusters.set(clusterId, updated);
      return structuredClone(updated);
    }
    const created: FailureCluster = {
      clusterId,
      kind,
      signature,
      specName: obs.specName,
      count: 1,
      lastSeq: obs.evidence.seq,
      distinctRuns: [obs.evidence.runId],
      firstSeenAt: ts,
      lastSeenAt: ts,
      ...(obs.evidence.model ? { model: obs.evidence.model } : {}),
    };
    this.clusters.set(clusterId, created);
    return structuredClone(created);
  }

  list(specName?: string): FailureCluster[] {
    const rows = [...this.clusters.values()].filter((c) => !specName || c.specName === specName);
    return rows
      .sort((a, b) => b.count - a.count || b.lastSeenAt - a.lastSeenAt)
      .map((c) => structuredClone(c));
  }

  detectOpportunities(policy: Partial<OpportunityPolicy> = {}): Opportunity[] {
    const cfg = { ...DEFAULT_OPPORTUNITY_POLICY, ...policy };
    return this.list()
      .filter((c) => c.count >= cfg.minOccurrences && c.distinctRuns.length >= cfg.minDistinctRuns)
      .map((c) => {
        const weight = c.kind === "verify-failed" ? 3 : c.kind === "tool-error" ? 2 : 1.5;
        const priorityScore = Number(
          (c.count * weight * Math.log2(c.distinctRuns.length + 1)).toFixed(2),
        );
        const recommendedAction: Opportunity["recommendedAction"] =
          c.kind === "verify-failed"
            ? "strategy-check"
            : c.kind === "tool-error"
              ? "instruction-revision"
              : "human-investigation";
        return {
          opportunityId: `opp_${c.clusterId.slice(4)}`,
          clusterId: c.clusterId,
          specName: c.specName,
          kind: c.kind,
          priorityScore,
          occurrences: c.count,
          distinctRuns: c.distinctRuns.length,
          recommendedAction,
          summary: `${c.count} ${c.kind} event(s) across ${c.distinctRuns.length} run(s) for spec "${c.specName}"`,
        };
      })
      .sort((a, b) => b.priorityScore - a.priorityScore);
  }
}
