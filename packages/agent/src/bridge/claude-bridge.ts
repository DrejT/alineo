/**
 * The in-sandbox bridge for Claude Code: drives the Claude Agent SDK and serves the same
 * HTTP+SSE contract as the Pi bridge (`harness/bridge.ts`), but each frame is already a
 * `HarnessEvent`, because the SDK's messages map straight onto the neutral vocabulary.
 *
 * Bundled to one CommonJS file (`dist/claude-bridge.cjs`) and written into the sandbox at
 * `/alineo-bridge.js`. The Agent SDK is installed globally in the sandbox image and loaded
 * with a dynamic import, so it is not part of the bundle.
 *
 * One turn is one `query()` call. A follow-up turn resumes the session by id.
 */
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  ClaudePermissionGate,
  ClaudeTurnMapper,
  claudeToolNames,
  type CanUseTool,
  type Frame,
  type TurnLog,
} from "./claude-events.ts";
import type { BridgeRequestBody } from "./wire.ts";
import type { NormalizedPermissionPolicy } from "@alineo-labs/schema";

const PORT = Number(process.env.ALINEO_BRIDGE_PORT) || 3001;
const ENV_FILE = process.env.ALINEO_ENV_FILE || "/etc/alineo-env";
const CONFIG_FILE = process.env.ALINEO_CLAUDE_CONFIG || "/etc/alineo-claude.json";
/** Test seam: a stub SDK module. In the sandbox the SDK is found under `npm root -g`. */
const SDK_PATH_OVERRIDE = process.env.ALINEO_CLAUDE_SDK_PATH;
const PERMISSION_TIMEOUT_MS = 300000;

// --- the slice of the Agent SDK this file uses --------------------------------------------

type SdkMessage = import("./claude-events.ts").SdkMessage;
interface SdkQuery extends AsyncGenerator<SdkMessage, void> {
  interrupt(): Promise<unknown>;
}
interface SdkModule {
  query(params: { prompt: string; options: Record<string, unknown> }): SdkQuery;
  forkSession(
    sessionId: string,
    options?: { upToMessageId?: string; title?: string },
  ): Promise<{ sessionId: string }>;
}

interface ClaudeConfig {
  model?: string;
  resume?: boolean;
  /** Present when the spec asks for a gate. Absent means every tool call is allowed. */
  permissions?: NormalizedPermissionPolicy;
  /** Spec `env` is in /etc/alineo-env. This is the model provider's base URL, if not Anthropic. */
  systemPrompt?: string;
}

// --- logging, env, config -----------------------------------------------------------------

const logBuf: string[] = [];
function log(msg: string): void {
  const entry = "[" + new Date().toISOString() + "] " + msg;
  if (logBuf.length >= 200) logBuf.shift();
  logBuf.push(entry);
  process.stderr.write(entry + "\n");
}

function loadEnv(): void {
  if (!existsSync(ENV_FILE)) return;
  for (const line of readFileSync(ENV_FILE, "utf8").split("\n")) {
    const m = line.match(/^export ([A-Za-z_][A-Za-z0-9_]*)="((?:[^"\\]|\\.)*)"$/);
    if (m) process.env[m[1]] = m[2].replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
}

function loadConfig(): ClaudeConfig {
  try {
    return JSON.parse(readFileSync(CONFIG_FILE, "utf8")) as ClaudeConfig;
  } catch {
    return {};
  }
}

async function loadSdk(): Promise<SdkModule> {
  const path =
    SDK_PATH_OVERRIDE ??
    join(
      execSync("npm root -g", { encoding: "utf8" }).trim(),
      "@anthropic-ai/claude-agent-sdk/sdk.mjs",
    );
  return (await import(pathToFileURL(path).href)) as SdkModule;
}

// --- frames -------------------------------------------------------------------------------

function send(res: ServerResponse, frame: Frame): void {
  try {
    res.write("data: " + JSON.stringify(frame) + "\n\n");
  } catch {}
}

function respond(res: ServerResponse, status: number, body: unknown): void {
  try {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  } catch {}
}

// A ": ping" comment resets OpenSandbox's proxy idle timer. See pi-bridge.ts for the story.
function startHeartbeat(res: ServerResponse): ReturnType<typeof setInterval> {
  return setInterval(() => {
    try {
      res.write(": ping\n\n");
    } catch {}
  }, 3000);
}

// --- state --------------------------------------------------------------------------------

const state: {
  sdk: SdkModule | null;
  ready: boolean;
  sessionId: string | null;
  /** The text of the last assistant message with text, in the newest turn. See `lastTextOf`. */
  lastText: string | null;
  /** The newest turn's messages, kept after it ends. See `TurnLog`, and `GET /messages`. */
  turn: TurnLog | null;
  active: {
    res: ServerResponse;
    abort: AbortController;
    heartbeat: ReturnType<typeof setInterval>;
  } | null;
  config: ClaudeConfig;
} = {
  sdk: null,
  ready: false,
  sessionId: null,
  lastText: null,
  turn: null,
  active: null,
  config: {},
};

// --- permission gate ----------------------------------------------------------------------

function emitToActive(frame: Frame): void {
  if (state.active) send(state.active.res, frame);
}

const gate = new ClaudePermissionGate(
  () => state.config.permissions,
  emitToActive,
  PERMISSION_TIMEOUT_MS,
);
const canUseTool: CanUseTool = gate.canUseTool;

/** Every tool that any layer of the policy disables, so the model never sees it. */
function disabledToolsOf(policy: NormalizedPermissionPolicy | undefined): string[] {
  if (!policy) return [];
  const layers = [policy, ...(policy.inherited ?? [])];
  return [...new Set(layers.flatMap((l) => l.disabledTools.flatMap(claudeToolNames)))];
}

// --- one turn -----------------------------------------------------------------------------

async function runTurn(res: ServerResponse, message: string): Promise<void> {
  const abort = new AbortController();
  const heartbeat = startHeartbeat(res);
  state.active = { res, abort, heartbeat };
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });

  let finished = false;
  let mapper: ClaudeTurnMapper | undefined;
  try {
    const sdk = state.sdk;
    if (!sdk) throw new Error("the Claude Agent SDK is not loaded");
    loadEnv();
    const options: Record<string, unknown> = {
      abortController: abort,
      canUseTool,
      // Every call goes through the policy first, including the ones the SDK approves on its own.
      hooks: { PreToolUse: [{ hooks: [gate.preToolUse] }] },
      includePartialMessages: true,
      permissionMode: "default",
      settingSources: [],
      systemPrompt: state.config.systemPrompt ?? { type: "preset", preset: "claude_code" },
      env: { ...process.env },
    };
    const disabled = disabledToolsOf(state.config.permissions);
    if (disabled.length > 0) options.disallowedTools = disabled;
    if (state.config.model) options.model = state.config.model;
    if (state.sessionId) options.resume = state.sessionId;
    else if (state.config.resume) options.continue = true;

    state.lastText = null;
    mapper = new ClaudeTurnMapper(message);
    state.turn = mapper.turn;
    const q = sdk.query({ prompt: message, options });
    for await (const msg of q) {
      const frames = mapper.map(msg);
      if (mapper.sessionId) state.sessionId = mapper.sessionId;
      state.lastText = mapper.lastText;
      for (const frame of frames) {
        send(res, frame);
        if (frame.type === "done") finished = true;
      }
    }
    // The SDK stream ended with no result: the turn was aborted.
    if (!finished) send(res, { type: "done", reason: abort.signal.aborted ? "aborted" : "error" });
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    if (finished) {
      // The SDK throws after an error `result` it has already reported. `done` was sent, and a
      // turn has exactly one, so this is only logged.
      log("sdk threw after the result: " + text);
    } else if (abort.signal.aborted) {
      send(res, { type: "done", reason: "aborted" });
    } else {
      log("turn failed: " + text);
      mapper?.logError(text);
      send(res, { error: text });
    }
  } finally {
    clearInterval(heartbeat);
    gate.rejectAll("The turn ended.");
    state.active = null;
    try {
      res.write("data: [DONE]\n\n");
      res.end();
    } catch {}
  }
}

// --- HTTP ---------------------------------------------------------------------------------

async function main(): Promise<void> {
  loadEnv();
  state.config = loadConfig();
  try {
    state.sdk = await loadSdk();
    state.ready = true;
    log("claude agent sdk loaded");
  } catch (e) {
    log("could not load the claude agent sdk: " + (e instanceof Error ? e.message : String(e)));
  }

  createServer((req, res) => {
    if (req.method === "GET") {
      if (req.url === "/health") return respond(res, 200, { ok: state.ready });
      if (req.url === "/logs") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end(logBuf.join("\n"));
        return;
      }
      if (req.url === "/state") {
        return respond(res, 200, {
          ok: true,
          data: {
            sessionId: state.sessionId,
            active: state.active !== null,
            lastText: state.lastText,
          },
        });
      }
      if (req.url === "/messages") {
        return respond(res, 200, { ok: true, data: { messages: state.turn?.messages ?? null } });
      }
      if (req.url === "/pending-permissions") {
        return respond(res, 200, { ok: true, data: { pending: gate.list() } });
      }
      res.writeHead(404);
      res.end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405);
      res.end();
      return;
    }

    let body = "";
    req.on("data", (d: Buffer) => {
      body += d;
    });
    req.on("end", () => {
      let data: BridgeRequestBody = {};
      try {
        if (body) data = JSON.parse(body) as BridgeRequestBody;
      } catch {
        res.writeHead(400);
        res.end("bad json");
        return;
      }

      switch (req.url) {
        case "/prompt":
          if (!state.ready) return respond(res, 503, { ok: false, error: "claude sdk not loaded" });
          if (state.active) {
            return respond(res, 409, { ok: false, error: "a turn is already running" });
          }
          void runTurn(res, data.message ?? "");
          return;

        case "/abort":
          if (state.active) state.active.abort.abort();
          return respond(res, 200, { ok: true, data: null });

        case "/fork": {
          const sdk = state.sdk;
          if (!sdk || !state.sessionId) {
            return respond(res, 409, { ok: false, error: "there is no session to fork yet" });
          }
          if (state.active) return respond(res, 409, { ok: false, error: "a turn is running" });
          sdk
            .forkSession(state.sessionId, { upToMessageId: data.entryId })
            .then((forked) => {
              state.sessionId = forked.sessionId;
              respond(res, 200, { ok: true, data: { sessionRef: forked.sessionId } });
            })
            .catch((e: unknown) => {
              respond(res, 500, { ok: false, error: e instanceof Error ? e.message : String(e) });
            });
          return;
        }

        case "/permission-response": {
          const d = data.decision ?? {};
          const found = gate.resolve(
            data.requestId ?? "",
            d.kind === "once"
              ? { kind: "once" }
              : d.kind === "always"
                ? { kind: "always" }
                : { kind: "reject", feedback: d.feedback },
          );
          if (!found) return respond(res, 404, { ok: false, error: "no such pending permission" });
          return respond(res, 200, { ok: true });
        }

        case "/permission-pause":
          gate.suspend();
          return respond(res, 200, { ok: true, data: null });

        case "/permission-resume":
          gate.resume();
          return respond(res, 200, { ok: true, data: null });

        default:
          res.writeHead(404);
          res.end("not found");
      }
    });
  }).listen(PORT, "0.0.0.0", () => {
    process.stderr.write("alineo-bridge :" + PORT + "\n");
  });
}

void main();
