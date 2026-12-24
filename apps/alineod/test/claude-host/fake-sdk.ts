/**
 * A stand-in for the Claude Agent SDK. A scenario is an async generator that plays the model: it
 * yields SDK messages, and it calls a tool the way the SDK does, through the permission check, the
 * hooks and the MCP server that the adapter passed in.
 */
import type { SdkMessage } from "alineo";
import type { ClaudeSdk, SdkOptions, SdkQuery } from "../../src/claude-host/sdk";

interface Call {
  prompt: string;
  options: SdkOptions;
}

export interface Played {
  /** Run one tool as the SDK would. Returns the tool's text, or the reason it was refused. */
  tool(name: string, input: Record<string, unknown>): Promise<{ text: string; isError: boolean }>;
  options: SdkOptions;
  prompt: string;
}

type Tool = { name: string; handler: (args: Record<string, unknown>) => Promise<unknown> };

let ids = 0;

export function fakeSdk(scenario: (played: Played) => AsyncGenerator<SdkMessage, void>) {
  const calls: Call[] = [];
  const sdk: ClaudeSdk = {
    tool: (name, _description, _input, handler) =>
      ({ name, handler: (args: Record<string, unknown>) => handler(args, {}) }) as never,
    createSdkMcpServer: ({ name, tools }) => ({ type: "sdk", name, tools }),
    query: ({ prompt, options }) => {
      calls.push({ prompt, options });
      const played: Played = {
        prompt,
        options,
        tool: async (rawName, input) => {
          const name = options.toolAliases?.[rawName] ?? rawName;
          const hook = options.hooks.PreToolUse[0]!.hooks[0]!;
          const toolUseID = `tu_${ids++}`;
          const veto = (await hook({ tool_name: name, tool_use_id: toolUseID }, toolUseID, {
            signal: options.abortController.signal,
          })) as {
            hookSpecificOutput?: { permissionDecision?: string; permissionDecisionReason?: string };
          };
          if (veto.hookSpecificOutput?.permissionDecision === "deny") {
            return { text: veto.hookSpecificOutput.permissionDecisionReason ?? "", isError: true };
          }
          const verdict = await options.canUseTool(name, input, {
            toolUseID,
            signal: options.abortController.signal,
          });
          if (verdict.behavior === "deny") return { text: verdict.message, isError: true };
          const server = options.mcpServers.sandbox as { tools: Tool[] };
          const tool = server.tools.find((t) => `mcp__sandbox__${t.name}` === name);
          if (!tool) return { text: `no tool ${name}`, isError: true };
          const out = (await tool.handler(verdict.updatedInput)) as {
            content: { text: string }[];
            isError?: boolean;
          };
          return { text: out.content[0]!.text, isError: out.isError === true };
        },
      };
      const gen = scenario(played);
      const query = gen as unknown as SdkQuery;
      query.interrupt = () => Promise.resolve();
      return query;
    },
  };
  return { sdk, calls };
}

export const init = (session = "sess-1"): SdkMessage => ({
  type: "system",
  subtype: "init",
  session_id: session,
});

export const toolUse = (id: string, name: string, input: unknown): SdkMessage => ({
  type: "assistant",
  uuid: `a_${id}`,
  message: { id: `m_${id}`, content: [{ type: "tool_use", id, name, input }] },
});

export const toolResult = (id: string, content: string, isError = false): SdkMessage => ({
  type: "user",
  message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error: isError }] },
});

export const said = (text: string): SdkMessage => ({
  type: "assistant",
  uuid: "a_text",
  message: { id: "m_text", content: [{ type: "text", text }] },
});

export const finished = (): SdkMessage => ({ type: "result", subtype: "success", is_error: false });
