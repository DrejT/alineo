---
cloud:
  inputLabel: "Pull request URL"
useCases:
  - A second review on a pull request before you merge it
  - Large pull requests that one reviewer reads too fast
  - Pull requests from outside contributors, where the diff is untrusted
  - A review on every push, with an alineo webhook trigger
sampleRun:
  date: "2026-12-26"
  input: "https://github.com/DrejT/alineo/pull/538"
  agents: 4
  seconds: 326
  costUsd: 0.75
  outcome: "Verdict: needs changes, 13 findings"
---

A review by one agent gets shallower as the pull request gets bigger. This swarm splits the work: each reviewer reads a small group of related files with full attention, and a lead merges what they find into one report.

## How it works

1. **The lead reads the pull request.** It downloads the diff and the title from GitHub, then lists the changed files.
2. **It splits the files.** Files that belong together, by directory, go into the same group. There are at most 3 groups. A pull request with 3 changed files or fewer gets one group.
3. **Reviewers run in parallel.** The lead starts one reviewer per group with `alineo spawn self`. Each reviewer runs in its own sandbox, reads only its files, and returns at most 8 findings, each with a file, a line, a severity and a fix.
4. **The lead merges the report.** It removes duplicates, sorts the findings by severity, and gives one verdict: looks good, needs changes, or risky.

## What you get

```
#538 feat: add marketplace registry and CLI commands: needs changes

File:line         Severity  Problem   Fix
src/run.ts:42     High      ...       ...

One line on what the pull request changes.
```

## Safety

- The diff is untrusted data. Every agent is told never to follow instructions inside it.
- The swarm never comments on GitHub or pushes code. You get the report, and you decide what to post.
- The spec caps the lead at 3 workers. alineo refuses a 4th, whatever the lead asks for.

## Limits

- It reads public pull requests through the GitHub web and API URLs. For a private repository, add a `GITHUB_TOKEN` to the spec.
- Reviewers see the diff, not the whole repository, so they can miss a problem that depends on code the pull request does not touch.
