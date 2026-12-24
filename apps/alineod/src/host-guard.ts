/**
 * With no authentication, only a request that names this machine by address or as `localhost` may
 * pass.
 *
 * Why: a web page can point its own domain at 127.0.0.1 (DNS rebinding). The browser then treats
 * alineod as the same origin as the page, so the page can read runs and transcripts, not only send
 * a request. That request still carries the page's domain in `Host`. The daemon refuses any `Host`
 * that is not an IP address or `localhost`.
 *
 * Off when a token or an `authenticate` function is set, because then every request needs a
 * credential that the page does not have.
 */
import { Elysia } from "elysia";

/** The host part of a `Host` header, without the port or the brackets of an IPv6 address. */
function hostnameOf(header: string): string {
  const h = header.trim().toLowerCase();
  if (h.startsWith("[")) return h.slice(1, h.indexOf("]"));
  const colon = h.lastIndexOf(":");
  return colon === -1 ? h : h.slice(0, colon);
}

const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/** True for `localhost`, `*.localhost`, an IPv4 address or an IPv6 address. */
export function isAddressHost(header: string): boolean {
  const host = hostnameOf(header);
  return (
    host === "localhost" || host.endsWith(".localhost") || IPV4.test(host) || host.includes(":")
  );
}

export const hostGuardPlugin = new Elysia({ name: "alineod-host-guard" }).onRequest(
  ({ request }) => {
    const host = request.headers.get("host");
    // A request with no `Host` header is HTTP/1.0 or built in code. A browser always sends one.
    if (host === null || isAddressHost(host)) return;
    return Response.json(
      {
        error: `this daemon serves no authentication, so it answers only to an address or localhost (got Host: ${host})`,
        code: "FORBIDDEN_HOST",
      },
      { status: 403 },
    );
  },
);
