import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { registerStorageConformance } from "@earendil-works/pi-durable/testing";
import { createModels } from "@earendil-works/pi-ai";
import { SessionStore } from "../../src/pi-host/storage";
import { temporaryDirectory } from "./local-machine";

async function withStore<T>(use: (store: SessionStore, path: string) => Promise<T>): Promise<T> {
  const dir = temporaryDirectory();
  const path = join(dir.path, "sessions.db");
  const store = new SessionStore(path);
  try {
    return await use(store, path);
  } finally {
    await store.close();
    dir.remove();
  }
}

// Pi's own suite for a storage. Another agent's tables are in the same file, as in alineod.
registerStorageConformance({ describe, expect, it }, "SessionStore", async (use) => {
  await withStore(async (store) => {
    await store.open("a_neighbour");
    await use(await store.open("a_subject"));
  });
});

async function say(store: SessionStore, agentId: string, text: string): Promise<void> {
  const ctx = BACKGROUND_CONTEXT;
  const harness = await Harness.open(
    await store.open(agentId),
    { models: createModels(), registry: createRegistry() },
    ctx,
  );
  const root = await harness.root(ctx);
  await (
    await root.submit(
      {
        type: "write",
        entry: {
          kind: "test.note",
          model: [{ role: "user", content: text, timestamp: 0 }],
        },
      },
      ctx,
    )
  ).wait(ctx);
  await harness.close(ctx);
}

async function read(store: SessionStore, agentId: string): Promise<unknown[]> {
  const ctx = BACKGROUND_CONTEXT;
  const harness = await Harness.open(
    await store.open(agentId),
    { models: createModels(), registry: createRegistry() },
    ctx,
  );
  const root = await harness.root(ctx);
  const { messages } = await root.context(ctx);
  await harness.close(ctx);
  return messages.map((m) => m.content);
}

describe("SessionStore", () => {
  it("keeps agents apart and drops one without the others", async () => {
    await withStore(async (store) => {
      await say(store, "a_1", "one");
      await say(store, "a_12", "twelve");
      expect((await store.agents()).sort()).toEqual(["a_1", "a_12"]);

      await store.drop("a_1");
      expect(await store.agents()).toEqual(["a_12"]);
      expect(await read(store, "a_12")).toEqual(["twelve"]);
      // The id can be used again, and starts empty.
      expect(await read(store, "a_1")).toEqual([]);
    });
  });

  it("refuses an id that could reach another agent's tables", async () => {
    await withStore(async (store) => {
      for (const id of ["", "a__b", 'a"; DROP TABLE x; --', "a-b"]) {
        expect(() => store.open(id)).toThrow("not an agent id");
      }
      await Promise.resolve();
    });
  });
});
