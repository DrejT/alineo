/**
 * `AgentSpec.permissions` for a loop that runs in alineod: the same rules as the gate that runs
 * beside Pi in a sandbox (`packages/agent/src/bridge/pi-permission-gate.ts`), with the real
 * `evaluatePolicy` instead of a copy of it.
 *
 * A call that needs a person parks in pi-durable's storage. It is still there after alineod
 * restarts, and the hook then runs again and raises the same request with the same id.
 */
import {
  evaluatePolicy,
  type NormalizedPermissionPolicy,
  type PendingPermission,
  type PermissionDecision,
} from "alineo";
import type { Context } from "@earendil-works/chord/context";
import {
  defineExtension,
  defineSignal,
  hook,
  ToolTask,
  type Harness,
  type TaskId,
} from "@earendil-works/pi-durable";
import { obj, opt, str } from "@earendil-works/pi-schema";

const Decision = defineSignal({
  name: "alineo.permission",
  version: 1,
  schema: obj({ kind: str(), feedback: opt(str()) }),
});

/** What a rule's `pattern` is matched against. */
function targetOf(tool: string, input: Record<string, unknown>): string {
  const text = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));
  if (tool === "bash") return text(input.command) ?? "";
  if (tool === "read" || tool === "write" || tool === "edit") return text(input.path) ?? "";
  return JSON.stringify(input);
}

export class Permissions {
  private readonly pending = new Map<string, PendingPermission & { taskId: TaskId }>();
  /** Tool and target pairs the operator said to always allow. For this process only, as in Pi. */
  private readonly always = new Set<string>();
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly policy: NormalizedPermissionPolicy,
    private readonly onRequest: (request: PendingPermission) => void,
  ) {}

  list(): PendingPermission[] {
    return [...this.pending.values()].map(({ taskId: _taskId, ...request }) => request);
  }

  /** Forget the requests of a turn that ended: their calls are gone. */
  clear(): void {
    this.pending.clear();
  }

  async resolve(
    harness: Harness,
    requestId: string,
    decision: PermissionDecision,
    context: Context,
  ): Promise<void> {
    const request = this.pending.get(requestId);
    if (!request) throw new Error(`no pending permission request ${requestId}`);
    const value =
      decision.kind === "reject" && decision.feedback !== undefined
        ? { kind: decision.kind, feedback: decision.feedback }
        : { kind: decision.kind };
    const result = await harness.signal(request.taskId, Decision, requestId, value, context);
    if (result !== "delivered" && result !== "duplicate") {
      this.pending.delete(requestId);
      throw new Error(`permission request ${requestId} is no longer waiting`);
    }
    if (decision.kind === "always") this.always.add(`${request.tool} ${request.target}`);
    this.pending.delete(requestId);
  }

  private underLimit(key: string, limit: { count: number; windowMs: number } | undefined) {
    if (!limit) return true;
    const since = Date.now() - limit.windowMs;
    const hits = (this.hits.get(key) ?? []).filter((at) => at >= since);
    const allowed = hits.length < limit.count;
    if (allowed) hits.push(Date.now());
    this.hits.set(key, hits);
    return allowed;
  }

  readonly extension = defineExtension({
    name: "alineo-permissions",
    hooks: [
      hook(ToolTask, {
        // Runs again on every wake and after a restart, so it must not act before it has answered.
        beforeTool: async (call, api, context) => {
          const target = targetOf(call.name, call.arguments);
          const key = `${call.name} ${target}`;
          if (this.always.has(key)) return undefined;
          const { action, rule } = evaluatePolicy(this.policy, call.name, target);
          if (action === "allow") return undefined;
          if (action === "deny") {
            return { block: `The operator's policy denies this tool call: ${key}`.trim() };
          }
          if (action === "rate_limit") {
            if (this.underLimit(key, rule?.limit)) return undefined;
            return {
              block: `Rate limit reached for ${call.name}. Wait before trying this again, or take a different approach.`,
            };
          }

          const requestId = `perm_${api.taskId}`;
          const answer = await api.readSignal(Decision, requestId, context);
          if (answer === undefined) {
            if (!this.pending.has(requestId)) {
              const request = {
                requestId,
                tool: call.name,
                target,
                title: `Run ${call.name}: ${target}`,
                since: Date.now(),
              };
              this.pending.set(requestId, { ...request, taskId: api.taskId });
              this.onRequest(request);
            }
            return { sleep: { signals: [Decision.key(requestId)] } };
          }
          if (answer.kind === "value" && answer.value.kind !== "reject") return undefined;
          const feedback = answer.kind === "value" ? answer.value.feedback : undefined;
          return {
            block: feedback
              ? `The operator declined this and said: ${feedback}`
              : "The operator declined this tool call.",
          };
        },
      }),
    ],
  });
}
