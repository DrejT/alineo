/**
 * The agent can stop its bridge and put its own server on the port. If that server redirects, the
 * host must not follow: the target could be a service only the host can reach, and the answer goes
 * back into the conversation.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { PiAdapter } from "../src/adapters/pi";

let reached = 0;
const internal = Bun.serve({
  port: 0,
  fetch() {
    reached += 1;
    return Response.json({ ok: true, data: "internal" });
  },
});
const bridge = Bun.serve({ port: 0, fetch: () => Response.redirect(internal.url.href, 307) });
const pi = new PiAdapter();

beforeAll(async () => {
  await pi.reattach({ proxy: () => Promise.resolve({ url: bridge.url.origin, headers: {} }) });
});
afterAll(async () => {
  await Promise.all([bridge.stop(true), internal.stop(true)]);
});

test.each<[string, () => Promise<unknown>]>([
  ["health", () => pi.waitReady(50)],
  ["GET", () => pi.listPendingPermissions()],
  ["POST", () => pi.abort()],
  ["a turn", () => Array.fromAsync(pi.prompt("hi"))],
  ["steer", () => pi.steer("hi")],
  ["logs", () => pi.getLogs()],
])("%s does not follow a redirect from the bridge", async (_name, run) => {
  // eslint-disable-next-line typescript/await-thenable, typescript/no-confusing-void-expression -- bun-types types `.rejects` as void
  await expect(run()).rejects.toThrow();
  expect(reached).toBe(0);
});
