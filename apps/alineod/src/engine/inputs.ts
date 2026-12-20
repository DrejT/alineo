/** The `waitFor` results a held child finds in its sandbox. */
import { getHandle } from "../state/projection";
import { readResult } from "./results";
import type { NormalizedWait, WaitOutcome } from "./waitfor";

/**
 * Write each resolved dependency's result into the child's sandbox as a file, plus an
 * `/inputs.json` manifest the child's harness can read (research/daemon.md §8).
 *
 * Also used by `restored.ts` (durability-roadmap M3, 3.4) — these paths live
 * under `/`, not on the agent's volumes, so a new sandbox that replaces a lost one does not have
 * them. It needs them re-written from scratch, same as a brand-new child does here.
 */
export async function injectInputs(
  child: { sandbox: { writeFile(path: string, text: string): Promise<void> } },
  wait: NormalizedWait,
  waited: WaitOutcome,
): Promise<void> {
  const manifest: Record<string, unknown> = {};
  for (const depId of waited.selected) {
    const handle = getHandle(depId);
    const text = readResult(depId) ?? "";
    const path = `/inputs/${depId}.txt`;
    try {
      await child.sandbox.writeFile(path, text);
      manifest[depId] = { path, outcome: handle?.outcome ?? null };
    } catch {
      // best-effort
    }
  }
  // Anything beyond a plain, fully-satisfied `settled` wait also says how the wait resolved, so the
  // child can tell a partial or a race result from a complete one.
  if (wait.mode !== "settled" || waited.outcome !== "satisfied") {
    manifest.__wait = { mode: wait.mode, outcome: waited.outcome, pending: waited.pending };
  }
  try {
    await child.sandbox.writeFile("/inputs.json", JSON.stringify(manifest, null, 2));
  } catch {
    /* ignore */
  }
}
