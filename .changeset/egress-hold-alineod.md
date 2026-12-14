---
"alineo": minor
---

`Alineo.start()` takes `egressWebhookUrl`: the egress sidecar's deny webhook goes there instead of a listener the hold gate opens itself, and `EgressApprovalGate.notifyDenied(hostname)` feeds each denied host to the gate. alineod uses it to run specs with `approval: "hold"` credentials: the sidecar reports through the agent API, the hold appears as `permission.requested` (`requestId: "egress:<host>"`, `tool: "network"`), and `POST /agents/:id/permission` answers it with the answerer recorded on `permission.resolved`.
