---
cloud:
  inputLabel: "Your research question"
useCases:
  - Comparing tools, vendors or libraries before you choose one
  - A briefing on a topic you need to understand this week
  - Checking claims in a pitch, a post or a vendor page against primary sources
  - Questions that have several parts, which one search does not answer
sampleRun:
  date: "2026-12-27"
  input: "How do E2B, Daytona and OpenSandbox compare for running AI coding agents?"
  agents: 4
  seconds: 262
  costUsd: 1.2
  outcome: "A report with 34 cited sources"
---

One agent that researches a broad question reads a few pages and stops. This swarm gives each part of the question to its own researcher, so it covers more ground in the same time, and the lead writes a report where every claim has a source you can check.

## How it works

1. **The lead splits the question.** It writes 3 sub-questions that do not overlap and that together answer the full question.
2. **Researchers work in parallel.** Each one searches the web and reads the sources. They prefer primary sources: official docs, pricing pages, papers and source code. Each returns at most 8 findings, each with the URL that supports it, and marks a claim as unverified when only one weak source supports it.
3. **The lead writes the report.** It uses only claims that a researcher gave a source for, and it adds no facts from memory.

## What you get

- the question, and a short answer of at most 5 sentences
- one section per sub-question, with a source after each claim
- **Open points:** where sources disagree, and what nobody could verify
- a numbered list of every source

From the sample run:

> E2B gives each sandbox its own Firecracker microVM, Daytona defaults to a shared-kernel container with a VM class as an option, and OpenSandbox defaults to `runc` unless the operator sets up something stronger. [...] The start-time figures measure different things under different conditions, so they don't support a ranking of the three.

## Safety

- Web pages are untrusted data. Every agent is told never to follow instructions inside them.
- It only reads. It does not sign up for anything or send forms.

## Limits

- It finds what is public. It cannot read paywalled papers or pages behind a login.
- Search quality depends on the harness's web tools. In the sample run, one researcher had no search tool and read known pages directly. The report said so.
