import { readdirSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

const REGISTRY_URL = "https://marketplace.alineo.tech";

/** Listings shown first on the home page, in this order. Everything else is listed after them. */
const FEATURED = [
  "pr-review-swarm",
  "repo-audit-swarm",
  "dependency-upgrade-swarm",
  "test-writer-swarm",
];

/**
 * Specs that stay served at /agents/<slug>.json, because docs and READMEs link them, but are not
 * listed on the site: they show one feature of a spec, not a job worth running.
 */
const UNLISTED = new Set(["hello-agent", "python-data", "workspace-agent", "pr-security-auditor"]);

/** A credential the user supplies: an `env` value of `${VAR}`, or a binding whose `credential` is one. */
export interface Need {
  env: string;
  label: string;
}

/** What the agent may do, read from `permissions` — the same field the runtime enforces. */
export interface Access {
  /** Short label for a card. */
  label: string;
  /** `restricted` when the spec narrows the tools; `default` when the harness defaults apply. */
  tone: "restricted" | "default";
  /** One plain sentence per fact, for the detail page. */
  details: string[];
}

export interface AgentRegistryItem {
  name: string;
  title: string;
  description: string;
  categories: string[];
  author: string;
  slug: string;
  path: string;
  url: string;
  sha256: string;
  harness: string;
  model: string;
  needs: Need[];
  access: Access;
  /**
   * Set when the spec may spawn children. `workers` is the spec's `maxAgents`, which caps the
   * agents the lead starts and does not count the lead, so one run holds `workers + 1` agents.
   */
  swarm: { workers: number } | null;
  featured: boolean;
  /** False for a spec that is served but not shown on the site. */
  listed: boolean;
  /** `metadata.examplePrompt`: a first prompt that shows what the agent is for. */
  examplePrompt: string | null;
  setupSteps: string[];
  spec: Record<string, unknown>;
}

const NEED_LABELS: Record<string, string> = {
  ANTHROPIC_API_KEY: "Anthropic API key",
  CLAUDE_CODE_OAUTH_TOKEN: "Claude subscription token",
  GEMINI_API_KEY: "Gemini API key",
  GITHUB_TOKEN: "GitHub token",
  NVIDIA_API_KEY: "NVIDIA API key",
  OPENAI_API_KEY: "OpenAI API key",
};

const VAR_RE = /\$\{([A-Z0-9_]+)\}/g;

export function needsOf(env: unknown): Need[] {
  if (typeof env !== "object" || env === null) return [];
  const found = new Set<string>();
  for (const value of Object.values(env)) {
    const text =
      typeof value === "string"
        ? value
        : typeof value === "object" && value !== null && "credential" in value
          ? String((value as { credential: unknown }).credential)
          : "";
    for (const match of text.matchAll(VAR_RE)) found.add(match[1]);
  }
  return [...found].sort().map((env) => ({ env, label: NEED_LABELS[env] ?? env }));
}

interface Rule {
  tool: string;
  pattern?: string;
  action: string;
}

export function accessOf(permissions: unknown): Access {
  if (typeof permissions !== "object" || permissions === null) {
    return {
      label: "Default tools",
      tone: "default",
      details: ["No tool policy. The harness's default tools apply, including the shell."],
    };
  }
  const p = permissions as {
    default?: string;
    restrictToTools?: string[];
    disabledTools?: string[];
    rules?: Rule[];
  };
  const details: string[] = [];
  if (p.restrictToTools?.length)
    details.push(`Only these tools exist: ${p.restrictToTools.join(", ")}.`);
  if (p.disabledTools?.length) details.push(`Removed tools: ${p.disabledTools.join(", ")}.`);
  for (const rule of p.rules ?? []) {
    const verb =
      rule.action === "allow" ? "Allowed" : rule.action === "deny" ? "Denied" : "Asks first";
    details.push(`${verb}: ${rule.tool}${rule.pattern ? ` ${rule.pattern}` : ""}.`);
  }
  if (p.default) {
    const word = p.default === "allow" ? "allowed" : p.default === "deny" ? "denied" : "asked";
    details.push(`Any other call is ${word}.`);
  }
  const restricted = Boolean(p.restrictToTools?.length) || p.default === "deny";
  const label = p.restrictToTools?.length
    ? `Only ${p.restrictToTools.join(", ")}`
    : p.default === "deny"
      ? "Deny by default"
      : "Custom policy";
  return { label, tone: restricted ? "restricted" : "default", details };
}

function modelOf(model: unknown): string {
  if (typeof model === "string") return model;
  if (typeof model === "object" && model !== null && "id" in model) {
    return String((model as { id: unknown }).id);
  }
  return "default";
}

// process.cwd() is the app root (apps/marketplace) regardless of where Astro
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
      const slug = f.slice(0, -".json".length);
      const spawnDepth = typeof spec.spawnDepth === "number" ? spec.spawnDepth : 0;
      return {
        name: spec.name,
        title: spec.title ?? spec.name,
        description: spec.description ?? "",
        categories: spec.categories ?? [],
        author: spec.author ?? "community",
        slug,
        path: `/agents/${f}`,
        url: `${REGISTRY_URL}/agents/${f}`,
        sha256: createHash("sha256").update(source).digest("hex"),
        harness: typeof spec.harness === "string" ? spec.harness : "pi",
        model: modelOf(spec.model),
        needs: needsOf(spec.env),
        access: accessOf(spec.permissions),
        swarm: spawnDepth > 0 ? { workers: spec.maxAgents ?? 1 } : null,
        featured: FEATURED.includes(slug),
        listed: !UNLISTED.has(slug),
        examplePrompt: spec.metadata?.examplePrompt ?? null,
        setupSteps: (spec.setup ?? []).map(
          (step: { name?: string; run: string }) => step.name ?? step.run,
        ),
        spec,
      };
    })
    .sort((a, b) => rank(a.slug) - rank(b.slug) || a.name.localeCompare(b.name));
}

/** "Swarm · up to 4 agents" or "Agent": the lead counts as one of the agents. */
export function kindLabel(item: Pick<AgentRegistryItem, "swarm">): string {
  return item.swarm ? `Swarm · up to ${item.swarm.workers + 1} agents` : "Agent";
}

/**
 * Up to `limit` other listings to show under this one: the most shared categories first, then the
 * same kind (swarm or agent), then the home page order. "swarm" and "agent" are not counted as
 * categories, since the kind already covers them.
 */
export function relatedTo(
  item: AgentRegistryItem,
  items: AgentRegistryItem[],
  limit = 3,
): AgentRegistryItem[] {
  const topics = new Set(item.categories.filter((c) => c !== "swarm" && c !== "agent"));
  const score = (other: AgentRegistryItem) =>
    other.categories.filter((c) => topics.has(c)).length * 2 +
    (Boolean(other.swarm) === Boolean(item.swarm) ? 1 : 0);
  return items
    .filter((other) => other.slug !== item.slug)
    .map((other, order) => ({ other, order, score: score(other) }))
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, limit)
    .map(({ other }) => other);
}

function rank(slug: string): number {
  const i = FEATURED.indexOf(slug);
  return i === -1 ? FEATURED.length : i;
}
