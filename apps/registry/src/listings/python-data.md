---
useCases:
  - Quick analysis of a CSV or a JSON file
  - Summary statistics, group-bys and joins with pandas
  - Trying an analysis without installing Python packages on your machine
---

A Pi agent with Python 3, pandas and numpy ready in the sandbox. Ask it a question about data, and it writes and runs the Python to answer it.

## How it works

1. **The setup step installs pandas and numpy.** alineo runs it once and saves the sandbox as a snapshot. Later runs start from that snapshot, so they do not install anything again.
2. **The agent writes and runs code.** It uses the shell to run Python, reads the output, and explains the result.

## What to change

Add the packages you use to the setup step, such as `matplotlib` or `polars`. Give it more memory in `resources` for larger files.

## Limits

- It has no tool policy, so the harness's default tools apply, including the shell. The sandbox is the boundary.
- Files you want it to read must get into the sandbox: by a URL it can download, or by a setup step.
