/**
 * Print, as JSON, every volume alineod's agents have mounted and whether each is still in use.
 * Reads the SDK ledger (ALINEOD_SDK_LEDGER_PATH), so run it with the daemon's env.
 *
 *   bun apps/alineod/scripts/volumes.ts
 *
 * `alineo volumes prune` runs this inside the alineod container (`docker exec`) to learn which
 * volumes it may remove. It is a script and not an HTTP route on purpose: the list spans every
 * tenant, and whoever can remove a Docker volume is already the host's admin.
 */
import { volumeUsage } from "@alineo-labs/sandbox";
import { SQLiteAdapter } from "@alineo-labs/sqlite";
import { SDK_LEDGER_PATH } from "../config";

const adapter = new SQLiteAdapter(SDK_LEDGER_PATH);
await adapter.connect();
process.stdout.write(`${JSON.stringify(volumeUsage(await adapter.listAllSandboxDetails()))}\n`);
await adapter.close();
