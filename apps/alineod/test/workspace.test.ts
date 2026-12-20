/** A sandbox shared by agents (`sandbox: "parent"`): when it freezes and when it closes. */
import { describe, expect, test } from "bun:test";
import type { Alineo } from "alineo";
import { Workspace, type WorkspaceMember } from "../src/engine/workspace";

let n = 0;
const ownerId = () => `ws-owner-${++n}`;

function member(agentId: string): WorkspaceMember & { recorded: Array<string | null> } {
  const recorded: Array<string | null> = [];
  return {
    agentId,
    recorded,
    async recordNew(_box, old) {
      recorded.push(old);
    },
  };
}

/** The part of a sandbox the workspace touches. A second pause or resume that overlaps throws. */
function fakeBox() {
  const calls: string[] = [];
  let paused = false;
  let busy = false;
  const turn = async (name: string, to: boolean) => {
    if (busy) throw new Error(`overlapping ${name}`);
    busy = true;
    calls.push(name);
    await Bun.sleep(5);
    paused = to;
    busy = false;
  };
  const box = {
    sandboxId: "sb-1",
    sandbox: {
      isPaused: () => paused,
      pause: () => turn("pause", true),
      resume: () => turn("resume", false),
    },
  } as unknown as Alineo;
  return { box, calls, isPaused: () => paused };
}

describe("Workspace", () => {
  test("is the same object for every agent that names its owner", () => {
    const id = ownerId();
    expect(Workspace.of(id)).toBe(Workspace.of(id));
    expect(Workspace.of(id)).not.toBe(Workspace.of(ownerId()));
  });

  test("freezes the sandbox only when every member is paused", async () => {
    const id = ownerId();
    const ws = Workspace.of(id);
    const { box, calls, isPaused } = fakeBox();
    ws.box = box;
    ws.join(member("a"), null, false);
    ws.join(member("b"), null, false);

    await ws.pause("a");
    expect(isPaused()).toBe(false);
    await ws.pause("b");
    expect(isPaused()).toBe(true);
    expect(calls).toEqual(["pause"]);

    await ws.resume("a");
    expect(isPaused()).toBe(false);
    // `b` is still paused, but the sandbox runs for `a`.
    await ws.resume("b");
    expect(calls).toEqual(["pause", "resume"]);
  });

  test("pauses at the same time freeze it once", async () => {
    const ws = Workspace.of(ownerId());
    const { box, calls } = fakeBox();
    ws.box = box;
    for (const id of ["a", "b", "c"]) ws.join(member(id), null, false);

    await Promise.all(["a", "b", "c"].map((id) => ws.pause(id)));
    expect(calls).toEqual(["pause"]);
  });

  test("a member that leaves can leave the rest all paused: then it freezes", async () => {
    const ws = Workspace.of(ownerId());
    const { box, isPaused } = fakeBox();
    ws.box = box;
    ws.join(member("a"), null, false);
    ws.join(member("b"), null, false);
    await ws.pause("b");
    expect(isPaused()).toBe(false);

    expect(await ws.leave("a")).toBe(false);
    expect(isPaused()).toBe(true);
  });

  test("the last member to leave closes the sandbox, an earlier one does not", async () => {
    const id = ownerId();
    const ws = Workspace.of(id);
    ws.join(member("a"), null, false);
    ws.join(member("b"), null, false);

    expect(await ws.leave("a")).toBe(false);
    expect(await ws.leave("b")).toBe(true);
    // The workspace is gone: the same owner id starts a new one.
    expect(Workspace.of(id)).not.toBe(ws);
  });

  test("a restart: the sandbox is paused for the workspace only if it was for every member", () => {
    const allPaused = Workspace.of(ownerId());
    allPaused.join(member("a"), "sb-9", true);
    allPaused.join(member("b"), "sb-9", true);
    expect(allPaused.known).toBe("sb-9");
    expect(allPaused.boxPaused).toBe(true);

    const mixed = Workspace.of(ownerId());
    mixed.join(member("a"), "sb-9", true);
    mixed.join(member("b"), "sb-9", false);
    expect(mixed.boxPaused).toBe(false);
  });

  test("names every member, so a new sandbox is recorded for each of them", () => {
    const ws = Workspace.of(ownerId());
    const a = member("a");
    const b = member("b");
    ws.join(a, null, false);
    ws.join(b, null, false);
    expect(ws.members()).toEqual([a, b]);
    expect(ws.size).toBe(2);
  });
});
