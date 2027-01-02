/**
 * The Pi version that `alineo init` pins in the Pi agents it writes, so that the providers below
 * are the ones that Pi reads keys for. NVIDIA is the exception: it pins 1.2.0 (see CLAUDE.md).
 */
export const PI_INIT_VERSION = "1.12.0";

/**
 * Providers that Pi 1.12.0 takes an API key for from one environment variable, from the
 * `envMap` in earendil-works/pi's `packages/ai/src/env-api-keys.ts` at `v1.12.0`. `alineo init`
 * offers these under "Other provider".
 *
 * Left out, because one key is not enough: `anthropic`, `google` and `nvidia` (init has its own
 * entries for them), `google-vertex` (needs a project and a location, or a credentials file),
 * `azure` (needs an endpoint) and the two Cloudflare providers (need an account id).
 * Where Pi reads more than one variable for a provider, this lists the first one.
 */
export const PI_PROVIDER_KEYS: readonly { provider: string; env: string }[] = [
  { provider: "openai", env: "OPENAI_API_KEY" },
  { provider: "openrouter", env: "OPENROUTER_API_KEY" },
  { provider: "deepseek", env: "DEEPSEEK_API_KEY" },
  { provider: "mistral", env: "MISTRAL_API_KEY" },
  { provider: "groq", env: "GROQ_API_KEY" },
  { provider: "cerebras", env: "CEREBRAS_API_KEY" },
  { provider: "xai", env: "XAI_API_KEY" },
  { provider: "meta", env: "META_API_KEY" },
  { provider: "vercel-ai-gateway", env: "AI_GATEWAY_API_KEY" },
  { provider: "huggingface", env: "HF_TOKEN" },
  { provider: "fireworks", env: "FIREWORKS_API_KEY" },
  { provider: "together", env: "TOGETHER_API_KEY" },
  { provider: "baseten", env: "BASETEN_API_KEY" },
  { provider: "github-copilot", env: "COPILOT_GITHUB_TOKEN" },
  { provider: "opencode", env: "OPENCODE_API_KEY" },
  { provider: "opencode-go", env: "OPENCODE_API_KEY" },
  { provider: "radius", env: "RADIUS_API_KEY" },
  { provider: "typesafe", env: "TYPESAFE_API_KEY" },
  { provider: "zai", env: "ZAI_API_KEY" },
  { provider: "zai-coding-cn", env: "ZAI_CODING_CN_API_KEY" },
  { provider: "moonshotai", env: "MOONSHOT_API_KEY" },
  { provider: "moonshotai-cn", env: "MOONSHOT_API_KEY" },
  { provider: "kimi-coding", env: "KIMI_API_KEY" },
  { provider: "minimax", env: "MINIMAX_API_KEY" },
  { provider: "minimax-cn", env: "MINIMAX_CN_API_KEY" },
  { provider: "qwen-token-plan", env: "QWEN_TOKEN_PLAN_TEAM_API_KEY" },
  { provider: "qwen-token-plan-cn", env: "QWEN_TOKEN_PLAN_TEAM_CN_API_KEY" },
  { provider: "qwen-token-plan-individual", env: "QWEN_TOKEN_PLAN_INDIVIDUAL_API_KEY" },
  { provider: "qwen-token-plan-individual-cn", env: "QWEN_TOKEN_PLAN_INDIVIDUAL_CN_API_KEY" },
  { provider: "xiaomi", env: "XIAOMI_API_KEY" },
  { provider: "xiaomi-token-plan-cn", env: "XIAOMI_TOKEN_PLAN_CN_API_KEY" },
  { provider: "xiaomi-token-plan-ams", env: "XIAOMI_TOKEN_PLAN_AMS_API_KEY" },
  { provider: "xiaomi-token-plan-sgp", env: "XIAOMI_TOKEN_PLAN_SGP_API_KEY" },
  { provider: "ant-ling", env: "ANT_LING_API_KEY" },
];

/**
 * Model API key env vars that Pi resolves providers from: every key above, plus the ones for the
 * providers that init does not offer under "Other" and the second variables Pi also reads. An
 * `AgentSpec`'s env map (`{ NVIDIA_API_KEY: "${NVIDIA_API_KEY}" }`, see
 * `packages/agent/src/schema.ts`) is resolved from `process.env` inside whatever process calls
 * `Alineo.start()`/`.spawn()`. For a swarm run through alineod, that is alineod's own container,
 * so `alineo init` forwards whichever of these are set into that container.
 *
 * Deliberately excludes ambient/file-based credential mechanisms (AWS IAM role chains,
 * `AWS_PROFILE`, Google Application Default Credentials): those need a mounted file or
 * assumed-role wiring, not just a passed-through env var.
 *
 * Keep in sync with pi's `env-api-keys.ts` `envMap` when `PI_INIT_VERSION` moves.
 */
export const PI_MODEL_API_KEY_ENV_VARS: readonly string[] = [
  ...new Set([
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_OAUTH_TOKEN",
    "ANTHROPIC_AUTH_TOKEN",
    "GEMINI_API_KEY",
    "NVIDIA_API_KEY",
    "AZURE_OPENAI_API_KEY",
    "GOOGLE_CLOUD_API_KEY",
    "CLOUDFLARE_API_KEY",
    "CLOUDFLARE_ACCOUNT_ID",
    "CLOUDFLARE_GATEWAY_ID",
    "QWEN_TOKEN_PLAN_API_KEY",
    "QWEN_TOKEN_PLAN_CN_API_KEY",
    ...PI_PROVIDER_KEYS.map((p) => p.env),
  ]),
];

/**
 * Keys that a harness other than Pi reads itself: Claude Code's subscription token (from
 * `claude setup-token`) and Codex's API key. `init` forwards these to alineod too.
 */
export const HARNESS_KEY_ENV_VARS: readonly string[] = ["CLAUDE_CODE_OAUTH_TOKEN", "CODEX_API_KEY"];

/** Every key `init` forwards from the operator's environment into alineod's container. */
export const FORWARDED_KEY_ENV_VARS: readonly string[] = [
  ...PI_MODEL_API_KEY_ENV_VARS,
  ...HARNESS_KEY_ENV_VARS.filter((name) => !PI_MODEL_API_KEY_ENV_VARS.includes(name)),
];
