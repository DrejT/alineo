---
"alineo": patch
---

The `classify` permission action is stricter. A shell command is no longer read-only when a quote or backslash hides a flag (`find . "-exec" …`), when a variable is set in front of it (`GIT_EXTERNAL_DIFF=rm git diff`), when it names a file in the workspace (`./ls`), or in these forms: `git remote -v add`, `git symbolic-ref -d`, `echo x >&2f`, `tree -ofile`, `file -C -m`, `xxd in out`. The Claude Code gate now treats `Monitor` as `bash`, and reads the path of `NotebookEdit`, so `bash` and `edit` rules apply to them.
