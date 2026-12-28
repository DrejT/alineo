import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import {
  evaluatePromotionGate,
  StructuredChecklistProposer,
  VersionRegistry,
  FailureClusterer,
  type EvalSample,
} from "@alineo-labs/rsi";
import { containerAnswerVerifier } from "../src/engine/rsi-answer-verifier.ts";

const key = process.env.GEMINI_API_KEY;
const image = process.env.ALINEOD_RSI_VERIFIER_IMAGE;
if (!key || !image) throw Error("Set GEMINI_API_KEY and ALINEOD_RSI_VERIFIER_IMAGE");
const verify = containerAnswerVerifier(image);

const originalTasks = [
  {
    id: "cli-help",
    commit: "408041ad",
    path: "packages/cli/src/index.ts",
    pattern: "  const found = commands.find",
    contract:
      "For a recognized command, --help before the argument separator must show usage without running that command.",
  },
  {
    id: "retry-budget",
    commit: "2fef5393",
    path: "apps/alineod/src/engine/rehydrate.ts",
    pattern: "    parseStoredWait(a.wait_for),",
    contract:
      "A retried child must keep its persisted remaining spawn and agent budgets, including zero. provisionChild takes parent budgets and decrements them.",
  },
  {
    id: "missing-inputs",
    commit: "0000790f",
    path: "apps/alineod/src/engine/rehydrate.ts",
    pattern: "function startUnstartedPrompt",
    contract:
      "Before starting a restored sandbox-backed prompt that has never begun, rewrite its available waitFor inputs. Focus on a crash while those inputs were being written.",
  },
  {
    id: "ledger-stream",
    commit: "d8bc0118",
    path: "apps/alineod/src/state/projection.ts",
    pattern: "export function rebuild(",
    contract:
      "Projection rebuild must process all persisted ledger rows incrementally without loading the whole ledger into memory. iterateAllLedger streams rows and readAllLedger materializes them.",
  },
];

const expandedTasks = [
  {
    id: "cost-rounding",
    commit: "e4ae8731",
    path: "apps/alineod/src/engine/triggers.ts",
    pattern: 'return skip(t, occ, "cost"',
    contract:
      "The cost-cap skip message must distinguish 0.0134 USD spent from a 0.01 USD cap. The usd helper, when present, retains two significant digits below one dollar.",
  },
  {
    id: "nested-event-order",
    commit: "5a548056",
    path: "apps/alineod/src/bus.ts",
    pattern: "export function publish(",
    contract:
      "When a listener publishes a second message while the first is being delivered, every listener that remains subscribed must see the first before the nested message. EventEmitter emits synchronously.",
  },
  {
    id: "closed-run-cleanup",
    commit: "943a5005",
    path: "apps/alineod/src/state/projection.ts",
    pattern: "export function abortedWithOpenSandbox(",
    contract:
      "Return unreleased sandboxes of ended agents in closed runs as cleanup candidates when no live agent still holds them. The inClosedRun helper, if present, checks the run state.",
  },
  {
    id: "orphan-sweep",
    commit: "0ae7753d",
    path: "apps/alineod/src/engine/rehydrate.ts",
    pattern: "export async function rehydrate(",
    contract:
      "On boot, sweep provider sandboxes orphaned before agent registration, before reconnecting agents. closeOrphanSandboxes, when called, performs that provider sweep. releaseAbandonedSandboxes handles only sandboxes referenced by rows.",
  },
  {
    id: "first-turn-replay",
    commit: "f0dc466d",
    path: "apps/alineod/src/engine/rehydrate.ts",
    pattern: "    if (wasRunning) {",
    contract:
      "After a sandbox-backed agent reattaches successfully, start its stored first prompt if it was provisioned but never prompted. The startUnstartedPrompt helper, if called, performs the required state checks.",
  },
];
const traceTasks = [
  {
    id: "unsupported-steering",
    commit: "9ef29db1",
    path: "apps/alineod/src/engine/steer.ts",
    pattern: "      await agent.steer(message);",
    contract:
      "Steering must return HTTP 501 when the harness reports CAPABILITY_UNSUPPORTED. Focus on the error mapping for the single-agent path.",
  },
  {
    id: "quiescent-boot",
    commit: "c31c630d",
    path: "apps/alineod/src/engine/rehydrate.ts",
    pattern: "export async function rehydrate(",
    contract:
      "After boot reconnect, close runs that were already quiescent when the process stopped. closeQuiescentRuns, if invoked, performs that check.",
  },
  {
    id: "fork-network-failure",
    commit: "9493cb49",
    path: "apps/alineod/src/engine/spawn.ts",
    pattern: '    let outcome = "failed";',
    contract:
      "Do not report budget exhaustion for a sandbox connection failure like connect ECONNREFUSED. An SDK spawn refusal is a genuine budget refusal.",
  },
  {
    id: "retry-current-turn",
    commit: "497f4b0f",
    path: "apps/alineod/src/engine/stream.ts",
    pattern: 'error: error ?? "unknown failure",',
    contract:
      "For a failed caught-up turn, retry the latest prompt. row.prompt stores only the initial prompt, while lastPrompt(row) retrieves the latest one.",
  },
];
const revised = process.argv.includes("--trace-proposer");
const expanded = process.argv.includes("--expanded");
const tasks = revised ? traceTasks : expanded ? expandedTasks : originalTasks;
const repeats = revised || expanded ? 2 : 1;

function excerpt(task: (typeof tasks)[number], fixed: boolean) {
  const revision = task.commit + (fixed ? "" : "^");
  const source = execFileSync("git", ["show", revision + ":" + task.path], {
    encoding: "utf8",
  }).split("\n");
  const anchor = source.findIndex((line) => line.includes(task.pattern));
  if (anchor < 0) throw Error("Missing source anchor " + task.id);
  // Remove comments that describe the historical fix, including commit messages.
  return source
    .slice(Math.max(0, anchor - 17), anchor + 21)
    .filter((line) => !line.trimStart().startsWith("//"))
    .join("\n");
}

const baseline = new VersionRegistry().register({
  specName: "repo-review",
  prompt:
    "Review the supplied TypeScript excerpt against the stated contract. Report a violation only when the shown code supports it. Return exactly BUG for a violation or CLEAR if clear.",
  strategies: [],
});
const clusters = new FailureClusterer();
for (const seq of [1, 2])
  clusters.observe({
    specName: baseline.specName,
    evidence: {
      runId: "historical-review-" + seq,
      agentId: "review",
      seq,
      outcome: "success",
      toolErrors: 0,
      verify: "failed",
    },
  });
const opportunity = clusters.detectOpportunities()[0];
if (!opportunity) throw Error("Expected an opportunity");
const proposer = new StructuredChecklistProposer(revised ? "branch-trace" : "standard");
const candidate = proposer.propose({ opportunity, parent: baseline });
if (!candidate) throw Error("No candidate");

async function requestReview(prompt: string, input: string) {
  const res = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
    {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(20_000),
      headers: { "content-type": "application/json", "x-goog-api-key": key! },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: prompt }] },
        contents: [{ parts: [{ text: input }] }],
        generationConfig: {
          temperature: 0,
          responseMimeType: "text/x.enum",
          responseSchema: { type: "STRING", enum: ["BUG", "CLEAR"] },
          maxOutputTokens: 64,
          thinkingConfig: { thinkingBudget: 0 },
        },
      }),
    },
  );
  if (!res.ok) throw Error("Gemini HTTP " + res.status);
  const body = (await res.json()) as {
    candidates?: { finishReason?: string; content?: { parts: { text?: string }[] } }[];
    usageMetadata?: { totalTokenCount?: number };
  };
  const output = body.candidates?.[0]?.content?.parts
    .map((p) => p.text ?? "")
    .join("")
    .trim();
  const tokens = body.usageMetadata?.totalTokenCount;
  if (
    body.candidates?.[0]?.finishReason !== "STOP" ||
    (output !== "BUG" && output !== "CLEAR") ||
    typeof tokens !== "number"
  )
    throw Error("Invalid Gemini result");
  return { output, tokens };
}

async function call(prompt: string, input: string) {
  for (let retry = 0; ; retry++) {
    try {
      return await requestReview(prompt, input);
    } catch (error) {
      if (!(error instanceof Error) || !/^Gemini HTTP (429|503)$/.test(error.message) || retry >= 2)
        throw error;
      await Bun.sleep(35_000);
    }
  }
}

mkdirSync("packages/bench/results", { recursive: true });
const rows = [];
const before: EvalSample[] = [],
  after: EvalSample[] = [];
for (let repeat = 0; repeat < repeats; repeat++) {
  for (const [index, task] of tasks.entries()) {
    const scores = [
      { found: 0, bugs: 1, findings: 0, alarms: 0, tokens: 0 },
      { found: 0, bugs: 1, findings: 0, alarms: 0, tokens: 0 },
    ];
    for (const fixed of [false, true]) {
      const input = "Contract: " + task.contract + "\n\n" + excerpt(task, fixed);
      for (const arm of (repeat + index + Number(fixed)) % 2 === 0 ? [0, 1] : [1, 0]) {
        const { output, tokens } = await call(arm ? candidate.prompt : baseline.prompt, input);
        const correct = await verify(output, fixed ? "CLEAR" : "BUG");
        const row = scores[arm];
        row.found += Number(!fixed && correct);
        row.findings += Number(output === "BUG");
        row.alarms += Number(fixed && !correct);
        row.tokens += tokens;
        rows.push({
          repeat,
          case: task.id,
          revision: fixed ? "fixed" : "parent",
          arm: arm ? "candidate" : "baseline",
          output,
          correct,
          tokens,
        });
      }
    }
    before.push(scores[0]);
    after.push(scores[1]);
    writeFileSync(
      "packages/bench/results/rsi-repo-partial.json",
      JSON.stringify({ rows, before, after }, null, 2),
    );
    console.log(repeat, task.id, scores);
  }
}
const gate = evaluatePromotionGate(before, after, {
  regressedCaseIds: before.flatMap((sample, i) =>
    after[i].found < sample.found || after[i].alarms > sample.alarms
      ? [tasks[i % tasks.length].id + ":" + Math.floor(i / tasks.length)]
      : [],
  ),
});
const report = {
  model: "gemini-2.5-flash",
  proposer: proposer.id,
  tasks,
  repeats,
  baseline: baseline.prompt,
  candidate: candidate.prompt,
  rows,
  before,
  after,
  gate,
};
mkdirSync("packages/bench/reports", { recursive: true });
writeFileSync(
  revised
    ? "packages/bench/reports/rsi-repo-gemini-trace.json"
    : expanded
      ? "packages/bench/reports/rsi-repo-gemini-expanded.json"
      : "packages/bench/reports/rsi-repo-gemini.json",
  JSON.stringify(report, null, 2) + "\n",
);
console.log(gate);
