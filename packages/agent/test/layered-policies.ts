/**
 * Tool calls under a policy with inherited layers, and the action each must resolve to. Run
 * against both copies of the evaluation: `evaluatePolicy` (permissions.test.ts) and the Pi gate
 * (pi-permission-gate.test.ts), so the two cannot drift apart.
 */
const layer = (over: Record<string, unknown> = {}) => ({
  default: "allow",
  rules: [],
  disabledTools: [],
  restrictToTools: [],
  ...over,
});

const PARENT_ASKS_BASH = layer({ rules: [{ tool: "bash", action: "ask" }] });
const GRANDPARENT_DENIES_RM = layer({ rules: [{ tool: "bash", pattern: "rm *", action: "deny" }] });

export const LAYERED: Array<{
  name: string;
  permissions: Record<string, unknown>;
  tool: string;
  input: Record<string, unknown>;
  expected: "allow" | "ask" | "deny";
}> = [
  {
    name: "a child that allows everything still asks where its parent asks",
    permissions: { default: "allow", inherited: [PARENT_ASKS_BASH] },
    tool: "bash",
    input: { command: "ls" },
    expected: "ask",
  },
  {
    name: "a grandparent's deny holds two levels down",
    permissions: { default: "allow", inherited: [PARENT_ASKS_BASH, GRANDPARENT_DENIES_RM] },
    tool: "bash",
    input: { command: "rm -rf /tmp/x" },
    expected: "deny",
  },
  {
    name: "a child can be stricter than its parent",
    permissions: { default: "deny", inherited: [layer()] },
    tool: "read",
    input: { path: "/etc/hosts" },
    expected: "deny",
  },
  {
    name: "a call every layer allows is allowed",
    permissions: { default: "allow", inherited: [PARENT_ASKS_BASH] },
    tool: "read",
    input: { path: "/etc/hosts" },
    expected: "allow",
  },
  {
    name: "a tool an ancestor disables is denied even when the child allows it",
    permissions: {
      default: "allow",
      rules: [{ tool: "write", action: "allow" }],
      inherited: [layer({ disabledTools: ["write"] })],
    },
    tool: "write",
    input: { path: "/x" },
    expected: "deny",
  },
  {
    name: "classify in a parent still asks for a write the child allows",
    permissions: {
      default: "allow",
      inherited: [layer({ rules: [{ tool: "bash", action: "classify" }] })],
    },
    tool: "bash",
    input: { command: "echo hi > /tmp/x" },
    expected: "ask",
  },
];
