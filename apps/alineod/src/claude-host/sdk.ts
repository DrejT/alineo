/**
 * The slice of the Claude Agent SDK that the Claude loop uses, as an interface. A test passes a
 * fake that has this shape, and the real module is loaded only when a turn first needs it, so a
 * daemon that never runs a Claude loop never loads the SDK or its 236 MB binary.
 */
import type { SdkMessage } from "alineo";

export interface SdkTool {
  name: string;
}

export interface SdkQuery extends AsyncGenerator<SdkMessage, void> {
  interrupt(): Promise<unknown>;
}

export interface SdkHookInput {
  tool_name?: string;
  tool_use_id?: string;
}

export type SdkHook = (
  input: SdkHookInput,
  toolUseId: string | undefined,
  options: { signal: AbortSignal },
) => Promise<Record<string, unknown>>;

export interface SdkOptions {
  abortController: AbortController;
  cwd: string;
  env: Record<string, string | undefined>;
  model?: string;
  resume?: string;
  tools: string[];
  mcpServers: Record<string, unknown>;
  strictMcpConfig: boolean;
  settingSources: string[];
  toolAliases?: Record<string, string>;
  canUseTool: (
    toolName: string,
    input: Record<string, unknown>,
    options: { toolUseID: string; title?: string; signal: AbortSignal },
  ) => Promise<
    | { behavior: "allow"; updatedInput: Record<string, unknown> }
    | { behavior: "deny"; message: string }
  >;
  hooks: { PreToolUse: { hooks: SdkHook[] }[] };
  includePartialMessages: boolean;
  permissionMode: "default";
  systemPrompt: { type: "preset"; preset: "claude_code"; append?: string };
}

export interface ClaudeSdk {
  query(params: { prompt: string; options: SdkOptions }): SdkQuery;
  tool(
    name: string,
    description: string,
    input: unknown,
    handler: (args: Record<string, unknown>, extra: unknown) => Promise<unknown>,
  ): SdkTool;
  createSdkMcpServer(options: { name: string; tools: SdkTool[]; timeout?: number }): unknown;
}

/** The installed SDK. Pinned in `package.json`: `toolAliases` is in its types and not in its docs. */
export async function loadClaudeSdk(): Promise<ClaudeSdk> {
  return (await import("@anthropic-ai/claude-agent-sdk")) as unknown as ClaudeSdk;
}
