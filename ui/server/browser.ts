/**
 * Live view of an agent's browser. The agent runs Chrome inside its sandbox. agent-browser
 * streams the screen over a WebSocket, but that socket sits behind OpenSandbox's proxy, which
 * needs auth headers a browser tab cannot send. So this server opens the upstream socket with
 * the headers and relays each frame to the viewer. The viewer can only watch: nothing the
 * browser sends is passed on to the agent's browser.
 *
 * The agent's browser is Obscura, and agent-browser does not screencast Obscura: its stream sends
 * status and url messages but no frames. While the stream says the browser is connected and not
 * screencasting, this server takes a screenshot about once a second and sends it as a frame.
 */
import type { ServerWebSocket } from "bun";
import { enableBrowserStream, needsFramePolling, pollBrowserFrames, type FramePoller } from "@alineo-labs/agent-browser";
import { validateSession } from "./auth";
import { getSandbox } from "./sandboxes";
import { getHandle } from "./runtime";

export interface BrowserSocketData { userId: string; sandboxId: string; upstream?: WebSocket; closed?: boolean; poller?: FramePoller }

const send = (ws: ServerWebSocket<BrowserSocketData>, msg: Record<string, unknown>) => {
  try { ws.send(JSON.stringify(msg)); } catch { /* the viewer is gone */ }
};

/** Check the request and return the socket data, or an error response. A WebSocket cannot send headers, so the token is in the query. */
export function authorizeBrowser(url: URL, sandboxId: string): BrowserSocketData | Response {
  const user = validateSession(url.searchParams.get("token") ?? "");
  if (!user) return new Response("Unauthorized", { status: 401 });
  const sb = getSandbox(user.id, sandboxId);
  if (!sb) return new Response("Not found", { status: 404 });
  if (!sb.agent) return new Response("This sandbox has no agent, so it has no browser.", { status: 409 });
  if (sb.status !== "running") return new Response(`Sandbox is ${sb.status}.`, { status: 409 });
  return { userId: user.id, sandboxId };
}

export const browserSocket = {
  async open(ws: ServerWebSocket<BrowserSocketData>) {
    const { sandboxId } = ws.data;
    send(ws, { type: "status", text: "Connecting to the agent's browser…" });
    try {
      const sb = await getHandle(sandboxId);
      const info = await enableBrowserStream(sb);
      if (ws.data.closed) return;
      const upstream = new WebSocket(info.url, { headers: info.headers } as never);
      ws.data.upstream = upstream;
      upstream.onopen = () => send(ws, { type: "status", text: "Connected. Waiting for the agent to open a page…" });
      upstream.onmessage = (ev) => {
        try { ws.send(typeof ev.data === "string" ? ev.data : (ev.data as ArrayBuffer)); } catch { /* the viewer is gone */ }
        if (typeof ev.data !== "string" || ws.data.closed) return;
        let msg: { type?: unknown; connected?: unknown };
        try { msg = JSON.parse(ev.data); } catch { return; }
        if (msg.type !== "status") return;
        if (needsFramePolling(msg)) {
          ws.data.poller ??= pollBrowserFrames(sb, (frame) => { try { ws.send(frame); } catch { /* the viewer is gone */ } });
        } else if (msg.connected === false) {
          ws.data.poller?.stop();
          ws.data.poller = undefined;
        }
      };
      upstream.onerror = () => send(ws, { type: "error", text: "The browser stream failed." });
      upstream.onclose = () => {
        ws.data.poller?.stop();
        ws.data.poller = undefined;
        if (!ws.data.closed) send(ws, { type: "status", text: "The browser stream ended." });
      };
    } catch (err) {
      send(ws, { type: "error", text: err instanceof Error ? err.message : String(err) });
    }
  },
  message() { /* view only */ },
  close(ws: ServerWebSocket<BrowserSocketData>) {
    ws.data.closed = true;
    ws.data.poller?.stop();
    try { ws.data.upstream?.close(); } catch { /* already closed */ }
  },
};
