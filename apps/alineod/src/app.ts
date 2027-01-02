/**
 * The alineod HTTP app, without listening or rehydrating — `server.ts` does both. Kept separate
 * so tests can drive every route through `app.handle(request)` with no socket involved.
 */
import { Elysia } from "elysia";
import { openapi } from "@elysiajs/openapi";
import { IDLE_TIMEOUT_SECONDS } from "../config";
import { authPlugin, type AccessOptions } from "./auth";
import { accessPlugin } from "./access";
import { hostGuardPlugin } from "./host-guard";
import { jsonBodyPlugin } from "./json-body";
import { toErrorResponse } from "./routes/http";
import { runsRoutes } from "./routes/runs";
import { agentsRoutes } from "./routes/agents";
import { resultsRoutes } from "./routes/results";
import { awaitRoutes } from "./routes/await";
import { memoryRoutes } from "./routes/memory";
import { boardRoutes } from "./routes/board";
import { tasksRoutes } from "./routes/tasks";
import { hooksRoutes, triggersRoutes } from "./routes/triggers";
import { rsiRoutes } from "./routes/rsi";
import { buildInfo } from "./build-info";

/** Unset options (the default) mean no authentication and no restriction, exactly as before. See `src/auth.ts`. */
export type CreateAppOptions = AccessOptions;

export function createApp(options: CreateAppOptions = {}) {
  const app = new Elysia({
    // Bun kills idle sockets after ~10s by default — lethal for SSE and the result long-poll.
    serve: { idleTimeout: IDLE_TIMEOUT_SECONDS },
  });
  // First, so the check runs before routing and covers every route below, plugins included. The
  // body-type check comes before authentication: it needs no caller, and a form post from a web
  // page must stop here whether or not a token is set.
  app.use(jsonBodyPlugin);
  if (options.guardHost) app.use(hostGuardPlugin);
  if (options.authenticate || options.specEnvAllow || options.limits?.active) {
    app.use(authPlugin(options));
  }
  // Tenant checks only mean something when there is a caller to check.
  if (options.authenticate) app.use(accessPlugin);
  const localOperator = !options.authenticate && options.guardHost !== false;
  const routes = app
    .use(openapi())
    .onError(({ error, request, code }) => toErrorResponse(error, { request, code }))
    .get("/health", () => ({ ok: true as const, ...buildInfo() }))
    .use(runsRoutes(localOperator))
    .use(agentsRoutes)
    .use(resultsRoutes)
    .use(awaitRoutes)
    .use(memoryRoutes)
    .use(boardRoutes)
    .use(tasksRoutes)
    .use(triggersRoutes)
    .use(hooksRoutes);
  // The registry and experiment store are global. Expose them only on a local operator daemon.
  return localOperator ? routes.use(rsiRoutes) : routes;
}
