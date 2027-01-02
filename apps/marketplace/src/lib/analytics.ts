/**
 * PostHog for the marketplace, in the same project as alineo.tech, the docs and the dashboard.
 *
 * Off unless `PUBLIC_POSTHOG_KEY` was set at build time. The deploy workflow sets it only for the
 * main build, so local and branch builds send nothing. The key is a write-only project key, not a secret.
 *
 * One person across the sites: the dashboard's "Marketplace" link adds `?ph_id=<its ID>`, and the
 * "Run in cloud" form adds this site's ID to the link it opens (RunInCloud.astro).
 *
 * Every call is wrapped: analytics must never break the page.
 */
import posthog from "posthog-js";

const KEY = import.meta.env.PUBLIC_POSTHOG_KEY as string | undefined;
const HOST =
  (import.meta.env.PUBLIC_POSTHOG_HOST as string | undefined) ?? "https://us.i.posthog.com";
/** Keep in step with HANDOFF_PARAM in the dashboard's and the docs' analytics. */
const HANDOFF_PARAM = "ph_id";
const INTERNAL_FLAG = "alineo_internal";
// posthog-js distinct IDs are UUIDs. Accept only that shape, so a crafted link cannot inject other text.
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

/** Read `ph_id`, drop it from the address bar, and use it only for a browser with no PostHog ID yet. */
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
  if (!KEY || on) return;
  try {
    const handoffId = takeHandoffId(KEY);
    posthog.init(KEY, {
      // The main build sends to /relay on this site (apps/relay), so ad blockers do not hide visitors.
      api_host: HOST,
      ui_host: "https://us.posthog.com",
      person_profiles: "identified_only",
      persistence: "localStorage",
      capture_pageview: true,
      capture_pageleave: true,
      respect_dnt: true,
      disable_session_recording: true,
      autocapture: false,
      // No scripts from PostHog's CDN: the CSP allows scripts from this site only.
      disable_external_dependency_loading: true,
      ...(handoffId ? { bootstrap: { distinctID: handoffId } } : {}),
      loaded: (ph) => {
        ph.register({ app: "marketplace" });
        if (isInternalBrowser()) ph.register({ internal: true });
      },
    });
    on = true;
  } catch {
    on = false;
  }
}

export function track(
  event: "marketplace_run_clicked" | "marketplace_prompt_copied",
  props: Record<string, string | number | boolean> = {},
): void {
  if (!on) return;
  try {
    posthog.capture(event, props);
  } catch {
    /* never break the page */
  }
}

/** This browser's PostHog ID, for `ph_id` on a link to the dashboard. Undefined when analytics is off. */
export function distinctId(): string | undefined {
  if (!on) return undefined;
  try {
    return posthog.get_distinct_id();
  } catch {
    return undefined;
  }
}
