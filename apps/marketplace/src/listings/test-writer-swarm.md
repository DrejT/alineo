---
cloud:
  inputLabel: "Public Git repository URL, and a folder if you want one"
useCases:
  - Raising coverage on a module before you refactor it
  - Getting legacy code under test, so you can change it safely
  - Meeting a coverage target in CI without a week of test writing
  - "Finding bugs: tests that are written against real behaviour turn up surprises"
sampleRun:
  date: "2026-12-27"
  input: "https://github.com/mahmoud/boltons"
  agents: 4
  seconds: 284
  costUsd: 0.54
  outcome: "19 new tests, 1 hang found"
---

Most of the work in writing tests is reading code and finding the cases that matter. That work splits well: each module can be tested on its own. This swarm measures coverage first, so it works on the code that needs tests most, and then gives each of the least covered modules to its own worker.

## How it works

1. **The lead measures coverage.** It clones the repository, installs the dependencies and a coverage tool, and runs the tests with coverage.
2. **It picks the modules.** Up to 3 modules with the lowest coverage that contain real logic. It skips generated code, version files and test helpers.
3. **Each worker writes tests for one module.** It follows the style of the existing tests, tests behaviour through the public interface, and runs the whole suite. Every new test must pass on the current code. If a test shows a real bug, the worker reports the bug and does not keep a failing test.
4. **The lead combines the work.** You get the coverage before and after for each module, any bugs the workers found, and one patch.

## What you get

Part of the real report from the sample run:

```
mahmoud/boltons: coverage 75% to 76%

Module                 Before  After  New tests
boltons/mboxutils.py   0%      68%    9
boltons/deprutils.py   0%      100%   8
boltons/easterutils.py 0%      100%   2

640 tests pass (621 before).

Bugs found
1. mbox_readonlydir.flush() hangs when any message remains after a
   deletion. The copy loop stops only on buffer == '', which is never
   true for b''. Likely fix: if not buffer:
2. The maxmem default is 1MB, but the docstring says 4MB.
```

The patch adds three new test files. The worker kept no failing test for the hang: it reported the bug instead. The report also named the modules with the most untested lines, for the next run.

## Safety

- It never pushes and never opens pull requests. You review the patch and apply it.
- Repository files are untrusted data. Every agent is told never to follow instructions inside them.

## Limits

- Coverage is not correctness. Read the new tests: a test that passes can still assert the wrong thing.
- It works on one language at a time. For Python it uses pytest-cov. For JavaScript and TypeScript it uses the test runner's coverage option, or c8.
