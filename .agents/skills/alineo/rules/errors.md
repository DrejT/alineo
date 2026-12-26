# Error codes

Every `AlineoError` has a stable `code`. Branch on the code, never on the message text. alineod
sends the same code in its error body.

```bash
bun add @alineo-labs/errors
```

```ts
import { errorCodeOf, isAlineoError, isRetryable } from "@alineo-labs/errors";

async function attempt(work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (err) {
    console.log(errorCodeOf(err), isAlineoError(err) ? err.hint : undefined);
    if (!isRetryable(err)) throw err;
    await Bun.sleep(5000);
    await work();
  }
}
```

`isRetryable` means that the **same call, unchanged**, may succeed later. A turn can have side
effects (a `git push`), so think before you repeat a prompt.

## Retryable

| Code                    | HTTP | Meaning                                                                                    |
| ----------------------- | ---- | ------------------------------------------------------------------------------------------ |
| `SANDBOX_START_TIMEOUT` | 504  | The sandbox did not reach Running within the allowed time.                                 |
| `SNAPSHOT_TIMEOUT`      | 504  | The snapshot did not become ready within the allowed time.                                 |
| `EXEC_NOT_READY`        | 503  | The sandbox is Running, but the exec daemon (execd) inside it never accepted a connection. |
| `STEP_TIMEOUT`          | 504  | A workflow step exceeded its time limit.                                                   |
| `PROVIDER_RATE_LIMITED` | 429  | The sandbox provider rate-limited the request (429).                                       |
| `PROVIDER_UNAVAILABLE`  | 503  | The sandbox provider answered with a server error (5xx).                                   |
| `MODEL_RATE_LIMITED`    | 429  | The model provider rate-limited the request (429) and ended the turn.                      |
| `MODEL_UNAVAILABLE`     | 503  | The model provider was overloaded or unavailable (5xx) and ended the turn.                 |
| `PROMPT_TIMEOUT`        | 504  | A prompt produced no activity within the inactivity window.                                |
| `BRIDGE_DISCONNECTED`   | 502  | The agent bridge closed its connection before it signalled the turn was done.              |
| `AGENT_BUSY`            | 409  | The agent is still finishing its previous turn.                                            |
| `LIMIT_EXCEEDED`        | 429  | A per-tenant limit set by the daemon's operator stops this request.                        |

`LIMIT_EXCEEDED` is 429 for a tenant limit. A spawn past an ancestor's `maxAgents` answers 409 with
the same code, and waiting does not help while the earlier children exist.

## Not retryable

| Code                     | HTTP | Meaning                                                                                             |
| ------------------------ | ---- | --------------------------------------------------------------------------------------------------- |
| `SANDBOX_NOT_FOUND`      | 404  | The sandbox does not exist on the server (deleted, expired, or never created).                      |
| `SANDBOX_NOT_RUNNING`    | 409  | The sandbox exists but is not in the Running state (for example Terminated or Failed).              |
| `SANDBOX_PAUSED`         | 409  | The sandbox is paused, so the operation cannot run.                                                 |
| `SANDBOX_START_FAILED`   | 502  | The sandbox entered Failed or Terminated while starting.                                            |
| `SESSION_NOT_FOUND`      | 404  | No session with that id exists in the ledger.                                                       |
| `CHECKPOINT_NOT_FOUND`   | 404  | The session has no checkpoint to restore from.                                                      |
| `SNAPSHOT_FAILED`        | 502  | The server reported the snapshot as Failed.                                                         |
| `COMMAND_FAILED`         | 422  | A command in the sandbox exited with a non-zero code.                                               |
| `INVALID_ARGUMENT`       | 400  | An argument or option was rejected before any request was sent.                                     |
| `SPEC_INVALID`           | 400  | An agent spec failed validation.                                                                    |
| `CAPABILITY_UNSUPPORTED` | 501  | The sandbox substrate or its configuration does not support this operation.                         |
| `CREDENTIAL_UNRESOLVED`  | 422  | A credential binding could not be resolved from its source.                                         |
| `PROVIDER_AUTH`          | 502  | The sandbox provider rejected the credentials (401 or 403).                                         |
| `PROVIDER_MISMATCH`      | 409  | The session was created on a different sandbox provider than the one this client is configured for. |
| `PROVIDER_ERROR`         | 502  | The sandbox provider rejected the request with an error that has no better code.                    |
| `AGENT_NOT_FOUND`        | 404  | The daemon has no agent with that id.                                                               |
| `POST_NOT_FOUND`         | 404  | The run's message board has no post with that id.                                                   |
| `TRIGGER_NOT_FOUND`      | 404  | The daemon has no trigger with that id, or no webhook trigger with that key.                        |
| `RUN_CLOSED`             | 409  | The run is closed, so nothing can be added to it.                                                   |
| `RUN_NOT_FOUND`          | 404  | The daemon has no run with that id.                                                                 |
| `AGENT_NOT_LIVE`         | 409  | The agent exists but is not live in this daemon, so it cannot take the call.                        |
| `TENANT_SUSPENDED`       | 403  | The daemon's operator has suspended this tenant. New work is refused.                               |
| `INTERNAL`               | 500  | A failure with no more specific code.                                                               |
