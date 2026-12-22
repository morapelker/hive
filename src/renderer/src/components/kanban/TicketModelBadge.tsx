import { useSyncExternalStore } from 'react'
import { resolveModelIconAsset } from '@/components/worktrees/ModelIcon'
import {
  getAvailableHandoffAgentSdks,
  getCachedModelCatalog,
  getModelCatalogCacheVersion,
  subscribeModelCatalogCache
} from '@/lib/handoffSelection'
import { findModelInfo, getModelDisplayName } from '@/lib/parseProviders'
import { effortBorderClass, resolveDefaultEffort } from '@/lib/effort-border'
import { useSettingsStore } from '@/stores/useSettingsStore'
import {
  claudeCliFallbackModelName,
  isClaudeCliFallbackModelId
} from '@shared/types/claude-cli-fallback-models'
import { cn } from '@/lib/utils'
import { ticketPillClass } from './pill'
import type { KanbanTicket } from '../../../../main/db/types'

/**
 * Looks up the pretty model name from any cached handoff SDK catalog, falling
 * back to a known safety/usage-fallback name (e.g. `opus-4-8` → "Opus 4.8") and
 * then to the raw modelId. Fallback models are intentionally absent from the
 * picker catalog, so their name never resolves via findModelInfo.
 */
export function resolveModelDisplayName(providerId: string | null, modelId: string): string {
  if (providerId) {
    for (const sdk of getAvailableHandoffAgentSdks()) {
      const catalog = getCachedModelCatalog(sdk)
      if (!catalog) continue
      const modelInfo = findModelInfo(catalog, providerId, modelId)
      if (modelInfo) return getModelDisplayName(modelInfo)
    }
  }

  return claudeCliFallbackModelName(modelId) ?? modelId
}

interface TicketModelBadgeProps {
  /** `mode` picks which mode's default model the effort is compared with (build when absent). */
  ticket: Pick<KanbanTicket, 'model_provider_id' | 'model_id' | 'model_variant'> &
    Partial<Pick<KanbanTicket, 'mode'>>
  className?: string
}

export function TicketModelBadge({
  ticket,
  className
}: TicketModelBadgeProps): React.JSX.Element | null {
  // Re-render when a model catalog lands so badges mounted before the launch
  // preload finishes swap their raw slug for the pretty name.
  useSyncExternalStore(subscribeModelCatalogCache, getModelCatalogCacheVersion)
  const effortBorderDisplay = useSettingsStore((s) => s.effortBorderDisplay)
  // A launch at the default model's effort (for the ticket's mode) is the usual case and keeps
  // the plain border.
  const defaultEffort = useSettingsStore((s) => resolveDefaultEffort(s, ticket.mode))

  const { model_provider_id: providerId, model_id: modelId, model_variant: variant } = ticket
  if (!modelId) return null

  const icon = resolveModelIconAsset(providerId, modelId)
  const displayName = resolveModelDisplayName(providerId, modelId)
  // A non-selectable safety/usage fallback (the CLI degraded the session off the
  // picked model) — flag it so the badge reads as an involuntary state, not a choice.
  const isFallback = isClaudeCliFallbackModelId(modelId)
  const baseTitle = variant ? `${displayName} (${variant})` : displayName
  const title = isFallback ? `${baseTitle} — safety fallback` : baseTitle

  return (
    <span
      title={title}
      className={cn(
        ticketPillClass,
        'font-mono text-[9px]',
        effortBorderClass(variant, effortBorderDisplay, defaultEffort),
        className
      )}
    >
      {icon && (
        <img src={icon.src} alt={icon.alt} className="h-2.5 w-2.5 shrink-0" draggable={false} />
      )}
      {displayName}
      {isFallback && (
        <span
          className="rounded-sm bg-amber-500/15 px-1 text-[9px] font-semibold uppercase leading-tight tracking-wide text-amber-600 dark:text-amber-400"
          data-testid="model-fallback-tag"
        >
          fallback
        </span>
      )}
    </span>
  )
}
