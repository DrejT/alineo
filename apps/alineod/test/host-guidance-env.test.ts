import { describe, expect, it } from "bun:test";
import { commandEnv } from "../src/engine/host-guidance";

describe("commandEnv", () => {
  it("drops a model key, and any other entry that holds a copy of it", () => {
    const key = "nvapi-long-secret-value-123";
    expect(
      commandEnv({
        NVIDIA_API_KEY: key,
        COPY: key,
        WRAPPED: `Bearer ${key}`,
        GITHUB_TOKEN: "ghp_other_value",
        MODE: "x",
      }),
    ).toEqual({ GITHUB_TOKEN: "ghp_other_value", MODE: "x" });
  });
});
