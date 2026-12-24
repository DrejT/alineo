import { BYPASSES } from "./bash-bypasses";
import { describe, it, expect } from "bun:test";
import { LAYERED } from "./layered-policies";
import {
  narrowPermissions,
  toolAllowed,
  normalizePermissions,
  evaluatePolicy,
  isReadOnlyBashCommand,
  READ_ONLY_TOOLS,
} from "../src/permissions";

describe("normalizePermissions", () => {
  it("returns undefined for unset or 'auto' (no gate)", () => {
    expect(normalizePermissions(undefined)).toBeUndefined();
    expect(normalizePermissions("auto")).toBeUndefined();
  });

  it("'ask' → default ask, no rules", () => {
    expect(normalizePermissions("ask")).toEqual({
      default: "ask",
      rules: [],
      disabledTools: [],
      restrictToTools: [],
    });
  });

  it("'readonly' → ask by default, allow the read tools, classify bash, restrict the toolset", () => {
    const p = normalizePermissions("readonly");
    expect(p?.default).toBe("ask");
    expect(p?.restrictToTools.slice().sort()).toEqual([...READ_ONLY_TOOLS].sort());
    expect(
      p?.rules
        .filter((r) => r.action === "allow")
        .map((r) => r.tool)
        .sort(),
    ).toEqual([...READ_ONLY_TOOLS].sort());
    expect(p?.rules.some((r) => r.tool === "bash" && r.action === "classify")).toBe(true);
  });

  it("fills defaults on a partial policy object", () => {
    expect(normalizePermissions({ rules: [{ tool: "bash", action: "deny" }] })).toEqual({
      default: "ask",
      rules: [{ tool: "bash", action: "deny" }],
      disabledTools: [],
      restrictToTools: [],
    });
  });

  it("keeps an explicit default, disabledTools, and restrictToTools", () => {
    const p = normalizePermissions({
      default: "allow",
      disabledTools: ["bash"],
      restrictToTools: ["read", "grep"],
    });
    expect(p).toEqual({
      default: "allow",
      rules: [],
      disabledTools: ["bash"],
      restrictToTools: ["read", "grep"],
    });
  });
});

describe("evaluatePolicy", () => {
  const P = (over: Partial<ReturnType<typeof normalizePermissions>> = {}) => ({
    default: "ask" as const,
    rules: [],
    disabledTools: [],
    restrictToTools: [],
    ...over,
  });

  it("falls back to the policy default when nothing matches", () => {
    expect(evaluatePolicy(P(), "bash", "ls").action).toBe("ask");
    expect(evaluatePolicy(P({ default: "allow" }), "bash", "ls").action).toBe("allow");
  });

  it("matches a rule by tool name", () => {
    const p = P({ rules: [{ tool: "read", action: "allow" }] });
    expect(evaluatePolicy(p, "read", "/etc/hosts").action).toBe("allow");
    expect(evaluatePolicy(p, "write", "/etc/hosts").action).toBe("ask");
  });

  it("last matching rule wins", () => {
    const p = P({
      rules: [
        { tool: "bash", action: "deny" },
        { tool: "bash", pattern: "git *", action: "allow" },
      ],
    });
    expect(evaluatePolicy(p, "bash", "git status").action).toBe("allow");
    expect(evaluatePolicy(p, "bash", "rm -rf /").action).toBe("deny");
  });

  it("anchors glob patterns, supports * and ?", () => {
    const p = P({ rules: [{ tool: "bash", pattern: "rm -rf *", action: "deny" }] });
    expect(evaluatePolicy(p, "bash", "rm -rf node_modules").action).toBe("deny");
    expect(evaluatePolicy(p, "bash", "echo rm -rf x").action).toBe("ask"); // not anchored → no match
  });

  it("substring match via *pattern*", () => {
    const p = P({ rules: [{ tool: "bash", pattern: "*sudo*", action: "deny" }] });
    expect(evaluatePolicy(p, "bash", "echo x && sudo rm").action).toBe("deny");
  });

  it("tool globs work too", () => {
    const p = P({ rules: [{ tool: "*", action: "allow" }] });
    expect(evaluatePolicy(p, "anything", "").action).toBe("allow");
  });

  it("disabledTools short-circuits to deny regardless of rules", () => {
    const p = P({ disabledTools: ["bash"], rules: [{ tool: "bash", action: "allow" }] });
    expect(evaluatePolicy(p, "bash", "ls").action).toBe("deny");
  });

  it("returns the matched rule (for rate_limit bookkeeping)", () => {
    const rule = {
      tool: "bash",
      action: "rate_limit" as const,
      limit: { count: 3, windowMs: 1000 },
    };
    expect(evaluatePolicy(P({ rules: [rule] }), "bash", "x").rule).toEqual(rule);
  });

  it("'classify' resolves to allow for a read-only bash command, ask otherwise", () => {
    const p = P({ rules: [{ tool: "bash", action: "classify" }] });
    expect(evaluatePolicy(p, "bash", "ls -la && cat README.md").action).toBe("allow");
    expect(evaluatePolicy(p, "bash", "git status").action).toBe("allow");
    expect(evaluatePolicy(p, "bash", "rm -rf build").action).toBe("ask");
    expect(evaluatePolicy(p, "bash", "echo hi > out.txt").action).toBe("ask");
  });

  it("'classify' on a non-bash tool just asks", () => {
    const p = P({ rules: [{ tool: "write", action: "classify" }] });
    expect(evaluatePolicy(p, "write", "/tmp/x").action).toBe("ask");
  });
});

describe("evaluatePolicy with inherited layers", () => {
  for (const c of LAYERED) {
    it(c.name, () => {
      const policy = normalizePermissions(c.permissions as never)!;
      const target = String(c.input.command ?? c.input.path ?? "");
      const { action } = evaluatePolicy(policy, c.tool, target);
      expect(action).toBe(c.expected);
    });
  }

  it("between two rate limits, the lower rate wins", () => {
    const policy = normalizePermissions({
      default: "allow",
      rules: [{ tool: "bash", action: "rate_limit", limit: { count: 100, windowMs: 1000 } }],
      inherited: [
        {
          default: "allow",
          rules: [{ tool: "bash", action: "rate_limit", limit: { count: 1, windowMs: 1000 } }],
          disabledTools: [],
          restrictToTools: [],
        },
      ],
    })!;
    const { action, rule } = evaluatePolicy(policy, "bash", "ls");
    expect(action).toBe("rate_limit");
    expect(rule?.limit?.count).toBe(1);
  });
});

describe("toolAllowed", () => {
  it("needs every layer's toolset to admit the tool", () => {
    const policy = normalizePermissions({
      default: "allow",
      restrictToTools: ["read", "bash"],
      inherited: [
        { default: "allow", rules: [], disabledTools: ["bash"], restrictToTools: [] },
        { default: "allow", rules: [], disabledTools: [], restrictToTools: ["read", "grep"] },
      ],
    })!;
    expect(toolAllowed(policy, "read")).toBe(true);
    expect(toolAllowed(policy, "bash")).toBe(false);
    expect(toolAllowed(policy, "grep")).toBe(false);
  });
});

describe("narrowPermissions", () => {
  const ask = { default: "ask" as const, rules: [], disabledTools: [], restrictToTools: [] };

  it("adds the parent's policy as the child's nearest inherited layer", () => {
    expect(narrowPermissions("ask", { default: "allow" })).toEqual({
      default: "allow",
      rules: [],
      disabledTools: [],
      restrictToTools: [],
      inherited: [ask],
    });
  });

  it("carries the parent's own chain after it, nearest first", () => {
    const parent = { default: "allow" as const, inherited: [ask] };
    const narrowed = narrowPermissions(parent, "auto") as { inherited: unknown[] };
    expect(narrowed.inherited).toEqual([
      { default: "allow", rules: [], disabledTools: [], restrictToTools: [] },
      ask,
    ]);
  });

  it("replaces a chain the child spec brings, so a layer cannot be dropped", () => {
    const forged = { default: "allow" as const, inherited: [] };
    expect((narrowPermissions("readonly", forged) as { inherited: unknown[] }).inherited).toEqual([
      normalizePermissions("readonly"),
    ]);
  });

  it("gives a child with no policy an allow-all layer under a parent that has one", () => {
    const narrowed = normalizePermissions(narrowPermissions("ask", undefined))!;
    expect(evaluatePolicy(narrowed, "write", "/x").action).toBe("ask");
  });

  it("changes nothing when the parent has no policy", () => {
    expect(narrowPermissions(undefined, "ask")).toBe("ask");
    expect(narrowPermissions("auto", undefined)).toBeUndefined();
  });

  it("is idempotent against the same parent", () => {
    const once = narrowPermissions("ask", "readonly");
    expect(narrowPermissions("ask", once)).toEqual(once);
  });
});

describe("isReadOnlyBashCommand: commands that look like readers and write", () => {
  it.each([
    "echo x1>f",
    "echo x 1>f",
    "echo x 2>f",
    "echo x >&f",
    "echo x > out.txt",
    "git config core.fsmonitor 'touch x'",
    "git config --add k v",
    "git config",
    "git branch -D main",
    "git branch newbranch",
    "git tag v1",
    "git remote add o url",
    "git reflog expire --all",
    "git symbolic-ref HEAD refs/heads/x",
    "git diff --output=f",
    "git log --output f",
    "xxd -r a b",
    "tree -o f",
  ])("asks for %s", (cmd) => {
    expect(isReadOnlyBashCommand(cmd)).toBe(false);
  });

  it.each([
    "git config --get user.name",
    "git config --list",
    "git branch",
    "git branch -a",
    "git branch --show-current",
    "git tag",
    "git tag -l",
    "git remote -v",
    "git reflog",
    "git symbolic-ref HEAD",
    "echo x > /dev/null",
    "ls 2>/dev/null",
    "ls 2>&1",
    "echo x >&2",
  ])("still allows %s", (cmd) => {
    expect(isReadOnlyBashCommand(cmd)).toBe(true);
  });
});

describe("isReadOnlyBashCommand", () => {
  it("recognises pure readers and pipelines of them", () => {
    expect(isReadOnlyBashCommand("ls")).toBe(true);
    expect(isReadOnlyBashCommand("cat a.txt | grep foo | wc -l")).toBe(true);
    expect(isReadOnlyBashCommand("git log --oneline -5 && git diff")).toBe(true);
    // A variable in front can change what runs (`GIT_EXTERNAL_DIFF=rm git diff`), so it needs a human.
    expect(isReadOnlyBashCommand("FOO=bar env")).toBe(false);
    expect(isReadOnlyBashCommand('/bin/ls "a b"')).toBe(true);
    expect(isReadOnlyBashCommand('grep -rn "foo" src')).toBe(true);
    expect(isReadOnlyBashCommand("timeout 5 grep -r foo .")).toBe(true);
  });

  it("flags writers, redirects, unknowns", () => {
    expect(isReadOnlyBashCommand("rm file")).toBe(false);
    expect(isReadOnlyBashCommand("echo hi > f")).toBe(false);
    expect(isReadOnlyBashCommand("cat a && npm install")).toBe(false);
    expect(isReadOnlyBashCommand("git push")).toBe(false);
    expect(isReadOnlyBashCommand("curl https://x.test")).toBe(false);
    expect(isReadOnlyBashCommand("")).toBe(false);
  });

  it("allows benign stderr redirects", () => {
    expect(isReadOnlyBashCommand("grep foo bar 2>/dev/null")).toBe(true);
    expect(isReadOnlyBashCommand("ls 2>&1")).toBe(true);
    expect(isReadOnlyBashCommand("ls &>/dev/null")).toBe(false); // &> writes a file
  });

  it("flags a second command hidden inside a reader", () => {
    for (const command of BYPASSES) expect(isReadOnlyBashCommand(command)).toBe(false);
  });

  it("still allows the safe forms of the readers it now inspects", () => {
    expect(isReadOnlyBashCommand("find . -name '*.ts' -type f")).toBe(true);
    expect(isReadOnlyBashCommand("rg --pretty foo")).toBe(true);
    expect(isReadOnlyBashCommand("date -u")).toBe(true);
    expect(isReadOnlyBashCommand("echo $HOME")).toBe(true);
  });
});
