/** `sandbox: "parent"`: what a child may ask for, and who may ask. */
import { afterEach, describe, expect, test } from "bun:test";
import { sharingProblem } from "../src/engine/sharing";
import { classify } from "../src/ops/leaks";
import { Database } from "bun:sqlite";
import { call, spec, startRun } from "./helpers";
import { fakeSdk } from "./fakes";
import { getRun } from "../src/state/projection";

afterEach(() => fakeSdk.reset());

const github = {
  credential: "${GITHUB_TOKEN}",
  host: "api.github.com",
  injection: { type: "header", name: "Authorization" },
};

describe("sharingProblem", () => {
  test("a child that asks for nothing different may share", () => {
    expect(sharingProblem(spec("p"), spec("c"))).toBeNull();
    const withKey = { env: { GITHUB_TOKEN: github, MODE: "fast" } };
    // Plain env is per agent. Only credential bindings belong to the sandbox.
    expect(
      sharingProblem(spec("p", withKey), spec("c", { env: { GITHUB_TOKEN: github } })),
    ).toBeNull();
  });

  test("a child with other credentials is refused, with more or with fewer", () => {
    const parent = spec("p", { env: { GITHUB_TOKEN: github } });
    expect(sharingProblem(parent, spec("c"))).toContain("credential");
    expect(sharingProblem(spec("p"), spec("c", { env: { GITHUB_TOKEN: github } }))).toContain(
      "credential",
    );
    const other = { ...github, host: "gitlab.com" };
    expect(sharingProblem(parent, spec("c", { env: { GITHUB_TOKEN: other } }))).toContain(
      "credential",
    );
  });

  test("a parent that holds a credential for approval cannot be shared", () => {
    const held = { env: { GITHUB_TOKEN: { ...github, approval: "hold" } } };
    expect(sharingProblem(spec("p", held), spec("c", held))).toContain("hold");
  });

  test("a child that asks for its own volumes or other resources is refused", () => {
    expect(sharingProblem(spec("p"), spec("c", { checkpoint: true }))).toContain("checkpoint");
    const parent = spec("p", { resources: { cpu: "1", memory: "1Gi" } });
    expect(sharingProblem(parent, spec("c", { resources: { cpu: "2", memory: "1Gi" } }))).toContain(
      "resources",
    );
    // Omitting them is fine: the child gets the parent's.
    expect(sharingProblem(parent, spec("c"))).toBeNull();
    expect(
      sharingProblem(parent, spec("c", { resources: { cpu: "1", memory: "1Gi" } })),
    ).toBeNull();
  });
});

describe("spawning with sandbox: parent", () => {
  test("is refused when the run did not allow it", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 2 }) });
    const res = await call("POST", `/runs/${run.runId}/agents`, {
      parentAgentId: run.rootAgentId,
      spec: spec("w"),
      sandbox: "parent",
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toContain("allowSharedSandbox");
  });

  test("is refused when the loop is in the sandbox, even in a run that allows it", async () => {
    const run = await startRun({
      spec: spec("root", { spawnDepth: 2 }),
      allowSharedSandbox: true,
    });
    expect(getRun(run.runId)?.allow_shared_sandbox).toBe(1);
    const res = await call("POST", `/runs/${run.runId}/agents`, {
      parentAgentId: run.rootAgentId,
      spec: spec("w"),
      sandbox: "parent",
    });
    expect(res.status).toBe(409);
    expect(res.body.error).toContain("alineod");
  });

  test("a refused spawn leaves no agent behind", async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 2 }) });
    await call("POST", `/runs/${run.runId}/agents`, {
      parentAgentId: run.rootAgentId,
      spec: spec("w"),
      sandbox: "parent",
    });
    const tree = await call("GET", `/runs/${run.runId}`);
    expect(tree.body.agents).toHaveLength(1);
  });

  test('"own" is the default: a normal fork', async () => {
    const run = await startRun({ spec: spec("root", { spawnDepth: 2 }) });
    const res = await call("POST", `/runs/${run.runId}/agents`, {
      parentAgentId: run.rootAgentId,
      spec: spec("w"),
      sandbox: "own",
    });
    expect(res.status).toBe(202);
  });

  test("a run says whether it allows sharing only when asked to", async () => {
    const plain = await startRun();
    expect(getRun(plain.runId)?.allow_shared_sandbox).toBe(0);
  });
});

describe("the leak check with a shared sandbox", () => {
  function table() {
    const db = new Database(":memory:");
    db.exec(`
      CREATE TABLE agents (agent_id TEXT, run_id TEXT, state TEXT, outcome TEXT, sandbox_id TEXT);
      CREATE TABLE ledger (seq INTEGER PRIMARY KEY, agent_id TEXT, event TEXT);
    `);
    return db;
  }

  test("the sandbox is in use while any agent that shares it is", () => {
    const db = table();
    const add = (id: string, state: string, outcome: string | null) =>
      db.query("INSERT INTO agents VALUES (?, 'r1', ?, ?, 'sb-shared')").run(id, state, outcome);
    add("owner", "aborted", "aborted");
    add("member", "running", null);
    const report = classify(db, [{ id: "sb-shared", state: "Running" }]);
    expect(report.sandboxes[0]?.verdict).toBe("in-use");
    expect(report.sandboxes[0]?.agentId).toBe("member");
  });

  test("it is leaked when none of them needs it", () => {
    const db = table();
    for (const id of ["a", "b"]) {
      db.query("INSERT INTO agents VALUES (?, 'r1', 'aborted', 'aborted', 'sb-shared')").run(id);
    }
    const report = classify(db, [{ id: "sb-shared", state: "Running" }]);
    expect(report.sandboxes[0]?.verdict).toBe("leaked");
  });
});
