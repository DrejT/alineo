/**
 * A first-party relay for PostHog, after https://posthog.com/docs/advanced/proxy/cloudflare.
 *
 * Each site sends its PostHog traffic to `/relay/*` on its own host. This Worker strips the
 * prefix and forwards the request to PostHog's US hosts:
 *   /relay/static/*, /relay/array/*  → us-assets.i.posthog.com (SDK files and remote config, cached)
 *   everything else                  → us.i.posthog.com (events, flags)
 *
 * The path is not called /ingest or /analytics, because blockers match those names.
 *
 * Privacy: the Cookie header is never forwarded, and Authorization only as a Bearer token (capture
 * v1 SDKs send the project token that way). The visitor's IP goes to PostHog as X-Forwarded-For,
 * so locations are the visitor's and not Cloudflare's.
 */

const PREFIX = "/relay";
const API_HOST = "us.i.posthog.com";
const ASSET_HOST = "us-assets.i.posthog.com";

/** The PostHog URL a request to this Worker goes to, or null for a path outside the prefix. */
export function upstreamUrl(url: URL): URL | null {
  if (url.pathname !== PREFIX && !url.pathname.startsWith(`${PREFIX}/`)) return null;
  const path = url.pathname.slice(PREFIX.length) || "/";
  const asset = path.startsWith("/static/") || path.startsWith("/array/");
  return new URL(`https://${asset ? ASSET_HOST : API_HOST}${path}${url.search}`);
}

/** The headers sent to PostHog: no cookies, Authorization only as a Bearer token, the visitor's IP. */
export function upstreamHeaders(request: Request, host: string): Headers {
  const headers = new Headers(request.headers);
  headers.delete("cookie");
  const auth = headers.get("authorization");
  if (auth !== null && !/^Bearer\s/i.test(auth)) headers.delete("authorization");
  headers.set("host", host);
  const ip = request.headers.get("cf-connecting-ip");
  if (ip) headers.set("x-forwarded-for", ip);
  else headers.delete("x-forwarded-for");
  return headers;
}

async function forward(request: Request, target: URL): Promise<Response> {
  const init: RequestInit = {
    method: request.method,
    headers: upstreamHeaders(request, target.host),
    redirect: "manual",
  };
  if (request.method !== "GET" && request.method !== "HEAD") init.body = request.body;
  return fetch(target.toString(), init);
}

/** SDK files and remote config change rarely: keep them in Cloudflare's cache with PostHog's own cache-control. */
async function asset(request: Request, target: URL, ctx: ExecutionContext): Promise<Response> {
  const cache = caches.default;
  const key = new Request(target.toString(), { method: "GET" });
  const hit = await cache.match(key);
  if (hit) return hit;
  const response = await forward(request, target);
  if (request.method === "GET" && response.ok) ctx.waitUntil(cache.put(key, response.clone()));
  return response;
}

export default {
  async fetch(request: Request, _env: unknown, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const target = upstreamUrl(url);
    if (target === null) return new Response("Not found", { status: 404 });
    return target.host === ASSET_HOST ? asset(request, target, ctx) : forward(request, target);
  },
} satisfies ExportedHandler;
