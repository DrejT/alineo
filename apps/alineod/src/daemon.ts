/**
 * Start a whole alineod: the lease, the SDK ledger, memory, rehydrate, the HTTP app and the sweep,
 * in the order they depend on each other.
 *
 * `server.ts` calls this with options read from the environment. A deployer who needs what the
 * environment cannot express (an `authenticate` function that maps API keys to tenants, per-tenant
 * limits, a kill switch) writes their own small entry file and calls this with those options. They
 * do not copy the boot sequence, so it cannot drift from the one alineod itself runs.
 *
 * Call it at most once per process. Configuration that is not in `options` (port aside) still comes
 * from the `ALINEOD_*` environment variables in `config.ts`, which are read on import.
 */
import type { VerificationSandbox } from "@alineo-labs/rsi";
import { getLogger } from "@alineo-labs/logger";
import {
  AGENT_HOSTNAME,
  AGENT_PORT,
  AGENT_URL,
  HOSTNAME,
  INSECURE,
  LEASE_TTL_MS,
  PORT,
  RSI_ENABLED,
  SWEEP_INTERVAL_MS,
  TRIGGER_TICK_MS,
  configWarnings,
} from "../config";
import "./state/db"; // side effect: open the db, create tables
import { acquireLease, LeaseHeldError } from "./state/lease";
import { connectSdkAdapter } from "./engine/registry";
import { rehydrate } from "./engine/rehydrate";
import { configuredGeminiEvaluator } from "./engine/rsi-gemini";
import { configureRsiSandbox, startRsi, type StartRsiOptions } from "./engine/rsi";
import { initMemory } from "./engine/memory";
import { createApp, type CreateAppOptions } from "./app";
import { exposureRefusal, inContainer, probeHosts, shouldGuardHost } from "./exposure";
import { createAgentApp } from "./agent-api";
import { Limits } from "./limits";
import { startSweeper } from "./engine/sweeper";
import { startTriggers } from "./engine/triggers";

export interface StartDaemonOptions extends CreateAppOptions {
  rsiSandbox?: VerificationSandbox;
  rsiProposer?: StartRsiOptions["proposer"];
  rsiEvaluator?: StartRsiOptions["evaluator"];
  /** Port to listen on. Default: `ALINEOD_PORT`. */
  port?: number;
  /** Address to listen on. Default: `ALINEOD_HOSTNAME`. */
  hostname?: string;
  /** Port of the agent API (`agent-api.ts`); `0` turns it off. Default: `ALINEOD_AGENT_PORT`. */
  agentPort?: number;
  /**
   * Serve with no authentication even where a sandbox or another host can reach the operator API.
   * Default: `ALINEOD_INSECURE`. See `exposure.ts`.
   */
  insecure?: boolean;
}

export interface Daemon {
  app: ReturnType<typeof createApp>;
  port: number;
  /** Stop listening, stop the sweep and release the lease. Agents keep running; state is durable. */
  stop: () => void;
}

export async function startDaemon(options: StartDaemonOptions = {}): Promise<Daemon> {
  const {
    port = PORT,
    hostname = HOSTNAME,
    agentPort = AGENT_PORT,
    insecure = INSECURE,
    limits = new Limits(),
    rsiEvaluator,
    rsiProposer,
    rsiSandbox,
    ...appOptions
  } = options;
  const log = getLogger("alineod");

  // ../config is evaluated on import, before the logger exists, so it queues its warnings instead.
  for (const warning of configWarnings.splice(0)) log.warn(warning);

  // First of all: a daemon that must not serve should not take the lease or reattach agents.
  const refusal = await exposureRefusal({
    hostname,
    port,
    authenticated: Boolean(appOptions.authenticate),
    insecure,
    inContainer: inContainer(),
    probeHosts: probeHosts(AGENT_URL),
  });
  if (refusal) {
    log.error(refusal);
    process.exit(1);
  }

  // Before rehydrate: rehydrate reattaches every live agent, and a second instance doing the same
  // would drive them twice. See state/lease.ts.
  let lease;
  try {
    lease = await acquireLease({
      ttlMs: LEASE_TTL_MS,
      onLost: (holder) => {
        log.error("lease taken over by another instance; exiting so agents aren't driven twice", {
          host: holder?.host,
          pid: holder?.pid,
        });
        process.exit(1);
      },
    });
  } catch (err) {
    if (!(err instanceof LeaseHeldError)) throw err;
    log.error(err.message);
    process.exit(1);
  }

  await connectSdkAdapter();
  // Before rehydrate: reconnected agents are handed this store, and a bad path should stop the
  // daemon here rather than on the first spawn.
  const memory = initMemory();
  if (RSI_ENABLED && !appOptions.authenticate) configureRsiSandbox(rsiSandbox);
  const stopRsi = RSI_ENABLED
    ? startRsi(memory, {
        replay: true,
        proposer: appOptions.authenticate ? undefined : rsiProposer,
        evaluator: appOptions.authenticate
          ? undefined
          : (rsiEvaluator ?? configuredGeminiEvaluator()),
      })
    : undefined;
  await rehydrate();

  // No authentication where only this host should reach the daemon: a loopback address, or a
  // container whose published port the exposure check found closed to every sandbox (`alineo
  // init` publishes on 127.0.0.1 and binds 0.0.0.0 inside). In both, a web page in the operator's
  // browser can reach the daemon by pointing its own domain at 127.0.0.1 (see `host-guard.ts`).
  // Not with ALINEOD_INSECURE: that asks to serve other callers, who may use a domain name.
  const guardHost = shouldGuardHost({
    authenticated: Boolean(appOptions.authenticate),
    insecure,
    hostname,
    inContainer: inContainer(),
  });
  const app = createApp({ ...appOptions, limits, guardHost }).listen({
    port,
    hostname,
    // Elysia sets this by default, and then a second alineod binds the same port without an error
    // and the two share the requests.
    reusePort: false,
  });

  if (!appOptions.authenticate && insecure) {
    log.warn(
      `ALINEOD_INSECURE is set: serving with no authentication on ${hostname}. Anything that can ` +
        "reach this address can start, steer and stop agents.",
    );
  }

  // After rehydrate, which rebuilt the trigger tables: first it starts the runs of fires a crash cut
  // off, then it reads due schedules every TRIGGER_TICK_MS.
  const triggers = startTriggers({
    limits: limits.active ? limits : null,
    specEnvAllow: appOptions.specEnvAllow ?? null,
    intervalMs: TRIGGER_TICK_MS,
    authenticated: Boolean(appOptions.authenticate),
  });

  // Only when there is something to sweep: a run-age limit, or a way to suspend a tenant.
  const sweeper = limits.needsSweep ? startSweeper(limits, SWEEP_INTERVAL_MS) : undefined;

  // Only when agents will be told where it is: without ALINEOD_AGENT_URL no agent has a token.
  const agentApp =
    agentPort > 0 && AGENT_URL
      ? createAgentApp({ limits }).listen({
          port: agentPort,
          hostname: AGENT_HOSTNAME,
          reusePort: false,
        })
      : undefined;
  if (agentApp) {
    log.info("agent API listening", {
      port: agentApp.server?.port ?? agentPort,
      agentUrl: AGENT_URL,
    });
  }

  const listening = app.server?.port ?? port;
  log.info("listening", {
    url: `http://localhost:${listening}`,
    openapi: "/openapi",
    auth: appOptions.authenticate ? "on" : "none",
    specEnv:
      appOptions.specEnvAllow === undefined
        ? "unrestricted"
        : appOptions.specEnvAllow.length
          ? "allowlist"
          : "none",
  });

  const held = lease;
  return {
    app,
    port: listening,
    stop: () => {
      stopRsi?.();
      if (RSI_ENABLED && !appOptions.authenticate) configureRsiSandbox(undefined);
      sweeper?.stop();
      triggers.stop();
      void app.stop();
      void agentApp?.stop();
      held.release();
    },
  };
}
