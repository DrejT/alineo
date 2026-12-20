import { describe, expect, it } from "vitest";
import { SandboxStatus, volumeUsage, type SandboxDetails } from "../src";

const vol = (claimName: string) => ({ name: "workspace", mountPath: "/workspace", claimName });

function sb(
  sandboxId: string,
  startedAt: number,
  closed: boolean,
  claims: string[],
): SandboxDetails {
  return {
    name: sandboxId,
    sandboxId,
    status: closed ? SandboxStatus.Completed : SandboxStatus.Running,
    startedAt,
    execCount: 0,
    runId: sandboxId,
    volumes: claims.map(vol),
  };
}

describe("volumeUsage", () => {
  it("a volume whose only sandbox was closed is free", () => {
    expect(volumeUsage([sb("a", 1, true, ["v"])])).toEqual([
      { claimName: "v", sandboxId: "a", inUse: false },
    ]);
  });

  it("a volume of a sandbox never closed (a lost container) stays in use", () => {
    expect(volumeUsage([sb("a", 1, false, ["v"])])[0]!.inUse).toBe(true);
  });

  it("the newest sandbox decides: a replacement that was closed frees the lost one's volume", () => {
    const usage = volumeUsage([sb("lost", 1, false, ["v"]), sb("replacement", 2, true, ["v"])]);
    expect(usage).toEqual([{ claimName: "v", sandboxId: "replacement", inUse: false }]);
  });

  it("the newest sandbox decides: a running replacement keeps it in use", () => {
    const usage = volumeUsage([sb("new", 2, false, ["v"]), sb("old", 1, true, ["v"])]);
    expect(usage).toEqual([{ claimName: "v", sandboxId: "new", inUse: true }]);
  });

  it("sandboxes without volumes are ignored", () => {
    expect(volumeUsage([sb("a", 1, true, [])])).toEqual([]);
  });
});
