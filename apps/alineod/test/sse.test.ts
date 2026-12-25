/** GET /runs/:runId/events — replay, Last-Event-ID, live delivery, and persisted vs ephemeral events. */
import { afterEach, describe, expect, test } from "bun:test";
import { app, call, deferred, events, startRun, until } from "./helpers";
import { publish } from "../src/bus";
import { appendRow } from "../src/state/db";
import { fakeSdk } from "./fakes";

afterEach(() => fakeSdk.reset());

interface Frame {
  id?: number;
  event: string;
  data: Record<string, unknown>;
}

/** Open the stream and collect parsed frames until `stop` returns true. */
async function collect(
  runId: string,
  stop: (frames: Frame[]) => boolean,
  opts: { lastEventId?: number; afterOpen?: () => Promise<void> } = {},
): Promise<Frame[]> {
  const headers: Record<string, string> = {};
  if (opts.lastEventId !== undefined) headers["last-event-id"] = String(opts.lastEventId);
  const res = await app.handle(
    new Request(`http://alineod.test/runs/${runId}/events`, { headers }),
  );
  expect(res.headers.get("content-type")).toBe("text/event-stream");

  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const frames: Frame[] = [];
  let buffer = "";
  const afterOpen = opts.afterOpen?.();
  const deadline = Date.now() + 5_000;

  try {
    while (!stop(frames)) {
      if (Date.now() > deadline)
        throw new Error(`stream timed out; got ${frames.map((f) => f.event).join(",")}`);
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const raw = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (raw.startsWith(":")) continue; // heartbeat
        const frame: Partial<Frame> = {};
        for (const line of raw.split("\n")) {
          const [key, ...rest] = line.split(": ");
          const value = rest.join(": ");
          if (key === "id") frame.id = Number(value);
          if (key === "event") frame.event = value;
          if (key === "data") frame.data = JSON.parse(value);
        }
        frames.push(frame as Frame);
      }
    }
  } finally {
    await reader.cancel();
    await afterOpen;
  }
  return frames;
}

test("replays the run's persisted history on connect, in seq order", async () => {
  const { runId, rootAgentId } = await startRun({ prompt: "hi" });
  await until(async () => (await call("GET", `/agents/${rootAgentId}`)).body.state === "done");
  const ledger = events(runId);

  const frames = await collect(runId, (f) => f.length >= ledger.length);
  expect(frames.map((f) => f.id)).toEqual(ledger.map((e) => e.seq));
  expect(frames[0]).toMatchObject({ event: "run.started", data: { agentId: null, runId } });
  expect(frames.find((f) => f.event === "agent.ended")?.data).toMatchObject({
    agentId: rootAgentId,
    outcome: "success",
  });
});

test("Last-Event-ID replays only what came after it", async () => {
  const { runId, rootAgentId } = await startRun({ prompt: "hi" });
  await until(async () => (await call("GET", `/agents/${rootAgentId}`)).body.state === "done");
  const ledger = events(runId);
  const cut = ledger[2]!.seq;

  const frames = await collect(runId, (f) => f.length >= ledger.length - 3, { lastEventId: cut });
  expect(frames.map((f) => f.id)).toEqual(ledger.filter((e) => e.seq > cut).map((e) => e.seq));
});

describe("secrets in a spec", () => {
  test("the stream shows no literal env value, in a replay or in the ledger copy it is read from", async () => {
    const run = await startRun({
      spec: {
        name: "root",
        harness: "pi",
        model: "test-model",
        env: { TOKEN: "ghp_literal_secret", REF: "${SOME_NAME}" },
      },
    });
    const frames = await collect(run.runId, (f) => f.some((x) => x.event === "agent.spawned"));
    const spawned = frames.find((f) => f.event === "agent.spawned")!;
    const text = JSON.stringify(spawned.data);
    expect(text).not.toContain("ghp_literal_secret");
    expect(text).toContain("[redacted]");
    expect(text).toContain("${SOME_NAME}");
    // The ledger keeps the real spec: alineod needs it to bring the agent back.
    expect(JSON.stringify(events(run.runId))).toContain("ghp_literal_secret");
  });
});

describe("live delivery", () => {
  test("lifecycle events arrive as they happen", async () => {
    const { runId, rootAgentId } = await startRun();
    const history = events(runId).length;

    const frames = await collect(runId, (f) => f.some((x) => x.event === "agent.steered"), {
      afterOpen: async () => {
        await Bun.sleep(20);
        await call("POST", `/agents/${rootAgentId}/steer`, { message: "go left" });
      },
    });
    expect(frames.length).toBe(history + 1);
    expect(frames.at(-1)).toMatchObject({
      event: "agent.steered",
      data: { agentId: rootAgentId, message: "go left" },
    });
    expect(frames.at(-1)!.id).toBeGreaterThan(frames.at(-2)!.id!);
  });

  test("two clients on one run get the same live frames", async () => {
    const { runId, rootAgentId } = await startRun();
    const stopAt = (f: Frame[]) => f.some((x) => x.event === "agent.steered");
    const steer = async () => {
      await Bun.sleep(40);
      await call("POST", `/agents/${rootAgentId}/steer`, { message: "go left" });
    };
    const [a, b] = await Promise.all([
      collect(runId, stopAt, { afterOpen: steer }),
      collect(runId, stopAt),
    ]);
    expect(a.at(-1)).toMatchObject({ event: "agent.steered", data: { message: "go left" } });
    expect(b.at(-1)).toEqual(a.at(-1)!);
  });

  test("milestone harness events carry an id and are persisted; text deltas don't", async () => {
    const { runId, rootAgentId } = await startRun();
    const gate = deferred();

    const frames = await collect(runId, (f) => f.some((x) => x.event === "tool.started"), {
      afterOpen: async () => {
        await Bun.sleep(20);
        const root = fakeSdk.sandboxes.get(
          (await call("GET", `/agents/${rootAgentId}`)).body.sandboxId,
        )!;
        root.turn = {
          events: [
            { type: "text", text: "thinking" },
            { type: "tool_start", toolName: "bash" },
          ],
          gate: gate.promise,
        };
        await call("POST", `/agents/${rootAgentId}/prompt`, { text: "run ls" });
      },
    });

    // The harness sends `text` and `tool_start`; alineod publishes `message.updated` and
    // `tool.started`. `text` was always a delta of exactly one message, which is what the
    // new name says out loud.
    const text = frames.find((f) => f.event === "message.updated")!;
    const tool = frames.find((f) => f.event === "tool.started")!;
    expect(text).toMatchObject({ data: { agentId: rootAgentId, text: "thinking" } });
    expect(text.id).toBeUndefined();
    expect(tool.id).toBeNumber();
    expect(tool.data).toMatchObject({ agentId: rootAgentId, toolName: "bash" });

    const persisted = events(runId).map((e) => e.event);
    expect(persisted).toContain("tool.started");
    expect(persisted).not.toContain("message.updated");
    expect(persisted).not.toContain("text");
    gate.resolve();
  });
});

describe("a long history and a slow reader", () => {
  /** A run whose root has finished, so the only new events are the ones a test appends. */
  async function idleRun(): Promise<{ runId: string; rootAgentId: string }> {
    const run = await startRun({ prompt: "hi" });
    await until(
      async () => (await call("GET", `/agents/${run.rootAgentId}`)).body.state === "done",
    );
    return run;
  }

  /** Persist and publish one event, as `emit` does. */
  function append(runId: string, agentId: string, message: string): void {
    const { seq } = appendRow(runId, agentId, "agent.steered", { agentId, message });
    publish(runId, { id: seq, event: "agent.steered", data: { agentId, message } });
  }

  const seqs = (runId: string) => events(runId).map((e) => e.seq);

  test("replays every event of a long history", async () => {
    const { runId, rootAgentId } = await idleRun();
    for (let i = 0; i < 2_000; i++) append(runId, rootAgentId, `old ${i}`);
    const expected = seqs(runId);

    const frames = await collect(runId, (f) => f.length >= expected.length);
    expect(frames.map((f) => f.id)).toEqual(expected);
  });

  test("events published during a replay arrive once, after the history", async () => {
    const { runId, rootAgentId } = await idleRun();
    for (let i = 0; i < 2_000; i++) append(runId, rootAgentId, `old ${i}`);

    const frames = await collect(runId, (f) => f.some((x) => x.data.message === "new 49"), {
      afterOpen: async () => {
        for (let i = 0; i < 50; i++) append(runId, rootAgentId, `new ${i}`);
      },
    });
    expect(frames.map((f) => f.id)).toEqual(seqs(runId));
  });

  test("a reader that stops reading loses nothing and stays connected", async () => {
    const { runId, rootAgentId } = await idleRun();
    const res = await app.handle(new Request(`http://alineod.test/runs/${runId}/events`));
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let body = "";
    const readUntil = async (marker: string) => {
      while (!body.includes(marker)) {
        const { value, done } = await reader.read();
        if (done) throw new Error("the stream closed");
        body += decoder.decode(value, { stream: true });
      }
    };

    await readUntil("run.started");
    // Caught up and live. Nothing reads while this burst arrives.
    await Bun.sleep(20);
    for (let i = 0; i < 2_000; i++) append(runId, rootAgentId, `burst ${i}`);
    await readUntil(`"burst 1999"`);
    // Still live afterwards.
    append(runId, rootAgentId, "later");
    await readUntil(`"later"`);
    await reader.cancel();

    const ids = [...body.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
    expect(ids).toEqual(seqs(runId));
  });
});
