import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { alineodUpdate, openRunCount } from "../src/init.js";
import { stubFetch } from "./fetch-stub.ts";

describe("alineodUpdate", () => {
  it("recreates an out-of-date alineod with no open runs", () => {
    const d = alineodUpdate("a newer image is available", 0);
    expect(d.action).toBe("recreate");
    expect(d.message).toContain("a newer image is available");
    expect(d.message).toContain("alineod-data");
  });

  it("keeps an alineod that has open runs, and says how many", () => {
    const d = alineodUpdate("it does not have ANTHROPIC_API_KEY", 2);
    expect(d.action).toBe("keep");
    expect(d.message).toContain("has 2 open runs");
    expect(d.message).toContain("run init again");
  });

  it("keeps an alineod whose runs cannot be read", () => {
    const d = alineodUpdate("a newer image is available", null);
    expect(d.action).toBe("keep");
    expect(d.message).toContain("may have open runs");
  });
});

describe("openRunCount", () => {
  let originalFetch: typeof globalThis.fetch;
  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("counts the open runs", async () => {
    let asked = "";
    globalThis.fetch = stubFetch(async (input) => {
      asked = String(input);
      return new Response(JSON.stringify({ runs: [{ runId: "r1" }, { runId: "r2" }] }));
    });
    expect(await openRunCount("http://alineod")).toBe(2);
    expect(asked).toBe("http://alineod/runs?state=open&limit=500");
  });

  it("is null when alineod refuses the request", async () => {
    globalThis.fetch = stubFetch(async () => new Response("no", { status: 401 }));
    expect(await openRunCount("http://alineod")).toBeNull();
  });

  it("is null when alineod does not answer", async () => {
    globalThis.fetch = stubFetch(async () => {
      throw new Error("ECONNREFUSED");
    });
    expect(await openRunCount("http://alineod")).toBeNull();
  });
});
