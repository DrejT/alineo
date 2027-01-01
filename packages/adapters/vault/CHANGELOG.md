# @alineo-labs/vault

## 0.4.14

### Patch Changes

- Updated dependencies [9e4a577]
  - @alineo-labs/core@0.9.7

## 0.4.13

### Patch Changes

- @alineo-labs/core@0.9.6

## 0.4.12

### Patch Changes

- @alineo-labs/core@0.9.5

## 0.4.11

### Patch Changes

- @alineo-labs/core@0.9.4

## 0.4.10

### Patch Changes

- @alineo-labs/core@0.9.3

## 0.4.9

### Patch Changes

- @alineo-labs/core@0.9.2

## 0.4.8

### Patch Changes

- @alineo-labs/core@0.9.1

## 0.4.7

### Patch Changes

- Updated dependencies [c4e80b4]
  - @alineo-labs/core@0.9.0

## 0.4.6

### Patch Changes

- @alineo-labs/core@0.8.3

## 0.4.5

### Patch Changes

- Updated dependencies [f82d3a5]
  - @alineo-labs/core@0.8.2

## 0.4.4

### Patch Changes

- @alineo-labs/core@0.8.1

## 0.4.3

### Patch Changes

- e09e5c6: Requests to a server inside a sandbox no longer follow redirects. An agent could replace that server and redirect `readFile()`, or any other call, to an address only the host can reach, or to another sandbox. Such a call now fails. Session and command ids from the sandbox are also escaped before they are used in a URL.
- Updated dependencies [5dfa8b0]
- Updated dependencies [6f4b7c4]
  - @alineo-labs/core@0.8.0

## 0.4.2

### Patch Changes

- @alineo-labs/core@0.7.1

## 0.4.1

### Patch Changes

- f2e3fbe: Support OpenSandbox release-1.3.0.

  - `alineo init` now pins `opensandbox/server`, `opensandbox/execd` and `opensandbox/egress` to `release-1.3.0`. Before, it pulled `opensandbox/server:latest`, so each install could get a different server. An existing install keeps its old images and `server.toml` until you remove the `alineo-opensandbox` container and the `execd_image` and egress `image` lines are updated (or the file is deleted) and you run `alineo init` again.
  - `@alineo-labs/opensandbox`: `CreateSandboxOptions.volumes` mounts a host directory or a `pvc` volume (a Docker named volume or a Kubernetes PVC) into a sandbox. `createSnapshot(sandboxId, { name, mode })` names a snapshot and picks `full` or `rootfsOnly`.
  - `@alineo-labs/opensandbox`: removed `ExecClient.getCommandOutput()`. It called a route that execd does not have, so it always failed.
  - `@alineo-labs/core`: a command stopped by `timeoutMs` reports `killed: true` and `timedOut: true` again on execd `release-1.3.0`, which changed how it reports a timeout.
  - `@alineo-labs/opensandbox`: a sandbox with `credentialProxy` sets `MITM_CA_STABILIZE_WINDOW=2`. execd `release-1.3.0` otherwise waits 15 seconds for the egress CA before it starts (about 3 s to ready before, 18 s after; 7 s with this setting). Set the variable in the sandbox's `env` to use another value.
  - `@alineo-labs/vault`: `credentials.set()` on a new sandbox retries for about 30 seconds, not 4.5, because execd `release-1.3.0` starts later on a sandbox with the credential proxy.
  - On execd `release-1.3.0` an interactive shell (`exec(cmd, { interactive: true })`) has a real terminal type, so its output includes terminal escape sequences (bracketed paste, window title) and the full echo of each typed line.

- Updated dependencies [0d6421a]
- Updated dependencies [b1de24e]
- Updated dependencies [f2e3fbe]
  - @alineo-labs/core@0.7.0

## 0.4.0

### Minor Changes

- d55be76: Core and the SDK now run on a `SandboxProvider`, not on OpenSandbox's HTTP clients.

  - `@alineo-labs/core` no longer imports `@alineo-labs/opensandbox`. `SandboxDeps.control` is
    `SandboxDeps.provider`, and `SandboxDeps.useServerProxy` is gone (it is the provider's own
    setting). `SandboxState` (a string union) replaces OpenSandbox's state enums, and `ExecEvent` replaces `SSEEvent`.
  - `resolveExecClient(control, id, ...)` is replaced by `resolveExecChannel(provider, id)`. The
    provider owns the wait. An `EXEC_NOT_READY` from it is re-thrown as `ExecConnectionError`.
  - `sb.egress.*` and `exec(cmd, { interactive: true })` throw `CAPABILITY_UNSUPPORTED` on a
    provider that has no egress control or no terminal.
  - `Sandbox` takes an optional `provider`. `baseUrl` is optional when one is given. Without it,
    `baseUrl`, `apiKey`, and `useServerProxy` build an `OpenSandboxProvider`, so existing callers
    change nothing.
  - `@alineo-labs/vault` takes any object with a `getEndpoint` (`EndpointSource`), and no longer
    depends on `@alineo-labs/opensandbox`.

### Patch Changes

- Updated dependencies [d55be76]
- Updated dependencies [ed0d9e6]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
- Updated dependencies [d55be76]
  - @alineo-labs/core@0.6.0

## 0.3.3

### Patch Changes

- Updated dependencies [daac497]
- Updated dependencies [79b74cc]
- Updated dependencies [8baafa7]
- Updated dependencies [b9afb28]
- Updated dependencies [e604a70]
- Updated dependencies [5f9c089]
- Updated dependencies [c9c8f2f]
- Updated dependencies [8734d5f]
  - @alineo-labs/core@0.5.0
  - @alineo-labs/opensandbox@0.3.2

## 0.3.2

### Patch Changes

- Updated dependencies [7f0d5c2]
- Updated dependencies [ab58cce]
  - @alineo-labs/core@0.4.2
  - @alineo-labs/opensandbox@0.3.1

## 0.3.1

### Patch Changes

- Updated dependencies [68a30c2]
  - @alineo-labs/core@0.4.1

## 0.3.0

### Minor Changes

- 87a9c39: Credential injection: replace the placeholder `query` / `path` shapes with a working
  `substitution` type.

  `CredentialBinding.injection` (and `AgentSpec.env`'s `CredentialEnvBinding.injection`) is now:

  ```ts
  | { type: "header"; name: string }
  | { type: "substitution"; placeholder: string; in: Array<"path" | "query" | "header" | "body"> }
  ```

  `substitution` maps onto the egress sidecar's real `passthrough` + `substitutions` auth model:
  the sidecar replaces every literal occurrence of `placeholder` in the listed request surfaces
  with the credential value. **The outbound request must already contain `placeholder` verbatim**
  — put it in a base URL, e.g. `https://api.example.com/v1?key=__API_KEY__`. `header` injection
  is unchanged and stays the recommended default.

  **Migration** — the old `{ type: "query"; param }` / `{ type: "path"; segment }` shapes are
  removed (they only ever threw `UnsupportedInjectionError`). Replace
  `{ type: "query"; param: "k" }` with `{ type: "substitution"; placeholder: "__CRED__"; in: ["query"] }`
  and add `?k=__CRED__` to the request. `sb.credentials.listBindings()` is lossy for
  substitution bindings (the vault does not echo `substitutions` back) — `resume()` / `fork()`
  recover the full shape from the ledger instead.

### Patch Changes

- Updated dependencies [87a9c39]
- Updated dependencies [87a9c39]
- Updated dependencies [c4e64df]
  - @alineo-labs/core@0.4.0
  - @alineo-labs/opensandbox@0.3.0

## 0.2.0

### Minor Changes

- f987d00: Credential injection: sandboxes can now register credentials that get injected into outbound
  requests via OpenSandbox's Credential Vault, without the sandbox process ever holding the real
  value.

  - New `@alineo-labs/vault` package — `OpenSandboxCredentialBroker`, the default `CredentialBroker`
    implementation, wired up automatically by `@alineo-labs/sandbox` unless overridden.
  - `@alineo-labs/core`: new `CredentialBroker`/`CredentialBinding`/`CredentialSource` interfaces
    (mirrors `IStorageAdapter`'s shape), `sb.credentials.set()/patch()/remove()/listBindings()` on
    `SandboxHandle`, `SandboxHooks.onCredentialInjected`, and two new `LedgerEvent`s
    (`CredentialBound`/`CredentialRevoked`, binding metadata only — never the credential value).
    `CredentialSource` (`{ type: "env", varName }` vs. `{ type: "external" }`) lets `resume()` and
    `sb.fork()` resolve env-backed credentials automatically; anything else requires an explicit
    `resolveCredential` callback, and both now **throw** rather than silently drop a bound
    credential if one isn't resolvable.
  - `@alineo-labs/opensandbox`: `NetworkPolicy`/`NetworkRule`/`CredentialProxyConfig` types, and
    `networkPolicy`/`credentialProxy` on `CreateSandboxOptions`.
  - `@alineo-labs/sandbox`: `SandboxOptions.networkPolicy`/`credentialProxy`,
    `SandboxClientOptions.credentialBroker`, and `ResumeOptions.resolveCredential`. `sb.fork()`
    now also carries over the parent's own bound credentials to the child automatically (previously
    silently dropped), and takes an optional `{ resolveCredential, credentialProxy }`.
  - `alineo` (agent package): `AgentSpec.env` values can now be a `CredentialEnvBinding`
    (`{ credential, host, injection }`) instead of a plain string — that key never becomes a
    container env var at all; `Alineo.load()`/`.resume()`/`.spawn()` register it with the broker
    instead (including for a spawned child's own newly-declared bindings, previously dropped).
  - `alineo-cli`: `alineo init` now configures `[egress]` (`opensandbox/egress:v1.1.7`,
    `mode = "dns+nft"`) in the generated local server config by default — inert for any sandbox
    that doesn't request `networkPolicy`, but required before `credentialProxy: true` works at all
    against a fresh `alineo init` server.

  See `plans/credential-injection.md` for the full design (issue #203). Verified end-to-end against
  a live `opensandbox/server:latest` + `opensandbox/egress:v1.1.7`: registration, transparent
  injection, revocation, and `fork()` credential carrying. Two known limitations, both from the
  real Credential Vault API rather than this package: only `{ type: "header" }` credential bindings
  are supported for now (`query`/`path` injection has no direct equivalent in the sidecar's `Auth`
  model), and `OpenSandboxCredentialBroker.patch()` requires both `value` and `binding` together
  (the vault never echoes a credential's value back, so a partial update can't preserve the
  unspecified half).

### Patch Changes

- Updated dependencies [f987d00]
- Updated dependencies [223390e]
- Updated dependencies [84b7862]
  - @alineo-labs/core@0.3.0
  - @alineo-labs/opensandbox@0.2.0
