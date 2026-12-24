/**
 * What the engine needs of a loop that runs in alineod, whichever harness it is. `PiHostAdapter`
 * and `ClaudeHostAdapter` both meet it, so `HostAgent` has no code that is for one of them.
 */
import type { HarnessAdapter, HarnessEvent, TurnInput } from "alineo";
import type { Gate } from "./pi-host/gate";

/** A turn's input, and its name. The same name twice is one turn, also across a restart. */
export interface HostTurnInput extends TurnInput {
  turnId?: string;
}

/** What an agent has used, over its whole life. */
export interface HostTotals {
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
  cost: number;
}

export interface HostLoop extends HarnessAdapter {
  /** Holds the loop and every sandbox call while the agent is paused. */
  readonly gate: Gate;
  /** The harness id that its events are shown under (`legacyStream` treats Pi's own). */
  readonly shownAs: "pi" | "claude-code";
  runTurn(input: HostTurnInput): AsyncIterable<HarnessEvent>;
  steer(message: string): Promise<void>;
  isBusy(): Promise<boolean>;
  /** What the model has seen, in the shape of Pi's messages. */
  messages(): Promise<unknown[]>;
  lastText(): Promise<string | null>;
  totals(): Promise<HostTotals>;
  /** Stop the loop and leave what is stored. */
  close(): Promise<void>;
  /** Delete what is stored of the conversation. The agent is released and will not run again. */
  drop(): Promise<void>;
}
