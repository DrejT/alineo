import { resourceRefOf } from "@alineo-labs/schema";
import type { AgentSpec } from "../schema";

/**
 * The durable resource identity for a spawned child, frozen from the child spec BEFORE
 * `Alineo.spawn()` overwrites its `.name` to the forked sandbox's auto-generated ledger name
 * (`fork-<parent>-<id>`) — see `AgentSpec.resourceId`'s own doc comment for why `child.name`
 * can't be read for this after the fork completes. Extracted as its own function (mirroring
 * `resolveParentSpawnDepth`/`resolveParentMaxAgents` below) so this one line of resolution
 * logic — easy to get backwards, hard to notice if so, since both `spawnChild()`'s
 * `self.sandbox.fork()` call and its returned `AgentConstructorArgs.spec.resourceId` must
 * agree on the exact same value — is independently unit-testable.
 */
export function resolveChildResourceId(childSpec: Pick<AgentSpec, "name" | "resourceId">): string {
  return resourceRefOf(childSpec).resourceId;
}

export function assertValidSpawnDepth(value: number, context: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${context}: spawnDepth must be a non-negative integer (got ${value})`);
  }
}

export function assertValidMaxAgents(value: number, context: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${context}: maxAgents must be a non-negative integer (got ${value})`);
  }
}

/**
 * The budget a caller may use: the inherited value, lowered by `override` if one is given.
 *
 * An override can only lower an inherited budget, never raise it. The inherited value lives in
 * the agent's own environment, and the `--depth`/`--max` flags are typed by the agent itself, so
 * an override that won outright would let any agent grant itself more children than its parent
 * allowed. With no inherited value there is nothing to bound, and the override is used as is.
 */
function clampToInherited(envValue: string | undefined, override?: number): number | undefined {
  const inherited = envValue !== undefined ? Number(envValue) : undefined;
  if (override === undefined) return inherited;
  if (inherited === undefined || !Number.isInteger(inherited)) return override;
  return Math.min(inherited, override);
}

/**
 * Resolves and validates the spawn-depth budget available to `Alineo.spawn()` — whatever value
 * was materialised into `ALINEO_SPAWN_DEPTH` by `Alineo.start()`/`Alineo.resume()`, lowered by
 * `override` (a `--depth` CLI flag) if given, never raised by it. Throws unless the result is a
 * positive integer: `0` means "no budget left", not "spawn one more time" — spawning stops one
 * level before the counter would go negative.
 */
export function resolveParentSpawnDepth(envValue: string | undefined, override?: number): number {
  if (override !== undefined && (!Number.isInteger(override) || override <= 0)) {
    throw new Error(
      `Alineo.spawn() refused: spawn depth must be a positive integer (got ${override}).`,
    );
  }
  const raw = clampToInherited(envValue, override);
  if (raw === undefined || !Number.isInteger(raw) || raw <= 0) {
    throw new Error(
      `Alineo.spawn() refused: spawn depth must be a positive integer (got ${envValue ?? "unset"}). ` +
        `Set "spawnDepth" in this agent's spec, or pass { spawnDepth } explicitly.`,
    );
  }
  return raw;
}

/**
 * Resolves the max-agents budget for `Alineo.spawn()` — same tamper-resistant
 * env-counter shape as `resolveParentSpawnDepth`, but optional: `undefined`
 * means "no cap enforced for this dimension," not "spawning refused."
 * `spawnDepth` alone still gates whether spawning is allowed at all; this is
 * an independent, additive ceiling on total descendants for THIS lineage.
 * An override lowers it, never raises it. Through the SDK alone, sibling branches spawned in
 * parallel don't share this budget. alineod counts every descendant against each ancestor's cap
 * (`apps/alineod/src/engine/spawn.ts`).
 */
export function resolveParentMaxAgents(
  envValue: string | undefined,
  override?: number,
): number | undefined {
  if (override !== undefined && (!Number.isInteger(override) || override < 0)) {
    throw new Error(
      `Alineo.spawn() refused: maxAgents must be a non-negative integer (got ${override}).`,
    );
  }
  const raw = clampToInherited(envValue, override);
  if (raw === undefined) return undefined;
  if (!Number.isInteger(raw) || raw < 0) {
    throw new Error(
      `Alineo.spawn() refused: maxAgents must be a non-negative integer (got ${raw}).`,
    );
  }
  return raw;
}
