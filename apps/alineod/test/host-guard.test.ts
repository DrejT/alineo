/**
 * DNS rebinding: a page that points its own domain at 127.0.0.1 reaches the daemon with its own
 * domain in `Host`. With the guard on, that request is refused.
 */
import { describe, expect, test } from "bun:test";
import { createApp } from "../src/app";
import { isAddressHost } from "../src/host-guard";

const guarded = createApp({ guardHost: true });
const open = createApp({});
const get = (app: ReturnType<typeof createApp>, host: string) =>
  app.handle(new Request("http://alineod.test/runs/", { headers: { host } }));

describe("the Host guard", () => {
  test.each(["evil.example.com", "evil.example.com:4600", "127.0.0.1.evil.example.com"])(
    "refuses %s",
    async (host) => {
      const res = await get(guarded, host);
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: "FORBIDDEN_HOST" });
    },
  );

  test.each(["localhost:4600", "127.0.0.1:4600", "[::1]:4600", "10.0.0.5", "app.localhost"])(
    "allows %s",
    async (host) => {
      expect((await get(guarded, host)).status).toBe(200);
    },
  );

  test("is off unless asked for", async () => {
    expect((await get(open, "evil.example.com")).status).toBe(200);
  });

  test("tells an address from a name", () => {
    expect(isAddressHost("1.2.3.4:80")).toBe(true);
    expect(isAddressHost("[2001:db8::1]:80")).toBe(true);
    expect(isAddressHost("example.com")).toBe(false);
    expect(isAddressHost("1.2.3.4.example.com")).toBe(false);
  });
});
