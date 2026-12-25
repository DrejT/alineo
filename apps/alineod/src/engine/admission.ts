/**
 * Backpressure on provisioning (admission-control.md, baseline attribute #3): a global cap on
 * concurrent `Alineo.start()`/`parent.spawn()` calls. This alineod instance's own vCPUs are the
 * real constraint an incident already found — `central-config.md`: "four concurrent forks on one
 * vCPU left an agent unprovisioned after 325s". Scope: provisioning only (cold-fork,
 * CPU/IO-heavy, ~10-70s measured) — a running agent driving a turn doesn't contend for this.
 *
 * Composes with `snapshot-group.ts`, does not replace it: this caps concurrency GLOBALLY across
 * every parent, while `snapshot-group.ts` keeps two snapshots of the SAME sandbox from overlapping.
 * A spawn waits for its parent's snapshot without a slot, then takes one to start.
 *
 * With `ALINEOD_ADMISSION_MIN_FREE_MB` set, a slot is not enough: the host must also have that much
 * free memory. The agent holds its slot while it waits, so a second spawn does not read the same
 * free memory and pass beside it. The wait ends at `ALINEOD_ADMISSION_TIMEOUT_MS`, like a wait for a slot.
 *
 * Not a rejection (429/409) — a hold, the same shape as `waitFor`'s hold-then-spawn
 * (`spawn.ts`/`waitfor.ts`). An agent's own `alineo spawn` call, issued mid-reasoning from inside
 * a running turn, has no sensible way to interpret or retry an HTTP error triggered by *someone
 * else's* concurrent provisioning load.
 */
import { freemem } from "node:os";
import { emit } from "./emit";
import {
  ADMISSION_CONCURRENCY,
  ADMISSION_MEMORY_POLL_MS,
  ADMISSION_MIN_FREE_MB,
  ADMISSION_TIMEOUT_MS,
} from "../../config";

/**
 * Where admission reads free host memory. A test replaces `freeMb` to make memory scarce. On
 * Linux `os.freemem()` is `MemAvailable`: it counts page cache that the kernel can give back.
 */
export const hostMemory = { freeMb: (): number => freemem() / (1024 * 1024) };

let inUse = 0;

interface Waiter {
  grant: () => void;
}
const waiters: Waiter[] = [];

function tryAcquire(): boolean {
  if (inUse < ADMISSION_CONCURRENCY) {
    inUse++;
    return true;
  }
  return false;
}

/** Hands the freed slot straight to the next waiter (inUse unchanged), or actually frees it. */
function release(): void {
  const next = waiters.shift();
  if (next) {
    next.grant();
  } else {
    inUse--;
  }
}

export type AdmissionOutcome = "granted" | "timeout";

export interface AdmissionResult {
  outcome: AdmissionOutcome;
  /** Call once provisioning finishes (success or failure) — always, in a `finally`. No-op on timeout. */
  release: () => void;
}

/**
 * Acquire a provisioning slot for `agentId`, holding (bounded by `ALINEOD_ADMISSION_TIMEOUT_MS`)
 * if none is free right now. Emits `agent.admission_queued`/`_granted`/`_timeout` only when a
 * real wait happens — the common uncontended path is silent by design, so the ledger stays a
 * signal for genuinely stuck spawns rather than noise on every spawn.
 *
 * `cancelled` is for a caller that can be stopped while it waits. It makes the wait for host memory
 * retry until memory is free (see `waitForMemory`) instead of ending at the timeout. The wait for
 * a slot is the same either way.
 */
export async function acquireAdmission(
  runId: string,
  agentId: string,
  cancelled?: () => boolean,
): Promise<AdmissionResult> {
  const slot = await acquireSlot(runId, agentId);
  if (slot.outcome === "timeout" || ADMISSION_MIN_FREE_MB <= 0) return slot;
  if (await waitForMemory(runId, agentId, cancelled)) return slot;
  slot.release();
  return { outcome: "timeout", release: () => {} };
}

/**
 * Hold until the host has `ALINEOD_ADMISSION_MIN_FREE_MB` free. Returns false when the caller
 * gave up: `cancelled` turned true, or, with no `cancelled`, `ALINEOD_ADMISSION_TIMEOUT_MS` ran out.
 *
 * Emits `agent.admission_memory_wait` when the first check finds too little. A caller that passes
 * `cancelled` is a spawn that must not fail for want of memory, so it keeps waiting and emits the
 * event again every `ALINEOD_ADMISSION_TIMEOUT_MS`: a stuck spawn stays visible in the ledger
 * without ending. A caller with no `cancelled` ends at the timeout with `agent.admission_timeout`
 * and `reason: "memory"`.
 */
async function waitForMemory(
  runId: string,
  agentId: string,
  cancelled?: () => boolean,
): Promise<boolean> {
  const need = ADMISSION_MIN_FREE_MB;
  if (hostMemory.freeMb() >= need) return true;
  const announce = () =>
    emit(runId, agentId, "agent.admission_memory_wait", {
      freeMb: Math.round(hostMemory.freeMb()),
      needMb: need,
    });
  announce();
  let deadline = Date.now() + ADMISSION_TIMEOUT_MS;
  for (;;) {
    await Bun.sleep(Math.min(ADMISSION_MEMORY_POLL_MS, Math.max(1, deadline - Date.now())));
    if (cancelled?.()) return false;
    if (hostMemory.freeMb() >= need) return true;
    if (Date.now() < deadline) continue;
    if (!cancelled) {
      emit(runId, agentId, "agent.admission_timeout", {
        waitedMs: ADMISSION_TIMEOUT_MS,
        reason: "memory",
      });
      return false;
    }
    announce();
    deadline = Date.now() + ADMISSION_TIMEOUT_MS;
  }
}

async function acquireSlot(runId: string, agentId: string): Promise<AdmissionResult> {
  if (tryAcquire()) return { outcome: "granted", release };

  emit(runId, agentId, "agent.admission_queued", { capacity: ADMISSION_CONCURRENCY });

  const waiter: Waiter = { grant: () => {} };
  const granted = new Promise<void>((resolve) => {
    waiter.grant = resolve;
  });
  waiters.push(waiter);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = await Promise.race([
    granted.then(() => false),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), ADMISSION_TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));

  if (timedOut) {
    const idx = waiters.indexOf(waiter);
    if (idx !== -1) {
      // Genuinely still queued — remove it and report the timeout. No slot was ever acquired,
      // so there is nothing to release.
      waiters.splice(idx, 1);
      emit(runId, agentId, "agent.admission_timeout", { waitedMs: ADMISSION_TIMEOUT_MS });
      return { outcome: "timeout", release: () => {} };
    }
    // `release()` already shifted this waiter out and granted it in the same tick the timeout
    // fired — the slot is real. Fall through and report it granted rather than leaking it.
  }

  emit(runId, agentId, "agent.admission_granted", {});
  return { outcome: "granted", release };
}

export class AdmissionTimeoutError extends Error {
  override readonly name = "AdmissionTimeoutError";
}

/**
 * Run `work` while holding a provisioning slot. Throws `AdmissionTimeoutError` if none frees up.
 * With `cancelled`, a wait for host memory does not end in that error: it goes on until memory is
 * free or `cancelled` is true, and a cancelled wait throws the error too.
 */
export async function withAdmission<T>(
  runId: string,
  agentId: string,
  work: () => Promise<T>,
  cancelled?: () => boolean,
): Promise<T> {
  const admission = await acquireAdmission(runId, agentId, cancelled);
  if (admission.outcome === "timeout") {
    throw new AdmissionTimeoutError("no provisioning slot became free in time");
  }
  try {
    return await work();
  } finally {
    admission.release();
  }
}
