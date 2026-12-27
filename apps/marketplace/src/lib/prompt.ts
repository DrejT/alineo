import type { AgentRegistryItem } from "./agents";

const DAEMON = "http://127.0.0.1:4600";
const SKILL_INSTALL = "npx -y skills add DrejT/alineo --skill alineo -g -y";

/**
 * The setup steps every prompt starts with. The visitor's coding agent installs the alineo skill
 * first and reads it, so the rest of the work follows the skill and not this short text. Then it
 * uses the `alineo` command if the machine has it, and installs alineo-cli only if it does not.
 */
function setupSteps(): string[] {
  return [
    `1. Install the alineo skill: \`${SKILL_INSTALL}\`. If your harness loads skills, load it. If it does not, read the installed SKILL.md and its rules/quickstart.md, rules/cli.md and rules/alineod.md. Use the skill as your reference for every later step.`,
    "2. Check for the alineo CLI: `alineo --version`. If the command is not found, install it with `npm install -g alineo-cli` and check again. The CLI runs on Bun: if it fails with `bun: No such file or directory`, install Bun with `npm install -g bun` and check again.",
    `3. Check that Docker is running. If it is not, tell me and stop. If \`curl -s ${DAEMON}/health\` does not answer, run \`alineo init\`. It starts OpenSandbox and alineod on this machine.`,
  ];
}

/**
 * The text a visitor pastes into their own coding agent (Claude Code, Cursor, Codex, ...) so that
 * agent sets alineo up, runs this listing, and brings back the result.
 */
export function agentPrompt(item: AgentRegistryItem): string {
  const task = item.examplePrompt ?? "<what you want it to do>";
  const keys = item.needs.map((need) => `${need.env} (${need.label})`).join(", ");
  const lines = [
    `Run the "${item.title}" ${item.swarm ? "swarm" : "agent"} from the alineo marketplace for me.`,
    "",
    `What it does: ${item.description}`,
    `Spec: ${item.url}`,
    `Task to give it: ${task}`,
    "Before you start, show me the task and ask whether I want to change it.",
    "",
    "Steps:",
    ...setupSteps(),
    keys
      ? `4. The spec needs ${keys} in the environment that \`alineo init\` runs in, because alineod reads it from there. If it is not set, ask me for it. Never print it or write it to a file. If alineod was already running without it, follow the skill's steps to restart alineod with it.`
      : "4. The spec needs no keys.",
    `5. Download the spec: \`curl -fsSLO ${item.url}\`. Do not change it.`,
  ];
  if (item.swarm) {
    lines.push(
      `6. Start a run through alineod, as the skill's alineod rules describe: POST ${DAEMON}/runs with the JSON body {"spec": <the spec file's contents>, "prompt": <the task>}. Keep the runId and rootAgentId it returns.`,
      `7. Wait for the result: GET ${DAEMON}/agents/<rootAgentId>/result?wait=240. Repeat until "state" is "settled". The lead can start up to ${item.swarm.workers} workers, so this can take several minutes.`,
      `8. Show me the "result" text, then stop the run: DELETE ${DAEMON}/runs/<runId>.`,
    );
  } else {
    lines.push(
      `6. Start the agent: \`alineo start ${item.slug}.json --prompt "<the task>"\`. It prints the agent's reply.`,
      "7. Show me the reply. The command prints the sandbox id: stop it with `alineo stop <sandbox-id>` when I am done.",
    );
  }
  lines.push("", "If a step fails, show me the error and stop. Do not work around it.");
  return lines.join("\n");
}

/** The home page's prompt: set alineo up and say what the marketplace has. */
export function setupPrompt(items: AgentRegistryItem[]): string {
  return [
    "Set up alineo on this machine for me. alineo runs coding agents and swarms in sandboxes.",
    "",
    `1. Install the alineo skill: \`${SKILL_INSTALL}\`. If your harness loads skills, load it. If it does not, read the installed SKILL.md and its rules/quickstart.md, rules/cli.md and rules/alineod.md. Use the skill as your reference for every later step.`,
    "2. Check for the alineo CLI: `alineo --version`. If the command is not found, install it with `npm install -g alineo-cli` and check again. The CLI runs on Bun: if it fails with `bun: No such file or directory`, install Bun with `npm install -g bun` and check again.",
    "3. Ask me which model provider key I want to use (e.g. ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY, NVIDIA_API_KEY, OPENROUTER_API_KEY, etc.). Do NOT ask me to paste the key into chat — instead, give me the exact shell command to export it locally (and if `alineo-alineod` is already running without that env var name, tell me to recreate it with `docker rm -f alineo-alineod` before `alineo init`). Wait until I confirm it is set.",
    `4. Check that Docker is running. If it is not, tell me and stop. If \`curl -s ${DAEMON}/health\` does not answer, run \`alineo init\`. It starts OpenSandbox and alineod on this machine and forwards whichever supported model key env vars are set in this shell.`,
    `5. Check that \`curl -s ${DAEMON}/health\` answers.`,
    "6. Check which of these I can run with the key I chose (checking each spec's harness, model, and env — if a spec requires a different key, tell me what needs to be changed in a local copy):",
    ...items.map((item) => `   - ${item.title}: ${item.url}`),
    "",
    "If a step fails, show me the error and stop. Do not work around it.",
  ].join("\n");
}
