import {
  CUSTOM_MODEL_PROVIDER_ID,
  getCustomProviderModelDisplayName,
  getLaunchableCustomProviderModels,
  type CustomClaudeProvider
} from '@shared/types/custom-provider'

export interface ModelInfo {
  id: string
  name?: string
  providerID: string
  variants?: Record<string, Record<string, unknown>>
}

export interface ProviderModels {
  providerID: string
  providerName: string
  models: ModelInfo[]
}

function toProviderList(data: unknown): unknown[] {
  if (Array.isArray(data)) return data
  if (typeof data !== 'object' || data === null) return []

  const record = data as { providers?: unknown }
  return Array.isArray(record.providers) ? record.providers : []
}

export function parseProviders(data: unknown): ProviderModels[] {
  const providers = toProviderList(data)
  const result: ProviderModels[] = []

  for (const provider of providers) {
    if (typeof provider !== 'object' || provider === null) continue

    const providerRecord = provider as {
      id?: unknown
      name?: unknown
      models?: unknown
    }
    const providerID = typeof providerRecord.id === 'string' ? providerRecord.id : 'unknown'
    const modelsRecord =
      typeof providerRecord.models === 'object' && providerRecord.models !== null
        ? (providerRecord.models as Record<string, unknown>)
        : {}

    const models: ModelInfo[] = []
    for (const [modelID, modelData] of Object.entries(modelsRecord)) {
      if (typeof modelData !== 'object' || modelData === null) continue

      const modelRecord = modelData as {
        id?: unknown
        name?: unknown
        variants?: unknown
      }
      const variants =
        typeof modelRecord.variants === 'object' && modelRecord.variants !== null
          ? (modelRecord.variants as Record<string, Record<string, unknown>>)
          : undefined

      models.push({
        id: typeof modelRecord.id === 'string' ? modelRecord.id : modelID,
        name: typeof modelRecord.name === 'string' ? modelRecord.name : undefined,
        providerID,
        variants
      })
    }

    if (models.length === 0) continue

    result.push({
      providerID,
      providerName:
        typeof providerRecord.name === 'string' && providerRecord.name.trim().length > 0
          ? providerRecord.name
          : providerID.charAt(0).toUpperCase() + providerID.slice(1),
      models
    })
  }

  return result
}

export function getModelDisplayName(model: Pick<ModelInfo, 'id' | 'name'>): string {
  return model.name || model.id
}

export function getModelVariantKeys(model: Pick<ModelInfo, 'variants'>): string[] {
  if (!model.variants) return []
  return Object.keys(model.variants)
}

/** CLI-only effort: enabled via the claude `--settings` JSON plus `--effort xhigh`. */
export const ULTRACODE_VARIANT = 'ultracode'

/** claude's `ultracode` and codex's `ultra` are the special top-tier launch
 * modes; UI surfaces give them a shared violet accent (the ticket model badge's
 * border follows it, within its per-effort palette: see effort-border.ts). */
export function isUltraVariant(variant: string | null | undefined): boolean {
  return variant === ULTRACODE_VARIANT || variant === 'ultra'
}

/**
 * Variant keys to offer for a model under a given agent SDK. `claude-code-cli`
 * additionally offers `ultracode` — a CLI-only `--settings` mode — but only for
 * high-tier models, detected by whether the model already exposes `xhigh`
 * (Opus/Fable). Other SDKs cannot honor ultracode, so it is never offered there.
 */
export function getVariantKeysForSdk(
  model: Pick<ModelInfo, 'variants'>,
  agentSdk: string | null | undefined
): string[] {
  const base = getModelVariantKeys(model)
  if (agentSdk === 'claude-code-cli' && base.includes('xhigh')) {
    return [...base, ULTRACODE_VARIANT]
  }
  return base
}

/**
 * Synthesize a picker catalog from a custom provider's declared models so the
 * existing model-dropdown + variant-chip machinery works unchanged. Efforts map
 * onto variants; `getVariantKeysForSdk`'s ultracode append must NOT be used on
 * this catalog (ultracode is a stock-claude `--settings` mode, not an effort).
 * Empty when the provider declares no launchable models.
 */
export function buildCustomProviderCatalog(provider: CustomClaudeProvider): ProviderModels[] {
  const models = getLaunchableCustomProviderModels(provider.models)
  if (models.length === 0) return []
  return [
    {
      providerID: CUSTOM_MODEL_PROVIDER_ID,
      providerName: provider.name || 'Custom Provider',
      models: models.map((model) => ({
        id: model.slug.trim(),
        name: getCustomProviderModelDisplayName(model),
        providerID: CUSTOM_MODEL_PROVIDER_ID,
        variants: Object.fromEntries(model.efforts.map((effort) => [effort, {}]))
      }))
    }
  ]
}

export function findModelInfo(
  providers: ProviderModels[],
  providerID: string,
  modelID: string
): ModelInfo | null {
  for (const provider of providers) {
    if (provider.providerID !== providerID) continue

    const match = provider.models.find((model) => model.id === modelID)
    if (match) return match
  }

  return null
}

export function getFirstModelInfo(providers: ProviderModels[]): ModelInfo | null {
  for (const provider of providers) {
    const firstModel = provider.models[0]
    if (firstModel) return firstModel
  }

  return null
}
