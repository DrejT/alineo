/** Trigger routes: store, list, pause, resume and fire triggers, and receive webhooks. */
import { Elysia } from "elysia";
import { CreateTriggerBody, FireTriggerBody } from "../schema";
import { parseBody } from "./http";
import { actorOf, tenantOf } from "../access";
import { HttpError } from "../engine/errors";
import {
  addTrigger,
  fireTriggerNow,
  getTrigger,
  listTriggers,
  pauseTrigger,
  receiveWebhook,
  removeTrigger,
  resumeTrigger,
} from "../engine/triggers";
import { sseResponse } from "./sse";

function intQuery(value: string | undefined, name: string, fallback: number, max: number): number {
  const n = Number(value ?? String(fallback));
  if (!Number.isInteger(n) || n < 0 || n > max) {
    throw new HttpError(400, `${name} must be an integer between 0 and ${max}`, "INVALID_ARGUMENT");
  }
  return n;
}

export const triggersRoutes = new Elysia({ prefix: "/triggers" })
  .post("/", ({ body, set, request }) => {
    const parsed = parseBody(CreateTriggerBody, body);
    set.status = 201;
    return addTrigger(parsed, request, tenantOf(request), actorOf(request));
  })

  // Only the caller's triggers when authentication is on, every trigger when it is off.
  .get("/", ({ query, request }) => ({
    triggers: listTriggers(
      tenantOf(request),
      Math.max(1, intQuery(query.limit, "limit", 100, 500)),
    ),
  }))

  .get("/:triggerId", ({ params, query }) =>
    getTrigger(params.triggerId, intQuery(query.fires, "fires", 20, 200)),
  )

  .delete("/:triggerId", ({ params }) => {
    removeTrigger(params.triggerId);
    return new Response(null, { status: 204 });
  })

  .post("/:triggerId/pause", ({ params }) => pauseTrigger(params.triggerId))

  .post("/:triggerId/resume", ({ params }) => resumeTrigger(params.triggerId))

  .post("/:triggerId/fire", async ({ params, body, set }) => {
    const parsed = parseBody(FireTriggerBody, body ?? {});
    set.status = 202;
    return fireTriggerNow(params.triggerId, parsed);
  })

  // The trigger's own events (added, fired, skipped, …). Its runs have their own streams.
  .get("/:triggerId/events", ({ params, headers }) => {
    const lastEventId = Number(headers["last-event-id"] ?? "0") || 0;
    return sseResponse(params.triggerId, lastEventId);
  });

/**
 * `POST /hooks/:key` — outside operator authentication: a webhook sender holds no operator token.
 * The 256-bit key in the path is the credential, and a signature is checked too when the trigger
 * asks for one. The body is read raw, because the signature covers its exact bytes.
 */
export const hooksRoutes = new Elysia({ prefix: "/hooks" }).post(
  "/:key",
  ({ params, request }) => receiveWebhook(params.key, request),
  { parse: "none" },
);
