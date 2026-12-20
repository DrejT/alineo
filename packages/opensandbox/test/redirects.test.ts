/**
 * An agent is root in its sandbox and can put its own server where execd or the egress sidecar
 * listens. These run the clients against such a server: one that redirects every request to
 * another address, and one that hands out an id with a path in it.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ControlClient } from "../src/control.ts";
import { EgressClient } from "../src/egress.ts";
import { ExecClient } from "../src/exec.ts";
import { PtyClient } from "../src/pty.ts";

const listen = (server: Server) =>
  new Promise<string>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    });
  });

let reached: string[] = [];
let asked: string[] = [];
let target: string;
const internal = createServer((req, res) => {
  reached.push(`${req.method} ${req.url}`);
  res.end("{}");
});
const hostile = createServer((req, res) => {
  asked.push(`${req.method} ${req.url}`);
  // 307 keeps the method and the body, so it is the strongest redirect there is.
  res.writeHead(307, { location: `${target}/internal` }).end();
});
let baseUrl: string;

beforeAll(async () => {
  target = await listen(internal);
  baseUrl = await listen(hostile);
});
afterAll(() => {
  for (const s of [internal, hostile]) {
    s.closeAllConnections();
    s.close();
  }
});
beforeEach(() => {
  reached = [];
  asked = [];
});

const drain = async (events: AsyncIterable<unknown>) => {
  for await (const _ of events) {
    // consume
  }
};

describe("a server in the sandbox that redirects", () => {
  const exec = () => new ExecClient({ baseUrl, accessToken: "t" });
  const egress = () =>
    new EgressClient(
      Object.assign(new ControlClient({ baseUrl: "http://control.invalid", apiKey: "" }), {
        getEndpoint: () => Promise.resolve({ endpoint: baseUrl, headers: {} }),
      }),
    );

  it.each<[string, () => Promise<unknown>]>([
    ["a request", () => exec().ping()],
    ["a command", () => drain(exec().executeCommand({ command: "true" }))],
    ["a command's output", () => exec().readCommandOutput("c", 0)],
    ["an upload", () => exec().uploadFile("/f", "secret")],
    ["a download", () => exec().downloadFile("/f")],
    ["a PTY", () => new PtyClient({ baseUrl, accessToken: "t" }).create()],
    ["an egress rule", () => egress().getPolicy("sb")],
  ])("%s is refused, and the target is never contacted", async (_name, run) => {
    await expect(run()).rejects.toThrow();
    expect(asked).toHaveLength(1);
    expect(reached).toEqual([]);
  });
});

it.each(["../../../../v1/sandboxes/b", ".."])(
  "an id that is a path (%s) is never sent",
  async (id) => {
    const client = new ExecClient({
      baseUrl: `${baseUrl}/sandboxes/a/proxy/44772`,
      accessToken: "t",
    });
    for (const send of [
      () => client.deleteSession(id),
      () => client.getCommandStatus(id),
      () => client.readCommandOutput(id, 0),
      () => drain(client.runInSession(id, { command: "true" })),
    ]) {
      await expect(send()).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
    }
    expect(asked).toEqual([]);
  },
);
