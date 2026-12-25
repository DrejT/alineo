/**
 * Test preload. Runs before any test file imports alineod code, so:
 *
 * 1. alineod's config (read once, at import time) points at a throwaway temp directory.
 * 2. The `alineo` SDK is replaced by the scriptable fake in fakes.ts — no OpenSandbox, no model.
 */
import { mock } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "alineod-test-"));
process.env.ALINEOD_DB_PATH = join(dir, "alineod.db");
process.env.ALINEOD_SDK_LEDGER_PATH = join(dir, "sdk-ledger.db");
// Memory too: its default, ./data/alineod-memory.db, outlives the run, so a key an older test run
// wrote leaked into the next run's assertions (working-memory keys with URL-special characters).
process.env.ALINEOD_MEMORY_DB_PATH = join(dir, "memory.db");
process.env.ALINEOD_WORK_DIR = join(dir, "work");
process.env.ALINEOD_PROMPT_INACTIVITY_MS = "8000";
// On, so every test runs the way `alineo init` sets alineod up: each agent gets a run-scoped token.
process.env.ALINEOD_AGENT_URL = "http://agents.test:4601";
// Catch-up timings, shortened so tests that follow a turn by polling finish quickly.
process.env.ALINEOD_TURN_MAX_MS = "2000"; // unpaused time before catch-up gives up
process.env.ALINEOD_CATCH_UP_POLL_MS = "25";
process.env.ALINEOD_STATE_PROBE_TIMEOUT_MS = "100";
process.env.ALINEOD_RESUME_BRIDGE_TIMEOUT_MS = "100";
process.env.ALINEOD_REATTACH_RETRY_DELAY_MS = "10";
// Transient (429/5xx) turn retries: two attempts, with a backoff short enough for a test.
process.env.ALINEOD_TRANSIENT_RETRY_MAX = "2";
process.env.ALINEOD_TRANSIENT_RETRY_BASE_MS = "10";
process.env.ALINEOD_TRANSIENT_RETRY_MAX_DELAY_MS = "40";
// Small and deterministic rather than the adaptive (host-core-derived) production default, so
// admission.test.ts can exercise real contention with just a couple of fake agents.
process.env.ALINEOD_ADMISSION_CONCURRENCY = "2";
process.env.ALINEOD_ADMISSION_TIMEOUT_MS = "300";
// Any real host has 1 MiB free, so this never holds a test. admission.test.ts makes memory scarce.
process.env.ALINEOD_ADMISSION_MIN_FREE_MB = "1";
process.env.ALINEOD_ADMISSION_MEMORY_POLL_MS = "20";
// One agent at a time on rehydrate, the order every test was written against. The parallel waves
// are tested directly through `restoreWaves()` and a limiter, not through this default.
process.env.ALINEOD_REHYDRATE_CONCURRENCY = "1";

const { FakeAlineo } = await import("./fakes");
// Every real export stream.ts/rehydrate.ts/factory.ts use from "alineo" is re-exported here.
// bun's mock.module() does not check that a named export exists, so a missing one only fails
// when a test calls it ("X is not a function").
const real = await import("../../../packages/agent/dist/index.mjs");
mock.module("alineo", () => ({
  Alineo: FakeAlineo,
  isSandboxGone: real.isSandboxGone,
  S3BlobStore: real.S3BlobStore,
  MemoryBlobStore: real.MemoryBlobStore,
  narrowPermissions: real.narrowPermissions,
}));

// A loop in alineod, and the boot sweep of aborted agents, close a sandbox by id through the real
// provider. No test may reach an OpenSandbox server, so every provider is a no-op one here.
const realSandbox = await import("@alineo-labs/sandbox");
mock.module("@alineo-labs/sandbox", () => ({
  ...realSandbox,
  providerFromConfig: () => ({
    listSandboxes: async () => [],
    deleteSandbox: async () => {},
  }),
}));
