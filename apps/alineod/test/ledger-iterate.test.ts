import { beforeEach, expect, test } from "bun:test";
import { emit } from "../src/engine/emit";
import { newRunId } from "../src/ids";
import { iterateAllLedger, readAllLedger } from "../src/state/db";
import { rebuild } from "../src/state/projection";
import { wipeState } from "./helpers";

beforeEach(() => wipeState());

test("iterateAllLedger yields the rows readAllLedger returns, in the same order, and a rebuild can run over it", () => {
  const runId = newRunId();
  for (let i = 0; i < 5; i++) emit(runId, null, "run.started", { runId, closeWhen: "explicit" });
  expect([...iterateAllLedger()]).toEqual(readAllLedger());
  expect(() => rebuild()).not.toThrow();
});
