# @alineo-labs/marketplace

Curated `AgentSpec` examples for `bunx alineo-cli add`, deployed to [marketplace.alineo.tech](https://marketplace.alineo.tech).

## Marketplace

The site root lists the AgentSpecs served by `/agents/index.json`. Each listing shows the spec’s declared tool policy and the SHA-256 of the downloadable file. See the [PR security review guide](https://docs.alineo.tech/docs/alineod/pr-security-review) for the auditor workflow.

This is not a required central service — `alineo add` accepts any URL that returns an `AgentSpec` JSON object (GitHub raw file, Gist, your own server). This site just hosts a small, searchable set of starter specs plus the schema they conform to.

## Structure

```
public/
  agents/*.json    — example AgentSpec files, served at /agents/<name>.json
  spec/agent.json  — the AgentSpec JSON Schema, generated from packages/schema/src/agent-spec.ts
scripts/
  emit-spec.ts     — generates public/spec/agent.json from the canonical Zod schema
test/
  agent-spec-schema.test.ts — tests generation, check mode, determinism, and example specs
src/
  pages/index.astro   — reads public/agents/*.json at build time, renders a searchable list + JSON preview
  components/Nav.astro
  layouts/Base.astro
  styles/global.css
```

Adding a new example: drop an `AgentSpec` JSON file into `public/agents/`, matching the schema at `public/spec/agent.json` — the index page picks it up automatically on next build.

`public/spec/agent.json` is generated from `AgentSpecSchema` in `packages/schema/src/agent-spec.ts` — do not edit it by hand. `bun run build` regenerates it before building Astro, and CI runs `bun run spec:check` to catch drift.

## Commands

```bash
bun run dev        # astro dev
bun run spec       # regenerate public/spec/agent.json from AgentSpecSchema
bun run spec:check # verify public/spec/agent.json is up to date without writing
bun run test       # run marketplace schema and example validation tests
bun run build      # regenerate spec + astro build -> dist/
bun run preview    # preview the production build locally
bun run deploy     # regenerate spec + build + wrangler pages deploy (project: alineo-registry)
```
