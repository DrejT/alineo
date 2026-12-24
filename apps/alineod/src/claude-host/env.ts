/**
 * Which of an agent's env goes where. The `claude` process runs in alineod and the sandbox runs the
 * agent's commands, so the two get different env, and the model's credential reaches only the
 * first.
 */

/** What the `claude` process needs to reach a model: a key or token, or a cloud provider's login. */
const MODEL_ENV =
  /^(ANTHROPIC_|CLAUDE_CODE_|AWS_|CLOUD_ML_REGION$|GOOGLE_APPLICATION_CREDENTIALS$|VERTEX_)/;

/** Names the sandbox must never get: the credentials above. */
export function isModelEnv(name: string): boolean {
  return MODEL_ENV.test(name);
}

/** A value shorter than this is not treated as a secret to match: it would match by chance. */
const MIN_SECRET_LENGTH = 8;

/**
 * Drop from `command` every entry whose value holds one of `secrets`. The model key is kept out of
 * the sandbox by its env name, but a spec can read the same variable into another name
 * (`X: "${ANTHROPIC_API_KEY}"`), and a name check does not see that. A value check does.
 */
export function withoutCopiesOf(
  command: Record<string, string>,
  secrets: Iterable<string>,
): Record<string, string> {
  const list = [...secrets].filter((s) => s.length >= MIN_SECRET_LENGTH);
  if (list.length === 0) return command;
  return Object.fromEntries(
    Object.entries(command).filter(([, value]) => !list.some((s) => value.includes(s))),
  );
}

export function splitEnv(env: Record<string, string>): {
  model: Record<string, string>;
  command: Record<string, string>;
} {
  const model: Record<string, string> = {};
  const command: Record<string, string> = {};
  for (const [name, value] of Object.entries(env))
    (isModelEnv(name) ? model : command)[name] = value;
  return { model, command: withoutCopiesOf(command, Object.values(model)) };
}

/**
 * The whole environment of the `claude` process. It is built, not inherited: the SDK's `env` option
 * replaces the environment, so alineod's own secrets (its auth token, a cloud login, a `GITHUB_TOKEN`)
 * never reach a process that a prompt can steer.
 */
export function subprocessEnv(opts: {
  model: Record<string, string>;
  home: string;
  configDir: string;
}): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: opts.home,
    CLAUDE_CONFIG_DIR: opts.configDir,
    DISABLE_AUTOUPDATER: "1",
    DISABLE_TELEMETRY: "1",
    ...opts.model,
  };
}
