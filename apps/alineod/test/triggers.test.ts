/**
 * Triggers: schedules, the claim and crash recovery, missed occurrences, overlap, the daily cap,
 * auto-pause, manual fires, webhooks, event sources and their chain limit.
 *
 * The clock is the engine's (`startTriggers({ now })`) and the tick is driven by hand, so nothing
 * here waits for a real schedule.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { AlineoError } from "@alineo-labs/errors";
import { createApp } from "../src/app";
import { emit } from "../src/engine/emit";
import {
  recoverFires,
  scanEventSources,
  startTriggers,
  stopTriggers,
  tickTriggers,
} from "../src/engine/triggers";
import { triggerRunId } from "../src/ids";
import { db } from "../src/state/db";
import { getRun, rebuild } from "../src/state/projection";
import { app, call, deferred, events, spec, until } from "./helpers";
import { fakeSdk } from "./fakes";

const MINUTE = 60_000;
let clock = Math.ceil(Date.now() / MINUTE) * MINUTE;
const made: string[] = [];

beforeAll(() => {
  startTriggers({ intervalMs: 0, now: () => clock });
});
afterAll(() => stopTriggers());
afterEach(async () => {
  fakeSdk.reset();
  // Each test removes what it made, so a later clock jump fires nothing of an earlier test's.
  for (const id of made.splice(0)) await call("DELETE", `/triggers/${id}`);
});

// oxlint-disable-next-line typescript/no-explicit-any -- route bodies are asserted field by field
function schedule(extra: Record<string, any> = {}) {
  return {
    name: "every-minute",
    source: { kind: "schedule", everyMs: MINUTE },
    action: { spec: spec("worker"), prompt: "run for {{scheduledFor}}" },
    policy: { maxActiveRuns: 1, maxRunsPerDay: 100, ...extra.policy },
    ...extra,
    ...(extra.policy ? { policy: { maxActiveRuns: 1, maxRunsPerDay: 100, ...extra.policy } } : {}),
  };
}

async function add(body: unknown): Promise<string> {
  const res = await call("POST", "/triggers", body);
  if (res.status !== 201)
    throw new Error(`POST /triggers → ${res.status} ${JSON.stringify(res.body)}`);
  made.push(res.body.triggerId);
  return res.body.triggerId;
}

const triggerEvents = (id: string, type?: string) =>
  events(id).filter((e) => (type ? e.event === type : e.event.startsWith("trigger.")));

async function readTriggerEvent(id: string, eventName: string): Promise<Record<string, unknown>> {
  const res = await app.handle(new Request(`http://alineod.test/triggers/${id}/events`));
  expect(res.headers.get("content-type")).toBe("text/event-stream");
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const deadline = Date.now() + 5_000;
  try {
    while (Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const raw = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (raw.startsWith(":")) continue;
        let event = "";
        let data: Record<string, unknown> = {};
        for (const line of raw.split("\n")) {
          const [key, ...rest] = line.split(": ");
          const frameValue = rest.join(": ");
          if (key === "event") event = frameValue;
          if (key === "data") data = JSON.parse(frameValue) as Record<string, unknown>;
        }
        if (event === eventName) return data;
      }
    }
    throw new Error(`timed out waiting for ${eventName}`);
  } finally {
    await reader.cancel();
  }
}

async function advance(ms: number): Promise<void> {
  clock += ms;
  await tickTriggers();
}

async function closed(runId: string): Promise<void> {
  await until(() => getRun(runId)?.state === "closed", `${runId} to close`);
}

/** The root agent's first prompt, as `agent.spawned` recorded it (the run may already be closed). */
async function rootPrompts(runId: string): Promise<string[]> {
  const spawned = await until(
    () => events(runId).find((e) => e.event === "agent.spawned" && e.parentAgentId === null),
    "the root to spawn",
  );
  return spawned.prompt == null ? [] : [spawned.prompt as string];
}

describe("named tenant triggers", () => {
  test("stores the raw spec and prefixes resourceId and teamId once when fired", async () => {
    const server = createApp({
      authenticate: (r) =>
        r.headers.get("authorization") === "Bearer a" ? { tenantId: "acme" } : null,
    });
    const as = async (method: string, path: string, body?: unknown) => {
      const res = await server.handle(
        new Request(`http://alineod.test${path}`, {
          method,
          headers: { authorization: "Bearer a", "content-type": "application/json" },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
      );
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    };

    const created = await as(
      "POST",
      "/triggers",
      schedule({
        paused: true,
        action: {
          spec: spec("worker", { resourceId: "squad", teamId: "crew" }),
          prompt: "run",
        },
      }),
    );
    expect(created.status).toBe(201);
    const id = created.body.triggerId as string;
    made.push(id);

    const added = triggerEvents(id, "trigger.added")[0] as unknown as {
      trigger: { action: { spec: { resourceId: string; teamId: string } } };
    };
    expect(added.trigger.action.spec.resourceId).toBe("squad");
    expect(added.trigger.action.spec.teamId).toBe("crew");

    const fired = await as("POST", `/triggers/${id}/fire`, {});
    expect(fired.status).toBe(202);
    const runId = fired.body.runId as string;
    const spawned = await until(
      () => events(runId).find((e) => e.event === "agent.spawned" && e.parentAgentId === null),
      "the triggered root to spawn",
    );
    const stored = JSON.parse(spawned.specJson as string) as {
      resourceId: string;
      teamId: string;
    };
    expect(stored.resourceId).toBe("acme:squad");
    expect(stored.teamId).toBe("acme:crew");
    await closed(runId);
  });
});

describe("trigger events redaction", () => {
  test("hides literal env values in trigger.added on the events stream", async () => {
    const created = await call(
      "POST",
      "/triggers",
      schedule({
        paused: true,
        action: {
          spec: spec("worker", {
            env: { TOKEN: "ghp_literal_secret", REF: "${SOME_NAME}" },
          }),
          prompt: "run",
        },
      }),
    );
    expect(created.status).toBe(201);
    const id = created.body.triggerId as string;
    made.push(id);

    const frame = await readTriggerEvent(id, "trigger.added");
    const text = JSON.stringify(frame);
    expect(text).not.toContain("ghp_literal_secret");
    expect(text).toContain("[redacted]");
    expect(text).toContain("${SOME_NAME}");
    expect(frame.trigger).toMatchObject({ triggerId: id });
    expect(JSON.stringify(events(id))).toContain("ghp_literal_secret");
  });
});

describe("trigger view", () => {
  test("names the harness and model of the spec, and no env", async () => {
    const id = await add(
      schedule({
        paused: true,
        action: { spec: spec("worker", { env: { TOKEN: "literal-value" } }), prompt: "run" },
      }),
    );
    const view = (await call("GET", `/triggers/${id}`)).body;
    expect(view).toMatchObject({ specName: "worker", harness: "pi", model: "test-model" });
    expect(JSON.stringify(view)).not.toContain("literal-value");
    const listed = (await call("GET", "/triggers")).body.triggers.find(
      (t: { triggerId: string }) => t.triggerId === id,
    );
    expect(listed).toMatchObject({ harness: "pi", model: "test-model" });
  });

  test("reads the id of a harness or model given as an object", async () => {
    const id = await add(
      schedule({
        paused: true,
        action: {
          spec: {
            name: "worker",
            harness: { id: "pi" },
            model: { id: "test-model", provider: "google" },
          },
          prompt: "run",
        },
      }),
    );
    expect((await call("GET", `/triggers/${id}`)).body).toMatchObject({
      harness: "pi",
      model: "test-model",
    });
  });
});

describe("schedule", () => {
  test("fires once per occurrence, starts a run that closes by itself", async () => {
    const created = await call("POST", "/triggers", schedule());
    expect(created.status).toBe(201);
    const id = created.body.triggerId as string;
    made.push(id);
    expect(created.body).toMatchObject({
      state: "active",
      nextFireAt: clock + MINUTE,
      openRuns: 0,
    });

    await tickTriggers();
    expect(triggerEvents(id, "trigger.fired")).toHaveLength(0);

    await advance(MINUTE);
    await tickTriggers(); // the same occurrence again
    const fired = triggerEvents(id, "trigger.fired");
    expect(fired).toHaveLength(1);
    const scheduledFor = clock;
    expect(fired[0]).toMatchObject({
      fireId: `s:${scheduledFor}`,
      source: "schedule",
      origin: [id],
    });
    const runId = fired[0]!.runId as string;
    expect(runId).toBe(triggerRunId(id, `s:${scheduledFor}`));

    const started = events(runId).find((e) => e.event === "run.started");
    expect(started).toMatchObject({ triggerId: id, closeWhen: "quiescent" });
    expect(await rootPrompts(runId)).toEqual([`run for ${new Date(scheduledFor).toISOString()}`]);

    await closed(runId);
    const view = await call("GET", `/triggers/${id}`);
    expect(view.body).toMatchObject({ nextFireAt: scheduledFor + MINUTE, openRuns: 0 });
    expect(view.body.fires[0]).toMatchObject({ status: "fired", runId, outcome: "success" });
  });

  test("a crash between the claim and the run start: boot starts the run, once", async () => {
    const id = await add(schedule({ paused: true }));
    const fireId = "s:12345";
    const runId = triggerRunId(id, fireId);
    // What a process that died right after the claim leaves behind.
    emit(id, null, "trigger.fired", {
      fireId,
      source: "schedule",
      runId,
      prompt: "late",
      origin: [id],
    });
    expect(getRun(runId)).toBeNull();

    recoverFires();
    recoverFires();
    expect(getRun(runId)).not.toBeNull();
    expect(events(runId).filter((e) => e.event === "run.started")).toHaveLength(1);
    expect(await rootPrompts(runId)).toEqual(["late"]);
    await closed(runId);
  });

  test("occurrences missed past maxLatenessMs are one skip, and none fires", async () => {
    const id = await add({
      ...schedule({ policy: { maxLatenessMs: 2 * MINUTE } }),
      source: { kind: "schedule", everyMs: 10 * MINUTE },
    });
    const due = clock + 10 * MINUTE;
    // Down from before the first occurrence until 5 min after the third.
    await advance(35 * MINUTE);
    expect(triggerEvents(id, "trigger.fired")).toHaveLength(0);
    const [skip] = triggerEvents(id, "trigger.skipped");
    expect(skip).toMatchObject({ reason: "missed", count: 3, scheduledFor: due });
    expect((await call("GET", `/triggers/${id}`)).body.nextFireAt).toBe(due + 30 * MINUTE);
  });

  test("within maxLatenessMs the newest missed occurrence fires once, as a catch-up", async () => {
    const id = await add(schedule());
    await advance(3 * MINUTE);
    const fired = triggerEvents(id, "trigger.fired");
    expect(fired).toHaveLength(1);
    expect(fired[0]).toMatchObject({ scheduledFor: clock, catchUp: true });
    expect(triggerEvents(id, "trigger.skipped")[0]).toMatchObject({ reason: "missed", count: 2 });
    await closed(fired[0]!.runId as string);
  });

  test("overlap skip: an occurrence while maxActiveRuns runs are open is skipped", async () => {
    const id = await add(schedule());
    const gate = deferred();
    fakeSdk.startGate = gate.promise;
    await advance(MINUTE);
    const runId = triggerEvents(id, "trigger.fired")[0]!.runId as string;
    await advance(MINUTE);
    expect(triggerEvents(id, "trigger.fired")).toHaveLength(1);
    expect(triggerEvents(id, "trigger.skipped")[0]).toMatchObject({
      reason: "overlap",
      activeRunId: runId,
    });
    gate.resolve();
    await closed(runId);
  });

  test("overlap queue: one waits, the newest wins, and it starts when the run closes", async () => {
    const id = await add(schedule({ policy: { overlap: "queue" } }));
    const gate = deferred();
    fakeSdk.startGate = gate.promise;
    await advance(MINUTE);
    const first = triggerEvents(id, "trigger.fired")[0]!.runId as string;
    await advance(MINUTE);
    const older = clock;
    await advance(MINUTE);
    expect(triggerEvents(id, "trigger.queued").map((e) => e.scheduledFor)).toEqual([older, clock]);
    expect(triggerEvents(id, "trigger.skipped")[0]).toMatchObject({
      reason: "superseded",
      fireId: `s:${older}`,
    });
    expect((await call("GET", `/triggers/${id}`)).body.queued).toBe(true);

    gate.resolve();
    await closed(first);
    const fired = await until(() => {
      const f = triggerEvents(id, "trigger.fired");
      return f.length === 2 ? f : null;
    }, "the queued occurrence to fire");
    expect(fired[1]).toMatchObject({ fireId: `s:${clock}` });
    expect((await call("GET", `/triggers/${id}`)).body.queued).toBe(false);
    await closed(fired[1]!.runId as string);
  });

  test("maxRunsPerDay: a fire past it is skipped as rate", async () => {
    const id = await add(schedule({ policy: { maxRunsPerDay: 1 } }));
    await advance(MINUTE);
    await closed(triggerEvents(id, "trigger.fired")[0]!.runId as string);
    await advance(MINUTE);
    expect(triggerEvents(id, "trigger.fired")).toHaveLength(1);
    expect(triggerEvents(id, "trigger.skipped")[0]).toMatchObject({ reason: "rate" });
  });

  test("maxCostUsdPerDay: once its runs spent it, every source is skipped as cost", async () => {
    fakeSdk.costPerTurn = 0.6;
    const id = await add(schedule({ policy: { maxCostUsdPerDay: 1 } }));
    for (let i = 0; i < 2; i++) {
      await advance(MINUTE);
      const runId = triggerEvents(id, "trigger.fired")[i]!.runId as string;
      await closed(runId);
      const ended = events(runId).find((e) => e.event === "agent.ended");
      expect(ended).toMatchObject({ usage: { costUsd: 0.6, tokens: 42 } });
    }
    expect((await call("GET", `/triggers/${id}`)).body.costUsd24h).toBeCloseTo(1.2);

    await advance(MINUTE);
    expect(triggerEvents(id, "trigger.fired")).toHaveLength(2);
    expect(triggerEvents(id, "trigger.skipped")[0]).toMatchObject({
      reason: "cost",
      detail: "$1.20 spent in the last 24 hours, and maxCostUsdPerDay is $1.00",
    });
    const manual = await call("POST", `/triggers/${id}/fire`, {});
    expect(manual.body).toMatchObject({ fired: false, status: "skipped", reason: "cost" });
  });

  test("a run with no reported cost counts as nothing, and does not stop the trigger", async () => {
    const id = await add(schedule({ policy: { maxCostUsdPerDay: 1 } }));
    await advance(MINUTE);
    const runId = triggerEvents(id, "trigger.fired")[0]!.runId as string;
    await closed(runId);
    expect(events(runId).find((e) => e.event === "agent.ended")?.usage).toBeUndefined();
    await advance(MINUTE);
    expect(triggerEvents(id, "trigger.fired")).toHaveLength(2);
    await closed(triggerEvents(id, "trigger.fired")[1]!.runId as string);
    expect((await call("GET", `/triggers/${id}`)).body.costUsd24h).toBe(0);
  });

  test("three runs that fail with the same error code pause the trigger", async () => {
    const id = await add(schedule());
    fakeSdk.startError = new AlineoError("SANDBOX_START_FAILED", "the image does not exist");
    for (let i = 0; i < 3; i++) {
      await advance(MINUTE);
      const fired = triggerEvents(id, "trigger.fired");
      expect(fired).toHaveLength(i + 1);
      await closed(fired[i]!.runId as string);
    }
    const paused = await until(
      () => triggerEvents(id, "trigger.paused")[0],
      "the trigger to pause",
    );
    expect(paused).toMatchObject({ reason: "failures", errorCode: "SANDBOX_START_FAILED" });
    const view = (await call("GET", `/triggers/${id}`)).body;
    expect(view).toMatchObject({ state: "paused", pausedReason: "failures" });

    await advance(MINUTE);
    expect(triggerEvents(id, "trigger.fired")).toHaveLength(3);

    // After a resume the old failures do not count: one more failure does not pause it again.
    await call("POST", `/triggers/${id}/resume`);
    await advance(MINUTE);
    await closed(triggerEvents(id, "trigger.fired")[3]!.runId as string);
    await Bun.sleep(20);
    expect((await call("GET", `/triggers/${id}`)).body.state).toBe("active");
  });
});

describe("manual fire", () => {
  test("works while paused, fences the test payload, and dedupes an idempotency key", async () => {
    const id = await add(schedule({ paused: true }));
    const res = await call("POST", `/triggers/${id}/fire`, {
      payload: { issue: 42 },
      idempotencyKey: "k1",
    });
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ fired: true, status: "fired", fireId: "m:k1" });
    const prompts = await rootPrompts(res.body.runId);
    expect(prompts[0]).toContain("run for ");
    expect(prompts[0]).toMatch(
      /<untrusted-payload-[0-9a-f]+>\n\{\n {2}"issue": 42\n\}\n<\/untrusted-payload-/,
    );

    const again = await call("POST", `/triggers/${id}/fire`, { idempotencyKey: "k1" });
    expect(again.body).toMatchObject({ status: "duplicate", runId: res.body.runId });
    await closed(res.body.runId);
  });
});

function hook(
  path: string,
  body: string,
  headers: Record<string, string> = {},
  server = createApp(),
) {
  return server.handle(
    new Request(`http://alineod.test${path}`, {
      method: "POST",
      body,
      headers: { "content-type": "application/json", ...headers },
    }),
  );
}

describe("webhook", () => {
  const webhook = (source: Record<string, unknown> = {}) => ({
    ...schedule(),
    name: "on-issue",
    source: { kind: "webhook", ...source },
  });

  test("starts paused, fires per delivery once, filters, and keeps its key secret", async () => {
    const created = await call("POST", "/triggers", webhook({ filter: { action: "opened" } }));
    expect(created.status).toBe(201);
    const id = created.body.triggerId as string;
    made.push(id);
    expect(created.body.state).toBe("paused");
    const path = created.body.webhookPath as string;
    expect(path).toMatch(/^\/hooks\/[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify((await call("GET", `/triggers/${id}`)).body)).not.toContain(
      path.slice(7),
    );

    const body = JSON.stringify({ action: "opened", number: 7 });
    const whilePaused = await hook(path, body, { "x-github-delivery": "d0" });
    expect(whilePaused.status).toBe(202);
    expect(await whilePaused.json()).toMatchObject({ status: "skipped", reason: "disabled" });

    await call("POST", `/triggers/${id}/resume`);
    const first = await hook(path, body, { "x-github-delivery": "d1" });
    expect(first.status).toBe(202);
    const fired = (await first.json()) as { status: string; runId: string };
    expect(fired.status).toBe("fired");
    const prompt = (await rootPrompts(fired.runId))[0]!;
    expect(prompt).toContain('"number": 7');

    const retry = await hook(path, body, { "x-github-delivery": "d1" });
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ status: "duplicate" });

    const other = await hook(path, JSON.stringify({ action: "closed" }), {
      "x-github-delivery": "d2",
    });
    expect(await other.json()).toMatchObject({ status: "ignored", reason: "filter" });

    expect((await hook("/hooks/not-a-key", body)).status).toBe(404);
    expect((await hook(path, "{not json", { "x-github-delivery": "d3" })).status).toBe(400);
    expect(triggerEvents(id, "trigger.fired")).toHaveLength(1);
    await closed(fired.runId);
  });

  test("a GitHub signature is required when the trigger asks for one", async () => {
    process.env.TEST_TRIGGER_SECRET = "hush";
    const created = await call(
      "POST",
      "/triggers",
      webhook({ hmac: { secretEnv: "TEST_TRIGGER_SECRET", scheme: "github" } }),
    );
    made.push(created.body.triggerId);
    await call("POST", `/triggers/${created.body.triggerId}/resume`);
    const path = created.body.webhookPath as string;
    const body = JSON.stringify({ ref: "main" });

    expect((await hook(path, body)).status).toBe(401);
    expect((await hook(path, body, { "x-hub-signature-256": "sha256=00" })).status).toBe(401);
    const sig = `sha256=${createHmac("sha256", "hush").update(body).digest("hex")}`;
    const ok = await hook(path, body, { "x-hub-signature-256": sig, "x-github-delivery": "g1" });
    expect(ok.status).toBe(202);
    await closed(((await ok.json()) as { runId: string }).runId);
  });

  test("an unset signing secret fails closed", async () => {
    const created = await call(
      "POST",
      "/triggers",
      webhook({ hmac: { secretEnv: "TEST_TRIGGER_SECRET_UNSET", scheme: "github" } }),
    );
    made.push(created.body.triggerId);
    await call("POST", `/triggers/${created.body.triggerId}/resume`);
    const body = "{}";
    const sig = `sha256=${createHmac("sha256", "").update(body).digest("hex")}`;
    expect(
      (await hook(created.body.webhookPath, body, { "x-hub-signature-256": sig })).status,
    ).toBe(401);
  });

  test("Standard Webhooks: signed id and timestamp, with a replay window", async () => {
    const secret = `whsec_${Buffer.from("standard-secret").toString("base64")}`;
    process.env.TEST_TRIGGER_STANDARD = secret;
    const created = await call(
      "POST",
      "/triggers",
      webhook({ hmac: { secretEnv: "TEST_TRIGGER_STANDARD", scheme: "standard" } }),
    );
    made.push(created.body.triggerId);
    await call("POST", `/triggers/${created.body.triggerId}/resume`);
    const path = created.body.webhookPath as string;
    const body = JSON.stringify({ type: "deploy" });
    const sign = (id: string, ts: number) => ({
      "webhook-id": id,
      "webhook-timestamp": String(ts),
      "webhook-signature": `v1,${createHmac("sha256", new TextEncoder().encode("standard-secret"))
        .update(`${id}.${ts}.${body}`)
        .digest("base64")}`,
    });
    const nowS = Math.floor(clock / 1000);
    expect((await hook(path, body, sign("msg_old", nowS - 600))).status).toBe(401);
    const ok = await hook(path, body, sign("msg_1", nowS));
    expect(ok.status).toBe(202);
    await closed(((await ok.json()) as { runId: string }).runId);
  });

  test("needs no operator token, and tenants cannot see each other's triggers", async () => {
    const authed = createApp({
      authenticate: (r) => {
        const h = r.headers.get("authorization");
        return h === "Bearer a" ? { tenantId: "a" } : h === "Bearer b" ? { tenantId: "b" } : null;
      },
    });
    const as = async (token: string, method: string, path: string, body?: unknown) => {
      const res = await authed.handle(
        new Request(`http://alineod.test${path}`, {
          method,
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
      );
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    };
    const created = await as("a", "POST", "/triggers", { ...webhook(), paused: false });
    expect(created.status).toBe(201);
    const id = created.body.triggerId as string;
    made.push(id);

    for (const [method, path] of [
      ["GET", `/triggers/${id}`],
      ["POST", `/triggers/${id}/pause`],
      ["POST", `/triggers/${id}/resume`],
      ["POST", `/triggers/${id}/fire`],
      ["GET", `/triggers/${id}/events`],
      ["DELETE", `/triggers/${id}`],
    ] as const) {
      expect((await as("b", method, path, method === "POST" ? {} : undefined)).status).toBe(404);
    }
    expect((await as("b", "GET", "/triggers")).body.triggers).toEqual([]);
    expect(
      (await as("a", "GET", "/triggers")).body.triggers.map(
        (t: { triggerId: string }) => t.triggerId,
      ),
    ).toEqual([id]);

    const res = await hook(created.body.webhookPath, "{}", { "x-github-delivery": "t1" }, authed);
    expect(res.status).toBe(202);
    const { runId } = (await res.json()) as { runId: string };
    expect(getRun(runId)?.tenant_id).toBe("a");
    await closed(runId);
  });
});

describe("event source", () => {
  test("fires on another trigger's closed run, and carries the chain", async () => {
    const a = await add(schedule({ paused: true }));
    const b = await add({
      ...schedule(),
      name: "after-a",
      source: { kind: "event", events: ["run.closed"], triggerId: a },
      paused: false,
    });
    const first = await call("POST", `/triggers/${a}/fire`, {});
    await closed(first.body.runId);
    await scanEventSources();
    const fired = await until(() => triggerEvents(b, "trigger.fired")[0], "b to fire");
    expect(fired).toMatchObject({ source: "event", origin: [a, b] });
    expect(await rootPrompts(fired.runId as string)).toEqual([
      expect.stringContaining('"event": "run.closed"'),
    ]);
    await closed(fired.runId as string);
  });

  test("two triggers that fire on each other's runs stop: none fires twice in one chain", async () => {
    // x and y both fire on every closed run, their own and each other's included.
    const watcher = (name: string) => ({
      ...schedule({ policy: { maxActiveRuns: 10 } }),
      name,
      source: { kind: "event", events: ["run.closed"] },
      paused: false,
    });
    const x = await add(watcher("x"));
    const y = await add(watcher("y"));
    const plain = await call("POST", "/runs", {
      spec: spec("plain"),
      prompt: "hi",
      closeWhen: "quiescent",
    });
    await closed(plain.body.runId);

    // plain → x, plain → y, then x → y and y → x. Every later hop names a trigger twice.
    const settled = async () => {
      for (let i = 0; i < 50; i++) {
        await scanEventSources();
        await Bun.sleep(20);
      }
    };
    await until(() => triggerEvents(x, "trigger.fired").length === 2, "x to fire twice");
    await until(() => triggerEvents(y, "trigger.fired").length === 2, "y to fire twice");
    await settled();
    const origins = (id: string) => triggerEvents(id, "trigger.fired").map((e) => e.origin);
    expect(origins(x)).toEqual(expect.arrayContaining([[x], [y, x]]));
    expect(origins(y)).toEqual(expect.arrayContaining([[y], [x, y]]));
    expect(triggerEvents(x, "trigger.fired")).toHaveLength(2);
    expect(triggerEvents(y, "trigger.fired")).toHaveLength(2);
    expect(triggerEvents(x, "trigger.skipped").every((e) => e.reason === "chain")).toBe(true);
    for (const e of [...triggerEvents(x, "trigger.fired"), ...triggerEvents(y, "trigger.fired")]) {
      await closed(e.runId as string);
    }
    await call("DELETE", `/triggers/${x}`);
    await call("DELETE", `/triggers/${y}`);
  }, 15_000);

  test("the chain stops at three triggers", async () => {
    const p = await add(schedule({ paused: true }));
    const q = await add({
      ...schedule(),
      name: "q",
      source: { kind: "event", events: ["run.closed"], triggerId: p },
      paused: false,
    });
    const r = await add({
      ...schedule(),
      name: "r",
      source: { kind: "event", events: ["run.closed"], triggerId: q },
      paused: false,
    });
    const s = await add({
      ...schedule(),
      name: "s",
      source: { kind: "event", events: ["run.closed"], triggerId: r },
      paused: false,
    });
    const start = await call("POST", `/triggers/${p}/fire`, {});
    await closed(start.body.runId);
    const qFire = await until(() => triggerEvents(q, "trigger.fired")[0], "q to fire");
    await closed(qFire.runId as string);
    const rFire = await until(() => triggerEvents(r, "trigger.fired")[0], "r to fire");
    expect(rFire.origin).toEqual([p, q, r]);
    await closed(rFire.runId as string);
    const refused = await until(() => triggerEvents(s, "trigger.skipped")[0], "s to refuse");
    expect(refused).toMatchObject({ reason: "chain", detail: `chain: ${p} > ${q} > ${r} > ${s}` });
    expect(triggerEvents(s, "trigger.fired")).toHaveLength(0);
  });
});

describe("validation", () => {
  test("refuses what cannot run unattended, loops on trigger events, and bad schedules", async () => {
    const bad = async (body: unknown) => (await call("POST", "/triggers", body)).status;
    expect(await bad({ ...schedule(), action: { spec: spec("w", { permissions: "ask" }) } })).toBe(
      400,
    );
    expect(await bad({ ...schedule(), action: { spec: spec("w", { onFailure: "ask" }) } })).toBe(
      400,
    );
    expect(await bad({ ...schedule(), source: { kind: "event", events: ["trigger.fired"] } })).toBe(
      400,
    );
    expect(await bad({ ...schedule(), source: { kind: "schedule", cron: "61 * * * *" } })).toBe(
      400,
    );
    expect(
      await bad({
        ...schedule(),
        source: { kind: "schedule", cron: "0 9 * * *", timezone: "Mars/Base" },
      }),
    ).toBe(400);
    expect(await bad({ ...schedule(), source: { kind: "schedule", everyMs: 1_000 } })).toBe(400);
    expect(await bad({ ...schedule(), policy: { maxActiveRuns: 1 } })).toBe(400);

    const allowed = await add({
      ...schedule({ policy: { allowHolds: true } }),
      action: { spec: spec("w", { permissions: "ask" }) },
    });
    expect(allowed).toMatch(/^tr_/);
  });
});

describe("warnings", () => {
  test("a spec that can spawn, on a daemon with no agent API, is stored with a warning", async () => {
    stopTriggers();
    startTriggers({ intervalMs: 0, now: () => clock, agentApi: false });
    try {
      const swarm = await call("POST", "/triggers", {
        ...schedule({ paused: true }),
        action: { spec: spec("root", { spawnDepth: 1 }) },
      });
      expect(swarm.status).toBe(201);
      made.push(swarm.body.triggerId);
      expect(swarm.body.warnings).toHaveLength(1);
      expect(swarm.body.warnings[0]).toContain("ALINEOD_AGENT_URL is not set");
      expect(swarm.body.warnings[0]).toContain("outside the run");

      const byBudget = await call("POST", "/triggers", {
        ...schedule({ paused: true }),
        action: { spec: spec("root", { spawnDepth: 1 }), budget: { spawnDepth: 0 } },
      });
      expect(byBudget.status).toBe(201);
      made.push(byBudget.body.triggerId);
      expect(byBudget.body.warnings).toBeUndefined();
    } finally {
      stopTriggers();
      startTriggers({ intervalMs: 0, now: () => clock });
    }
    const on = await call("POST", "/triggers", {
      ...schedule({ paused: true }),
      action: { spec: spec("root", { spawnDepth: 1 }) },
    });
    expect(on.status).toBe(201);
    made.push(on.body.triggerId);
    expect(on.body.warnings).toBeUndefined();
  });
});

describe("webhook without authentication", () => {
  test("is stored with a warning, and without one when the API needs a token", async () => {
    const open = await call("POST", "/triggers", {
      name: "hook",
      source: { kind: "webhook" },
      action: { spec: spec("w") },
      policy: { maxActiveRuns: 1, maxRunsPerDay: 10 },
    });
    expect(open.status).toBe(201);
    made.push(open.body.triggerId);
    expect(open.body.warnings).toHaveLength(1);
    expect(open.body.warnings[0]).toContain("ALINEOD_AUTH_TOKEN is not set");

    stopTriggers();
    startTriggers({ intervalMs: 0, now: () => clock, authenticated: true });
    try {
      const closed = await call("POST", "/triggers", {
        name: "hook",
        source: { kind: "webhook" },
        action: { spec: spec("w") },
        policy: { maxActiveRuns: 1, maxRunsPerDay: 10 },
      });
      expect(closed.status).toBe(201);
      made.push(closed.body.triggerId);
      expect(closed.body.warnings).toBeUndefined();
    } finally {
      stopTriggers();
      startTriggers({ intervalMs: 0, now: () => clock });
    }
  });
});

test("the trigger tables rebuild from the ledger to the same rows", () => {
  const snapshot = () => ({
    triggers: db.query("SELECT * FROM triggers ORDER BY trigger_id").all(),
    fires: db.query("SELECT * FROM trigger_fires ORDER BY trigger_id, fire_id").all(),
    costs: db.query("SELECT * FROM trigger_run_costs ORDER BY run_id, agent_id").all(),
  });
  const before = snapshot();
  expect(before.fires.length).toBeGreaterThan(0);
  rebuild();
  expect(snapshot()).toEqual(before);
});
