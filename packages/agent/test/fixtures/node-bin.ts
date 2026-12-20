/**
 * The real `node` binary, for a test that starts a process it has to kill.
 *
 * With a version manager such as Volta, `node` on PATH is a shim that runs the real binary as its
 * child. `kill()` then stops the shim and leaves the real process running.
 */
export const NODE_BIN = Bun.spawnSync(["node", "-p", "process.execPath"]).stdout.toString().trim();
