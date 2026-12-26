type Listing = {
  slug: string;
  name: string;
  title: string;
  description: string;
  category: string;
  tier: "Verified" | "Community";
  risk: "Low" | "Medium" | "High";
  ollama: boolean;
  manifestPath?: string;
  permissions: {
    filesystem: { path: string; mode: "ro" | "rw" }[];
    network: string[];
    mcp: string[];
    gates: string[];
  };
};

export const listings: Listing[] = [
  {
    slug: "pr-security-auditor",
    name: "@alineo/pr-security-auditor",
    title: "PR Security Auditor",
    description: "Check changed Git files for private key headers and plain HTTP URLs, then approve the report.",
    category: "Security",
    tier: "Verified",
    risk: "Medium",
    ollama: false,
    manifestPath: "/swarms/alineo/pr-security-auditor/1.0.0/swarm.json",
    permissions: {
      filesystem: [{ path: "./", mode: "ro" }],
      network: [],
      mcp: [],
      gates: ["Approve findings before generating the report"],
    },
  },
  {
    slug: "test-planner",
    name: "@community/test-planner",
    title: "Test Planner",
    description: "Turn a change summary into a focused test plan with edge cases and regression checks.",
    category: "Engineering",
    tier: "Community",
    risk: "Low",
    ollama: true,
    permissions: { filesystem: [], network: [], mcp: [], gates: [] },
  },
  {
    slug: "release-brief",
    name: "@community/release-brief",
    title: "Release Brief",
    description: "Draft release notes from GitHub milestones, issues, and merged pull requests.",
    category: "Productivity",
    tier: "Community",
    risk: "Medium",
    ollama: false,
    permissions: {
      filesystem: [],
      network: ["api.github.com"],
      mcp: ["GitHub MCP (read issues and pull requests)"],
      gates: [],
    },
  },
];

export function capabilities(listing: Listing): string[] {
  const { filesystem, mcp } = listing.permissions;
  return [
    ...(listing.ollama ? ["Works with Ollama"] : []),
    ...(filesystem.length && filesystem.every(({ mode }) => mode === "ro") ? ["Read-Only"] : []),
    ...(mcp.some((server) => server.startsWith("GitHub MCP")) ? ["Requires GitHub MCP"] : []),
  ];
}
