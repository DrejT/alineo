import { readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

export interface AgentRegistryItem {
  name: string;
  title: string;
  description: string;
  categories: string[];
  slug: string;
  path: string;
  sha256: string;
  spec: Record<string, unknown>;
}

// process.cwd() is the app root (apps/registry) regardless of where Astro
// bundles a caller's chunk during the build — a relative import.meta.url
// path breaks once prerendering moves chunks under dist/.prerender/.
export function getAgentItems(
  itemsDir = join(process.cwd(), "public", "agents"),
): AgentRegistryItem[] {
  return readdirSync(itemsDir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      const source = readFileSync(join(itemsDir, f));
      const spec = JSON.parse(source.toString("utf-8"));
      return {
        name: spec.name,
        title: spec.title ?? spec.name,
        description: spec.description ?? "",
        categories: spec.categories ?? [],
        slug: f.slice(0, -".json".length),
        path: `/agents/${f}`,
        sha256: createHash("sha256").update(source).digest("hex"),
        spec,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}
