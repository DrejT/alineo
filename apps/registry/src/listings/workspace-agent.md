---
useCases:
  - Learning how setup steps and snapshots work
  - A base for an agent that needs a project ready before it starts
  - Checking that your setup commands run before you depend on them
---

This listing shows the setup steps of an AgentSpec. Before the agent starts, alineo creates a small Node.js project in `/workspace` and runs it once to check it.

## How it works

1. **The setup steps run in order.** They create `/workspace`, write `package.json` and `index.js`, then run `node index.js` to check the project.
2. **alineo saves a snapshot.** The next run with the same spec starts from the snapshot, so the steps do not run again.
3. **The agent starts in the project.** The example prompt asks it to run the project and explain what it prints.

## What to change

Replace the steps with what your agent needs: clone a repository, install dependencies, write config files. If a step fails, the run stops before the agent starts.

## Limits

- It has no tool policy, so the harness's default tools apply, including the shell. The sandbox is the boundary.
