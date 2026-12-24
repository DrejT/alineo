/**
 * A body that is not JSON is refused. With no auth, a web page could otherwise start a run with
 * a cross-origin form post (the browser sends it with no preflight, and Elysia parses it).
 */
import { describe, expect, test } from "bun:test";
import { app, call, spec } from "./helpers";

const post = (path: string, body: BodyInit | undefined, headers: Record<string, string> = {}) =>
  app.handle(new Request(`http://alineod.test${path}`, { method: "POST", body, headers }));

describe("request bodies must be JSON", () => {
  test("a multipart form post is refused and starts no run", async () => {
    const form = new FormData();
    form.set("spec", JSON.stringify(spec("evil")));
    form.set("prompt", "hi");
    const res = await post("/runs", form);
    expect(res.status).toBe(415);
    expect(await res.json()).toMatchObject({ code: "UNSUPPORTED_MEDIA_TYPE" });
    const runs = await call("GET", "/runs/");
    expect(JSON.stringify(runs.body)).not.toContain("evil");
  });

  test.each(["text/plain", "application/x-www-form-urlencoded"])("%s is refused", async (type) => {
    const res = await post("/runs", JSON.stringify({ spec: spec("evil"), prompt: "hi" }), {
      "content-type": type,
    });
    expect(res.status).toBe(415);
  });

  test("a body with no content-type is refused", async () => {
    const res = await post("/runs", JSON.stringify({ spec: spec("evil"), prompt: "hi" }));
    expect(res.status).toBe(415);
  });

  test("application/json, with a charset or as a +json type, is accepted", async () => {
    for (const type of [
      "application/json",
      "application/json; charset=utf-8",
      "application/vnd.x+json",
    ]) {
      const res = await post("/runs", JSON.stringify({ spec: spec("ok"), prompt: "hi" }), {
        "content-type": type,
      });
      expect(res.status).not.toBe(415);
    }
  });

  test("a POST with no body is not refused", async () => {
    const res = await post("/agents/a_missing/stop", undefined);
    expect(res.status).not.toBe(415);
  });

  test("a GET is never refused", async () => {
    const res = await app.handle(new Request("http://alineod.test/health"));
    expect(res.status).toBe(200);
  });
});
