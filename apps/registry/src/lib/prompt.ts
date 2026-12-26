import type { AgentRegistryItem } from "./agents";

const DAEMON = "http://127.0.0.1:4600";

/**
 * The text a visitor pastes into their own coding agent (Claude Code, Cursor, Codex, ...) so that
 * agent sets alineo up, runs this listing, and brings back the result. It has to work in any
 * harness, so it uses only a shell and HTTP: no tool or MCP server is assumed.
 */
export function agentPrompt(item: AgentRegistryItem): string {
  const task = item.examplePrompt ?? "<what you want it to do>";
  const keys = item.needs.map((need) => `${need.env} (${need.label})`).join(", ");
  const lines = [
    `Run the "${item.title}" ${item.swarm ? "swarm" : "agent"} from the alineo registry for me.`,
    "",
    `What it does: ${item.description}`,
    `Spec: ${item.url}`,
    `Task to give it: ${task}`,
    "Before you start, show me the task and ask whether I want to change it.",
    "",
    "Steps:",
    `1. Check that Docker is running. If \`curl -s ${DAEMON}/health\` does not answer, run \`bunx alineo-cli init\`. It starts OpenSandbox and alineod on this machine.`,
    keys
      ? `2. The spec needs ${keys} in the environment that \`alineo init\` runs in, because alineod reads it from there. If it is not set, ask me for it. Never print it or write it to a file.`
      : "2. The spec needs no keys.",
    `3. Download the spec: \`curl -fsSLO ${item.url}\`. Do not change it.`,
  ];
  if (item.swarm) {
    lines.push(
      `4. Start a run through alineod: POST ${DAEMON}/runs with the JSON body {"spec": <the spec file's contents>, "prompt": <the task>}. Keep the runId and rootAgentId it returns.`,
      `5. Wait for the result: GET ${DAEMON}/agents/<rootAgentId>/result?wait=240. Repeat until "state" is "settled". The swarm can start up to ${item.swarm.maxAgents} agents, so this can take several minutes.`,
      `6. Show me the "result" text, then stop the run: DELETE ${DAEMON}/runs/<runId>.`,
    );
  } else {
    lines.push(
      `4. Start the agent: \`bunx alineo-cli start ${item.slug}.json --prompt "<the task>"\`. It prints the agent's reply.`,
      "5. Show me the reply. The command prints the sandbox id: stop it with `bunx alineo-cli stop <sandbox-id>` when I am done.",
    );
  }
  lines.push("", "If a step fails, show me the error and stop. Do not work around it.");
  return lines.join("\n");
}

/** The home page's prompt: set alineo up and say what the registry has. */
export function setupPrompt(items: AgentRegistryItem[]): string {
  return [
    "Set up alineo on this machine for me. alineo runs coding agents and swarms in sandboxes.",
    "",
    "1. Check that Docker is running. If it is not, tell me and stop.",
    "2. Run `bunx alineo-cli init`. It starts OpenSandbox and alineod (http://127.0.0.1:4600).",
    "3. Check that `curl -s http://127.0.0.1:4600/health` answers.",
    "4. Then tell me which of these I can run, and what each one needs:",
    ...items.map((item) => `   - ${item.title}: ${item.url}`),
    "",
    "If a step fails, show me the error and stop. Do not work around it.",
  ].join("\n");
}
