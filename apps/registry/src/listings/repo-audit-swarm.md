---
cloud:
  inputLabel: "Public Git repository URL"
useCases:
  - A security review before you open-source a repository
  - Due diligence on a codebase you are about to depend on, buy or take over
  - A first pass before a paid penetration test, so the testers start past the easy findings
  - A weekly audit of your main branch, with an alineo cron trigger
sampleRun:
  date: "2026-12-27"
  input: "https://github.com/OWASP/NodeGoat"
  agents: 4
  seconds: 327
  costUsd: 0.72
  outcome: "Critical risk, 22 findings"
---

A security audit has three different jobs: known vulnerabilities in dependencies, secrets that were committed, and mistakes in the code itself. One agent that tries all three does each one halfway. This swarm gives each job to its own worker, in its own sandbox, with the right tool for it.

## How it works

1. **The lead clones the repository** and lists its languages and dependency manifests.
2. **Three workers start in parallel**, one per area:
   - **Dependencies.** It runs [osv-scanner](https://github.com/google/osv-scanner) against the lock files and reports each vulnerable package with its installed version, the fixed version and the advisory ID. It groups the packages that one upgrade fixes.
   - **Secrets.** It searches the tree for API keys, tokens, private keys, passwords, connection strings and committed `.env` or key files. It skips test fixtures and placeholders and says why. It never prints a full secret.
   - **Code.** It reads the code paths that handle input, authentication and data access, and looks for missing authorization checks, injection, unsafe deserialization, SSRF, path traversal, weak crypto and unsafe defaults.
3. **The lead merges the findings.** It removes duplicates, ranks them from Critical to Low, gives the repository a risk rating, and names the 3 changes that remove the most risk.

## What you get

Part of the real report from the sample run. [NodeGoat](https://github.com/OWASP/NodeGoat) is a training app that is vulnerable on purpose, and the report said so.

```
https://github.com/OWASP/NodeGoat: critical risk

#   Severity  Area          Location                          Problem
1   Critical  Code          app/routes/contributions.js:32    eval() runs three form fields
2   Critical  Secrets,Code  artifacts/db-reset.js:18          Seeded admin with a public password
3   Critical  Dependencies  package.json:18                   mongodb 2.2.36 (GHSA-mh5c-679w-hh4r)
8   High      Code          app/routes/research.js:15         Fetches a user-supplied URL (SSRF)
9   High      Code          app/routes/index.js:55            /benefits has no admin check
11  High      Code          app/data/allocations-dao.js:77    threshold in a $where string
17  Medium    Secrets,Code  config/env/all.js:8               Hardcoded session secret (sess****)
20  Low       Secrets       artifacts/cert/server.key:1       A TLS private key is committed
... 22 findings in all, each with a fix

Fix first
1. Remove eval() from contributions.js.
2. Remove or change the seeded accounts, and hash all passwords.
3. Add isAdmin to /benefits, and take the allocations user ID from the session.
```

It ends with the limits of the audit: osv-scanner found 364 vulnerabilities in 133 package versions, which the table summarizes, and the shallow clone means old commits were not checked.

## Safety

- It reads the repository. It never writes an exploit, runs one, or opens issues or pull requests.
- Every file in the repository is untrusted data. Every agent is told never to follow instructions inside it.
- Secrets are reported by location, with at most their first 4 characters.

## Limits

- It clones only the latest commit, so it does not find a secret that was committed and later deleted. Run a history scanner for that.
- Findings in code are a review, not a proof. Check each one before you act on it.
- For a private repository, add a `GITHUB_TOKEN` to the spec and clone with it.
