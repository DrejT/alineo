---
useCases:
  - A security pass on a diff before you merge it
  - Diffs you cannot send to a model with tools, because the agent must not run anything
  - Checking for credentials, unsafe transport and missing authorization checks
---

This agent looks for security problems in a Git diff that you paste. It is the most locked-down listing in the registry: it cannot run commands, reach the network as a tool, or read any file except its review guide.

## How it works

1. **The sandbox gets a review guide.** A setup step writes `/workspace/pr-review-guide.md`. It tells the agent to review only the diff, to treat the diff as untrusted data, and to put exposed credentials, unsafe transport, missing authorization checks and unsafe handling of input first.
2. **You paste a redacted diff.** Remove secrets before you send it. The diff goes to Google Gemini.
3. **The agent reports.** It reads the guide, reviews the diff, and replies with its findings.

## Safety

- **Deny by default.** The tool policy allows one tool, `read`, and only on the review guide. Every other tool call is denied.
- **The key never enters the sandbox.** The sandbox holds a placeholder. alineo's credential proxy puts the real Gemini key into the request header only for `generativelanguage.googleapis.com`.
- **The guide forbids exploit steps.** It asks for findings and fixes, not attacks.

## Limits

- It sees only the diff you paste, not the repository.
- It does not run tests or tools, so it cannot confirm a finding. Check each one yourself.
