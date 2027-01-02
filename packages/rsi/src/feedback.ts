// Runtime feedback deliberately accepts only structured signals. Model and tool text
// must never become instructions for another execution.

export type VerifyOutcome = "passed" | "failed" | "unverified";
export type Lesson = "check-tool" | "recover" | "none";
export type RsiScopeMode = "spec" | "agent" | "run";

export interface TurnEvidence {
  runId: string;
  agentId: string;
  seq: number;
  outcome: "success" | "failed";
  toolErrors: number;
  /**
   * Separate verification signal from a verifier or human. Bare turn completion
   * (`outcome: "success"` with `verify` absent or `"unverified"`) does NOT clear
   * an active recovery lesson.
   */
  verify?: VerifyOutcome;
  verifiedBy?: "verifier" | "human";
  /** Optional lineage metadata for evaluation & future model training (kettl). */
  model?: string;
  specHash?: string;
  harnessVersion?: string;
  tokenIds?: number[];
}

export interface TurnHistoryEntry {
  runId: string;
  seq: number;
  outcome: "success" | "failed";
  verify: VerifyOutcome;
  toolErrors: number;
}

export interface LessonCounts {
  "check-tool": number;
  recover: number;
}

export interface ProgressV1 {
  version: 1;
  turns: number;
  failures: number;
  lesson: Lesson;
  last: TurnEvidence;
  cursors: Array<{ runId: string; seq: number }>;
}

export interface Progress {
  version: 2;
  turns: number;
  failures: number;
  toolErrorTurns: number;
  consecutiveFailures: number;
  consecutiveVerifiedSuccesses: number;
  lesson: Lesson;
  lessonReason: string;
  lessonCounts: LessonCounts;
  last: TurnEvidence;
  cursors: Array<{ runId: string; seq: number }>;
  history: TurnHistoryEntry[];
}

export interface GuidanceResult {
  lesson: Exclude<Lesson, "none">;
  reason: string;
  hint: string;
  turns: number;
  failures: number;
  consecutiveFailures: number;
  model?: string;
}

export interface RsiScopeInput {
  tenantId?: string | null;
  resourceId: string;
  teamId?: string;
  agentId?: string;
  runId?: string;
  mode?: RsiScopeMode;
}

const MAX_CURSORS = 32;
const MAX_HISTORY = 16;

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isLesson(value: unknown): value is Lesson {
  return value === "check-tool" || value === "recover" || value === "none";
}

function isVerifyOutcome(value: unknown): value is VerifyOutcome {
  return value === "passed" || value === "failed" || value === "unverified";
}

function isCursorList(value: unknown): value is Array<{ runId: string; seq: number }> {
  return (
    Array.isArray(value) &&
    value.length <= MAX_CURSORS &&
    value.every(
      (c) =>
        typeof c === "object" &&
        c !== null &&
        typeof (c as { runId?: unknown }).runId === "string" &&
        isNonNegativeInt((c as { seq?: unknown }).seq),
    )
  );
}

function isHistoryList(value: unknown): value is TurnHistoryEntry[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_HISTORY &&
    value.every((entry) => {
      if (!entry || typeof entry !== "object") return false;
      const e = entry as Partial<TurnHistoryEntry>;
      return (
        typeof e.runId === "string" &&
        isNonNegativeInt(e.seq) &&
        (e.outcome === "success" || e.outcome === "failed") &&
        isVerifyOutcome(e.verify) &&
        isNonNegativeInt(e.toolErrors)
      );
    })
  );
}

function normalizeState(previous: unknown): Progress | undefined {
  if (!previous || typeof previous !== "object") return undefined;
  const raw = previous as {
    version?: unknown;
    turns?: unknown;
    failures?: unknown;
    toolErrorTurns?: unknown;
    consecutiveFailures?: unknown;
    consecutiveVerifiedSuccesses?: unknown;
    lesson?: unknown;
    lessonReason?: unknown;
    lessonCounts?: unknown;
    last?: unknown;
    cursors?: unknown;
    history?: unknown;
  };
  if (
    raw.version === 2 &&
    isNonNegativeInt(raw.turns) &&
    isNonNegativeInt(raw.failures) &&
    raw.failures <= raw.turns &&
    isNonNegativeInt(raw.toolErrorTurns) &&
    isNonNegativeInt(raw.consecutiveFailures) &&
    isNonNegativeInt(raw.consecutiveVerifiedSuccesses) &&
    isLesson(raw.lesson) &&
    typeof raw.lessonReason === "string" &&
    raw.lessonCounts !== null &&
    typeof raw.lessonCounts === "object" &&
    isCursorList(raw.cursors) &&
    isHistoryList(raw.history) &&
    raw.last !== null &&
    typeof raw.last === "object"
  ) {
    const counts = raw.lessonCounts as { "check-tool"?: unknown; recover?: unknown };
    if (isNonNegativeInt(counts["check-tool"]) && isNonNegativeInt(counts.recover)) {
      return {
        version: 2,
        turns: raw.turns,
        failures: raw.failures,
        toolErrorTurns: raw.toolErrorTurns,
        consecutiveFailures: raw.consecutiveFailures,
        consecutiveVerifiedSuccesses: raw.consecutiveVerifiedSuccesses,
        lesson: raw.lesson,
        lessonReason: raw.lessonReason,
        lessonCounts: { "check-tool": counts["check-tool"], recover: counts.recover },
        last: raw.last as TurnEvidence,
        cursors: raw.cursors,
        history: raw.history,
      };
    }
  }
  if (
    raw.version === 1 &&
    isNonNegativeInt(raw.turns) &&
    isNonNegativeInt(raw.failures) &&
    raw.failures <= raw.turns &&
    isLesson(raw.lesson) &&
    isCursorList(raw.cursors) &&
    raw.last !== null &&
    typeof raw.last === "object"
  ) {
    const last = raw.last as TurnEvidence;
    const lessonCounts: LessonCounts = {
      "check-tool": raw.lesson === "check-tool" ? 1 : 0,
      recover: raw.lesson === "recover" ? 1 : 0,
    };
    return {
      version: 2,
      turns: raw.turns,
      failures: raw.failures,
      toolErrorTurns: last.toolErrors > 0 ? 1 : 0,
      consecutiveFailures: raw.lesson === "none" ? 0 : 1,
      consecutiveVerifiedSuccesses: 0,
      lesson: raw.lesson,
      lessonReason: raw.lesson === "none" ? "migrated-clean" : `migrated-${raw.lesson}`,
      lessonCounts,
      last,
      cursors: raw.cursors,
      history: [],
    };
  }
  return undefined;
}

/**
 * Build a tenant-isolated RSI scope key. `resourceRefOf` alone omits `tenantId`,
 * so RSI explicitly incorporates `tenantId` when present and supports spec, agent,
 * or run granularity.
 */
export function formatRsiScope(input: RsiScopeInput): string {
  const mode = input.mode ?? "spec";
  const parts: string[] = [];
  if (input.tenantId) parts.push(`tenant:${input.tenantId}`);
  if (input.teamId) parts.push(`team:${input.teamId}`);
  parts.push(`resource:${input.resourceId}`);
  if (mode === "run" && input.runId) parts.push(`run:${input.runId}`);
  if (mode === "agent") {
    if (input.runId) parts.push(`run:${input.runId}`);
    if (input.agentId) parts.push(`agent:${input.agentId}`);
  }
  return parts.join("|");
}

/**
 * Reflect a durable turn or verification event into bounded structured progress.
 * The daemon assigns seq globally. The last accepted event is the high-water mark
 * for this scope, including runs no longer in the bounded cursor history.
 *
 * Key invariant (C1): turn completion alone (`outcome: "success"`, `verify: "unverified"`)
 * NEVER clears an active lesson. Only an explicit `verify: "passed"` with zero tool errors
 * clears recovery guidance.
 */
export function reflectTurn(
  previous: unknown,
  event: TurnEvidence,
  options: { requireVerification?: boolean } = {},
): Progress | undefined {
  const requireVerification = options.requireVerification ?? true;
  const state = normalizeState(previous);
  if (state && state.last.seq >= event.seq) return undefined;

  const verify: VerifyOutcome = event.verify ?? "unverified";
  const cursors = (state?.cursors ?? [])
    .filter((c) => c.runId !== event.runId)
    .slice(-(MAX_CURSORS - 1));
  cursors.push({ runId: event.runId, seq: event.seq });

  const historyEntry: TurnHistoryEntry = {
    runId: event.runId,
    seq: event.seq,
    outcome: event.outcome,
    verify,
    toolErrors: event.toolErrors,
  };
  const history = [...(state?.history ?? []).slice(-(MAX_HISTORY - 1)), historyEntry];

  const isFailed = event.outcome === "failed" || verify === "failed";
  const hasToolError = event.toolErrors > 0;
  const verifiedCleanPass =
    event.outcome === "success" &&
    !hasToolError &&
    (requireVerification ? verify === "passed" : verify !== "failed");

  const priorLesson: Lesson = state?.lesson ?? "none";
  let lesson: Lesson;
  let lessonReason: string;
  if (hasToolError) {
    lesson = "check-tool";
    lessonReason = `tool-errors:${event.toolErrors}`;
  } else if (verify === "failed") {
    lesson = "recover";
    lessonReason = `verify-failed:${event.verifiedBy ?? "verifier"}`;
  } else if (event.outcome === "failed") {
    lesson = "recover";
    lessonReason = "turn-failed";
  } else if (verifiedCleanPass) {
    lesson = "none";
    lessonReason = requireVerification
      ? `verified:${event.verifiedBy ?? "verifier"}`
      : "turn-succeeded";
  } else {
    // Unverified turn completion: preserve prior lesson instead of clearing blindly.
    lesson = priorLesson;
    lessonReason =
      priorLesson === "none" ? "unverified-clean" : `retained-unverified:${priorLesson}`;
  }

  const lessonCounts: LessonCounts = {
    "check-tool": (state?.lessonCounts["check-tool"] ?? 0) + Number(hasToolError),
    recover: (state?.lessonCounts.recover ?? 0) + Number(!hasToolError && isFailed),
  };

  return {
    version: 2,
    turns: (state?.turns ?? 0) + 1,
    failures: (state?.failures ?? 0) + Number(event.outcome === "failed"),
    toolErrorTurns: (state?.toolErrorTurns ?? 0) + Number(hasToolError),
    consecutiveFailures:
      isFailed || hasToolError
        ? (state?.consecutiveFailures ?? 0) + 1
        : verifiedCleanPass
          ? 0
          : (state?.consecutiveFailures ?? 0),
    consecutiveVerifiedSuccesses: verifiedCleanPass
      ? (state?.consecutiveVerifiedSuccesses ?? 0) + 1
      : 0,
    lesson,
    lessonReason,
    lessonCounts,
    last: event,
    cursors,
    history,
  };
}

export function nextHintWithMeta(previous: unknown): GuidanceResult | undefined {
  const state = normalizeState(previous);
  if (!state || state.lesson === "none") return undefined;
  const repeat =
    state.consecutiveFailures > 1 ? ` (${state.consecutiveFailures} consecutive issues)` : "";
  if (state.lesson === "check-tool") {
    return {
      lesson: "check-tool",
      reason: state.lessonReason,
      hint: `Before using a tool, verify required arguments and check its result before relying on it.${repeat}`,
      turns: state.turns,
      failures: state.failures,
      consecutiveFailures: state.consecutiveFailures,
      ...(state.last.model ? { model: state.last.model } : {}),
    };
  }
  return {
    lesson: "recover",
    reason: state.lessonReason,
    hint: `Check prerequisites and verify the outcome before reporting completion.${repeat}`,
    turns: state.turns,
    failures: state.failures,
    consecutiveFailures: state.consecutiveFailures,
    ...(state.last.model ? { model: state.last.model } : {}),
  };
}

export function nextHint(previous: unknown): string | undefined {
  return nextHintWithMeta(previous)?.hint;
}
