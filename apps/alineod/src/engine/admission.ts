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
 */
export async function acquireAdmission(runId: string, agentId: string): Promise<AdmissionResult> {
  const slot = await acquireSlot(runId, agentId);
  if (slot.outcome === "timeout" || ADMISSION_MIN_FREE_MB <= 0) return slot;
  if (await waitForMemory(runId, agentId)) return slot;
  slot.release();
  return { outcome: "timeout", release: () => {} };
}

/**
 * Hold until the host has `ALINEOD_ADMISSION_MIN_FREE_MB` free. False when the wait ran out of time.
 * Emits `agent.admission_memory_wait` once, when the first check finds too little, and
 * `agent.admission_timeout` (with `reason: "memory"`) when it gives up.
 */
async function waitForMemory(runId: string, agentId: string): Promise<boolean> {
  const need = ADMISSION_MIN_FREE_MB;
  if (hostMemory.freeMb() >= need) return true;
  emit(runId, agentId, "agent.admission_memory_wait", {
    freeMb: Math.round(hostMemory.freeMb()),
    needMb: need,
  });
  const deadline = Date.now() + ADMISSION_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await Bun.sleep(Math.min(ADMISSION_MEMORY_POLL_MS, Math.max(1, deadline - Date.now())));
    if (hostMemory.freeMb() >= need) return true;
  }
  emit(runId, agentId, "agent.admission_timeout", {
    waitedMs: ADMISSION_TIMEOUT_MS,
    reason: "memory",
  });
  return false;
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

/** Run `work` while holding a provisioning slot. Throws `AdmissionTimeoutError` if none frees up. */
export async function withAdmission<T>(
  runId: string,
  agentId: string,
  work: () => Promise<T>,
): Promise<T> {
  const admission = await acquireAdmission(runId, agentId);
  if (admission.outcome === "timeout") {
    throw new AdmissionTimeoutError("no provisioning slot became free in time");
  }
  try {
    return await work();
  } finally {
    admission.release();
  }
}
