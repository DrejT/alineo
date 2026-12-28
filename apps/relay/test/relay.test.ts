import { expect, test } from "bun:test";
import { upstreamHeaders, upstreamUrl } from "../src/index";

test("the prefix is stripped, and assets go to the asset host", () => {
  const at = (path: string) =>
    upstreamUrl(new URL(`https://marketplace.alineo.tech${path}`))?.toString() ?? null;
  expect(at("/relay/e/?ip=1&_=2")).toBe("https://us.i.posthog.com/e/?ip=1&_=2");
  expect(at("/relay/flags/?v=2")).toBe("https://us.i.posthog.com/flags/?v=2");
  expect(at("/relay/static/array.js")).toBe("https://us-assets.i.posthog.com/static/array.js");
  expect(at("/relay/array/phc_x/config.js")).toBe(
    "https://us-assets.i.posthog.com/array/phc_x/config.js",
  );
  expect(at("/relay")).toBe("https://us.i.posthog.com/");
  expect(at("/relayed/e/")).toBeNull();
  expect(at("/agents/research-swarm/")).toBeNull();
});

test("cookies never reach PostHog, Authorization only as a Bearer token, and the visitor's IP does", () => {
  const request = new Request("https://docs.alineo.tech/relay/e/", {
    method: "POST",
    headers: {
      cookie: "session=secret",
      authorization: "Basic dXNlcjpwYXNz",
      "cf-connecting-ip": "203.0.113.7",
      "x-forwarded-for": "10.0.0.1",
      "content-type": "application/json",
    },
  });
  const headers = upstreamHeaders(request, "us.i.posthog.com");
  expect(headers.get("cookie")).toBeNull();
  expect(headers.get("authorization")).toBeNull();
  expect(headers.get("x-forwarded-for")).toBe("203.0.113.7");
  expect(headers.get("host")).toBe("us.i.posthog.com");
  expect(headers.get("content-type")).toBe("application/json");

  const bearer = new Request("https://docs.alineo.tech/relay/i/v0/e/", {
    headers: { authorization: "Bearer phc_x" },
  });
  expect(upstreamHeaders(bearer, "us.i.posthog.com").get("authorization")).toBe("Bearer phc_x");
  expect(upstreamHeaders(bearer, "us.i.posthog.com").get("x-forwarded-for")).toBeNull();
});
