/**
 * A snapshot keeps the env its sandbox was created with, and every later agent with the same spec
 * name and setup starts from it. So the sandbox the harness is installed in must be created with
 * none of the agent's env. This reads the create request itself, against a server that refuses it.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IStorageAdapter } from "@alineo-labs/core";
import { Alineo } from "../src";

/** The create is refused, so the ledger only has to accept writes. */
const adapter = new Proxy({} as IStorageAdapter, { get: () => () => Promise.resolve([]) });

const created: string[] = [];
const dir = mkdtempSync(join(tmpdir(), "alineo-install-env-"));
let server: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      if (req.method === "POST" && new URL(req.url).pathname === "/v1/sandboxes") {
        created.push(await req.text());
      }
      return Response.json({ code: "REFUSED", message: "refused" }, { status: 400 });
    },
  });
});

afterAll(async () => {
  await server.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

test("the install sandbox is created without the agent's env", async () => {
  const start = Alineo.start(
    { name: "env-probe", harness: "pi", model: "m", env: { SOME_API_KEY: "s3cret-value" } },
    {
      adapter,
      config: {
        adapterPath: join(dir, "ledger.db"),
        agentsDir: dir,
        provider: "opensandbox",
        serverUrl: `http://127.0.0.1:${server.port}`,
        apiKey: "",
        useServerProxy: true,
        defaults: { resources: { cpu: "500m", memory: "256Mi" } },
      },
    },
  );
  // eslint-disable-next-line typescript/await-thenable, typescript/no-confusing-void-expression -- bun-types types `.rejects` as void
  await expect(start).rejects.toThrow();

  expect(created).toHaveLength(1);
  expect(created[0]).toContain("node:22");
  expect(created[0]).not.toContain("SOME_API_KEY");
  expect(created[0]).not.toContain("s3cret-value");
  expect(created[0]).not.toContain("ALINEO_RUN_ID");
});
