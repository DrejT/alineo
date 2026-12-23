import { describe, expect, it, vi } from "bun:test";
import type { Alineo } from "alineo";
import { sharedSnapshot } from "../src/engine/snapshot-group";
import { holdSnapshot, releaseChild, releaseSnapshot } from "../src/engine/snapshot-release";

function source(id: string) {
  const deleteCheckpoint = vi.fn().mockResolvedValue(true);
  const checkpoint = vi.fn().mockResolvedValue(id);
  const alineo = {
    sandboxId: `sb-${id}`,
    sandbox: { checkpoint, deleteCheckpoint },
  } as unknown as Alineo;
  return { alineo, deleteCheckpoint };
}

describe("releaseSnapshot", () => {
  it("deletes the snapshot after the last child of its group is done", async () => {
    const { alineo, deleteCheckpoint } = source("snap-a");
    const never = () => false;
    const ids = await Promise.all([
      sharedSnapshot(alineo, { runId: "r", childId: "c1" }, never),
      sharedSnapshot(alineo, { runId: "r", childId: "c2" }, never),
      sharedSnapshot(alineo, { runId: "r", childId: "c3" }, never),
    ]);
    expect(ids).toEqual(["snap-a", "snap-a", "snap-a"]);
    await releaseSnapshot("snap-a");
    await releaseSnapshot("snap-a");
    expect(deleteCheckpoint).not.toHaveBeenCalled();
    await releaseSnapshot("snap-a");
    expect(deleteCheckpoint).toHaveBeenCalledTimes(1);
    expect(deleteCheckpoint).toHaveBeenCalledWith("snap-a");
  });

  it("keeps the snapshot until the last child that started from it closes", async () => {
    const { alineo, deleteCheckpoint } = source("snap-c");
    const never = () => false;
    await Promise.all([
      sharedSnapshot(alineo, { runId: "r", childId: "a" }, never),
      sharedSnapshot(alineo, { runId: "r", childId: "b" }, never),
    ]);
    holdSnapshot("a", "snap-c");
    holdSnapshot("b", "snap-c");
    await releaseChild("a");
    await releaseChild("not-a-child");
    expect(deleteCheckpoint).not.toHaveBeenCalled();
    await releaseChild("b");
    expect(deleteCheckpoint).toHaveBeenCalledTimes(1);
  });

  it("does not fail when the delete fails", async () => {
    const { alineo, deleteCheckpoint } = source("snap-b");
    deleteCheckpoint.mockRejectedValue(new Error("boom"));
    await sharedSnapshot(alineo, { runId: "r", childId: "c1" }, () => false);
    await expect(releaseSnapshot("snap-b")).resolves.toBeUndefined();
  });

  it("ignores a snapshot it did not take", async () => {
    await expect(releaseSnapshot("unknown")).resolves.toBeUndefined();
  });
});
