---
"@alineo-labs/opensandbox": minor
"@alineo-labs/core": patch
"alineo-cli": patch
---

Support OpenSandbox release-1.3.0.

- `alineo init` now pins `opensandbox/server`, `opensandbox/execd` and `opensandbox/egress` to `release-1.3.0`. Before, it pulled `opensandbox/server:latest`, so each install could get a different server. An existing install keeps its old images and `server.toml` until you remove the `alineo-opensandbox` container and the `execd_image` and egress `image` lines are updated (or the file is deleted) and you run `alineo init` again.
- `@alineo-labs/opensandbox`: `CreateSandboxOptions.volumes` mounts a host directory or a `pvc` volume (a Docker named volume or a Kubernetes PVC) into a sandbox. `createSnapshot(sandboxId, { name, mode })` names a snapshot and picks `full` or `rootfsOnly`.
- `@alineo-labs/opensandbox`: removed `ExecClient.getCommandOutput()`. It called a route that execd does not have, so it always failed.
- `@alineo-labs/core`: a command stopped by `timeoutMs` reports `killed: true` and `timedOut: true` again on execd `release-1.3.0`, which changed how it reports a timeout.
