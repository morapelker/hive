// The border the ticket model badge wears for the effort level (`model_variant`) a ticket was
// launched with. A launch at the default model's effort keeps the plain border, so only the
// tickets that differ from the usual stand out. The single source of the palette: the badge and
// the Settings legend both read it. Class names are whole literals so Tailwind's scanner finds
// them.

import { isUltraVariant, ULTRACODE_VARIANT } from '@/lib/parseProviders'
import { resolveSessionCreation, type ModelResolutionSettings } from '@shared/model-resolution'
import type { EffortBorderDisplay } from '@/stores/useSettingsStore'

export const DEFAULT_EFFORT_BORDER_DISPLAY: EffortBorderDisplay = 'all'

export interface EffortBorderLevel {
  /** The `model_variant` key this entry colours. */
  variant: string
  label: string
  className: string
}

/** Ultracode wears the violet every other ultracode accent in the app uses. */
const ULTRACODE_LEVEL: EffortBorderLevel = {
  variant: ULTRACODE_VARIANT,
  label: 'ultracode',
  className: 'border-2 border-violet-500'
}

/** Lowest to highest effort, the order the legend draws them in. */
const EFFORT_BORDER_LEVELS: readonly EffortBorderLevel[] = [
  { variant: 'low', label: 'low', className: 'border-2 border-gray-400' },
  { variant: 'medium', label: 'medium', className: 'border-2 border-green-500' },
  { variant: 'high', label: 'high', className: 'border-2 border-blue-500' },
  { variant: 'xhigh', label: 'xhigh', className: 'border-2 border-orange-500' },
  { variant: 'max', label: 'max', className: 'border-2 border-pink-500' },
  ULTRACODE_LEVEL
]

/** codex's `ultra` is the same tier as claude's `ultracode`: one key, one colour. */
function effortKey(variant: string): string {
  return isUltraVariant(variant) ? ULTRACODE_VARIANT : variant
}

/**
 * A value that is not one of the three modes (a settings row written before the setting
 * existed, a store mocked without the key) reads as the default.
 */
export function normalizeEffortBorderDisplay(value: unknown): EffortBorderDisplay {
  return value === 'none' || value === 'ultracode' || value === 'all'
    ? value
    : DEFAULT_EFFORT_BORDER_DISPLAY
}

/**
 * The effort of the default model: the variant a plain launch in `mode` stamps on a ticket (the
 * default agent SDK's default model for that mode, else its provider or global default model,
 * else the SDK's hard fallback). No mode reads as build. Null when that model carries no
 * effort. Pure and primitive-valued, so it is safe inside a settings-store selector.
 */
export function resolveDefaultEffort(
  settings: ModelResolutionSettings,
  mode?: string | null
): string | null {
  return resolveSessionCreation({ settings, mode: mode ?? 'build' }).model.variant || null
}

/** Whether a variant is the default model's effort (`ultra` and `ultracode` count as one). */
export function isDefaultEffort(
  variant: string | null | undefined,
  defaultEffort: string | null | undefined
): boolean {
  return !!variant && !!defaultEffort && effortKey(variant) === effortKey(defaultEffort)
}

/** The levels a mode colours, in legend order: none, just ultracode, or every one. */
export function effortBorderLegend(display: unknown): readonly EffortBorderLevel[] {
  const mode = normalizeEffortBorderDisplay(display)
  if (mode === 'none') return []
  if (mode === 'ultracode') return [ULTRACODE_LEVEL]
  return EFFORT_BORDER_LEVELS
}

/**
 * The border classes for a variant under a mode, or null when the badge keeps its hairline
 * border: the mode is off, no effort was recorded, the effort is the default model's
 * (`defaultEffort`, see resolveDefaultEffort), or the key is one the palette does not know
 * (other SDKs carry arbitrary variant keys).
 */
export function effortBorderClass(
  variant: string | null | undefined,
  display: unknown,
  defaultEffort?: string | null
): string | null {
  if (!variant || isDefaultEffort(variant, defaultEffort)) return null
  const key = effortKey(variant)
  return effortBorderLegend(display).find((level) => level.variant === key)?.className ?? null
}
