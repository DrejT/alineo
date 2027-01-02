// P0: Agent version registry and rollback.
// Immutable version lineage with explicit approval gating and verified rollback.
import type { Strategy } from "./strategy";

export type VersionStatus = "candidate" | "approved" | "active" | "rolled_back" | "rejected";

export interface AgentVersion {
  versionId: string;
  parentVersionId: string | null;
  specName: string;
  prompt: string;
  promptSha256: string;
  strategies: Strategy[];
  status: VersionStatus;
  createdAt: number;
  rationale?: string;
  model?: string;
  specHash?: string;
  harnessVersion?: string;
  evaluationDigest?: string;
  approvedBy?: string;
  approvedAt?: number;
  rollbackFrom?: string;
  metadata?: Record<string, string | number | boolean>;
}

export interface RegisterVersionInput {
  versionId?: string;
  parentVersionId?: string | null;
  specName: string;
  prompt: string;
  strategies?: Strategy[];
  rationale?: string;
  model?: string;
  specHash?: string;
  harnessVersion?: string;
  evaluationDigest?: string;
  metadata?: Record<string, string | number | boolean>;
  /** Only true for seeding an initial production baseline. */
  bootstrapActive?: boolean;
  createdAt?: number;
}

export interface VersionDiff {
  fromVersionId: string;
  toVersionId: string;
  promptChanged: boolean;
  fromPromptSha256: string;
  toPromptSha256: string;
  addedStrategies: string[];
  removedStrategies: string[];
}

export interface VersionStore {
  list(): AgentVersion[];
  get(versionId: string): AgentVersion | undefined;
  save(version: AgentVersion): void;
  /** Persist both sides of an active-version change atomically. */
  switchActive(previous: AgentVersion, next: AgentVersion): void;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

/** Dependency-free SHA-256 hex digest (works in Bun, Node, and browser runtimes). */
export function sha256Hex(value: string): string {
  const bytes = new TextEncoder().encode(value);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map((n) => n.toString(16).padStart(8, "0")).join("");
}

export class InMemoryVersionStore implements VersionStore {
  private readonly items = new Map<string, AgentVersion>();

  constructor(initial: AgentVersion[] = []) {
    for (const v of initial) this.items.set(v.versionId, structuredClone(v));
  }

  list(): AgentVersion[] {
    return [...this.items.values()].map((v) => structuredClone(v));
  }

  get(versionId: string): AgentVersion | undefined {
    const found = this.items.get(versionId);
    return found ? structuredClone(found) : undefined;
  }

  save(version: AgentVersion): void {
    this.items.set(version.versionId, structuredClone(version));
  }

  switchActive(previous: AgentVersion, next: AgentVersion): void {
    const [before, after] = structuredClone([previous, next] as const);
    this.items.set(before.versionId, before);
    this.items.set(after.versionId, after);
  }
}

export class VersionRegistry {
  constructor(private readonly store: VersionStore = new InMemoryVersionStore()) {}

  register(input: RegisterVersionInput): AgentVersion {
    const promptSha256 = sha256Hex(input.prompt);
    const createdAt = input.createdAt ?? Date.now();
    const versionId =
      input.versionId ??
      `ver_${input.specName.replace(/[^a-z0-9_-]/gi, "_")}_${promptSha256.slice(0, 12)}_${createdAt}`;
    if (this.store.get(versionId)) {
      throw new Error(`Version already registered: ${versionId}`);
    }
    if (input.parentVersionId && !this.store.get(input.parentVersionId)) {
      throw new Error(`Unknown parent version: ${input.parentVersionId}`);
    }
    if (input.bootstrapActive && this.getActive(input.specName)) {
      throw new Error(`Spec "${input.specName}" already has an active version`);
    }
    const version: AgentVersion = {
      versionId,
      parentVersionId: input.parentVersionId ?? null,
      specName: input.specName,
      prompt: input.prompt,
      promptSha256,
      strategies: structuredClone(input.strategies ?? []),
      status: input.bootstrapActive ? "active" : "candidate",
      createdAt,
      ...(input.rationale ? { rationale: input.rationale } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.specHash ? { specHash: input.specHash } : {}),
      ...(input.harnessVersion ? { harnessVersion: input.harnessVersion } : {}),
      ...(input.evaluationDigest ? { evaluationDigest: input.evaluationDigest } : {}),
      ...(input.metadata ? { metadata: { ...input.metadata } } : {}),
    };
    this.store.save(version);
    return structuredClone(version);
  }

  get(versionId: string): AgentVersion | undefined {
    return this.store.get(versionId);
  }

  list(specName?: string): AgentVersion[] {
    const all = this.store.list();
    const filtered = specName ? all.filter((v) => v.specName === specName) : all;
    return filtered.sort((a, b) => b.createdAt - a.createdAt);
  }

  getActive(specName: string): AgentVersion | undefined {
    return this.store.list().find((v) => v.specName === specName && v.status === "active");
  }

  approve(versionId: string, approvedBy: string, evaluationDigest?: string): AgentVersion {
    const version = this.store.get(versionId);
    if (!version) throw new Error(`Unknown version: ${versionId}`);
    if (version.status !== "candidate" && version.status !== "rolled_back") {
      throw new Error(`Version ${versionId} cannot be approved from status "${version.status}"`);
    }
    const updated: AgentVersion = {
      ...version,
      status: "approved",
      approvedBy,
      approvedAt: Date.now(),
      ...(evaluationDigest ? { evaluationDigest } : {}),
    };
    this.store.save(updated);
    return updated;
  }

  reject(versionId: string, rationale?: string): AgentVersion {
    const version = this.store.get(versionId);
    if (!version) throw new Error(`Unknown version: ${versionId}`);
    if (version.status === "active") {
      throw new Error(`Cannot reject active version ${versionId}; roll back first`);
    }
    const updated: AgentVersion = {
      ...version,
      status: "rejected",
      ...(rationale ? { rationale } : {}),
    };
    this.store.save(updated);
    return updated;
  }

  promote(versionId: string): { active: AgentVersion; previous?: AgentVersion } {
    const version = this.store.get(versionId);
    if (!version) throw new Error(`Unknown version: ${versionId}`);
    if (version.status !== "approved") {
      throw new Error(
        `Version ${versionId} must be approved before promotion (status=${version.status})`,
      );
    }
    const previous = this.getActive(version.specName);
    const active: AgentVersion = { ...version, status: "active" };
    if (previous) this.store.switchActive({ ...previous, status: "rolled_back" }, active);
    else this.store.save(active);
    return { active, ...(previous ? { previous } : {}) };
  }

  rollback(
    specName: string,
    targetVersionId?: string,
  ): { restored: AgentVersion; rolledBack: AgentVersion } {
    const current = this.getActive(specName);
    if (!current) throw new Error(`No active version for spec "${specName}"`);
    const targetId = targetVersionId ?? current.parentVersionId;
    if (!targetId)
      throw new Error(`Active version ${current.versionId} has no parent to roll back to`);
    const target = this.store.get(targetId);
    if (!target || target.specName !== specName) {
      throw new Error(`Rollback target ${targetId} not found for spec "${specName}"`);
    }
    if (target.versionId === current.versionId) {
      throw new Error(`Cannot roll back version ${current.versionId} to itself`);
    }
    if (target.status !== "approved" && target.status !== "rolled_back") {
      throw new Error(`Cannot roll back to ${target.status} version ${target.versionId}`);
    }
    const rolledBack: AgentVersion = { ...current, status: "rolled_back" };
    const restored: AgentVersion = {
      ...target,
      status: "active",
      rollbackFrom: current.versionId,
    };
    this.store.switchActive(rolledBack, restored);
    return { restored, rolledBack };
  }

  diff(fromVersionId: string, toVersionId: string): VersionDiff {
    const from = this.store.get(fromVersionId);
    const to = this.store.get(toVersionId);
    if (!from || !to) throw new Error("Both versions must exist to compute diff");
    const fromPatterns = new Set(from.strategies.map((s) => s.pattern));
    const toPatterns = new Set(to.strategies.map((s) => s.pattern));
    return {
      fromVersionId,
      toVersionId,
      promptChanged: from.promptSha256 !== to.promptSha256,
      fromPromptSha256: from.promptSha256,
      toPromptSha256: to.promptSha256,
      addedStrategies: [...toPatterns].filter((p) => !fromPatterns.has(p)),
      removedStrategies: [...fromPatterns].filter((p) => !toPatterns.has(p)),
    };
  }
}
