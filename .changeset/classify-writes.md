---
"alineo": patch
---

The `classify` permission action no longer treats some writing commands as read-only: a redirect of any descriptor to a file (`echo x 2>f`, `>&f`), `git config` with a value, `git branch`/`tag`/`remote`/`reflog`/`symbolic-ref` forms that change the repo, `--output` on a git command, `xxd -r` and `tree -o`.
