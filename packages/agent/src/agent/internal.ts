import type { Volume } from "@alineo-labs/sandbox";
import type { SandboxHandle } from "@alineo-labs/core";
import type { HarnessAdapter } from "../harness";
import type { EgressApprovalGate } from "./egress-approval";
import type { AgentSpec } from "../schema";

/**
 * Narrow surface that `session-control.ts`/`model.ts`/`introspection.ts`/
 * `lifecycle.ts` need from `Alineo` — deliberately not exported from the
 * package barrel, so it never becomes public API even though it's a real
 * exported interface within the package.
 */
export interface AgentInternal {
  readonly adapter: HarnessAdapter;
  readonly sandbox: SandboxHandle;
  env: Record<string, string>;
  /** Present when the spec has `approval: "hold"` credential bindings. */
  readonly egressGate?: EgressApprovalGate;
  readonly volumes?: Volume[];
  /** The agent's own permission policy, with its inherited chain. A spawn narrows against it. */
  readonly permissions?: AgentSpec["permissions"];
  /** The text of the last assistant message a non-Pi harness streamed. See `trackLastText`. */
  lastText?: string;
}
