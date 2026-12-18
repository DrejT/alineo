/**
 * The models an agent can call, with the keys from its own spec and nothing else.
 *
 * pi-ai looks keys up in `process.env` by default. Here that is alineod's environment, so an agent
 * whose spec has no key would run on alineod's.
 */
import type { MutableModels, Provider } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import type { ModelRef } from "@earendil-works/pi-durable";

/**
 * These take credentials from where the process runs (an AWS profile, a Google metadata server),
 * so there is no way to say that the spec gave them.
 */
const AMBIENT_PROVIDERS = ["amazon-bedrock", "google-vertex"];

/** Pi's own default when a spec names no provider. */
const DEFAULT_PROVIDER = "google";

export function agentModels(env: Record<string, string>): MutableModels {
  const models = builtinModels({
    authContext: {
      env: (name) => Promise.resolve(env[name]?.trim() ? env[name] : undefined),
      fileExists: () => Promise.resolve(false),
    },
  });
  for (const id of AMBIENT_PROVIDERS) models.deleteProvider(id);
  return models;
}

/**
 * The model that a spec names. One that pi-ai does not list yet is added with the settings of the
 * provider's first model, as Pi does, so that a new model needs no new alineod.
 */
export function selectModel(
  models: MutableModels,
  spec: { provider?: string; model: string },
): ModelRef {
  const slash = spec.model.indexOf("/");
  const named = slash > 0 ? spec.model.slice(0, slash) : undefined;
  const provider =
    spec.provider ?? (named && models.getProvider(named) ? named : undefined) ?? DEFAULT_PROVIDER;
  const owner = models.getProvider(provider);
  if (!owner) {
    throw new Error(
      AMBIENT_PROVIDERS.includes(provider)
        ? `provider "${provider}" is not supported when the loop runs in alineod`
        : `unknown model provider "${provider}"`,
    );
  }
  const short = spec.model.startsWith(`${provider}/`)
    ? spec.model.slice(provider.length + 1)
    : undefined;
  for (const modelId of [spec.model, short]) {
    if (modelId && models.getModel(provider, modelId)) return { provider, modelId };
  }
  addModel(models, owner, spec.model);
  return { provider, modelId: spec.model };
}

function addModel(models: MutableModels, owner: Provider, id: string): void {
  const [like] = owner.getModels();
  if (!like) throw new Error(`provider "${owner.id}" has no model "${id}"`);
  const added = { ...like, id, name: id };
  const provider: Provider = Object.create(owner, {
    getModels: { value: () => [...owner.getModels(), added] },
    getAllModels: {
      value: () => [...(owner.getAllModels?.() ?? owner.getModels()), added],
    },
  });
  models.setProvider(provider);
}
