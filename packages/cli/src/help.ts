import type { CliCommand } from "./commands/types.js";

const HELP_FLAGS = new Set(["--help", "-h"]);

/**
 * True when argv asks for help: `--help` or `-h` before a `--` separator. A command never runs
 * when this is true. `alineo init --help` once ran a real init, which recreates the OpenSandbox
 * and alineod containers, because no command read the flag. Text after `--` is left alone, so
 * `alineo post -- -h` can still post "-h".
 */
export function wantsHelp(argv: readonly string[]): boolean {
  for (const arg of argv) {
    if (arg === "--") return false;
    if (HELP_FLAGS.has(arg)) return true;
  }
  return false;
}

/** The help text for one command: each usage form with its summary. */
export function commandHelp(command: CliCommand): string {
  const width = Math.max(...command.variants.map((v) => v.usage.length)) + 2;
  return command.variants.map((v) => `  ${v.usage.padEnd(width)}${v.summary}`).join("\n");
}
