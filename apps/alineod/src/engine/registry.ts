/**
 * The live `Alineo` handles, in process memory, keyed by alineod's `agentId`.
 *
 * This map is intentionally NOT durable — it's rebuilt by rehydrate.ts from the projection +
 * `Alineo.resume()` on boot. The durable truth is the ledger; this is just the open
 * connections (research/daemon.md §3, crash-only).
 */
import type { Alineo } from "alineo";
import type { HostAgent } from "./host";
import { SQLiteAdapter } from "@alineo-labs/sqlite";
import { SDK_LEDGER_PATH } from "../../config";
import { releaseChild } from "./snapshot-group";

/** An agent the engine drives: Pi in its sandbox (`Alineo`), or a loop in alineod (`HostAgent`). */
export type EngineAgent = Alineo | HostAgent;

const agents = new Map<string, EngineAgent>();

/** One shared SDK ledger adapter for every `Alineo.start()` / `.resume()` alineod makes. */
export const sdkAdapter = new SQLiteAdapter(SDK_LEDGER_PATH);

export async function connectSdkAdapter(): Promise<void> {
  await sdkAdapter.connect?.();
}

export function register(agentId: string, agent: EngineAgent): void {
  agents.set(agentId, agent);
}

export function get(agentId: string): EngineAgent | undefined {
  return agents.get(agentId);
}

export function forget(agentId: string): void {
  agents.delete(agentId);
  void releaseChild(agentId);
}

function has(agentId: string): boolean {
  return agents.has(agentId);
}

/**
 * Drop every live connection, without touching the ledger — what a real process death leaves
 * behind for the next boot to rehydrate from. Test/fault-harness seam only, mirroring
 * `emit.ts`'s `clearSinks()`. @internal
 */
export function forgetAllForFaultInjection(): void {
  agents.clear();
}
