---
useCases:
  - Checking that alineo, OpenSandbox and your Gemini key work
  - Your first look at how an agent runs in a sandbox
  - A small base to copy when you write your own spec
---

The smallest agent in the registry. It starts a Pi agent on Gemini in a `node:22` sandbox with no setup steps, so it is the fastest way to see that everything works.

## How it works

1. alineo creates a sandbox from the base image, with 1 CPU and 2 GiB of memory.
2. The Pi harness starts with your `GEMINI_API_KEY`.
3. It answers your prompt. The example prompt asks it to say hello and list its working directory.

## What to change

Copy the spec and change `model`, `resources` or the prompt. Add `setup` steps when the agent needs packages or files before it starts: see the Workspace Agent and the Python Data Agent.

## Limits

- It has no tool policy, so the harness's default tools apply, including the shell. The sandbox is the boundary.
