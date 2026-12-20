import { describe, expect, it, vi, afterEach } from "vitest";
import { isAlineoError } from "@alineo-labs/errors";
import { ControlClient, OpenSandboxError } from "../src/control.ts";
import { SandboxState } from "../src/types.ts";

function jsonResponse(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body, text: async () => JSON.stringify(body) };
}

describe("ControlClient", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("listSandboxes() unwraps the {items} envelope into a bare array", async () => {
    const sandboxes = [
      { id: "a", status: { state: "Running" }, createdAt: "2026-01-01T00:00:00Z" },
      { id: "b", status: { state: "Terminated" }, createdAt: "2026-01-02T00:00:00Z" },
    ];
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ items: sandboxes }));
    vi.stubGlobal("fetch", fetchMock);

    const client = new ControlClient({ baseUrl: "http://localhost:8080", apiKey: "" });
    const result = await client.listSandboxes();

    expect(result).toEqual(sandboxes);
    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:8080/v1/sandboxes?page=1&pageSize=200",
      expect.objectContaining({ method: "GET" }),
    );
  });

  // OpenSandbox pages with page/pageSize and ignores limit/offset: anything past the first page
  // used to be invisible, so `alineo agents` reported running sessions past the 20th as dead.
  it("listSandboxes() walks every page, then applies offset/limit itself", async () => {
    const sb = (id: string) => ({
      id,
      status: { state: "Running" },
      createdAt: "2026-01-01T00:00:00Z",
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ items: [sb("a"), sb("b")], pagination: { hasNextPage: true } }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ items: [sb("c")], pagination: { hasNextPage: false } }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const client = new ControlClient({ baseUrl: "http://localhost:8080", apiKey: "" });
    const result = await client.listSandboxes({ state: SandboxState.Running, offset: 1, limit: 1 });

    expect(result.map((s) => s.id)).toEqual(["b"]);
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
      "http://localhost:8080/v1/sandboxes?page=1&pageSize=200&state=Running",
      "http://localhost:8080/v1/sandboxes?page=2&pageSize=200&state=Running",
    ]);
  });

  it("listSnapshots() unwraps the {items} envelope and flattens each snapshot", async () => {
    const rawSnapshots = [
      {
        id: "snap-1",
        sandboxId: "sb-1",
        status: { state: "Ready" },
        createdAt: "2026-01-01T00:00:00Z",
      },
    ];
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ items: rawSnapshots }));
    vi.stubGlobal("fetch", fetchMock);

    const client = new ControlClient({ baseUrl: "http://localhost:8080", apiKey: "" });
    const result = await client.listSnapshots();

    expect(result).toEqual([
      { id: "snap-1", sandboxId: "sb-1", state: "Ready", createdAt: "2026-01-01T00:00:00Z" },
    ]);
  });
});

describe("ControlClient volumes and snapshot options", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const client = () => new ControlClient({ baseUrl: "http://localhost:8080", apiKey: "" });
  const sentBody = (fetchMock: ReturnType<typeof vi.fn>) =>
    (fetchMock.mock.calls[0][1] as { body?: string }).body;

  it("createSandbox() sends volumes exactly as given", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ id: "sb-1" }));
    vi.stubGlobal("fetch", fetchMock);
    const volumes = [
      {
        name: "workspace",
        mountPath: "/workspace",
        pvc: {
          claimName: "alineo-ws-a1",
          createIfNotExists: true,
          deleteOnSandboxTermination: false,
        },
      },
      { name: "data", mountPath: "/data", host: { path: "/srv/data" }, readOnly: true },
    ];

    await client().createSandbox({ image: { uri: "ubuntu" }, volumes });

    const body = JSON.parse(sentBody(fetchMock)!) as { volumes?: unknown };
    expect(body.volumes).toEqual(volumes);
  });

  it("createSnapshot() with no options sends no body", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        id: "snap-1",
        sandboxId: "sb-1",
        status: { state: "Pending" },
        createdAt: "t",
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const snap = await client().createSnapshot("sb-1");

    expect(sentBody(fetchMock)).toBeUndefined();
    expect(snap).toEqual({ id: "snap-1", sandboxId: "sb-1", state: "Pending", createdAt: "t" });
  });

  it("createSnapshot() sends name and mode, and maps them back", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        id: "snap-1",
        sandboxId: "sb-1",
        status: { state: "Pending" },
        createdAt: "t",
        name: "before-upgrade",
        mode: "rootfsOnly",
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const snap = await client().createSnapshot("sb-1", {
      name: "before-upgrade",
      mode: "rootfsOnly",
    });

    expect(JSON.parse(sentBody(fetchMock)!)).toEqual({
      name: "before-upgrade",
      mode: "rootfsOnly",
    });
    expect(snap).toMatchObject({ name: "before-upgrade", mode: "rootfsOnly" });
  });
});

describe("ControlClient.renewExpiration", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // OpenSandbox's RenewSandboxExpirationRequest requires `expiresAt`; an empty POST is a 422.
  it("sends the new expiry as an RFC 3339 `expiresAt` body", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);

    const client = new ControlClient({ baseUrl: "http://localhost:8080", apiKey: "" });
    await client.renewExpiration("sb-1", new Date("2026-10-01T12:00:00Z"));

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:8080/v1/sandboxes/sb-1/renew-expiration");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ expiresAt: "2026-10-01T12:00:00.000Z" });
  });

  it("passes a string expiry through unchanged", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);

    const client = new ControlClient({ baseUrl: "http://localhost:8080", apiKey: "" });
    await client.renewExpiration("sb-1", "2026-10-01T12:00:00Z");

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ expiresAt: "2026-10-01T12:00:00Z" });
  });
});

describe("ControlClient errors", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** A non-2xx response whose body is exactly `body`. */
  function failing(status: number, body: string) {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status, text: async () => body }),
    );
    return new ControlClient({ baseUrl: "http://localhost:8080", apiKey: "" }).getSandbox("sb-1");
  }

  it("unwraps OpenSandbox's JSON error body into a readable message and a code", async () => {
    const err = await failing(
      404,
      JSON.stringify({ code: "DOCKER::SANDBOX_NOT_FOUND", message: "Sandbox sb-1 not found." }),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OpenSandboxError);
    expect(err).toMatchObject({
      message: "Sandbox sb-1 not found. (DOCKER::SANDBOX_NOT_FOUND)",
      code: "SANDBOX_NOT_FOUND",
      upstreamCode: "DOCKER::SANDBOX_NOT_FOUND",
      status: 404,
    });
  });

  it("a JSON body with a message but no code is just the message", async () => {
    const err = await failing(429, JSON.stringify({ message: "slow down" })).catch(
      (e: unknown) => e,
    );
    expect(err).toMatchObject({
      message: "slow down",
      code: "PROVIDER_RATE_LIMITED",
      upstreamCode: undefined,
      status: 429,
    });
  });

  it.each([
    ["plain text", "gateway timeout", "gateway timeout"],
    ["JSON without a message", '{"code":"X"}', '{"code":"X"}'],
    ["JSON that isn't an object", "[1,2]", "[1,2]"],
    ["an empty body", "", "OpenSandbox API error"],
  ])("keeps the raw text when the body is %s", async (_name, body, message) => {
    const err = await failing(500, body).catch((e: unknown) => e);
    expect(err).toMatchObject({ message, status: 500 });
    expect((err as OpenSandboxError).upstreamCode).toBeUndefined();
  });

  it.each([
    [401, "PROVIDER_AUTH"],
    [403, "PROVIDER_AUTH"],
    [429, "PROVIDER_RATE_LIMITED"],
    [500, "PROVIDER_UNAVAILABLE"],
    [503, "PROVIDER_UNAVAILABLE"],
    [400, "PROVIDER_ERROR"],
    [409, "PROVIDER_ERROR"],
  ])("maps HTTP %i to the alineo code %s", async (status, code) => {
    const err = await failing(status, "x").catch((e: unknown) => e);
    expect(err).toMatchObject({ code, status });
  });

  it("treats a 404 on a sandbox route as a missing sandbox even with no body code", async () => {
    const err = await failing(404, "not found").catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "SANDBOX_NOT_FOUND", status: 404 });
  });

  it("does not call a 404 on another route a missing sandbox", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 404, text: async () => "no such snapshot" }),
    );
    const err = await new ControlClient({ baseUrl: "http://localhost:8080", apiKey: "" })
      .getSnapshot("snap-1")
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: "PROVIDER_ERROR", status: 404 });
  });

  it("is an AlineoError, with the status and upstream code in details", async () => {
    const err = await failing(
      404,
      JSON.stringify({ code: "DOCKER::SANDBOX_NOT_FOUND", message: "gone" }),
    ).catch((e: unknown) => e);
    expect(isAlineoError(err)).toBe(true);
    expect((err as OpenSandboxError).details).toEqual({
      status: 404,
      upstreamCode: "DOCKER::SANDBOX_NOT_FOUND",
    });
  });
});
