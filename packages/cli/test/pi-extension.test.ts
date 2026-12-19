import { afterEach, describe, expect, test } from "bun:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import extension from "../pi-extension/alineo.ts";

const KEYS = ["ALINEO_SANDBOX_ID", "ALINEO_AGENT_TOKEN", "ALINEOD_AGENT_URL"] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

/** The system prompt the extension appends to, for the given environment. */
function guidance(env: Partial<Record<(typeof KEYS)[number], string>>): string {
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, env);
  const handlers = new Map<string, (event: unknown) => unknown>();
  const pi: Partial<ExtensionAPI> = {
    on: ((name: string, fn: (event: unknown) => unknown) => {
      handlers.set(name, fn);
    }) as ExtensionAPI["on"],
  };
  extension(pi as ExtensionAPI);
  const out = handlers.get("before_agent_start")!({ systemPrompt: "" }) as {
    systemPrompt: string;
  };
  return out.systemPrompt;
}

describe("the alineo Pi extension's guidance", () => {
  test("on a host: start only", () => {
    const text = guidance({});
    expect(text).toContain("alineo start <spec.json>");
    expect(text).not.toContain("alineo spawn self");
  });

  test("in a sandbox the SDK made: spawn, plus the commands that reach OpenSandbox", () => {
    const text = guidance({ ALINEO_SANDBOX_ID: "sb-1" });
    expect(text).toContain("alineo spawn <your-session-name>");
    expect(text).toContain("alineo steer");
  });

  test("in a sandbox alineod made: spawn and control children by agent id, through alineod", () => {
    const text = guidance({
      ALINEO_SANDBOX_ID: "sb-1",
      ALINEO_AGENT_TOKEN: "v1.x.y",
      ALINEOD_AGENT_URL: "http://172.17.0.1:4601",
    });
    expect(text).toContain("alineo spawn self <child-spec.json>");
    for (const cmd of [
      "alineo agents",
      "alineo prompt <agent-id>",
      "alineo steer <agent-id>",
      "alineo stop <agent-id>",
    ]) {
      expect(text).toContain(cmd);
    }
    expect(text).not.toContain("sandbox-id");
    expect(text).toContain("alineo board --after <id> --wait 30");
  });
});
