/** Whether a child may run in its parent's sandbox (`sandbox: "parent"`). */
import { isDeepStrictEqual } from "node:util";

type Spec = Record<string, unknown>;

/** Fields that shape the sandbox itself. A child omits each, or asks for what the parent asked. */
// `resourceId` is not here: it names memory, not the sandbox, and alineod sets it for a child an agent spawns.
const SANDBOX_FIELDS = ["resources", "packages", "setup", "teamId"] as const;

function bindings(spec: Spec): Record<string, { approval?: unknown }> {
  const env = (spec.env ?? {}) as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(env).filter(
      (e): e is [string, { approval?: unknown }] => typeof e[1] === "object" && e[1] !== null,
    ),
  );
}

/**
 * Why `child` cannot share the sandbox made from `parent`, or `null` when it can.
 *
 * Network rules and credentials belong to the sandbox, not to the agent. So a child that shares it
 * gets exactly what the parent has: one that asks for anything else is refused.
 */
export function sharingProblem(parent: Spec, child: Spec): string | null {
  const parentBindings = bindings(parent);
  if (Object.values(parentBindings).some((b) => b.approval === "hold")) {
    return 'the parent has a credential with approval: "hold"';
  }
  if (!isDeepStrictEqual(parentBindings, bindings(child))) {
    return "its credential bindings differ from the parent's";
  }
  if (child.checkpoint) return "it asks for its own volumes (checkpoint)";
  const differs = SANDBOX_FIELDS.find(
    (f) => child[f] !== undefined && !isDeepStrictEqual(child[f], parent[f]),
  );
  return differs ? `its ${differs} differs from the parent's` : null;
}
