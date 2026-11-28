// The border the ticket model badge wears for the effort level (`model_variant`) a ticket was
// launched with. The single source of the palette: the badge and the Settings legend both read
// it. Class names are whole literals so Tailwind's scanner finds them.

import { isUltraVariant, ULTRACODE_VARIANT } from '@/lib/parseProviders'
import type { EffortBorderDisplay } from '@/stores/useSettingsStore'

export const DEFAULT_EFFORT_BORDER_DISPLAY: EffortBorderDisplay = 'all'

export interface EffortBorderLevel {
  /** The `model_variant` key this entry colours. */
  variant: string
  label: string
  className: string
}

/** Lowest to highest effort, the order the legend draws them in. */
const EFFORT_BORDER_LEVELS: readonly EffortBorderLevel[] = [
  { variant: 'low', label: 'low', className: 'border-2 border-gray-400' },
  { variant: 'medium', label: 'medium', className: 'border-2 border-green-500' },
  { variant: 'high', label: 'high', className: 'border-2 border-blue-500' },
  { variant: 'xhigh', label: 'xhigh', className: 'border-2 border-violet-500' },
  { variant: 'max', label: 'max', className: 'border-2 border-pink-500' },
  { variant: ULTRACODE_VARIANT, label: 'ultracode', className: 'border-2 border-orange-500' }
]

/** "Ultracode only" keeps the violet the badge wore before the other levels had colours. */
const ULTRACODE_ONLY_LEVEL: EffortBorderLevel = {
  variant: ULTRACODE_VARIANT,
  label: 'ultracode',
  className: 'border-2 border-violet-500'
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

/** The levels a mode colours, in legend order: none, just ultracode, or every one. */
export function effortBorderLegend(display: unknown): readonly EffortBorderLevel[] {
  const mode = normalizeEffortBorderDisplay(display)
  if (mode === 'none') return []
  if (mode === 'ultracode') return [ULTRACODE_ONLY_LEVEL]
  return EFFORT_BORDER_LEVELS
}

/**
 * The border classes for a variant under a mode, or null when the badge keeps its hairline
 * border: the mode is off, no effort was recorded, or the key is one the palette does not
 * know (other SDKs carry arbitrary variant keys).
 */
export function effortBorderClass(
  variant: string | null | undefined,
  display: unknown
): string | null {
  if (!variant) return null
  // codex's `ultra` is the same tier as claude's `ultracode` and shares its colour.
  const key = isUltraVariant(variant) ? ULTRACODE_VARIANT : variant
  return effortBorderLegend(display).find((level) => level.variant === key)?.className ?? null
}
