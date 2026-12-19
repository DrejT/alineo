/** Read the value following a `--flag` in argv, e.g. `flag(argv, "--prompt")`. */
export function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i !== -1 ? argv[i + 1] : undefined;
}

/** Every value of a `--flag` given more than once. */
export function flagAll(argv: string[], name: string): string[] {
  return argv.flatMap((arg, i) =>
    arg === name && argv[i + 1] !== undefined ? [argv[i + 1]!] : [],
  );
}

/** A `--flag` whose value is a whole number. */
export function numberFlag(argv: string[], name: string): number | undefined {
  const value = flag(argv, name);
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a whole number`);
  return n;
}
