/**
 * The copy of an event that leaves alineod: the SSE stream and the event sinks.
 *
 * `agent.spawned` carries the whole spec as JSON, and alineod needs that to bring an agent back
 * after a restart, so the ledger keeps it as it is. A literal env value in it may be a secret
 * (`{"env": {"TOKEN": "ghp_..."}}`), and everyone who can read a run's stream could read it. So the
 * outgoing copy drops those values. A `${NAME}` reference stays, because it names a variable and
 * holds no value. A credential binding stays too, because it names the credential and not its
 * value.
 */
export const REDACTED = "[redacted]";

/** True for a plain env value that holds no `${NAME}` reference. */
function isLiteral(value: unknown): value is string {
  return typeof value === "string" && !/\$\{[^}]+\}/.test(value);
}

function redactSpecJson(specJson: string): string {
  let spec: unknown;
  try {
    spec = JSON.parse(specJson);
  } catch {
    return specJson;
  }
  const env = (spec as { env?: unknown } | null)?.env;
  if (!env || typeof env !== "object") return specJson;
  const next: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(env)) next[name] = isLiteral(value) ? REDACTED : value;
  return JSON.stringify({ ...(spec as object), env: next });
}

/** `data` as a reader may see it. Anything but `agent.spawned` passes through untouched. */
export function redactEventData<T>(event: string, data: T): T {
  if (event !== "agent.spawned") return data;
  const specJson = (data as { specJson?: unknown } | null)?.specJson;
  if (typeof specJson !== "string") return data;
  return { ...data, specJson: redactSpecJson(specJson) };
}
