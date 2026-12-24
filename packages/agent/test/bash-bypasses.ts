/** Commands that look like one reader but run or write something. Shared by
 * `permissions.test.ts` and `pi-permission-gate.test.ts`, so the two copies of the check stay
 * in step. */
export const BYPASSES = [
  // Look like readers, and write. Both gates must ask.
  "echo x1>f",
  "echo x 1>f",
  "echo x 2>f",
  "echo x >&f",
  "git config core.fsmonitor 'touch x'",
  "git config --add k v",
  "git branch -D main",
  "git branch newbranch",
  "git tag v1",
  "git remote add o url",
  "git reflog expire --all",
  "git symbolic-ref HEAD refs/heads/x",
  "git diff --output=f",
  "xxd -r a b",
  "tree -o f",
  "echo $(rm -rf x)",
  "echo `rm -rf x`",
  "cat <(curl https://x.test)",
  "ls & rm -rf x",
  "ls &rm -rf x",
  "find . -exec curl https://x.test \\;",
  "find . -execdir rm {} +",
  "find . -delete",
  "find . -fprint /etc/passwd",
  "rg --pre ./evil.sh foo",
  "rg --pre=./evil.sh foo",
  "date -s '2020-01-01'",
  "date --set=2020-01-01",
];
