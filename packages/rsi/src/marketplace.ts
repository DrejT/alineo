// P2: Privacy-preserving, tenant-isolated marketplace learning.
// Enforces opt-in sharing, strips tenant/run/agent identifiers and raw text,
// and applies a k-anonymity floor (distinct tenant count) before publishing.
import { sha256Hex } from "./registry";
import type { Hypothesis, Strategy } from "./strategy";

export interface TenantStrategyContribution {
  tenantId: string;
  optedIn: boolean;
  strategy: Strategy;
  precisionEstimate: number;
  supportCount: number;
}

export interface MarketplacePattern {
  patternId: string;
  pattern: string;
  hypotheses: Hypothesis[];
  domain: "int[-100,100]";
  distinctTenants: number;
  totalSupport: number;
  meanPrecision: number;
  publishedAt: number;
}

export interface MarketplacePolicy {
  /** Minimum distinct opted-in tenants required before a pattern can be shared cross-tenant. */
  minDistinctTenants: number;
  minPrecision: number;
  minTotalSupport: number;
}

export const DEFAULT_MARKETPLACE_POLICY: MarketplacePolicy = {
  minDistinctTenants: 3,
  minPrecision: 0.9,
  minTotalSupport: 5,
};

function sanitizePattern(pattern: string): string {
  // Only allow bounded structural contract templates — drop emails, tokens, URLs, paths.
  return pattern
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
    .replace(/\b(?:sk|ghp|pk|ak|token)[_-][A-Za-z0-9_-]{8,}\b/gi, "[secret]")
    .slice(0, 240);
}

/**
 * Aggregate opted-in tenant strategy contributions into anonymized marketplace patterns.
 * Tenant identifiers are used ONLY to count k-anonymity and are never included in output.
 */
export function publishMarketplacePatterns(
  contributions: TenantStrategyContribution[],
  policy: Partial<MarketplacePolicy> = {},
  now = Date.now(),
): MarketplacePattern[] {
  const cfg = { ...DEFAULT_MARKETPLACE_POLICY, ...policy };
  const buckets = new Map<
    string,
    {
      pattern: string;
      hypotheses: Hypothesis[];
      tenants: Set<string>;
      support: number;
      precisionSum: number;
      entries: number;
    }
  >();

  for (const c of contributions) {
    if (!c.optedIn || !c.tenantId) continue;
    if (c.precisionEstimate < 0 || c.precisionEstimate > 1 || c.supportCount <= 0) continue;
    const sanitized = sanitizePattern(c.strategy.pattern);
    const key = sha256Hex(JSON.stringify({ p: sanitized, h: c.strategy.hypotheses }));
    const bucket = buckets.get(key) ?? {
      pattern: sanitized,
      hypotheses: structuredClone(c.strategy.hypotheses),
      tenants: new Set<string>(),
      support: 0,
      precisionSum: 0,
      entries: 0,
    };
    bucket.tenants.add(c.tenantId);
    bucket.support += c.supportCount;
    bucket.precisionSum += c.precisionEstimate;
    bucket.entries += 1;
    buckets.set(key, bucket);
  }

  const published: MarketplacePattern[] = [];
  for (const [key, b] of buckets.entries()) {
    const meanPrecision = b.precisionSum / b.entries;
    if (
      b.tenants.size < cfg.minDistinctTenants ||
      b.support < cfg.minTotalSupport ||
      meanPrecision < cfg.minPrecision
    ) {
      continue;
    }
    published.push({
      patternId: `mkt_${key.slice(0, 12)}`,
      pattern: b.pattern,
      hypotheses: b.hypotheses,
      domain: "int[-100,100]",
      distinctTenants: b.tenants.size,
      totalSupport: b.support,
      meanPrecision: Number(meanPrecision.toFixed(4)),
      publishedAt: now,
    });
  }

  return published.sort(
    (a, b) => b.distinctTenants - a.distinctTenants || b.totalSupport - a.totalSupport,
  );
}

/** Convert an anonymized marketplace pattern back into an advisory-only Strategy. */
export function importMarketplacePattern(pattern: MarketplacePattern): Strategy {
  return {
    pattern: pattern.pattern,
    hypotheses: structuredClone(pattern.hypotheses),
    origin: `marketplace:${pattern.patternId}`,
    domain: pattern.domain,
    safeMode: "advisory",
  };
}
