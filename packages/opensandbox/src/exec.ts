import { AlineoError } from "@alineo-labs/errors";
import type { CommandOutput, CommandStatus } from "@alineo-labs/provider";
import { errorFromBody, OpenSandboxError } from "./control";
import { SSEEventType } from "./types";
import type {
  SSEEvent,
  CodeContext,
  ExecuteCodeOptions,
  ExecuteCommandOptions,
  FileInfo,
  FileReplacement,
  Metrics,
  CreateSessionRequest,
  RunInSessionRequest,
  CreateSessionResponse,
} from "./types";

/**
 * `isTerminal` lets one-shot command/code streams cancel the underlying
 * connection as soon as their terminal event arrives, instead of reading to
 * EOF: execd holds the HTTP stream open for a fixed interval after the last
 * event is sent (a server-side post-completion sleep — see
 * opensandbox-group/OpenSandbox#1277: `/command`'s handler does a blind
 * `time.Sleep` instead of signalling completion the way `/code` and
 * `/session/:id/run` do), so waiting for `done` tacks that delay onto every
 * exec. Long-lived streams (metrics watch) pass no predicate and read until
 * the server actually closes the connection.
 *
 * `pendingReaders` lets the owning `ExecClient` force these dangling readers
 * shut later (see `disposeConnections()`) instead of leaving them open until
 * the server's own delayed close — see that method's doc comment for why.
 */
async function* parseSSE(
  stream: ReadableStream<Uint8Array>,
  pendingReaders: Set<ReadableStreamDefaultReader<Uint8Array>>,
  isTerminal?: (event: SSEEvent) => boolean,
): AsyncGenerator<SSEEvent> {
  const reader = stream.getReader();
  pendingReaders.add(reader);
  const decoder = new TextDecoder();
  let buffer = "";
  let terminatedEarly = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split("\n\n");
      buffer = blocks.pop() ?? "";
      for (const block of blocks) {
        const trimmed = block.trim();
        if (!trimmed) continue;
        let event: SSEEvent | undefined;
        if (trimmed.startsWith("{")) {
          // execd sends raw JSON lines, not data:-prefixed SSE
          try {
            event = JSON.parse(trimmed) as SSEEvent;
          } catch {
            continue; // skip malformed
          }
        } else {
          let type: string | undefined;
          let data: string | undefined;
          for (const line of block.split("\n")) {
            if (line.startsWith("event:")) type = line.slice(6).trim();
            else if (line.startsWith("data:")) data = line.slice(5).trim();
          }
          if (data !== undefined) {
            event = {
              type: (type ?? SSEEventType.Message) as SSEEventType,
              ...(JSON.parse(data) as Omit<SSEEvent, "type">),
            };
          }
        }
        if (!event) continue;
        yield event;
        if (isTerminal?.(event)) {
          // Deliberately don't reader.cancel() here — that aborts the connection
          // immediately, and some server-side proxies (e.g. OpenSandbox's Python
          // control server relaying execd's response via httpx) treat a mid-stream
          // client abort as a broken upstream read and throw. Just stop reading:
          // we resolve now either way, and the server closes the connection on
          // its own terms shortly after (see the comment on parseSSE above).
          //
          // That "shortly after" is exactly execd's fixed post-completion sleep
          // (OpenSandbox#1277 again), so the reader is left registered in
          // `pendingReaders` — still holding its lock, not released — rather than
          // released here, so `disposeConnections()` can still reach it and force
          // the underlying connection shut once nobody cares if the proxy's relay
          // of execd's still-open response errors out.
          terminatedEarly = true;
          return;
        }
      }
    }
  } finally {
    if (!terminatedEarly) {
      pendingReaders.delete(reader);
      reader.releaseLock();
    }
  }
}

/**
 * The largest string Linux passes as one argument to `execve` (`MAX_ARG_STRLEN`, 32 pages)
 * leaves room for the terminating NUL: 131,071 bytes. execd starts a command as
 * `bash -c <command>`, so a longer command cannot start. execd then answers with an `error`
 * event ("argument list too long") and no output, which read as exit 0 before core learned to
 * tell a start failure from an exit status.
 *
 * `sb.exec()` sends `echo <base64> | base64 -d | sh`, so it can carry about 98 KB of command.
 */
export const MAX_COMMAND_BYTES = 131_071;

function assertCommandSize(command: string): void {
  const bytes = new TextEncoder().encode(command).length;
  if (bytes <= MAX_COMMAND_BYTES) return;
  throw new AlineoError(
    "INVALID_ARGUMENT",
    `command is ${bytes} bytes, over the ${MAX_COMMAND_BYTES} byte limit Linux sets for one argument`,
    {
      hint: "Write the content with writeFile() and run a short command that reads it. sb.exec() sends the command base64-encoded, so about 98 KB is the most it can carry.",
      details: { bytes, limit: MAX_COMMAND_BYTES },
    },
  );
}

/** execd's own page size for a background command's output. */
const MAX_OUTPUT_PAGE_BYTES = 16 * 1024 * 1024;
/** Far above any JSON answer execd has, and small enough for this process to hold. */
const MAX_JSON_BYTES = 64 * 1024 * 1024;

/** The first `max` bytes of a body. What is past them is not downloaded. */
async function readAtMost(res: Response, max: number): Promise<Uint8Array> {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < max) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = value.subarray(0, max - size);
    chunks.push(chunk);
    size += chunk.length;
  }
  if (size === max) await reader.cancel().catch(() => {});
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

/**
 * An id the sandbox handed out, safe as one path segment. Escaping is not enough: `..` has nothing
 * to escape, and `fetch` resolves it.
 */
function idSegment(id: string): string {
  if (/^[\w-]{1,128}$/.test(id)) return id;
  throw new AlineoError("INVALID_ARGUMENT", "the sandbox gave an id that is not a plain token");
}

/** A 404 is the command's, unless it says that the sandbox itself is gone. */
function isUnknownCommand(err: unknown): boolean {
  return err instanceof OpenSandboxError && err.status === 404 && err.code !== "SANDBOX_NOT_FOUND";
}

function isExecTerminal(event: SSEEvent): boolean {
  return event.type === SSEEventType.ExecutionComplete || event.type === SSEEventType.Error;
}

/**
 * The server this talks to runs inside the sandbox, next to the agent, which is root there and can
 * put its own server on the port. So nothing it answers may choose where this process sends a
 * request: no redirect is followed (it could name a service only this host can reach, or another
 * sandbox), an id it hands out must be a plain token before it goes into a path, and an answer is
 * read up to a limit.
 */
export class ExecClient {
  private baseUrl: string;
  private accessToken: string;
  private signal?: AbortSignal;
  /** Readers left dangling by `parseSSE`'s early-return optimization — see `disposeConnections()`. */
  private pendingReaders = new Set<ReadableStreamDefaultReader<Uint8Array>>();

  constructor(options: { baseUrl?: string; accessToken: string; signal?: AbortSignal }) {
    this.baseUrl = (options.baseUrl ?? "http://localhost:44772").replace(/\/$/, "");
    this.accessToken = options.accessToken;
    this.signal = options.signal;
  }

  /** Return a new `ExecClient` instance that passes `signal` to every fetch call. */
  withSignal(signal: AbortSignal): ExecClient {
    return new ExecClient({ baseUrl: this.baseUrl, accessToken: this.accessToken, signal });
  }

  /**
   * Force-cancel any exec streams `parseSSE` deliberately left open (its early return
   * on `isTerminal`, to dodge OpenSandbox#1277's proxy behavior — see its comment).
   * Those connections sit ESTABLISHED, keeping Bun's event loop alive, until execd's
   * own fixed post-completion sleep elapses server-side; calling this once the sandbox
   * is being torn down anyway (e.g. from `Sandbox.close()`) skips that wait instead of
   * leaving the process to hang on whichever exec's delay hadn't yet elapsed.
   */
  disposeConnections(): void {
    for (const reader of this.pendingReaders) reader.cancel().catch(() => {});
    this.pendingReaders.clear();
  }

  private get authHeader(): Record<string, string> {
    return { "X-EXECD-ACCESS-TOKEN": this.accessToken };
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        ...this.authHeader,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      redirect: "error",
      signal: this.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw errorFromBody(text, res.status, undefined, `execd error ${res.status}`);
    }
    if (res.status === 204) return undefined as T;
    const bytes = await readAtMost(res, MAX_JSON_BYTES);
    if (bytes.length === MAX_JSON_BYTES) {
      throw new AlineoError("PROVIDER_ERROR", `execd answered ${path} with over 64 MB`);
    }
    // execd answers a delete with 200 and nothing in it.
    if (bytes.length === 0) return undefined as T;
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  }

  private async *streamRequest(
    method: string,
    path: string,
    body?: unknown,
    isTerminal?: (event: SSEEvent) => boolean,
  ): AsyncGenerator<SSEEvent> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        ...this.authHeader,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      redirect: "error",
      signal: this.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw errorFromBody(text, res.status, undefined, `execd error ${res.status}`);
    }
    if (!res.body) return;
    yield* parseSSE(res.body, this.pendingReaders, isTerminal);
  }

  ping(): Promise<{ status: string }> {
    return this.request("GET", "/ping");
  }

  listContexts(language?: string): Promise<CodeContext[]> {
    const qs = language ? `?language=${encodeURIComponent(language)}` : "";
    return this.request("GET", `/code/contexts${qs}`);
  }

  clearContexts(language?: string): Promise<void> {
    const qs = language ? `?language=${encodeURIComponent(language)}` : "";
    return this.request("DELETE", `/code/contexts${qs}`);
  }

  deleteContext(contextId: string): Promise<void> {
    return this.request("DELETE", `/code/contexts/${contextId}`);
  }

  createContext(language: string): Promise<CodeContext> {
    return this.request("POST", "/code/context", { language });
  }

  async *executeCode(options: ExecuteCodeOptions): AsyncGenerator<SSEEvent> {
    yield* this.streamRequest("POST", "/code", options, isExecTerminal);
  }

  /** Stop the code running in a context. execd refuses the request without the id. */
  interruptCode(contextId: string): Promise<void> {
    return this.request("DELETE", `/code?id=${encodeURIComponent(contextId)}`);
  }

  async *executeCommand(options: ExecuteCommandOptions): AsyncGenerator<SSEEvent> {
    assertCommandSize(options.command);
    yield* this.streamRequest("POST", "/command", options, isExecTerminal);
  }

  /**
   * Stop one command and every process in its group. `commandId` is the `text` of the stream's
   * `init` event. execd refuses the request without it.
   */
  interruptCommand(commandId: string): Promise<void> {
    return this.request("DELETE", `/command?id=${encodeURIComponent(commandId)}`);
  }

  async startCommand(options: Omit<ExecuteCommandOptions, "background">): Promise<string> {
    let id: string | undefined;
    let reason = "no reason given";
    // The id is sent first, and only then is the command started and known to `/command/status`.
    // So the id alone proves nothing: the event after it does.
    for await (const ev of this.executeCommand({ ...options, background: true })) {
      if (ev.type === SSEEventType.Init && ev.text) id = idSegment(ev.text);
      else if (ev.type === SSEEventType.ExecutionComplete && id !== undefined) return id;
      else if (ev.error?.evalue) reason = ev.error.evalue;
      // A start failure after the id is a bare `{ code, message }`, not an event.
      else if ("message" in ev && typeof ev.message === "string") reason = ev.message;
    }
    throw new AlineoError("PROVIDER_ERROR", `the command did not start: ${reason}`);
  }

  async getCommandStatus(commandId: string): Promise<CommandStatus | undefined> {
    let status: { running: boolean; exit_code?: number; error?: string };
    try {
      status = await this.request("GET", `/command/status/${idSegment(commandId)}`);
    } catch (err) {
      if (isUnknownCommand(err)) return undefined;
      throw err;
    }
    return {
      running: status.running,
      ...(status.exit_code !== undefined ? { exitCode: status.exit_code } : {}),
      ...(status.error ? { error: status.error } : {}),
    };
  }

  async readCommandOutput(commandId: string, cursor: number): Promise<CommandOutput> {
    const res = await fetch(
      `${this.baseUrl}/command/${idSegment(commandId)}/logs?cursor=${cursor}`,
      {
        headers: this.authHeader,
        redirect: "error",
        signal: this.signal,
      },
    );
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw errorFromBody(text, res.status, undefined, `execd error ${res.status}`);
    }
    const bytes = await readAtMost(res, MAX_OUTPUT_PAGE_BYTES);
    return { bytes, cursor: cursor + bytes.length };
  }

  async getFileInfo(path: string): Promise<FileInfo> {
    const map = await this.request<Record<string, FileInfo | undefined>>(
      "GET",
      `/files/info?path=${encodeURIComponent(path)}`,
    );
    const entry = map[path];
    if (!entry) throw new Error(`getFileInfo: no entry for path ${path}`);
    return entry;
  }

  deleteFile(path: string): Promise<void> {
    return this.request("DELETE", `/files?path=${encodeURIComponent(path)}`);
  }

  setPermissions(path: string, mode: string): Promise<void> {
    return this.request("POST", "/files/permissions", { [path]: { mode: parseInt(mode, 10) } });
  }

  moveFile(from: string, to: string): Promise<void> {
    return this.request("POST", "/files/mv", [{ src: from, dest: to }]);
  }

  async searchFiles(pattern: string, path: string = "/"): Promise<string[]> {
    const params = new URLSearchParams({ path, pattern });
    const entries = await this.request<FileInfo[]>("GET", `/files/search?${params}`);
    return entries.map((e) => e.path);
  }

  replaceInFiles(replacements: FileReplacement[]): Promise<void> {
    const body: Record<string, { old: string; new: string }> = {};
    for (const r of replacements) body[r.path] = { old: r.old, new: r.new };
    return this.request("POST", "/files/replace", body);
  }

  async uploadFile(path: string, content: Blob | BufferSource | string): Promise<void> {
    // execd requires File objects (not Blob) so Content-Disposition includes a filename attribute.
    const formData = new FormData();
    formData.append(
      "metadata",
      new File([JSON.stringify({ path })], "metadata.json", { type: "application/json" }),
    );
    formData.append(
      "file",
      new File([content], path.split("/").pop() ?? "file", { type: "application/octet-stream" }),
    );
    const res = await fetch(`${this.baseUrl}/files/upload`, {
      method: "POST",
      headers: this.authHeader,
      body: formData,
      redirect: "error",
      signal: this.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw errorFromBody(text, res.status, undefined, `execd error ${res.status}`);
    }
  }

  async downloadFile(path: string): Promise<ReadableStream<Uint8Array>> {
    const res = await fetch(`${this.baseUrl}/files/download?path=${encodeURIComponent(path)}`, {
      headers: this.authHeader,
      redirect: "error",
      signal: this.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw errorFromBody(text, res.status, undefined, `execd error ${res.status}`);
    }
    if (!res.body) throw new Error("empty response body");
    return res.body;
  }

  listDirectory(path: string, depth?: number): Promise<FileInfo[]> {
    const params = new URLSearchParams({ path });
    if (depth !== undefined) params.set("depth", String(depth));
    return this.request("GET", `/directories/list?${params}`);
  }

  createDirectory(path: string): Promise<void> {
    return this.request("POST", "/directories", { [path]: { mode: 755 } });
  }

  deleteDirectory(path: string): Promise<void> {
    return this.request("DELETE", `/directories?path=${encodeURIComponent(path)}`);
  }

  getMetrics(): Promise<Metrics> {
    return this.request("GET", "/metrics");
  }

  async *watchMetrics(): AsyncGenerator<SSEEvent> {
    yield* this.streamRequest("GET", "/metrics/watch");
  }

  createSession(opts?: CreateSessionRequest): Promise<CreateSessionResponse> {
    return this.request("POST", "/session", opts ?? {});
  }

  async *runInSession(sessionId: string, opts: RunInSessionRequest): AsyncGenerator<SSEEvent> {
    yield* this.streamRequest("POST", `/session/${idSegment(sessionId)}/run`, opts, isExecTerminal);
  }

  async deleteSession(sessionId: string): Promise<void> {
    return this.request("DELETE", `/session/${idSegment(sessionId)}`);
  }
}
