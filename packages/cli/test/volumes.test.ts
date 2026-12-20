import { describe, expect, it } from "bun:test";
import { classifyVolumes } from "../src/commands/volumes";

const ID = "0f8e2a7c-1b3d-4e5f-8a9b-0c1d2e3f4a5b";
const OTHER = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

describe("classifyVolumes", () => {
  it("a volume whose newest sandbox was closed is free", () => {
    const r = classifyVolumes(
      [`alineo-${ID}-ws`],
      [[{ claimName: `alineo-${ID}-ws`, sandboxId: "s", inUse: false }]],
    );
    expect(r).toEqual({ free: [`alineo-${ID}-ws`], inUse: [], unknown: [] });
  });

  it("in use in any ledger means in use", () => {
    const name = `alineo-${ID}-sess`;
    const r = classifyVolumes(
      [name],
      [
        [{ claimName: name, sandboxId: "a", inUse: false }],
        [{ claimName: name, sandboxId: "b", inUse: true }],
      ],
    );
    expect(r.inUse).toEqual([name]);
    expect(r.free).toEqual([]);
  });

  it("a volume no ledger knows is unknown, never free", () => {
    expect(classifyVolumes([`alineo-${OTHER}-ws`], [[]]).unknown).toEqual([`alineo-${OTHER}-ws`]);
  });

  it("ignores names alineo does not make, such as alineod's own data volume", () => {
    const r = classifyVolumes(["alineod-data", "alineo-contract-vol-1", "alineo-x-ws"], [[]]);
    expect(r).toEqual({ free: [], inUse: [], unknown: [] });
  });
});
