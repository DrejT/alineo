/**
 * A request that carries a body must say it is JSON.
 *
 * Why: with no authentication (the default for a local daemon), nothing tied a request to its
 * caller, so any web page the operator opened could `POST http://localhost:4600/runs` from a form.
 * Browsers send `multipart/form-data`, `application/x-www-form-urlencoded` and `text/plain`
 * cross-origin without a preflight, and Elysia parses all three into the body object, so a page
 * could start a run with a spec of its own. A JSON body is the one type a browser does not send
 * across origins without a preflight, and the daemon answers no preflight, so the page's request
 * never leaves the browser.
 *
 * A request with no body (a POST that only names an action, such as `/agents/:id/stop`) is left
 * alone, and so is any GET, HEAD or OPTIONS.
 */
import { Elysia } from "elysia";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** `application/json`, with or without a charset, and `application/<x>+json`. */
const JSON_TYPE = /^application\/(?:[\w.+-]+\+)?json\s*(?:;|$)/i;

/**
 * Whether this request has a body. Bun leaves `request.body` null for a request with no body
 * (checked: a POST with none, and one with an empty string), so that is the signal. The headers
 * cover a request built another way.
 */
function hasBody(request: Request): boolean {
  if (request.body !== null) return true;
  if (Number(request.headers.get("content-length") ?? 0) > 0) return true;
  return request.headers.has("transfer-encoding");
}

/** The 415 answer for a request that should be refused, or `null` when it may go on. */
function jsonBodyRefusal(request: Request): Response | null {
  if (SAFE_METHODS.has(request.method) || !hasBody(request)) return null;
  const type = request.headers.get("content-type") ?? "";
  if (JSON_TYPE.test(type)) return null;
  return Response.json(
    {
      error: `a request body must be application/json (got ${type === "" ? "no content-type" : type})`,
      code: "UNSUPPORTED_MEDIA_TYPE",
    },
    { status: 415 },
  );
}

export const jsonBodyPlugin = new Elysia({ name: "alineod-json-body" }).onRequest(({ request }) =>
  jsonBodyRefusal(request),
);
