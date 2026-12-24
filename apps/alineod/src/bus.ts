/**
 * In-process pub/sub for SSE fan-out, keyed by `runId`. One `EventEmitter` per run.
 *
 * Scope: single process, no cross-instance fan-out. A real deployment would put a
 * durable log / broker here — but the ledger replay in routes/events.ts already covers
 * reconnect-after-restart for persisted events, so a subscriber never depends on the bus for
 * correctness, only for liveness.
 */
import { EventEmitter } from "node:events";

/** What a subscriber receives. `id` is the ledger `seq` for persisted events, absent otherwise. */
export interface BusMessage {
  id?: number;
  event: string;
  data: unknown;
}

const emitters = new Map<string, EventEmitter>();

function emitterFor(runId: string): EventEmitter {
  let e = emitters.get(runId);
  if (!e) {
    e = new EventEmitter();
    e.setMaxListeners(0); // many SSE subscribers per run is expected
    emitters.set(runId, e);
  }
  return e;
}

/** Messages published from inside a listener, held until the one being delivered has reached everyone. */
const queued: Array<{ runId: string; msg: BusMessage }> = [];
let delivering = false;

/**
 * Deliver in the order published. A listener may emit an event of its own (a waiter that sees an
 * agent end emits `run.quiescent`). Delivered at once, that event would reach the listeners after
 * it before the one that caused it, and an SSE client would take the later id as its cursor and
 * never get the earlier event. So a message published during a delivery waits for it to finish.
 */
export function publish(runId: string, msg: BusMessage): void {
  queued.push({ runId, msg });
  if (delivering) return;
  delivering = true;
  let failure: { error: unknown } | undefined;
  for (let next = queued.shift(); next; next = queued.shift()) {
    try {
      // No emitter means nobody is listening to this run. Making one would only add an entry that
      // nothing removes.
      emitters.get(next.runId)?.emit("msg", next.msg);
    } catch (error) {
      // A listener threw: the ones after it missed this message, as before. Later messages still go.
      failure ??= { error };
    }
  }
  delivering = false;
  if (failure) throw failure.error;
}

/** Register a listener. Returns an unsubscribe function. */
export function onRun(runId: string, fn: (msg: BusMessage) => void): () => void {
  const e = emitterFor(runId);
  e.on("msg", fn);
  return () => {
    e.off("msg", fn);
    // The last subscriber is gone: drop the emitter, so a run nobody watches holds nothing here.
    if (e.listenerCount("msg") === 0 && emitters.get(runId) === e) emitters.delete(runId);
  };
}
