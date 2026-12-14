import {
  errorCodeOf,
  type Environment,
  type EnvironmentSandboxOptions,
  type Sandbox,
  type SandboxHandle,
  type SandboxOptions,
} from "@alineo-labs/sandbox";
import { SandboxBuilder, flushOps, type FlushContext } from "./sandbox-builder";
import type { WorkflowEvent, WorkflowOptions } from "./events";

export interface WorkflowResult {
  /** Concatenated stdout from all sandboxes in the workflow. */
  stdout: string;
  /** Named values captured by `readFile`, `readFileBytes` and `exec(..., { as })`. */
  vars: Record<string, unknown>;
}

/** A single step in a `.sequence()` call. */
export interface SequenceStep {
  image: SandboxOptions["image"];
  resources: SandboxOptions["resources"];
  env?: SandboxOptions["env"];
  timeout?: SandboxOptions["timeout"];
  name?: string;
  run: (sb: SandboxBuilder, prevResult?: WorkflowResult) => void;
}

/**
 * A stage's sandbox from a named environment (`client.environment(name, ...)`): the first
 * stage that uses it runs the environment's setup and snapshots it, and later stages restore
 * from the snapshot instead of starting from the image. The other fields apply to this
 * stage's sandbox only.
 */
export interface EnvironmentStageOptions extends EnvironmentSandboxOptions {
  environment: Environment;
}

/** What a stage's sandbox starts from: an image (`SandboxOptions`) or an environment. */
export type StageSandbox = SandboxOptions | EnvironmentStageOptions;

type WorkflowStage =
  | { type: "sandbox"; opts: StageSandbox; fn: (sb: SandboxBuilder) => void }
  | { type: "parallel"; configs: StageSandbox[]; fn: (sb: SandboxBuilder) => void }
  | { type: "sequence"; steps: SequenceStep[] };

/**
 * Lazy workflow builder. Collects stages and executes them all when `.pipe()` or
 * `.result()` is awaited. Sandboxes are created via the `Sandbox` client internally
 * — the user never manages sandbox lifecycle when using this layer.
 *
 * @example
 * ```ts
 * import { workflow } from "@alineo-labs/workflow";
 *
 * await workflow(client)
 *   .sandbox({ image: "node:22", resources: { cpu: "500m", memory: "256Mi" } }, (sb) => {
 *     sb.exec("npm ci")
 *     sb.checkpoint()
 *     sb.retry(3, (sb) => sb.exec("npm test"), { backoff: "exponential" })
 *   })
 *   .pipe(process.stdout);
 * ```
 */
export class WorkflowBuilder {
  private readonly _client: Sandbox;
  private readonly _options: WorkflowOptions;
  private readonly _stages: WorkflowStage[] = [];

  constructor(client: Sandbox, options: WorkflowOptions = {}) {
    this._client = client;
    this._options = options;
  }

  /**
   * Add a sandbox stage. The `fn` callback receives a `SandboxBuilder` to
   * queue operations synchronously. Sandboxes across multiple `.sandbox()` calls
   * run sequentially, top-to-bottom.
   *
   * `opts` is either the image to start from (`SandboxOptions`) or `{ environment }`, to start
   * from a named environment's snapshot.
   *
   * @example
   * ```ts
   * const env = client.environment("browser", { image: "node:22", resources, setup });
   * await workflow(client)
   *   .sandbox({ environment: env, timeout: 600 }, (sb) => sb.exec("agent-browser open ..."))
   *   .result();
   * ```
   */
  sandbox(opts: StageSandbox, fn: (sb: SandboxBuilder) => void): this {
    this._stages.push({ type: "sandbox", opts, fn });
    return this;
  }

  /**
   * Run the same operation across multiple sandbox configurations in parallel.
   * All sandboxes receive the same `fn` callback.
   *
   * @example
   * ```ts
   * await workflow(client)
   *   .parallel(
   *     [{ image: "node:20" }, { image: "node:22" }, { image: "node:24" }],
   *     (sb) => sb.exec("npm test"),
   *   )
   *   .pipe(process.stdout);
   * ```
   */
  parallel(configs: StageSandbox[], fn: (sb: SandboxBuilder) => void): this {
    this._stages.push({ type: "parallel", configs, fn });
    return this;
  }

  /**
   * Run sandboxes in sequence, passing the previous stage's result to the next.
   *
   * @example
   * ```ts
   * await workflow(client)
   *   .sequence([
   *     { image: "node:22", run: (sb) => sb.exec("npm run build") },
   *     { image: "ubuntu:22.04", run: (sb, prev) => sb.exec("./deploy.sh") },
   *   ])
   *   .pipe(process.stdout);
   * ```
   */
  sequence(steps: SequenceStep[]): this {
    this._stages.push({ type: "sequence", steps });
    return this;
  }

  /** Execute the workflow and pipe stdout to a writable. */
  async pipe(writable: { write(chunk: string): unknown }): Promise<void> {
    await this._execute(writable);
  }

  /** Execute the workflow and return the full result. */
  async result(): Promise<WorkflowResult> {
    return this._execute(undefined);
  }

  private async _execute(
    sink: { write(chunk: string): unknown } | undefined,
  ): Promise<WorkflowResult> {
    const started = Date.now();
    this._emit({ type: "workflow.started" });
    try {
      const result = await this._executeStages(sink);
      this._emit({ type: "workflow.completed", durationMs: Date.now() - started });
      return result;
    } catch (err) {
      this._emit({
        type: "workflow.failed",
        durationMs: Date.now() - started,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  private _emit(event: WorkflowEvent): void {
    try {
      this._options.onEvent?.(event);
    } catch {
      // A listener that throws must not fail the workflow.
    }
  }

  /** One step counter for the whole run, so step indexes are unique across sandboxes. */
  private readonly _steps = { next: 0 };

  private async _executeStages(
    sink: { write(chunk: string): unknown } | undefined,
  ): Promise<WorkflowResult> {
    const combined: WorkflowResult = { stdout: "", vars: {} };

    for (const stage of this._stages) {
      if (stage.type === "sandbox") {
        const result = await this._runSandbox(stage.opts, stage.fn, sink);
        combined.stdout += result.stdout;
        Object.assign(combined.vars, result.vars);
      } else if (stage.type === "parallel") {
        const results = await this._runParallel(stage.configs, stage.fn, sink);
        for (const r of results) {
          combined.stdout += r.stdout;
          Object.assign(combined.vars, r.vars);
        }
      } else {
        const result = await this._runSequence(stage.steps, sink);
        combined.stdout += result.stdout;
        Object.assign(combined.vars, result.vars);
      }
    }

    return combined;
  }

  /**
   * Start a stage's sandbox. With `startAttempts` above 1, it also checks that the sandbox
   * accepts commands: one whose exec daemon never becomes ready (`EXEC_NOT_READY`) is closed
   * and replaced, up to `startAttempts` sandboxes in all. No step has run in it at that point.
   */
  private async _startSandbox(opts: StageSandbox): Promise<SandboxHandle> {
    const attempts = Math.max(1, Math.floor(this._options.startAttempts ?? 1));
    for (let attempt = 1; ; attempt++) {
      const sandbox = isEnvironmentStage(opts)
        ? await opts.environment.sandbox(environmentExtras(opts))
        : await this._client.sandbox(opts);
      if (attempts === 1) return sandbox;
      try {
        await sandbox.exec("true");
        return sandbox;
      } catch (err) {
        await sandbox.close().catch(() => {});
        if (errorCodeOf(err) !== "EXEC_NOT_READY" || attempt >= attempts) throw err;
      }
    }
  }

  private async _runSandbox(
    opts: StageSandbox,
    fn: (sb: SandboxBuilder) => void,
    sink: { write(chunk: string): unknown } | undefined,
  ): Promise<WorkflowResult> {
    const sb = new SandboxBuilder();
    fn(sb);

    const sandbox = await this._startSandbox(opts);
    try {
      const ctx: FlushContext = {
        stdout: "",
        exitCode: 0,
        vars: {},
        sink,
        onEvent: this._options.onEvent,
        steps: this._steps,
      };
      await flushOps(sandbox, sb._ops, ctx);
      return { stdout: ctx.stdout, vars: ctx.vars };
    } finally {
      await sandbox.close();
    }
  }

  private async _runParallel(
    configs: StageSandbox[],
    fn: (sb: SandboxBuilder) => void,
    sink: { write(chunk: string): unknown } | undefined,
  ): Promise<WorkflowResult[]> {
    return Promise.all(configs.map((opts) => this._runSandbox(opts, fn, sink)));
  }

  private async _runSequence(
    steps: SequenceStep[],
    sink: { write(chunk: string): unknown } | undefined,
  ): Promise<WorkflowResult> {
    const combined: WorkflowResult = { stdout: "", vars: {} };
    let prev: WorkflowResult | undefined;

    for (const step of steps) {
      const opts: SandboxOptions = {
        image: step.image,
        resources: step.resources,
        env: step.env,
        timeout: step.timeout,
        name: step.name,
      };
      const result = await this._runSandbox(
        opts,
        (sb) => {
          step.run(sb, prev);
        },
        sink,
      );
      combined.stdout += result.stdout;
      Object.assign(combined.vars, result.vars);
      prev = result;
    }

    return combined;
  }
}

/**
 * Create a workflow builder attached to a `Sandbox` client.
 *
 * @example
 * ```ts
 * import { workflow } from "@alineo-labs/workflow";
 *
 * await workflow(client)
 *   .sandbox({ image: "node:22", resources: { cpu: "500m", memory: "256Mi" } }, (sb) => {
 *     sb.exec("npm ci")
 *     sb.exec("npm test")
 *   })
 *   .pipe(process.stdout);
 * ```
 */
export function workflow(client: Sandbox, options: WorkflowOptions = {}): WorkflowBuilder {
  return new WorkflowBuilder(client, options);
}

function isEnvironmentStage(opts: StageSandbox): opts is EnvironmentStageOptions {
  return "environment" in opts && opts.environment !== undefined;
}

function environmentExtras(opts: EnvironmentStageOptions): EnvironmentSandboxOptions {
  const { environment: _environment, ...extras } = opts;
  return extras;
}
