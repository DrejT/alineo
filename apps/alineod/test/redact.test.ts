import { describe, expect, it } from "bun:test";
import { redactEventData } from "../src/engine/redact";

const spawned = (env: Record<string, unknown>) => ({
  specJson: JSON.stringify({ name: "a", env }),
});
const envOf = (data: { specJson: string }) =>
  (JSON.parse(data.specJson) as { env: Record<string, unknown> }).env;

describe("redactEventData", () => {
  it("hides the literal part of a mixed value and keeps the reference", () => {
    const env = envOf(
      redactEventData(
        "agent.spawned",
        spawned({ A: "ghp_secret${X}", B: "${Y}", C: "plain", D: "pre${P}mid${Q}post" }),
      ),
    );
    expect(env).toEqual({
      A: "[redacted]${X}",
      B: "${Y}",
      C: "[redacted]",
      D: "[redacted]${P}[redacted]${Q}[redacted]",
    });
  });

  it("hides a literal credential in a binding, and keeps a referenced one", () => {
    const binding = (credential: string) => ({
      credential,
      host: "api.github.com",
      injection: { type: "header", name: "Authorization" },
    });
    const env = envOf(
      redactEventData("agent.spawned", spawned({ L: binding("ghp_literal"), R: binding("${GH}") })),
    );
    expect(env.L).toMatchObject({ credential: "[redacted]", host: "api.github.com" });
    expect(env.R).toMatchObject({ credential: "${GH}" });
  });

  it("hides literal env values in trigger.added without changing the stored input", () => {
    const data = {
      trigger: {
        triggerId: "trg_1",
        action: {
          prompt: "run",
          spec: {
            name: "worker",
            env: { TOKEN: "ghp_literal_secret", REF: "${SOME_NAME}", MIXED: "pre${X}post" },
          },
        },
      },
    };
    const redacted = redactEventData("trigger.added", data);
    expect(redacted.trigger.action.spec.env).toEqual({
      TOKEN: "[redacted]",
      REF: "${SOME_NAME}",
      MIXED: "[redacted]${X}[redacted]",
    });
    expect(redacted.trigger).toMatchObject({ triggerId: "trg_1" });
    expect(redacted).toEqual({
      trigger: {
        triggerId: "trg_1",
        action: {
          prompt: "run",
          spec: {
            name: "worker",
            env: { TOKEN: "[redacted]", REF: "${SOME_NAME}", MIXED: "[redacted]${X}[redacted]" },
          },
        },
      },
    });
    expect(data.trigger.action.spec.env.TOKEN).toBe("ghp_literal_secret");
  });
});
