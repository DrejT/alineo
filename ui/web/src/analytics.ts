/**
 * PostHog for the dashboard (app.alineo.tech). Same project as alineo.tech and the docs.
 *
 * Off unless `VITE_POSTHOG_KEY` was set at build time (the Dockerfile passes it in as a build arg),
 * so `vite dev` and local builds send nothing. The key is a write-only project key, not a secret.
 *
 * One person across the sites: alineo.tech adds `?ph_id=<its anonymous ID>` to links to this app.
 * A browser with no PostHog ID yet starts with that ID, so the landing-page click and the signup
 * that follows are the same person. After sign-in, `identify` ties that person to the dashboard
 * user ID (and nothing else), so the same account on another device is the same person too.
 *
 * Every call here is wrapped: analytics must never break the dashboard.
 */
import posthog from "posthog-js";

const KEY = import.meta.env.VITE_POSTHOG_KEY as string | undefined;
const HOST = (import.meta.env.VITE_POSTHOG_HOST as string | undefined) ?? "https://us.i.posthog.com";
const HANDOFF_PARAM = "ph_id";
const INTERNAL_FLAG = "alineo_internal";
// Same shape the landing page writes: posthog-js distinct IDs are UUIDs (v7 these days).
const ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let on = false;

/** `?ph_internal=1` marks this browser as the maintainer's, `?ph_internal=0` undoes it. Same flag as the other sites. */
function isInternalBrowser(): boolean {
  try {
    const param = new URLSearchParams(window.location.search).get("ph_internal");
    if (param === "1") localStorage.setItem(INTERNAL_FLAG, "1");
    if (param === "0") localStorage.removeItem(INTERNAL_FLAG);
    return localStorage.getItem(INTERNAL_FLAG) === "1";
  } catch {
    return false;
  }
}

/**
 * Read `ph_id` and drop it from the address bar, so a copied URL does not carry someone else's ID.
 * Use it only for a browser with no PostHog ID yet, so a returning visitor keeps their own history.
 */
function takeHandoffId(key: string): string | undefined {
  try {
    const url = new URL(window.location.href);
    const id = url.searchParams.get(HANDOFF_PARAM);
    if (id === null) return undefined;
    url.searchParams.delete(HANDOFF_PARAM);
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
    if (!ID_SHAPE.test(id)) return undefined;
    return localStorage.getItem(`ph_${key}_posthog`) === null ? id : undefined;
  } catch {
    return undefined;
  }
}

export function initAnalytics(): void {
  if (!KEY) return;
  try {
    const handoffId = takeHandoffId(KEY);
    posthog.init(KEY, {
      api_host: HOST,
      person_profiles: "identified_only",
      persistence: "localStorage",
      // One pageview per page load. Sections are hash routes set through `location.hash`, which
      // posthog-js's "history_change" mode does not see, so trackSection() sends those.
      capture_pageview: true,
      capture_pageleave: true,
      respect_dnt: true,
      disable_session_recording: true,
      // No autocapture: the dashboard shows sandbox output, goals and agent replies, and none of that
      // should leave in a click event's element text.
      autocapture: false,
      ...(handoffId ? { bootstrap: { distinctID: handoffId } } : {}),
      loaded: (ph) => {
        ph.register({ app: "dashboard" });
        if (isInternalBrowser()) ph.register({ internal: true });
      },
    });
    on = true;
  } catch {
    on = false;
  }
}

export type AuthMethod = "password" | "google";

/** The signed-in user. Called whenever the dashboard learns who is signed in; repeat calls are no-ops in PostHog. */
export function identifyUser(userId: string): void {
  if (!on) return;
  try { posthog.identify(userId); } catch { /* never break the app */ }
}

export function track(
  event: "app_signed_up" | "app_signed_in" | "app_signed_out" | "app_goal_started" | "app_sandbox_spawned",
  props: Record<string, string | number | boolean> = {},
): void {
  if (!on) return;
  try { posthog.capture(event, props); } catch { /* never break the app */ }
}

/** A dashboard section change (#/agents, #/sandboxes, ...). The page load's own pageview covers the first one. */
export function trackSection(section: string): void {
  if (!on) return;
  try { posthog.capture("$pageview", { section }); } catch { /* never break the app */ }
}

/** After sign-out: a new anonymous ID, so the next person on this browser is not counted as this user. */
export function resetAnalytics(): void {
  if (!on) return;
  try { posthog.reset(); } catch { /* never break the app */ }
}
