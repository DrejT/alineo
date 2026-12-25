/**
 * `GET /runs/:runId/events` — one Server-Sent Events stream carrying the whole swarm:
 * alineod's `agent_*` lifecycle events plus every live agent's forwarded harness events,
 * each tagged with `agentId`.
 *
 * Reconnect: honours `Last-Event-ID` (the ledger `seq`). Persisted events after that seq are
 * read from the ledger before the stream goes live; unpersisted text deltas in the gap are
 * lost, which is acceptable — they are ephemeral.
 *
 * Backpressure (D-e): the ledger is the buffer. The stream is either live, forwarding the bus, or
 * catching up, reading the ledger one page per `pull` — so only as fast as the client reads. A
 * live client that falls behind goes back to catching up. No persisted event is dropped or queued
 * without bound, however long the history. Ephemeral messages (no `id`, e.g. text deltas) are
 * dropped unless the stream is live and keeping up — nothing replays them anyway.
 */
import { readLedgerPage } from "../state/db";
import { onRun, type BusMessage } from "../bus";
import { redactEventData } from "../engine/redact";
import { SSE_HEARTBEAT_MS } from "../../config";

const PAGE_SIZE = 200;

function frame(id: number | undefined, event: string, data: unknown): string {
  const lines = [`event: ${event}`, `data: ${JSON.stringify(redactEventData(event, data))}`];
  if (id !== undefined) lines.unshift(`id: ${id}`);
  return lines.join("\n") + "\n\n";
}

/** The frame of a bus message, encoded once however many clients watch the run. */
const frames = new WeakMap<BusMessage, string>();
function frameOf(msg: BusMessage): string {
  let f = frames.get(msg);
  if (f === undefined) {
    f = frame(msg.id, msg.event, msg.data);
    frames.set(msg, f);
  }
  return f;
}

export function sseResponse(runId: string, lastEventId: number): Response {
  const enc = new TextEncoder();
  /** The `seq` of the last persisted event sent. */
  let cursor = lastEventId;
  /** False while the ledger holds events after `cursor` that the bus will not send again. */
  let live = false;
  let stop = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const backedUp = () => controller.desiredSize !== null && controller.desiredSize <= 0;
      const send = (s: string) => {
        try {
          controller.enqueue(enc.encode(s));
        } catch {
          stop();
        }
      };

      const off = onRun(runId, (msg: BusMessage) => {
        // Catching up: a persisted event is already in the ledger, where `pull` will read it.
        if (!live) return;
        if (msg.id === undefined) {
          if (!backedUp()) send(frameOf(msg));
          return;
        }
        if (msg.id <= cursor) return;
        if (backedUp()) {
          live = false; // leave it in the ledger; the next `pull` picks up from `cursor`
          return;
        }
        cursor = msg.id;
        send(frameOf(msg));
      });

      // keep-alive
      const hb = setInterval(() => {
        if (!backedUp()) send(`: ping\n\n`);
      }, SSE_HEARTBEAT_MS);

      stop = () => {
        off();
        clearInterval(hb);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };
    },

    // Called whenever the client has room for more.
    pull(controller) {
      if (live) return;
      try {
        const rows = readLedgerPage(runId, cursor, PAGE_SIZE);
        // Read and flag with no `await` between: nothing can be published in the gap.
        if (rows.length < PAGE_SIZE) live = true;
        if (rows.length === 0) return;
        const frames = rows.map((row) =>
          frame(row.seq, row.event, row.payload ? JSON.parse(row.payload) : {}),
        );
        cursor = rows[rows.length - 1]!.seq;
        controller.enqueue(enc.encode(frames.join("")));
      } catch (err) {
        stop();
        throw err;
      }
    },

    cancel() {
      stop();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    },
  });
}
