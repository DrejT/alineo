import { existsSync } from "node:fs";
import { type VolumeUsage, volumeUsage } from "@alineo-labs/sandbox";
import { SQLiteAdapter } from "@alineo-labs/sqlite";
import {
  ALINEOD_CONTAINER_NAME,
  execInContainer,
  getContainerState,
  listVolumes,
  readConfig,
  removeVolume,
} from "@alineo-labs/cli-shared";
import { VOLUME_PREFIX } from "alineo";
import type { CliCommand } from "./types.js";

const USAGE = "Usage: alineo volumes list|prune [--ledger <path>]... [--yes]";

/** Where the alineod image keeps the script that reports its agents' volumes. */
const ALINEOD_VOLUMES_SCRIPT = "/app/apps/alineod/scripts/volumes.ts";

/** Only names alineo itself makes: `alineo-<uuid>-ws` and `alineo-<uuid>-sess`. */
const AGENT_VOLUME =
  /^alineo-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-(ws|sess)$/;

export interface VolumeReport {
  /** Known to a ledger, and its newest sandbox was closed on purpose. Safe to remove. */
  free: string[];
  /** Known to a ledger and still in use, or kept for a resume after a lost container. */
  inUse: string[];
  /** On the host, but in no ledger that was read. Kept: something else may own it. */
  unknown: string[];
}

/**
 * Sort the host's agent volumes by what the ledgers say. A volume in use in any ledger is in use.
 * A volume no ledger knows is never called free.
 */
export function classifyVolumes(onHost: string[], usages: VolumeUsage[][]): VolumeReport {
  const inUse = new Set<string>();
  const known = new Set<string>();
  for (const list of usages) {
    for (const u of list) {
      known.add(u.claimName);
      if (u.inUse) inUse.add(u.claimName);
    }
  }
  const report: VolumeReport = { free: [], inUse: [], unknown: [] };
  for (const name of onHost.filter((n) => AGENT_VOLUME.test(n)).sort()) {
    if (!known.has(name)) report.unknown.push(name);
    else if (inUse.has(name)) report.inUse.push(name);
    else report.free.push(name);
  }
  return report;
}

function ledgerPaths(argv: string[]): string[] {
  const paths: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] !== "--ledger") continue;
    const path = argv[i + 1];
    if (!path) throw new Error(USAGE);
    paths.push(path);
  }
  return paths;
}

async function fromLedger(path: string): Promise<VolumeUsage[]> {
  const adapter = new SQLiteAdapter(path);
  await adapter.connect();
  try {
    return volumeUsage(await adapter.listAllSandboxDetails());
  } finally {
    await adapter.close();
  }
}

/**
 * alineod's agents are in alineod's own ledger, inside its container. Ask it there. A failure is
 * fatal on purpose: without alineod's answer every one of its agents' volumes would look unknown
 * at best, and the safe thing is to remove nothing.
 */
async function fromAlineod(): Promise<VolumeUsage[] | undefined> {
  if ((await getContainerState(ALINEOD_CONTAINER_NAME)) !== "running") return undefined;
  let out: string;
  try {
    out = await execInContainer(ALINEOD_CONTAINER_NAME, ["bun", ALINEOD_VOLUMES_SCRIPT]);
  } catch (err) {
    throw new Error(
      `could not read volumes from the ${ALINEOD_CONTAINER_NAME} container ` +
        `(${err instanceof Error ? err.message : String(err)}). Its image may predate ` +
        "volumes: run `alineo init` to update it. Nothing was removed.",
    );
  }
  return JSON.parse(out) as VolumeUsage[];
}

async function report(argv: string[]): Promise<VolumeReport> {
  const config = await readConfig();
  const sources: VolumeUsage[][] = [];
  for (const path of [config.adapterPath, ...ledgerPaths(argv)]) {
    if (existsSync(path)) sources.push(await fromLedger(path));
  }
  const alineod = await fromAlineod();
  if (alineod) sources.push(alineod);
  return classifyVolumes(await listVolumes(VOLUME_PREFIX), sources);
}

function print(r: VolumeReport): void {
  for (const name of r.inUse) console.log(`in use   ${name}`);
  for (const name of r.free) console.log(`free     ${name}`);
  for (const name of r.unknown) console.log(`unknown  ${name}`);
  console.log(`${r.inUse.length} in use, ${r.free.length} free, ${r.unknown.length} unknown`);
}

export async function volumes(argv: string[]): Promise<void> {
  const sub = argv[0];
  const rest = argv.slice(1);
  if (sub === "list") {
    print(await report(rest));
    return;
  }
  if (sub === "prune") {
    const r = await report(rest);
    if (r.free.length === 0) {
      console.log("No free volumes to remove.");
      return;
    }
    if (!rest.includes("--yes")) {
      for (const name of r.free) console.log(`would remove  ${name}`);
      console.log(`${r.free.length} volume(s). Run again with --yes to remove them.`);
      return;
    }
    let failed = 0;
    for (const name of r.free) {
      try {
        await removeVolume(name);
        console.log(`removed  ${name}`);
      } catch (err) {
        failed++;
        console.error(`kept     ${name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (failed > 0) process.exitCode = 1;
    return;
  }
  throw new Error(USAGE);
}

export const volumesCommand: CliCommand = {
  name: "volumes",
  group: "agent",
  variants: [
    {
      usage: "alineo volumes list [--ledger <path>]...",
      summary: "List agent volumes and whether each is in use",
    },
    {
      usage: "alineo volumes prune [--ledger <path>]... [--yes]",
      summary: "Remove the volumes of agents that were closed",
    },
  ],
  run: async (argv) => {
    await volumes(argv);
  },
};
