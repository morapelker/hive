import React, { useState } from 'react'
import { ChevronDown, ChevronUp, Clock, Gauge, Shuffle, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Switch } from '@/components/ui/switch'
import { useTimerTickStore } from '@/stores/useTimerTickStore'
import { useUsageStore } from '@/stores/useUsageStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import {
  useAccountScheduleStore,
  describeSchedule,
  getActiveUsagePercent,
  getAutoSwitchReadings,
  type ScheduledSwitch,
  type ScheduleMode
} from '@/stores/useAccountScheduleStore'
import type { AutoSwitchWindowGroup } from '@/lib/auto-switch-score'
import type { UsageProvider } from '@shared/types/usage'

const TIME_PRESETS = [
  { label: '30m', ms: 30 * 60_000 },
  { label: '1h', ms: 60 * 60_000 },
  { label: '2h', ms: 2 * 60 * 60_000 },
  { label: '4h', ms: 4 * 60 * 60_000 }
]

const USAGE_PRESETS = [90, 95, 97]
const DEFAULT_AUTO_SWITCH_THRESHOLD = 90

const presetButtonClass =
  'rounded-sm border border-border/60 px-1.5 py-0.5 text-[9px] font-medium text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground'

interface ScheduleSwitchFormProps {
  provider: UsageProvider
  accountId: string
  email: string | null
  onDone?: () => void
  className?: string
}

/**
 * Compact "schedule a switch to this account" form: by time (switch after a
 * delay) or by usage (switch once the active account's usage bar crosses a
 * percentage). One schedule per provider — setting a new one replaces it.
 */
export function ScheduleSwitchForm({
  provider,
  accountId,
  email,
  onDone,
  className
}: ScheduleSwitchFormProps): React.JSX.Element {
  const scheduleByTime = useAccountScheduleStore((s) => s.scheduleByTime)
  const scheduleByUsage = useAccountScheduleStore((s) => s.scheduleByUsage)
  const existing = useAccountScheduleStore((s) => s.schedules[provider])
  const autoSwitchArmed = useAccountScheduleStore((s) => s.autoSwitch[provider] !== undefined)
  const [mode, setMode] = useState<ScheduleMode>('time')
  const [customValue, setCustomValue] = useState('')

  const replacesOther = existing !== undefined && existing.accountId !== accountId

  const submitTime = (ms: number): void => {
    scheduleByTime(provider, accountId, email, ms)
    onDone?.()
  }

  const submitUsage = (percent: number): void => {
    scheduleByUsage(provider, accountId, email, percent)
    onDone?.()
  }

  const submitCustom = (): void => {
    const value = Number(customValue)
    if (!Number.isFinite(value) || value <= 0) return
    if (mode === 'time') submitTime(value * 60_000)
    else if (value <= 100) submitUsage(value)
  }

  return (
    <div className={cn('space-y-1.5', className)} data-testid="schedule-switch-form">
      <div className="inline-flex items-center gap-0.5 rounded-sm border border-border/60 p-0.5">
        {(
          [
            { key: 'time', label: 'By time', icon: Clock },
            { key: 'usage', label: 'By usage', icon: Gauge }
          ] as const
        ).map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            type="button"
            onClick={() => {
              setMode(key)
              setCustomValue('')
            }}
            aria-pressed={mode === key}
            className={cn(
              'inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-[9px] font-medium transition-colors',
              mode === key
                ? 'bg-accent text-foreground'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <Icon className="h-2.5 w-2.5" />
            {label}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-1">
        {mode === 'time'
          ? TIME_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => submitTime(preset.ms)}
                className={presetButtonClass}
                aria-label={`Switch in ${preset.label}`}
              >
                {preset.label}
              </button>
            ))
          : USAGE_PRESETS.map((percent) => (
              <button
                key={percent}
                type="button"
                onClick={() => submitUsage(percent)}
                className={presetButtonClass}
                aria-label={`Switch at ${percent}% usage`}
              >
                {percent}%
              </button>
            ))}
        <div className="flex items-center gap-1">
          <input
            type="number"
            min={1}
            max={mode === 'usage' ? 100 : undefined}
            value={customValue}
            onChange={(e) => setCustomValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                submitCustom()
              }
            }}
            placeholder={mode === 'time' ? 'min' : '%'}
            aria-label={mode === 'time' ? 'Custom minutes' : 'Custom usage percent'}
            className="h-5 w-11 rounded-sm border border-border/60 bg-transparent px-1 text-[9px] text-foreground outline-none focus:border-border [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          />
          <button
            type="button"
            onClick={submitCustom}
            disabled={!customValue}
            className={cn(presetButtonClass, 'disabled:cursor-not-allowed disabled:opacity-50')}
          >
            Set
          </button>
        </div>
      </div>

      <div className="text-[9px] text-muted-foreground/70">
        {mode === 'time'
          ? 'Switch to this account after the time elapses.'
          : 'Switch when any usage bar of the active account crosses this percent.'}
        {replacesOther && (
          <span className="text-amber-500">
            {' '}
            Replaces the pending {existing?.email ?? 'account'} schedule.
          </span>
        )}
        {autoSwitchArmed && (
          <span className="text-amber-500"> Replaces best-account auto-switch.</span>
        )}
      </div>
    </div>
  )
}

interface AutoSwitchThresholdRowProps {
  /** Text before the presets: "at" for the shared row, the window's name once split. */
  label: string
  /** Lower-case window name for the row's accessible names; omitted for the shared row. */
  windowName?: string
  value: number
  onChange: (percent: number) => void
  labelClassName?: string
}

/** One "at [90%] [95%] [97%] [custom] [Set]" row of auto-switch threshold buttons. */
function AutoSwitchThresholdRow({
  label,
  windowName,
  value,
  onChange,
  labelClassName
}: AutoSwitchThresholdRowProps): React.JSX.Element {
  const [customValue, setCustomValue] = useState('')
  const scope = windowName ? `${windowName} ` : ''

  const submitCustom = (): void => {
    const custom = Number(customValue)
    if (!Number.isFinite(custom) || custom <= 0 || custom > 100) return
    onChange(custom)
    setCustomValue('')
  }

  return (
    <div
      className="flex flex-wrap items-center gap-1"
      data-testid={`auto-switch-threshold-row-${windowName ?? 'all'}`}
    >
      <span className={cn('text-[9px] text-muted-foreground', labelClassName)}>{label}</span>
      {USAGE_PRESETS.map((percent) => (
        <button
          key={percent}
          type="button"
          onClick={() => onChange(percent)}
          aria-pressed={value === percent}
          aria-label={`Auto-switch at ${percent}% ${scope}usage`}
          className={cn(
            presetButtonClass,
            value === percent &&
              'border-amber-500/50 bg-amber-500/10 text-amber-600 dark:text-amber-400'
          )}
        >
          {percent}%
        </button>
      ))}
      <div className="flex items-center gap-1">
        <input
          type="number"
          min={1}
          max={100}
          value={customValue}
          onChange={(e) => setCustomValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              submitCustom()
            }
          }}
          placeholder={USAGE_PRESETS.includes(value) ? '%' : `${value}%`}
          aria-label={`Custom ${scope}auto-switch percent`}
          className="h-5 w-11 rounded-sm border border-border/60 bg-transparent px-1 text-[9px] text-foreground outline-none focus:border-border [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        />
        <button
          type="button"
          onClick={submitCustom}
          disabled={!customValue}
          aria-label={windowName ? `Set ${scope}threshold` : undefined}
          className={cn(presetButtonClass, 'disabled:cursor-not-allowed disabled:opacity-50')}
        >
          Set
        </button>
      </div>
    </div>
  )
}

interface AutoSwitchControlsProps {
  provider: UsageProvider
  className?: string
}

/**
 * Provider-global "auto-switch accounts" control: when armed, crossing the
 * threshold refreshes every saved account and hops to the one comfortably
 * under it whose 7-day window resets soonest — and stays armed for the next
 * crossing. One row of threshold buttons covers every usage window; expanding
 * it (the chevron beside the switch) splits the threshold in two — one row for
 * the 5-hour window, one for the weekly windows — and the hop triggers on
 * whichever is reached first. The
 * setup (split or not) is remembered across turning auto-switch off and on.
 * Mutually exclusive with the per-account schedule (arming one replaces the
 * other).
 */
export function AutoSwitchControls({
  provider,
  className
}: AutoSwitchControlsProps): React.JSX.Element {
  const auto = useAccountScheduleStore((s) => s.autoSwitch[provider])
  const remembered = useAccountScheduleStore((s) => s.lastAutoSwitchThresholds[provider])
  const schedule = useAccountScheduleStore((s) => s.schedules[provider])
  const setAutoSwitch = useAccountScheduleStore((s) => s.setAutoSwitch)
  const disableAutoSwitch = useAccountScheduleStore((s) => s.disableAutoSwitch)
  // Subscribed only so the "(now X%)" readouts re-render when fresh usage or a
  // rate-limit rejection lands, or the Fable opt-out flips.
  useUsageStore((s) => (provider === 'anthropic' ? s.anthropicUsage : s.openaiUsage))
  useUsageStore((s) => s.anthropicRateLimit)
  useSettingsStore((s) => s.ignoreFableForAutoSwitch)

  const enabled = auto !== undefined
  const split = auto?.weeklyThresholdPercent !== undefined
  const readings = enabled ? getAutoSwitchReadings(provider) : []
  const nowPercent = (group?: AutoSwitchWindowGroup): number | null => {
    const percents = readings.filter((r) => !group || r.group === group).map((r) => r.percent)
    return percents.length > 0 ? Math.max(...percents) : null
  }
  const nowReadout = (percent: number | null): React.ReactNode =>
    percent !== null && <span className="opacity-70"> (now {Math.round(percent)}%)</span>

  const splitToggleLabel = split
    ? 'Use one threshold for 5-hour and weekly usage'
    : 'Set separate 5-hour and weekly thresholds'
  const SplitToggleIcon = split ? ChevronUp : ChevronDown

  return (
    <div
      className={cn(
        'rounded-md border px-2 py-1.5',
        enabled ? 'border-amber-500/40 bg-amber-500/10' : 'border-border/50 bg-background/40',
        className
      )}
      data-testid="auto-switch-controls"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Shuffle
            className={cn('h-3 w-3 shrink-0', enabled ? 'text-amber-500' : 'text-muted-foreground')}
          />
          <span
            className={cn(
              'truncate text-[11px] font-medium',
              enabled ? 'text-amber-600 dark:text-amber-400' : 'text-foreground'
            )}
          >
            Auto-switch account
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {auto && (
            <button
              type="button"
              // Splitting starts both rows at the shared threshold; merging
              // keeps the first row's — it becomes the shared one.
              onClick={() =>
                setAutoSwitch(
                  provider,
                  auto.thresholdPercent,
                  split ? undefined : auto.thresholdPercent
                )
              }
              aria-expanded={split}
              aria-label={splitToggleLabel}
              title={splitToggleLabel}
              data-testid="auto-switch-split-toggle"
              className="rounded-sm p-0.5 text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
            >
              <SplitToggleIcon className="h-3 w-3" />
            </button>
          )}
          <Switch
            size="sm"
            checked={enabled}
            onCheckedChange={(on) =>
              on
                ? setAutoSwitch(
                    provider,
                    remembered?.thresholdPercent ?? DEFAULT_AUTO_SWITCH_THRESHOLD,
                    remembered?.weeklyThresholdPercent
                  )
                : disableAutoSwitch(provider)
            }
            aria-label="Toggle usage-based account auto-switch"
            data-testid="auto-switch-toggle"
          />
        </div>
      </div>

      {enabled && auto ? (
        <>
          <div className="mt-1.5 space-y-1">
            <AutoSwitchThresholdRow
              // Remounted on split/unsplit so a half-typed custom value
              // doesn't carry over to a row with a different meaning.
              key={split ? 'five-hour' : 'all'}
              label={split ? '5h' : 'at'}
              labelClassName={split ? 'w-8 shrink-0' : undefined}
              windowName={split ? '5-hour' : undefined}
              value={auto.thresholdPercent}
              onChange={(percent) => setAutoSwitch(provider, percent, auto.weeklyThresholdPercent)}
            />
            {auto.weeklyThresholdPercent !== undefined && (
              <AutoSwitchThresholdRow
                label="weekly"
                labelClassName="w-8 shrink-0"
                windowName="weekly"
                value={auto.weeklyThresholdPercent}
                onChange={(percent) => setAutoSwitch(provider, auto.thresholdPercent, percent)}
              />
            )}
          </div>
          <div className="mt-1 text-[9px] text-amber-600/90 dark:text-amber-400/90">
            {auto.weeklyThresholdPercent !== undefined ? (
              <>
                At {auto.thresholdPercent}% 5h usage
                {nowReadout(nowPercent('fiveHour'))} or {auto.weeklyThresholdPercent}% weekly usage
                {nowReadout(nowPercent('weekly'))}, whichever comes first
              </>
            ) : (
              <>
                At {auto.thresholdPercent}% usage
                {nowReadout(nowPercent())}
              </>
            )}
            , hops to the account whose weekly usage resets soonest.
          </div>
        </>
      ) : (
        <div className="mt-1 text-[9px] text-muted-foreground/70">
          Automatically hop to another account with usage left whenever the active one runs hot.
          {schedule && (
            <span className="text-amber-500"> Replaces the pending scheduled switch.</span>
          )}
        </div>
      )}
    </div>
  )
}

interface SchedulePendingSummaryProps {
  schedule: ScheduledSwitch
  onCancel: () => void
  className?: string
}

/** Live "auto-switch pending" line with a cancel button. */
export function SchedulePendingSummary({
  schedule,
  onCancel,
  className
}: SchedulePendingSummaryProps): React.JSX.Element {
  const tickMs = useTimerTickStore((s) => s.tickMs)
  const currentPercent = schedule.mode === 'usage' ? getActiveUsagePercent(schedule.provider) : null

  return (
    <div
      className={cn(
        'flex items-center gap-1 rounded-sm border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[9px] text-amber-600 dark:text-amber-400',
        className
      )}
      data-testid="schedule-pending-summary"
    >
      <Clock className="h-2.5 w-2.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">
        Auto-switch {describeSchedule(schedule, tickMs)}
        {schedule.mode === 'usage' && currentPercent !== null && (
          <span className="opacity-70"> (now {Math.round(currentPercent)}%)</span>
        )}
      </span>
      <button
        type="button"
        onClick={onCancel}
        aria-label="Cancel scheduled switch"
        className="shrink-0 rounded-sm p-0.5 transition-colors hover:bg-amber-500/20"
      >
        <X className="h-2.5 w-2.5" />
      </button>
    </div>
  )
}
