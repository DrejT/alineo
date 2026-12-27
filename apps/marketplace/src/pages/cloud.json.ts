import type { APIRoute } from "astro";
import { getEntry } from "astro:content";
import { getAgentItems } from "../lib/agents";
import { cloudSwarm } from "../lib/cloud";

export const prerender = true;

/**
 * The swarms app.alineo.tech can run, with the goal for its master agent (src/lib/cloud.ts). The
 * dashboard reads this file: a "Run in cloud" link carries only the slug and the user's input.
 */
export const GET: APIRoute = async () => {
  const swarms = [];
  for (const item of getAgentItems().filter((i) => i.listed && i.swarm)) {
    const cloud = (await getEntry("listings", item.slug))?.data.cloud;
    if (cloud) swarms.push(cloudSwarm(item, cloud.inputLabel));
  }
  return new Response(JSON.stringify({ swarms }, null, 2), {
    headers: { "content-type": "application/json" },
  });
};
