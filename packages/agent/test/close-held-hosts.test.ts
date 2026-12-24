import { describe, expect, it } from "bun:test";
import {
  LedgerEvent,
  type IStorageAdapter,
  type LedgerEntry,
  type SandboxHandle,
} from "@alineo-labs/core";
import { closeHeldHostsAfterRestart } from "../src/agent/factory";
import { validateAgentSpec } from "../src/schema";

const resolved = (host: string, kind: string): LedgerEntry => ({
  ts: Date.now(),
  name: "agent",
  sandboxId: "sb-1",
  stepIndex: -1,
  event: LedgerEvent.PermissionResolved,
  payload: { requestId: `egress:${host}`, decision: { kind } },
});

function setup(events: LedgerEntry[], failPatch = false) {
  const patches: Array<Array<{ action: string; target: string }>> = [];
  const removed: string[] = [];
  const warnings: string[] = [];
  // eslint-disable-next-line strict-ts/no-chained-type-assertions -- deliberately partial: only readAll() is called
  const adapter = { readAll: async () => events } as unknown as IStorageAdapter;
  // eslint-disable-next-line strict-ts/no-chained-type-assertions -- deliberately partial: only egress.patch and credentials.remove are called
  const sb = {
    egress: {
      patch: async (rules: Array<{ action: string; target: string }>) => {
        if (failPatch) throw new Error("sidecar down");
        patches.push(rules);
      },
    },
    credentials: {
      remove: async (name: string) => {
        removed.push(name);
      },
    },
  } as unknown as SandboxHandle;
  return {
    adapter,
    sb,
    patches,
    removed,
    log: { warn: (m: string) => warnings.push(m) },
    warnings,
  };
}

const spec = validateAgentSpec({
  name: "agent",
  harness: "pi",
  model: "m",
  env: {
    GH: {
      credential: "gh-token",
      host: "api.github.com",
      injection: { type: "header", name: "Authorization" },
      approval: "hold",
    },
    OPEN: {
      credential: "npm-token",
      host: "registry.npmjs.org",
      injection: { type: "header", name: "Authorization" },
      approval: "hold",
    },
    PLAIN: "x",
  },
});

describe("closeHeldHostsAfterRestart", () => {
  it("closes a held host that was open for one turn, and keeps one opened for good", async () => {
    const t = setup([
      resolved("api.github.com", "allow-once"),
      resolved("registry.npmjs.org", "allow-always"),
    ]);
    await closeHeldHostsAfterRestart(t.adapter, t.sb, spec, "sb-1", t.log);
    expect(t.patches).toEqual([[{ action: "deny", target: "api.github.com" }]]);
    expect(t.removed).toEqual(["GH"]);
  });

  it("closes a host that was approved for good and then denied again later", async () => {
    const t = setup([
      resolved("api.github.com", "allow-always"),
      resolved("api.github.com", "deny"),
    ]);
    await closeHeldHostsAfterRestart(t.adapter, t.sb, spec, "sb-1", t.log);
    expect(t.patches.flat().map((p) => p.target)).toContain("api.github.com");
  });

  it("does nothing for a spec with no held credential", async () => {
    const t = setup([]);
    await closeHeldHostsAfterRestart(
      t.adapter,
      t.sb,
      validateAgentSpec({ name: "a", harness: "pi", model: "m" }),
      "sb-1",
      t.log,
    );
    expect(t.patches).toEqual([]);
  });

  it("logs, and does not throw, when the sidecar cannot be reached", async () => {
    const t = setup([], true);
    await closeHeldHostsAfterRestart(t.adapter, t.sb, spec, "sb-1", t.log);
    expect(t.warnings.length).toBeGreaterThan(0);
  });
});
