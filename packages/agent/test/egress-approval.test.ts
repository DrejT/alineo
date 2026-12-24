import { describe, expect, it } from "bun:test";
import type { CredentialBinding } from "@alineo-labs/core";
import {
  EgressApprovalGate,
  type EgressApprovalSandbox,
  type EgressDecision,
  type HeldCredential,
} from "../src/agent/egress-approval";

interface FakeSandbox {
  handle: EgressApprovalSandbox;
  patches: Array<Array<{ action: string; target: string }>>;
  credsSet: string[];
  credsRemoved: string[];
  emits: Array<{ event: string; payload: unknown }>;
}

function fakeSandbox(): FakeSandbox {
  const patches: FakeSandbox["patches"] = [];
  const credsSet: string[] = [];
  const credsRemoved: string[] = [];
  const emits: FakeSandbox["emits"] = [];
  const handle: EgressApprovalSandbox = {
    egress: {
      patch: async (rules: Array<{ action: string; target: string }>) => {
        patches.push(rules);
      },
      delete: async () => {},
      get: async () => ({}),
    },
    credentials: {
      set: async (name: string) => {
        credsSet.push(name);
      },
      patch: async () => {},
      remove: async (name: string) => {
        credsRemoved.push(name);
      },
      listBindings: async () => [],
    },
    emit: async (event: string, _step: number, payload: unknown) => {
      emits.push({ event, payload });
    },
  };
  return { handle, patches, credsSet, credsRemoved, emits };
}

function cred(name: string, host: string): HeldCredential {
  const binding: CredentialBinding = { host, injection: { type: "header", name: "Authorization" } };
  return { name, value: `${name}-value`, binding };
}

/** POST a synthetic deny-webhook body to the gate's listener and let it settle. */
async function fireWebhook(gate: EgressApprovalGate, hostname: string) {
  await fetch(gate.webhookUrl.replace("172.17.0.1", "127.0.0.1"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ hostname }),
  });
  await new Promise((r) => setTimeout(r, 50));
}

describe("EgressApprovalGate", () => {
  it("on approval: opens the host first, then registers the credential", async () => {
    const sb = fakeSandbox();
    const seen: string[] = [];
    const gate = new EgressApprovalGate({
      heldCredentials: [cred("gh", "api.github.com")],
      handler: (req): EgressDecision => {
        seen.push(req.host);
        return "allow-always";
      },
    });
    await gate.start();
    gate.bind(sb.handle);
    try {
      await fireWebhook(gate, "api.github.com");
      expect(seen).toEqual(["api.github.com"]);
      expect(sb.patches).toEqual([[{ action: "allow", target: "api.github.com" }]]);
      expect(sb.credsSet).toEqual(["gh"]);
      expect(sb.emits.map((e) => e.event)).toEqual(["permission.requested", "permission.resolved"]);
    } finally {
      await gate.stop();
    }
  });

  it("ignores a host it is not holding", async () => {
    const sb = fakeSandbox();
    let called = false;
    const gate = new EgressApprovalGate({
      heldCredentials: [cred("gh", "api.github.com")],
      handler: () => {
        called = true;
        return "allow-once";
      },
    });
    await gate.start();
    gate.bind(sb.handle);
    try {
      await fireWebhook(gate, "other.example.com");
      expect(called).toBe(false);
      expect(sb.patches).toEqual([]);
      expect(sb.credsSet).toEqual([]);
    } finally {
      await gate.stop();
    }
  });

  it("on deny: neither opens the host nor registers the credential", async () => {
    const sb = fakeSandbox();
    const gate = new EgressApprovalGate({
      heldCredentials: [cred("gh", "held.example.com")],
      handler: () => "deny",
    });
    await gate.start();
    gate.bind(sb.handle);
    try {
      await fireWebhook(gate, "held.example.com.");
      expect(sb.patches).toEqual([]);
      expect(sb.credsSet).toEqual([]);
      const resolved = sb.emits.find((e) => e.event === "permission.resolved");
      expect(resolved?.payload).toMatchObject({ decision: { kind: "deny" } });
    } finally {
      await gate.stop();
    }
  });

  it("dedupes repeated denials of the same host within the TTL", async () => {
    const sb = fakeSandbox();
    let calls = 0;
    const gate = new EgressApprovalGate({
      heldCredentials: [cred("gh", "held.example.com")],
      handler: () => {
        calls++;
        return "allow-always";
      },
    });
    await gate.start();
    gate.bind(sb.handle);
    try {
      await fireWebhook(gate, "held.example.com");
      await fireWebhook(gate, "held.example.com");
      await fireWebhook(gate, "held.example.com");
      expect(calls).toBe(1);
    } finally {
      await gate.stop();
    }
  });

  it("endTurn() reverses an allow-once grant: removes the credential, re-denies the host", async () => {
    const sb = fakeSandbox();
    const gate = new EgressApprovalGate({
      heldCredentials: [cred("gh", "held.example.com")],
      handler: () => "allow-once",
    });
    await gate.start();
    gate.bind(sb.handle);
    try {
      await fireWebhook(gate, "held.example.com");
      expect(sb.patches).toEqual([[{ action: "allow", target: "held.example.com" }]]);
      expect(sb.credsSet).toEqual(["gh"]);

      await gate.endTurn();
      expect(sb.credsRemoved).toEqual(["gh"]);
      expect(sb.patches[1]).toEqual([{ action: "deny", target: "held.example.com" }]);

      await gate.endTurn(); // no-op the second time
      expect(sb.patches).toHaveLength(2);
    } finally {
      await gate.stop();
    }
  });

  it("re-prompts on the next turn after an allow-once is reverted (dedup is cleared)", async () => {
    const sb = fakeSandbox();
    let calls = 0;
    const gate = new EgressApprovalGate({
      heldCredentials: [cred("gh", "held.example.com")],
      handler: () => {
        calls++;
        return "allow-once";
      },
    });
    await gate.start();
    gate.bind(sb.handle);
    try {
      await fireWebhook(gate, "held.example.com");
      expect(calls).toBe(1);

      await gate.endTurn();
      // Same host, immediately — within DEDUP_TTL_MS. Without clearing `seen` this would be
      // swallowed and the operator never re-asked.
      await fireWebhook(gate, "held.example.com");
      expect(calls).toBe(2);
    } finally {
      await gate.stop();
    }
  });

  it("endTurn() leaves an allow-always grant in place", async () => {
    const sb = fakeSandbox();
    const gate = new EgressApprovalGate({
      heldCredentials: [cred("gh", "held.example.com")],
      handler: () => "allow-always",
    });
    await gate.start();
    gate.bind(sb.handle);
    try {
      await fireWebhook(gate, "held.example.com");
      await gate.endTurn();
      expect(sb.patches).toHaveLength(1);
      expect(sb.credsRemoved).toEqual([]);
    } finally {
      await gate.stop();
    }
  });
});

describe("EgressApprovalGate with an external webhook URL", () => {
  it("opens no listener, hands the URL to the sidecar, and decides what notifyDenied reports", async () => {
    const decided: string[] = [];
    const gate = new EgressApprovalGate({
      heldCredentials: [cred("GH", "api.github.com")],
      handler: (req) => {
        decided.push(req.host);
        return "allow-once";
      },
      webhookUrl: "http://172.17.0.1:4601/egress-deny?token=t",
    });
    expect(() => gate.webhookUrl).toThrow("start() has not been called");
    await gate.start();
    expect(gate.webhookUrl).toBe("http://172.17.0.1:4601/egress-deny?token=t");

    const sb = fakeSandbox();
    gate.bind(sb.handle);
    gate.notifyDenied("API.GitHub.com."); // normalized like the listener's hostname
    gate.notifyDenied("example.com"); // not held: ignored
    await new Promise((r) => setTimeout(r, 20));

    expect(decided).toEqual(["api.github.com"]);
    expect(sb.patches).toEqual([[{ action: "allow", target: "api.github.com" }]]);
    expect(sb.credsSet).toEqual(["GH"]);
    await gate.stop(); // no listener to close
  });

  it("revokeOnceIn closes in a fork the host that was approved for one turn", async () => {
    const parent = fakeSandbox();
    const child = fakeSandbox();
    const gate = new EgressApprovalGate({
      heldCredentials: [cred("gh", "api.github.com"), cred("npm", "registry.npmjs.org")],
      handler: (req): EgressDecision =>
        req.host === "api.github.com" ? "allow-once" : "allow-always",
    });
    await gate.start();
    gate.bind(parent.handle);
    try {
      await fireWebhook(gate, "api.github.com");
      await fireWebhook(gate, "registry.npmjs.org");
      await gate.revokeOnceIn(child.handle);
      // Only the once-approved host, and its credential, are taken from the fork.
      expect(child.patches).toEqual([[{ action: "deny", target: "api.github.com" }]]);
      expect(child.credsRemoved).toEqual(["gh"]);
      // The parent keeps its grant until its own turn ends.
      expect(parent.credsRemoved).toEqual([]);
    } finally {
      await gate.stop();
    }
  });

  it("revokeOnceIn throws when it cannot close the host, so the fork is not used", async () => {
    const parent = fakeSandbox();
    const child = fakeSandbox();
    child.handle.egress.patch = () => Promise.reject(new Error("sidecar down"));
    const gate = new EgressApprovalGate({
      heldCredentials: [cred("gh", "api.github.com")],
      handler: (): EgressDecision => "allow-once",
    });
    await gate.start();
    gate.bind(parent.handle);
    try {
      await fireWebhook(gate, "api.github.com");
      let failure: unknown;
      try {
        await gate.revokeOnceIn(child.handle);
      } catch (error) {
        failure = error;
      }
      expect(String(failure)).toContain("sidecar down");
    } finally {
      await gate.stop();
    }
  });
});
