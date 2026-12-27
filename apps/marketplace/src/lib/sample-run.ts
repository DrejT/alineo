/** A real run of a listing, from the `sampleRun` field of its page in src/listings. */
export interface SampleRun {
  date: string;
  input: string;
  agents: number;
  seconds: number;
  costUsd: number;
  outcome: string;
}

/** "4 agents · 6 min · $0.36". Under a minute shows seconds. */
export function runSummary(run: SampleRun): string {
  const time =
    run.seconds < 60 ? `${Math.round(run.seconds)} s` : `${Math.round(run.seconds / 60)} min`;
  const agents = run.agents === 1 ? "1 agent" : `${run.agents} agents`;
  return `${agents} · ${time} · $${run.costUsd.toFixed(2)}`;
}
