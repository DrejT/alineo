import { describe, expect, test } from "bun:test";
import { onRun, publish } from "../src/bus";

describe("publish", () => {
  test("delivers a message that a listener publishes after the one being delivered, to every listener", () => {
    const seenByLate: number[] = [];
    const offs = [
      // The first listener answers message 1 with message 2, as a waiter does.
      onRun("r1", (m) => {
        if (m.id === 1) publish("r1", { id: 2, event: "run.quiescent", data: {} });
      }),
      onRun("r1", (m) => {
        seenByLate.push(m.id!);
      }),
    ];
    publish("r1", { id: 1, event: "agent.ended", data: {} });
    for (const off of offs) off();
    expect(seenByLate).toEqual([1, 2]);
  });

  test("a throwing listener does not stop later messages, and the error still comes out", () => {
    const seen: number[] = [];
    const offs = [
      onRun("r2", (m) => {
        if (m.id === 1) {
          publish("r2", { id: 2, event: "x", data: {} });
          throw new Error("boom");
        }
      }),
      onRun("r2", (m) => {
        seen.push(m.id!);
      }),
    ];
    expect(() => publish("r2", { id: 1, event: "x", data: {} })).toThrow("boom");
    // The next publish still works: the flag was reset.
    publish("r2", { id: 3, event: "x", data: {} });
    for (const off of offs) off();
    expect(seen).toEqual([2, 3]);
  });

  test("a message for a run nobody listens to is dropped without making an emitter", () => {
    expect(() => publish("nobody", { id: 1, event: "x", data: {} })).not.toThrow();
  });
});
