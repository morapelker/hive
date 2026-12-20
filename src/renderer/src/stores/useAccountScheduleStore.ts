import { useMemo } from 'react'
import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import type {
  OpenAIUsageData,
  RefreshAllResultItem,
  SavedAccountDTO,
  UsageData,
  UsageProvider,
  UsageWindow
} from '@shared/types/usage'
import { toast } from '@/lib/toast'
import {
  autoSwitchUsage,
  bindingReading,
  describeAutoSwitchThresholds,
  isBelowThresholds,
  isProvablyAtOrAbove,
  pickAutoSwitchTarget,
  thresholdForGroup,
  thresholdReadings,
  type AutoSwitchThresholds,
  type AutoSwitchWindowGroup,
  type ThresholdReading
} from '@/lib/auto-switch-score'
import { accountUsersKey, fetchOtherAccountUsers } from '@/lib/auto-switch-account-users'
import { useUsageStore, normalizeUsage } from './useUsageStore'
import { useAccountStore } from './useAccountStore'
import { useSettingsStore } from './useSettingsStore'

export type ScheduleMode = 'time' | 'usage'

export interface ScheduledSwitch {
  provider: UsageProvider
  accountId: string
  email: string | null
  mode: ScheduleMode
  /** Epoch ms at which a 'time' schedule fires */
  executeAt: number | null
  /** Utilization percent (0-100) at or above which a 'usage' schedule fires */
  thresholdPercent: number | null
  createdAt: number
  /** Set after a failed switch attempt — don't retry before this time */
  notBefore?: number
}

/**
 * The thresholds the user picked for auto-switch. One number for every usage
 * window by default; once the user expands the control into two rows, the
 * 5-hour window and the weekly windows each get their own and the hop
 * triggers on whichever is reached first.
 */
export interface AutoSwitchThresholdSetting {
  /**
   * Utilization percent (0-100) at or above which the hop is triggered: the
   * 5-hour window's threshold, and every other window's too unless
   * weeklyThresholdPercent is set.
   */
  thresholdPercent: number
  /**
   * Set (even when equal to thresholdPercent) while the thresholds are split:
   * the threshold of the weekly windows — 7-day and per-model.
   */
  weeklyThresholdPercent?: number
}

/**
 * Provider-global "keep me on an account with usage left" mode: when the
 * ACTIVE account crosses a threshold, refresh the saved accounts that
 * could plausibly be viable and hop to the one pickAutoSwitchTarget prefers
 * (comfortably under the thresholds, soonest 7-day reset first, an account
 * other people are already on counting as resetting a day later) — then stay
 * armed for the next crossing. Mutually exclusive with a per-account
 * ScheduledSwitch.
 */
export interface AutoSwitchConfig extends AutoSwitchThresholdSetting {
  provider: UsageProvider
  createdAt: number
  /** Set after a failed attempt (or an empty candidate pool) — don't retry before this time */
  notBefore?: number
}

interface AccountScheduleState {
  schedules: Partial<Record<UsageProvider, ScheduledSwitch>>
  autoSwitch: Partial<Record<UsageProvider, AutoSwitchConfig>>
  /**
   * Accounts removed from auto-switch, per provider, by lowercased email
   * (emails survive a re-login; saved-account row ids don't). Typically an
   * account also used by other tools or people that the rotation must not
   * hammer: it is never an auto-switch target (manual and scheduled switches
   * still work), and the candidate sweep doesn't bother refreshing it.
   */
  autoSwitchExcluded: Partial<Record<UsageProvider, string[]>>
  /**
   * The thresholds auto-switch was last armed with, per provider. Outlives
   * turning auto-switch off, so turning it back on restores the user's setup
   * (split or not) instead of the default.
   */
  lastAutoSwitchThresholds: Partial<Record<UsageProvider, AutoSwitchThresholdSetting>>

  scheduleByTime: (
    provider: UsageProvider,
    accountId: string,
    email: string | null,
    delayMs: number
  ) => void
  scheduleByUsage: (
    provider: UsageProvider,
    accountId: string,
    email: string | null,
    thresholdPercent: number
  ) => void
  cancelSchedule: (provider: UsageProvider) => void
  /**
   * Enable auto-switch (or update its thresholds). Replaces any pending
   * schedule. Without `weeklyThresholdPercent`, `thresholdPercent` applies to
   * every usage window; with it, the thresholds are split (see
   * AutoSwitchThresholdSetting).
   */
  setAutoSwitch: (
    provider: UsageProvider,
    thresholdPercent: number,
    weeklyThresholdPercent?: number
  ) => void
  disableAutoSwitch: (provider: UsageProvider) => void
  /** Remove an account from auto-switch (or add it back). */
  setAccountAutoSwitchExcluded: (provider: UsageProvider, email: string, excluded: boolean) => void
  checkSchedules: () => Promise<void>
}

/** Whether `email` was removed from auto-switch for `provider` (see autoSwitchExcluded). */
export function isExcludedFromAutoSwitch(
  autoSwitchExcluded: Partial<Record<UsageProvider, string[]>>,
  provider: UsageProvider,
  email: string | null
): boolean {
  if (email === null) return false
  return (autoSwitchExcluded[provider] ?? []).includes(email.toLowerCase())
}

const PROVIDERS: UsageProvider[] = ['anthropic', 'openai']

// A reset time in the past means the cached utilization predates the window's
// reset and no longer reflects reality (mirrors UsageIndicator's staleness
// rule). null is NOT stale: it means "no active window".
function isResetInPast(resetsAt: string | null | undefined): boolean {
  if (!resetsAt) return false
  const time = new Date(resetsAt).getTime()
  return !isNaN(time) && time < Date.now()
}

/** The per-window-group thresholds an auto-switch setting stands for. */
export function autoSwitchThresholds(setting: AutoSwitchThresholdSetting): AutoSwitchThresholds {
  return {
    fiveHourPercent: setting.thresholdPercent,
    weeklyPercent: setting.weeklyThresholdPercent ?? setting.thresholdPercent
  }
}

function clampPercent(percent: number): number {
  return Math.min(100, Math.max(1, Math.round(percent)))
}

/**
 * The window groups for which the Claude SDK has reported a live rejected
 * rate-limit window that hasn't reset yet — there the account is provably
 * exhausted even if the polled usage snapshot still says less. Cleared on
 * account switch.
 */
function anthropicRejectedGroups(): AutoSwitchWindowGroup[] {
  const rateLimit = useUsageStore.getState().anthropicRateLimit
  if (!rateLimit) return []
  const nowSeconds = Date.now() / 1000
  const windows: [AutoSwitchWindowGroup, typeof rateLimit.fiveHour][] = [
    ['fiveHour', rateLimit.fiveHour],
    ['weekly', rateLimit.sevenDay]
  ]
  return windows
    .filter(
      ([, window]) =>
        window !== undefined && window.status === 'rejected' && window.resetsAt > nowSeconds
    )
    .map(([group]) => group)
}

/** 100 when any rate-limit window is live-rejected (see anthropicRejectedGroups). */
function anthropicRejectedOverlay(): number | null {
  return anthropicRejectedGroups().length > 0 ? 100 : null
}

/** Settings › "Ignore Fable usage for auto-switch". */
function ignoreFableForAutoSwitch(): boolean {
  return useSettingsStore.getState().ignoreFableForAutoSwitch
}

/**
 * Highest current utilization across ALL of the active account's usage bars
 * for the provider — the 5h window when the plan has one, 7d, and any scoped
 * windows (Fable, etc.) — the number a 'usage' schedule is compared against.
 * A live rejected rate-limit event counts as 100 (anthropic only). Returns
 * null when no fresh usage data is available. (Auto-switch reads the windows
 * one by one instead: see getAutoSwitchReadings.)
 */
export function getActiveUsagePercent(provider: UsageProvider): number | null {
  const overlay = provider === 'anthropic' ? anthropicRejectedOverlay() : null
  const state = useUsageStore.getState()
  const usage = normalizeUsage(provider, state.anthropicUsage, state.openaiUsage)
  if (!usage) return overlay
  // A null window is one the plan doesn't have (Anthropic dropped the 5h
  // limit from many plans; the usage API then reports `five_hour: null`):
  // there is nothing there to compare against, so it is skipped.
  const windows = [
    usage.five_hour,
    usage.seven_day,
    ...(usage.scoped ?? []).map((s) => ({ utilization: s.used_percent, resets_at: s.resets_at }))
  ].filter((w): w is UsageWindow => w !== null && !isResetInPast(w.resets_at))
  if (windows.length === 0) return overlay
  const max = Math.max(...windows.map((w) => w.utilization))
  return overlay === null ? max : Math.max(max, overlay)
}

/**
 * The active account's current usage windows as armed auto-switch compares
 * them: each one's utilization next to the threshold of its group (5-hour or
 * weekly), minus the Fable window when the user opted out of it. A live
 * rejected rate-limit window counts as 100 in its group (anthropic only).
 * Empty when auto-switch isn't armed or no fresh usage data is available.
 */
export function getAutoSwitchReadings(provider: UsageProvider): ThresholdReading[] {
  const auto = useAccountScheduleStore.getState().autoSwitch[provider]
  if (!auto) return []
  const thresholds = autoSwitchThresholds(auto)
  const state = useUsageStore.getState()
  const normalized = normalizeUsage(provider, state.anthropicUsage, state.openaiUsage)
  const readings = normalized
    ? thresholdReadings(
        autoSwitchUsage(normalized, ignoreFableForAutoSwitch()),
        thresholds,
        Date.now()
      )
    : []
  if (provider === 'anthropic') {
    for (const group of anthropicRejectedGroups()) {
      readings.push({ group, percent: 100, thresholdPercent: thresholdForGroup(thresholds, group) })
    }
  }
  return readings
}

/**
 * The reading armed auto-switch acts on: the active account's window nearest
 * its threshold (or furthest past it). The hop is due when its percent is
 * at/over its thresholdPercent. Null when auto-switch isn't armed or no fresh
 * usage data is available.
 */
export function getAutoSwitchReading(provider: UsageProvider): ThresholdReading | null {
  return bindingReading(getAutoSwitchReadings(provider))
}

function activeEmailFor(provider: UsageProvider): string | null {
  const state = useAccountStore.getState()
  return provider === 'anthropic' ? state.anthropicEmail : state.openaiEmail
}

/** A saved account's cached usage in the common (anthropic-shaped) form. */
function savedAccountUsage(provider: UsageProvider, account: SavedAccountDTO): UsageData | null {
  if (!account.last_usage) return null
  if (provider === 'anthropic') {
    return normalizeUsage(provider, account.last_usage as UsageData, null)
  }
  return normalizeUsage(provider, null, account.last_usage as OpenAIUsageData)
}

/**
 * Saved-account ids a candidate sweep may skip: the active account (never a
 * candidate), accounts the user removed from auto-switch, plus accounts whose
 * cached usage PROVES they are at/over a threshold until a known future
 * reset — refreshing those is a wasted request. Undefined before the first
 * successful account-list load (nothing to prove non-viability from —
 * callers fall back to the full sweep).
 */
export function computeSweepExclusions(
  provider: UsageProvider,
  thresholds: AutoSwitchThresholds,
  activeEmail: string | null
): string[] | undefined {
  const usageState = useUsageStore.getState()
  if (!usageState.savedAccountsLoaded[provider]) return undefined
  const nowMs = Date.now()
  const ignoreFable = ignoreFableForAutoSwitch()
  const excluded = useAccountScheduleStore.getState().autoSwitchExcluded
  return usageState.savedAccounts[provider]
    .filter((account) => {
      if (activeEmail !== null && account.email === activeEmail) return true
      if (isExcludedFromAutoSwitch(excluded, provider, account.email)) return true
      const usage = savedAccountUsage(provider, account)
      if (!usage) return false
      return isProvablyAtOrAbove(autoSwitchUsage(usage, ignoreFable), thresholds, nowMs)
    })
    .map((account) => account.id)
}

// How long a candidate account's cached usage is relied on once it has been
// refreshed. It bounds both auto-switch sweeps: the runner's near-threshold
// pre-warm runs at most once per window, and the trigger-time sweep counts
// rows this fresh as already-refreshed (the server skips their fetch) — so
// sitting just under the threshold for a long time costs one refresh of every
// account per window instead of one every couple of minutes, and the sweep at
// the moment the switch is urgent is a DB read rather than a serial fetch.
export const AUTO_SWITCH_SWEEP_MAX_AGE_MS = 10 * 60_000

// A due schedule whose switch attempt failed is retried, but not more often
// than this — a persistently failing switch shouldn't toast every tick.
const RETRY_DELAY_MS = 5 * 60_000

// After a SUCCESSFUL auto-switch, re-evaluation pauses only long enough for
// the post-switch refresh to replace the seeded usage with live data. Under a
// heavy parallel workload the account just hopped to can cross the threshold
// within a minute or two — a long cooldown here pins the user to an exhausted
// account for its remainder (the seed, not the cooldown, is what prevents
// re-triggering on the OLD account's numbers).
const SWITCH_COOLDOWN_MS = 10_000

// Re-entrancy guard: checkSchedules can be triggered by both the interval
// tick and usage-store updates while a switch is still in flight.
const executingProviders = new Set<UsageProvider>()

/** Test hook: the guard lives outside the store, so setState can't reset it. */
export function resetExecutingProvidersForTests(): void {
  executingProviders.clear()
}

export const useAccountScheduleStore = create<AccountScheduleState>()(
  persist(
    (set, get) => ({
      schedules: {},
      autoSwitch: {},
      autoSwitchExcluded: {},
      lastAutoSwitchThresholds: {},

      scheduleByTime: (provider, accountId, email, delayMs) => {
        set((state) => {
          const { [provider]: _, ...autoRest } = state.autoSwitch
          return {
            autoSwitch: autoRest,
            schedules: {
              ...state.schedules,
              [provider]: {
                provider,
                accountId,
                email,
                mode: 'time' as const,
                executeAt: Date.now() + delayMs,
                thresholdPercent: null,
                createdAt: Date.now()
              }
            }
          }
        })
      },

      scheduleByUsage: (provider, accountId, email, thresholdPercent) => {
        set((state) => {
          const { [provider]: _, ...autoRest } = state.autoSwitch
          return {
            autoSwitch: autoRest,
            schedules: {
              ...state.schedules,
              [provider]: {
                provider,
                accountId,
                email,
                mode: 'usage' as const,
                executeAt: null,
                thresholdPercent: Math.min(100, Math.max(1, Math.round(thresholdPercent))),
                createdAt: Date.now()
              }
            }
          }
        })
      },

      cancelSchedule: (provider) => {
        set((state) => {
          const { [provider]: _, ...rest } = state.schedules
          return { schedules: rest }
        })
      },

      setAutoSwitch: (provider, thresholdPercent, weeklyThresholdPercent) => {
        const setting: AutoSwitchThresholdSetting = {
          thresholdPercent: clampPercent(thresholdPercent),
          ...(weeklyThresholdPercent !== undefined && {
            weeklyThresholdPercent: clampPercent(weeklyThresholdPercent)
          })
        }
        set((state) => {
          const { [provider]: _, ...scheduleRest } = state.schedules
          return {
            schedules: scheduleRest,
            autoSwitch: {
              ...state.autoSwitch,
              [provider]: { provider, ...setting, createdAt: Date.now() }
            },
            lastAutoSwitchThresholds: { ...state.lastAutoSwitchThresholds, [provider]: setting }
          }
        })
      },

      disableAutoSwitch: (provider) => {
        set((state) => {
          const { [provider]: _, ...rest } = state.autoSwitch
          return { autoSwitch: rest }
        })
      },

      setAccountAutoSwitchExcluded: (provider, email, excluded) => {
        const key = email.toLowerCase()
        set((state) => {
          const current = state.autoSwitchExcluded[provider] ?? []
          const next = excluded
            ? current.includes(key)
              ? current
              : [...current, key]
            : current.filter((e) => e !== key)
          if (next === current) return state
          return { autoSwitchExcluded: { ...state.autoSwitchExcluded, [provider]: next } }
        })
      },

      checkSchedules: async () => {
        for (const provider of PROVIDERS) {
          if (executingProviders.has(provider)) continue

          // Auto-switch mode is mutually exclusive with a per-account
          // schedule — when armed, it owns this provider's evaluation.
          const auto = get().autoSwitch[provider]
          if (auto) {
            if (auto.notBefore !== undefined && Date.now() < auto.notBefore) continue
            // Due when the window nearest its threshold has reached it — the
            // 5-hour or the weekly one, whichever comes first.
            const reading = getAutoSwitchReading(provider)
            if (reading === null || reading.percent < reading.thresholdPercent) continue
            // `auto` is replaced (new createdAt) whenever the thresholds
            // change, and every await below re-checks createdAt — so these
            // stay the armed thresholds for the whole attempt.
            const thresholds = autoSwitchThresholds(auto)

            const backOff = (delayMs: number = RETRY_DELAY_MS): void => {
              set((state) => {
                const current = state.autoSwitch[provider]
                if (!current || current.createdAt !== auto.createdAt) return state
                return {
                  autoSwitch: {
                    ...state.autoSwitch,
                    [provider]: { ...current, notBefore: Date.now() + delayMs }
                  }
                }
              })
            }

            executingProviders.add(provider)
            try {
              // Without knowing which account is active we can't exclude it
              // from the candidate pool (risking a pointless self-switch) —
              // resolve the email first, fetching it if the store has none.
              let activeEmail = activeEmailFor(provider)
              if (activeEmail === null) {
                await useAccountStore
                  .getState()
                  .fetchEmail(provider)
                  .catch(() => {})
                activeEmail = activeEmailFor(provider)
              }
              if (activeEmail === null) {
                toast.error('Auto-switch: could not identify the active account')
                backOff()
                continue
              }

              // Refresh saved accounts so the pick is based on current numbers
              // — but only the ones with a chance of being viable, and only
              // those not already refreshed within the sweep window (the
              // pre-warm's data is relied on rather than fetched again). A
              // usage window only accrues until its (known, future) reset time, so
              // an account whose cached utilization is already at/over its
              // threshold provably stays there: refreshing it is a wasted
              // request. Anything short of that proof — unknown usage, a
              // passed or missing reset time — stays in the sweep, and the
              // active account is skipped (it is never a candidate). Before
              // the first successful account-list load there is nothing to
              // prove non-viability from — fall back to the full sweep.
              const excludeAccountIds = computeSweepExclusions(provider, thresholds, activeEmail)
              // Even when every known account is excluded the (then refresh-
              // free) sweep still runs: the main process lists accounts from
              // the DB, so it refreshes anything this renderer hasn't seen
              // yet, and the post-sweep reload revalidates the cached list.

              // Who else is on which account, asked for alongside the sweep
              // so it costs the switch no extra time. It never rejects and
              // gives up after a few seconds (empty: every account counts as
              // free, the pick is then the reset order alone).
              const otherUsersRequest = fetchOtherAccountUsers(provider)

              let results: RefreshAllResultItem[] | null = null
              let sweepFailed = false
              try {
                results = await useUsageStore
                  .getState()
                  .refreshAllForProvider(provider, excludeAccountIds, {
                    maxAgeMs: AUTO_SWITCH_SWEEP_MAX_AGE_MS
                  })
              } catch {
                sweepFailed = true
              }
              const otherUsers = await otherUsersRequest

              // The sweep awaited an IPC round-trip — the user may have
              // toggled auto-switch off (or re-armed it) in the meantime.
              const latest = get().autoSwitch[provider]
              if (!latest || latest.createdAt !== auto.createdAt) continue

              if (sweepFailed) {
                backOff()
                continue
              }
              // Another sweep was already in flight: its numbers may be
              // mid-write, so skip this round and re-evaluate next tick.
              if (results === null) continue

              const succeededIds = new Set(
                results.filter((r) => r.success).map((r) => r.accountId)
              )
              const now = Date.now()
              const ignoreFable = ignoreFableForAutoSwitch()
              // Eligible: the refresh succeeded, the token is valid, it's not
              // the account we're leaving, the user hasn't removed it from
              // auto-switch, its windows carry CURRENT data
              // (all-expired resets right after a refresh means its live usage
              // is unknown, not zero), and it isn't itself at/over a
              // threshold (hopping there would immediately re-trigger).
              const candidates = useUsageStore
                .getState()
                .savedAccounts[provider].filter(
                  (a) =>
                    succeededIds.has(a.id) &&
                    a.status === 'ok' &&
                    a.email !== activeEmail &&
                    !isExcludedFromAutoSwitch(get().autoSwitchExcluded, provider, a.email)
                )
                .map((a) => ({ account: a, usage: savedAccountUsage(provider, a) }))
                .filter(
                  (c): c is { account: SavedAccountDTO; usage: UsageData } => c.usage !== null
                )
                .map((c) => ({
                  ...c,
                  usage: autoSwitchUsage(c.usage, ignoreFable),
                  otherUsers: otherUsers.get(accountUsersKey(c.account.email)) ?? 0
                }))
                .filter((c) => isBelowThresholds(c.usage, thresholds, now))

              // Prefers accounts comfortably under the thresholds, soonest
              // 7-day reset first — an account other people are already on
              // ranks as resetting a day later; otherwise the best headroom
              // score.
              const best = pickAutoSwitchTarget(candidates, thresholds, now)
              if (!best) {
                toast.error(
                  `Auto-switch: no other account below ${describeAutoSwitchThresholds(thresholds)} usage to switch to`
                )
                backOff()
                continue
              }

              // switchAccount toasts success/failure itself, and the mode
              // stays armed either way. A failure pauses re-evaluation for the
              // full retry delay so a persistent problem doesn't retry (and
              // toast) every tick; a success pauses only for the short switch
              // cooldown so the next crossing is caught promptly.
              const switched = await useUsageStore.getState().switchAccount(best.account.id)
              if (switched && best.account.last_usage) {
                // Seed the active-usage slot from the account we just picked:
                // until the post-switch refresh lands (it can fail or be rate
                // limited indefinitely), the slot would otherwise keep the
                // PREVIOUS account's exhausted numbers and hop away from a
                // healthy account on every cooldown expiry. A successful
                // refresh simply overwrites the seed with live data.
                if (provider === 'anthropic') {
                  useUsageStore.setState({
                    anthropicUsage: best.account.last_usage as UsageData,
                    // Seeded cache, not live data: the burn-rate predictor
                    // must re-anchor on it without calibrating.
                    anthropicUsageFromFetch: false
                  })
                } else {
                  useUsageStore.setState({
                    openaiUsage: best.account.last_usage as OpenAIUsageData
                  })
                }
              }
              backOff(switched ? SWITCH_COOLDOWN_MS : RETRY_DELAY_MS)
            } finally {
              executingProviders.delete(provider)
            }
            continue
          }

          const schedule = get().schedules[provider]
          if (!schedule) continue
          if (schedule.notBefore !== undefined && Date.now() < schedule.notBefore) continue

          // Already on the target account (e.g. the user switched manually) —
          // the schedule is moot, drop it silently.
          const activeEmail = activeEmailFor(provider)
          if (schedule.email !== null && activeEmail !== null && schedule.email === activeEmail) {
            get().cancelSchedule(provider)
            continue
          }

          // Target removed while still pending (e.g. via the remove-account
          // UI): cancel right away rather than at due time — a usage schedule
          // that never fires would otherwise linger with no row to cancel it
          // from. Only a successfully loaded list is authoritative (even when
          // empty, e.g. the last account was removed); before the first load
          // the check is deferred to the due-time reload below.
          const usageState = useUsageStore.getState()
          const knownAccounts = usageState.savedAccounts[provider]
          if (
            usageState.savedAccountsLoaded[provider] &&
            !knownAccounts.some((a) => a.id === schedule.accountId)
          ) {
            get().cancelSchedule(provider)
            toast.error(
              `Scheduled switch canceled: ${schedule.email ?? 'account'} is no longer saved`
            )
            continue
          }

          let due = false
          if (schedule.mode === 'time') {
            due = schedule.executeAt !== null && Date.now() >= schedule.executeAt
          } else {
            const percent = getActiveUsagePercent(provider)
            due =
              percent !== null &&
              schedule.thresholdPercent !== null &&
              percent >= schedule.thresholdPercent
          }
          if (!due) continue

          // Re-entrancy during the awaits below is blocked by executingProviders,
          // so the schedule can stay in place until the switch outcome is known —
          // a transient failure must not silently drop the user's schedule.
          executingProviders.add(provider)
          try {
            // Make sure the target account still exists before switching.
            let accounts = useUsageStore.getState().savedAccounts[provider]
            if (!accounts.some((a) => a.id === schedule.accountId)) {
              try {
                await useUsageStore.getState().loadSavedAccounts(provider)
              } catch {
                // Can't tell whether the account is gone — keep the schedule
                // and let a later check retry.
                continue
              }
              accounts = useUsageStore.getState().savedAccounts[provider]

              // The reload awaited an IPC round-trip — the user may have
              // canceled or replaced the schedule in the meantime.
              const latest = get().schedules[provider]
              if (!latest || latest.createdAt !== schedule.createdAt) continue
            }

            if (!accounts.some((a) => a.id === schedule.accountId)) {
              get().cancelSchedule(provider)
              toast.error(
                `Scheduled switch canceled: ${schedule.email ?? 'account'} is no longer saved`
              )
              continue
            }

            // switchAccount toasts success/failure itself. Both outcome paths
            // guard on createdAt: the user may have replaced the schedule
            // while the switch was in flight, and the replacement must survive.
            const switched = await useUsageStore.getState().switchAccount(schedule.accountId)
            if (switched) {
              set((state) => {
                const current = state.schedules[provider]
                if (!current || current.createdAt !== schedule.createdAt) return state
                const { [provider]: _, ...rest } = state.schedules
                return { schedules: rest }
              })
            } else {
              // Keep the schedule but back off so a persistent failure doesn't
              // retry (and toast) on every tick.
              set((state) => {
                const current = state.schedules[provider]
                if (!current || current.createdAt !== schedule.createdAt) return state
                return {
                  schedules: {
                    ...state.schedules,
                    [provider]: { ...current, notBefore: Date.now() + RETRY_DELAY_MS }
                  }
                }
              })
            }
          } finally {
            executingProviders.delete(provider)
          }
        }
      }
    }),
    {
      name: 'hive-account-switch-schedules',
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        schedules: state.schedules,
        autoSwitch: state.autoSwitch,
        autoSwitchExcluded: state.autoSwitchExcluded,
        lastAutoSwitchThresholds: state.lastAutoSwitchThresholds
      })
    }
  )
)

/**
 * The thresholds auto-switch is armed with for `provider`, or undefined while
 * it is off. Subscribes to the two numbers rather than the config object, so
 * a retry back-off (which rewrites the config) doesn't re-render the caller.
 */
export function useAutoSwitchThresholds(provider: UsageProvider): AutoSwitchThresholds | undefined {
  const thresholdPercent = useAccountScheduleStore((s) => s.autoSwitch[provider]?.thresholdPercent)
  const weeklyThresholdPercent = useAccountScheduleStore(
    (s) => s.autoSwitch[provider]?.weeklyThresholdPercent
  )
  return useMemo(
    () =>
      thresholdPercent === undefined
        ? undefined
        : autoSwitchThresholds({ thresholdPercent, weeklyThresholdPercent }),
    [thresholdPercent, weeklyThresholdPercent]
  )
}

/** Human-readable description of a pending schedule, e.g. "in 42m" / "at 80% usage". */
export function describeSchedule(schedule: ScheduledSwitch, nowMs: number): string {
  if (schedule.mode === 'usage') {
    return `at ${schedule.thresholdPercent}% usage`
  }
  const remainingMs = Math.max(0, (schedule.executeAt ?? nowMs) - nowMs)
  const totalMinutes = Math.ceil(remainingMs / 60_000)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours > 0) return `in ${hours}h ${String(minutes).padStart(2, '0')}m`
  if (totalMinutes > 0) return `in ${totalMinutes}m`
  return 'in <1m'
}
