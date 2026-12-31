/**
 * The copy of an event that leaves alineod: the SSE stream and the event sinks.
 *
 * `agent.spawned` carries the whole spec as JSON, and alineod needs that to bring an agent back
 * after a restart, so the ledger keeps it as it is. A literal env value in it may be a secret
 * (`{"env": {"TOKEN": "ghp_..."}}`), and everyone who can read a run's stream could read it. So the
 * outgoing copy drops those values. A `${NAME}` reference stays, because it names a variable and
 * holds no value, and so does the reference part of a mixed value. A credential binding stays, but a
 * literal `credential` in it is hidden the same way.
 */
const REDACTED = "[redacted]";

const REF = /\$\{[^}]+\}/g;

/** A string with its `${NAME}` references kept and everything else hidden: `"ghp_x${A}"` is `"[redacted]${A}"`. */
function hideLiterals(value: string): string {
  let out = "";
  let last = 0;
  for (const m of value.matchAll(REF)) {
    if (m.index > last) out += REDACTED;
    out += m[0];
    last = m.index + m[0].length;
  }
  return last < value.length ? out + REDACTED : out;
}

/** A plain env value, or a credential binding with a literal `credential`, with its literals hidden. */
function hideEnvValue(value: unknown): unknown {
  if (typeof value === "string") return hideLiterals(value);
  if (
    value &&
    typeof value === "object" &&
    typeof (value as { credential?: unknown }).credential === "string"
  ) {
    const b = value as { credential: string };
    return { ...b, credential: hideLiterals(b.credential) };
  }
  return value;
}

function redactSpec(spec: unknown): unknown {
  const env = (spec as { env?: unknown } | null)?.env;
  if (!env || typeof env !== "object") return spec;
  const next: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(env)) next[name] = hideEnvValue(value);
  return { ...(spec as object), env: next };
}

function redactSpecJson(specJson: string): string {
  let spec: unknown;
  try {
    spec = JSON.parse(specJson);
  } catch {
    return specJson;
  }
  const next = redactSpec(spec);
  return next === spec ? specJson : JSON.stringify(next);
}

function redactTriggerData<T>(data: T): T {
  const trigger = (data as { trigger?: unknown } | null)?.trigger;
  if (!trigger || typeof trigger !== "object") return data;
  const action = (trigger as { action?: unknown }).action;
  if (!action || typeof action !== "object") return data;
  const spec = (action as { spec?: unknown }).spec;
  if (!spec || typeof spec !== "object") return data;
  const nextSpec = redactSpec(spec);
  if (nextSpec === spec) return data;
  return {
    ...data,
    trigger: {
      ...(trigger as object),
      action: { ...(action as object), spec: nextSpec },
    },
  };
}

/** `data` as a reader may see it. Literal env values are hidden in `agent.spawned` and `trigger.added`. */
export function redactEventData<T>(event: string, data: T): T {
  if (event === "agent.spawned") {
    const specJson = (data as { specJson?: unknown } | null)?.specJson;
    if (typeof specJson !== "string") return data;
    return { ...data, specJson: redactSpecJson(specJson) };
  }
  if (event === "trigger.added") return redactTriggerData(data);
  return data;
}
