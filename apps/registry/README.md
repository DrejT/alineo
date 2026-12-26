# @alineo-labs/registry

Curated `AgentSpec` examples for `bunx alineo-cli add`, deployed to [registry.alineo.tech](https://registry.alineo.tech).

## Marketplace and PR Security Auditor

`/marketplace/` lists the same files as `/agents/index.json`. Each detail page shows the
tool policy declared in the downloadable AgentSpec and the SHA-256 of the served file.
To start a downloaded spec in OpenSandbox, use `bunx alineo-cli start ./pr-security-auditor.json`.

For an approval-managed review, start a local alineod with OpenSandbox configured for
credential injection (`egress.mode = "dns+nft"`). Set `GEMINI_API_KEY` in the daemon's
environment before starting it. The auditor uses the existing Pi permission gate and
credential proxy. The key is injected at the configured Google host, and Google Gemini
receives the supplied diff. Submit only a redacted diff you are authorized to send.
The daemon's normal sandbox and network policy applies to the agent.

With the registry at `http://127.0.0.1:4321` and alineod at `http://127.0.0.1:4600`,
run the following in PowerShell from the repo to review. Change `origin/main` to the PR's
base ref if needed. These commands use committed changes from the merge base to HEAD.

```powershell
$registry = 'http://127.0.0.1:4321'
$daemon = 'http://127.0.0.1:4600'
$headers = @{}
if ($env:ALINEOD_AUTH_TOKEN) {
  $headers.Authorization = "Bearer $env:ALINEOD_AUTH_TOKEN"
}
$spec = Invoke-RestMethod "$registry/agents/pr-security-auditor.json"
$patchLines = git diff --no-ext-diff --no-textconv 'origin/main...HEAD' --
if ($LASTEXITCODE -ne 0 -or -not $patchLines) { throw 'Expected a nonempty PR diff.' }
$patch = $patchLines -join "`n"
```

Review and redact `$patch` before submitting it. Then create the run:

```powershell
$prompt = "Read /workspace/pr-review-guide.md using the read tool before reviewing the diff. " +
          "If that read is rejected, stop the review. Return a Markdown findings report.`n`n" + $patch
$body = @{ spec = $spec; prompt = $prompt } | ConvertTo-Json -Depth 20
$audit = Invoke-RestMethod "$daemon/runs" -Method Post -ContentType 'application/json' -Headers $headers -Body $body
$audit
$curlHeaders = @()
if ($headers.Authorization) { $curlHeaders = @('-H', "Authorization: $($headers.Authorization)") }
curl.exe -N @curlHeaders "$daemon/runs/$($audit.runId)/events"
```

Keep the event stream open to see the report deltas. When `permission.requested` appears,
confirm its target is `/workspace/pr-review-guide.md`. In another PowerShell window,
answer the event using its `agentId` and `requestId`. Copy the daemon URL and headers
from the first window if it uses authentication.

```powershell
$daemon = 'http://127.0.0.1:4600'
$headers = @{}
if ($env:ALINEOD_AUTH_TOKEN) {
  $headers.Authorization = "Bearer $env:ALINEOD_AUTH_TOKEN"
}
$agentId = '<agentId from permission.requested>'
$requestId = '<requestId from permission.requested>'
$decision = @{ requestId = $requestId; decision = @{ kind = 'once' } } | ConvertTo-Json
Invoke-RestMethod "$daemon/agents/$agentId/permission" -Method Post -ContentType 'application/json' -Headers $headers -Body $decision
```

To decline the read, use `kind = 'reject'` and optionally set `feedback` in the decision.
The approval controls the sandbox tool call. The review input is part of the model prompt,
so redact it before creating the run. When finished, stop the run with
`DELETE /runs/<runId>`. See the [alineod HTTP API](https://docs.alineo.tech/docs/alineod/api-reference/http-api)
for event and permission endpoint details.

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
