# apps

Deployable sites for alineo, separate from the publishable SDK packages in `packages/`.

| App                          | Description                                                                                                | Stack              | Deploy                               |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------ | ------------------------------------ |
| [`docs`](docs)               | Documentation site ([docs.alineo.tech](https://docs.alineo.tech))                                          | Next.js + Fumadocs | Cloudflare Pages (`alineo-docs`)     |
| [`marketplace`](marketplace) | Curated `AgentSpec` examples for `alineo add` ([marketplace.alineo.tech](https://marketplace.alineo.tech)) | Astro              | Cloudflare Pages (`alineo-registry`) |

## Commands

Each app is run from its own directory:

```bash
cd apps/<app> && bun run dev      # start dev server
cd apps/<app> && bun run build    # production build
cd apps/<app> && bun run deploy   # build + wrangler pages deploy
```

## Registry structure

`apps/marketplace/public/agents/*.json` holds the example `AgentSpec` files served at `marketplace.alineo.tech/agents/*.json`. The JSON Schema for `AgentSpec` lives at `apps/marketplace/public/spec/agent.json`, served at `marketplace.alineo.tech/spec/agent.json`.
