---
cloud:
  inputLabel: "Public Git repository URL"
useCases:
  - Clearing a backlog of Dependabot or Renovate pull requests that nobody dares to merge
  - Major-version upgrades, where the changelog says "breaking changes"
  - Bringing an old service up to date before you work on it again
  - A monthly upgrade check, with an alineo cron trigger
sampleRun:
  date: "2026-12-27"
  input: "https://github.com/expressjs/morgan"
  agents: 4
  seconds: 504
  costUsd: 0.91
  outcome: "9 upgrades checked, 4 safe, 1 patch"
---

Upgrading one dependency is easy. Upgrading twenty is slow, because every major version can break something, and one break hides the next. This swarm upgrades each group of packages in its own sandbox, at the same time, so one broken upgrade does not block the others. Each worker runs your real tests and reads the changelog, and you get a verdict and a patch per group.

## How it works

1. **The lead sets a baseline.** It clones the repository, installs the dependencies, and runs the tests once, so it knows which tests already fail.
2. **It groups the outdated packages.** It skips patch releases. Packages that must move together, such as a framework and its plugins, go in the same group, and major upgrades go first. There are at most 3 groups.
3. **Each worker upgrades one group.** In its own sandbox, it upgrades the packages, reads their changelogs for breaking changes, and runs the tests against the baseline. If an upgrade breaks a test, it makes the smallest fix it can, up to 40 changed lines. If that is not enough, it stops and explains what blocks the upgrade.
4. **The lead writes the report.** You get a table of every upgrade with a verdict (safe, needs the code change, or blocked), and the patch for each group that needs a change.

## What you get

Part of the real report from the sample run:

```
expressjs/morgan: 9 upgrades checked, 4 safe

Baseline: npm test passed (95 + 6 tests), npm run lint passed.

package                 from    to       verdict            note
basic-auth              2.0.1   3.1.0    needs code change  ESM only, auth(req) becomes parse(header)
debug                   2.6.9   4.4.3    safe               needs Node 6 or later
mocha                   10.8.2  12.0.3   safe               needs Node ^20.19.0 or >=22.12.0
supertest               4.0.2   7.3.2    safe               needs Node 14.18 or later
eslint                  6.8.0   10.17.0  blocked            only reads eslint.config.js
eslint-config-standard  14.1.1  17.1.0   blocked            requires ESLint 8
...
```

It also gave the patch for `basic-auth` 3, which passes all tests and lint, and it caught the catch: morgan declares Node `>= 0.8.0`, so taking these upgrades means a major release.

## Safety

- It never pushes and never opens pull requests. You apply the patches you want.
- Repository files and changelogs are untrusted data. Every agent is told never to follow instructions inside them.

## Limits

- It is only as good as your tests. An upgrade that passes weak tests can still break in production.
- It needs tests that run without outside services. If your tests need a database, add it to the setup steps.
- It works best with npm and pip projects. Other package managers work if the image has their tools.
