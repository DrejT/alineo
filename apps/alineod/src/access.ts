/**
 * Who may touch what. With an `authenticate` hook set, every run belongs to the tenant that
 * created it, and a request reaches a run or an agent only through its own tenant. Everything
 * else in alineod (agents, handles, inbox, memory, results, events) is keyed by run or agent, so
 * one check on the run covers it.
 *
 * A caller who asks for a run or agent that is not theirs gets the same 404 as for one that does
 * not exist. A 403 would confirm the id is real.
 *
 * With no hook there is no principal, nothing here refuses, and alineod behaves as it always has.
 */
import { Elysia } from "elysia";
import { DEFAULT_TENANT, limitsOf, principalOf, specEnvAllowOf, specEnvBindingsOf } from "./auth";
import { enforce, type Demand } from "./limits";
import { HttpError } from "./engine/errors";
import { getAgentRow, getRun } from "./state/projection";
import { getTriggerRow } from "./state/trigger-projection";

/** The tenant that owns a run row. A run made before tenancy existed belongs to the default one. */
function ownerOf(row: { tenant_id: string | null }): string {
  return row.tenant_id ?? DEFAULT_TENANT;
}

/** Who is calling, or `null` when authentication is off or names no one. */
export function actorOf(request: Request): string | null {
  return principalOf(request)?.actor ?? null;
}

/** The calling tenant, or `null` when authentication is off. */
export function tenantOf(request: Request): string | null {
  return principalOf(request)?.tenantId ?? null;
}

function assertRunAccess(request: Request, runId: string): void {
  const tenant = tenantOf(request);
  if (tenant === null) return;
  const run = getRun(runId);
  if (!run || ownerOf(run) !== tenant) {
    throw new HttpError(404, `no run ${runId}`, "RUN_NOT_FOUND");
  }
}

function assertAgentAccess(request: Request, agentId: string): void {
  const tenant = tenantOf(request);
  if (tenant === null) return;
  const agent = getAgentRow(agentId);
  const run = agent ? getRun(agent.run_id) : null;
  if (!agent || !run || ownerOf(run) !== tenant) {
    throw new HttpError(404, `no agent ${agentId}`, "AGENT_NOT_FOUND");
  }
}

function assertTriggerAccess(request: Request, triggerId: string): void {
  const tenant = tenantOf(request);
  if (tenant === null) return;
  const trigger = getTriggerRow(triggerId);
  if (!trigger || ownerOf(trigger) !== tenant) {
    throw new HttpError(404, `no trigger ${triggerId}`, "TRIGGER_NOT_FOUND");
  }
}

/**
 * One choke point for every route that names a run, an agent or a trigger in its path. It is global, so it
 * covers routes mounted through `.use()`. A route that names neither (`POST /runs`, `GET /runs`)
 * handles the tenant itself. `test/access.test.ts` lists every route and fails when a new one is
 * neither covered nor listed as exempt, so a route cannot be added unguarded by accident.
 */
export const accessPlugin = new Elysia({ name: "alineod-access" }).onBeforeHandle(
  { as: "global" },
  async ({ request, params }) => {
    const p = (params ?? {}) as Record<string, string | undefined>;
    if (p.runId !== undefined) assertRunAccess(request, p.runId);
    if (p.agentId !== undefined) assertAgentAccess(request, p.agentId);
    if (p.triggerId !== undefined) assertTriggerAccess(request, p.triggerId);
    await assertNotSuspended(request);
  },
);

// What a suspended tenant may still do: read, and bring its own work down. `await` only waits, so
// it stays open too. Everything else that writes is refused.
const STILL_ALLOWED_WHEN_SUSPENDED = [/^\/agents\/[^/]+\/(stop|pause)$/, /^\/runs\/[^/]+\/await$/];

export async function assertNotSuspended(request: Request): Promise<void> {
  const limits = limitsOf(request);
  const tenant = tenantOf(request);
  if (!limits || tenant === null) return;
  if (request.method === "GET" || request.method === "HEAD" || request.method === "DELETE") return;
  const path = new URL(request.url).pathname;
  if (STILL_ALLOWED_WHEN_SUSPENDED.some((re) => re.test(path))) return;
  if (await limits.suspended(tenant)) {
    throw new HttpError(403, "this tenant is suspended", "TENANT_SUSPENDED");
  }
}

/**
 * Refuse a request that would start work past the caller's limits. The limits may need an `await`
 * to read, so that happens first and the count and the check that follow it are synchronous.
 * Call this, then create the run or agent in the same tick with no `await` in between.
 */
export async function limitsFor(request: Request): Promise<(demand: Demand) => void> {
  const limits = limitsOf(request);
  if (!limits) return () => {};
  const tenant = tenantOf(request);
  const resolved = await limits.resolve(tenant);
  return (demand) => enforce(tenant, resolved, demand);
}

const ENV_REF = /\$\{([^}]+)\}/g;

function allowed(name: string, allow: readonly string[]): boolean {
  return allow.some((a) => (a.endsWith("*") ? name.startsWith(a.slice(0, -1)) : a === name));
}

/** Every `${NAME}` in the strings of an `env` value, whether a plain string or a credential binding. */
function envRefs(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    for (const m of value.matchAll(ENV_REF)) out.push(m[1] ?? "");
  } else if (value && typeof value === "object") {
    for (const v of Object.values(value)) envRefs(v, out);
  }
}

/** A credential binding: the real value is injected into requests, and the agent never reads it. */
function isBinding(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && "credential" in value;
}

/** JSON with sorted keys, so two bindings with the same fields compare equal. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * What a spec lets a child read. A name that the spec holds as a plain value (`KEY: "${NAME}"`)
 * the child may read the same way. A name that the spec holds only inside a credential binding
 * is a secret the agent was never given, so a child may use it only inside an identical binding:
 * the same credential, host, path prefix, injection and approval. Anything else would let the
 * child read the raw value, or send it to a host of its own.
 */
export function specEnvGrants(spec: Record<string, unknown>): {
  plain: string[];
  bindings: Record<string, unknown>[];
} {
  const plain: string[] = [];
  const bindings: Record<string, unknown>[] = [];
  const env = spec.env && typeof spec.env === "object" ? Object.values(spec.env) : [];
  for (const value of env) {
    if (isBinding(value)) bindings.push(value);
    else envRefs(value, plain);
  }
  return { plain: [...new Set(plain)], bindings };
}

/**
 * Apply the request's policy to a spec before alineod stores or runs it:
 *
 * 1. With an env allowlist, refuse a `${NAME}` in `env` that is not on it.
 * 2. With a tenant other than the default, put the tenant in front of the spec's memory scope
 *    (`resourceId`, `teamId`), so two tenants who pick the same name do not share memory. The
 *    rewritten spec is what alineod persists, so the memory routes and the agent itself agree.
 */
export function admitSpec<T extends Record<string, unknown>>(
  request: Request,
  spec: T,
  { prefixTenant = true }: { prefixTenant?: boolean } = {},
): T {
  const allow = specEnvAllowOf(request);
  if (allow) {
    const held = specEnvBindingsOf(request)?.map(canonical);
    const env = spec.env && typeof spec.env === "object" ? Object.values(spec.env) : [];
    let bad: string | undefined;
    for (const value of env) {
      // The caller's own binding, repeated as it is: the child gets the injection, not the value.
      if (held && isBinding(value) && held.includes(canonical(value))) continue;
      const refs: string[] = [];
      envRefs(value, refs);
      bad ??= refs.find((name) => !allowed(name, allow));
    }
    if (bad !== undefined) {
      throw new HttpError(
        400,
        `spec env references \${${bad}}, which this alineod does not allow. Use a literal value.`,
        "INVALID_ARGUMENT",
      );
    }
  }
  const tenant = tenantOf(request);
  if (tenant === null) return spec;
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  if (tenant === DEFAULT_TENANT) {
    // The default tenant keeps its scopes unprefixed, so existing memory stays reachable. A named
    // tenant's scope always starts `<tenant>:`, and a tenant id has no colon (`authPlugin` checks).
    // So a default-tenant caller must not be able to write a name that looks like one.
    for (const field of ["name", "resourceId", "teamId"] as const) {
      if (str(spec[field])?.includes(":")) {
        throw new HttpError(
          400,
          `spec ${field} may not contain ':' on this daemon (the colon separates a tenant from its memory scope)`,
          "INVALID_ARGUMENT",
        );
      }
    }
    return spec;
  }
  if (!prefixTenant) return spec;
  return {
    ...spec,
    resourceId: `${tenant}:${str(spec.resourceId) ?? str(spec.name) ?? "agent"}`,
    ...(str(spec.teamId) !== undefined ? { teamId: `${tenant}:${str(spec.teamId)}` } : {}),
  };
}
