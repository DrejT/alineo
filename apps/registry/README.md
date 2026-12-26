# @alineo-labs/registry

Curated `AgentSpec` examples for `bunx alineo-cli add`, deployed to [registry.alineo.tech](https://registry.alineo.tech).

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
bun run test       # run registry schema and example validation tests
bun run build      # regenerate spec + astro build -> dist/
bun run preview    # preview the production build locally
bun run deploy     # regenerate spec + build + wrangler pages deploy (project: alineo-registry)
```
## Run the marketplace auditor locally

Start the registry with `bun run dev` from `apps/registry` and open
`http://localhost:4321/marketplace/pr-security-auditor/`. From the root of this
checkout, run the branch CLI with Node 24 and Git installed. In PowerShell:

```powershell
$env:ALINEO_REGISTRY_URL = 'http://127.0.0.1:4321'
node packages/cli/src/index.ts run '@alineo/pr-security-auditor' --repo 'C:/path/to/repo'
```

The auditor checks changed text files for private key headers and plain HTTP
URLs. It compares the working tree with `HEAD` by default, includes non-ignored
untracked files, and accepts `--base <ref>` for reviews against another commit.
Type `approve` to emit the Markdown report to stdout or `reject` to suppress it.
