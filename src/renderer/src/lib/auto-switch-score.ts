import type { SavedUsageStatus, ScopedUsageWindow, UsageData } from '@shared/types/usage'

// How much each window's remaining headroom counts toward an account's score.
// The 5h window dominates when the plan has one: it resets within hours, so
// headroom there is worth the most right now, while weekly and per-model
// (Fable/Opus) windows recover slowly. Anthropic dropped the 5h limit from
// many plans (the usage API then reports `five_hour: null`), and a window the
// account doesn't have is left out of the score: weights are renormalized over
// the windows that exist, as they already are for an account with no scoped
// windows.
const FIVE_HOUR_WEIGHT = 0.5
const SEVEN_DAY_WEIGHT = 0.25
const SCOPED_WEIGHT = 0.25

interface WindowLike {
  utilization: number
  resets_at: string | null
}

/**
 * The two groups of usage windows auto-switch can hold to different
 * thresholds: the 5-hour window, and the weekly ones — the 7-day window and
 * the per-model (Fable/Opus) windows, which are weekly too.
 */
export type AutoSwitchWindowGroup = 'fiveHour' | 'weekly'

/**
 * The utilization percents at or above which auto-switch hops, per window
 * group. The two are equal unless the user split them (Usage popover ›
 * Auto-switch account › expand).
 */
export interface AutoSwitchThresholds {
  fiveHourPercent: number
  weeklyPercent: number
}

/** One threshold for every window — auto-switch's default, unsplit setup. */
export function uniformThresholds(percent: number): AutoSwitchThresholds {
  return { fiveHourPercent: percent, weeklyPercent: percent }
}

export function thresholdForGroup(
  thresholds: AutoSwitchThresholds,
  group: AutoSwitchWindowGroup
): number {
  return group === 'fiveHour' ? thresholds.fiveHourPercent : thresholds.weeklyPercent
}

/** "90%" for one shared threshold, "90% 5h / 97% weekly" for split ones. */
export function describeAutoSwitchThresholds(thresholds: AutoSwitchThresholds): string {
  return thresholds.fiveHourPercent === thresholds.weeklyPercent
    ? `${thresholds.fiveHourPercent}%`
    : `${thresholds.fiveHourPercent}% 5h / ${thresholds.weeklyPercent}% weekly`
}

/** One usage window's utilization next to the threshold that applies to it. */
export interface ThresholdReading {
  group: AutoSwitchWindowGroup
  percent: number
  thresholdPercent: number
}

interface GroupedWindow extends WindowLike {
  group: AutoSwitchWindowGroup
}

// A reset time in the past means the cached utilization predates the window's
// reset: the window is empty again. null is NOT stale — it means "no active
// window" (same rule as UsageIndicator / useAccountScheduleStore).
function hasResetSince(resetsAt: string | null | undefined, nowMs: number): boolean {
  if (!resetsAt) return false
  const time = new Date(resetsAt).getTime()
  return !isNaN(time) && time < nowMs
}

function headroom(window: WindowLike, nowMs: number): number {
  if (hasResetSince(window.resets_at, nowMs)) return 100
  return Math.min(100, Math.max(0, 100 - window.utilization))
}

// The windows the account actually has, as one list. `five_hour` / `seven_day`
// are null on plans without that limit (null means "no window", not
// "unknown"), so a null slot is dropped rather than read as 0% or 100% used.
function accountWindows(usage: UsageData): GroupedWindow[] {
  const slots: (GroupedWindow | null)[] = [
    usage.five_hour && { ...usage.five_hour, group: 'fiveHour' },
    usage.seven_day && { ...usage.seven_day, group: 'weekly' },
    ...(usage.scoped ?? []).map((s): GroupedWindow => ({
      utilization: s.used_percent,
      resets_at: s.resets_at,
      group: 'weekly'
    }))
  ]
  return slots.filter((w): w is GroupedWindow => w !== null)
}

export function isFableWindow(window: ScopedUsageWindow): boolean {
  return window.label.toLowerCase() === 'fable'
}

/**
 * The usage auto-switch should reason about: with Settings › "Ignore Fable
 * usage for auto-switch" on, the Fable window is dropped so it neither
 * triggers a switch, disqualifies a candidate, nor drags its score down.
 */
export function autoSwitchUsage(usage: UsageData, ignoreFable: boolean): UsageData {
  if (!ignoreFable || !usage.scoped?.some(isFableWindow)) return usage
  return { ...usage, scoped: usage.scoped.filter((s) => !isFableWindow(s)) }
}

/**
 * Highest current utilization across an account's usage windows (5h, 7d and
 * scoped model windows), skipping windows the plan doesn't have (null) and
 * windows whose snapshot predates their own reset. Null when no window has
 * current data.
 */
export function getMaxUsagePercent(usage: UsageData, nowMs: number): number | null {
  const windows = accountWindows(usage).filter((w) => !hasResetSince(w.resets_at, nowMs))
  if (windows.length === 0) return null
  return Math.max(...windows.map((w) => w.utilization))
}

/**
 * Each of the account's CURRENT usage windows next to the threshold it is
 * held to: windows the plan doesn't have (null) and windows whose snapshot
 * predates their own reset are left out. Empty when no window has current
 * data.
 */
export function thresholdReadings(
  usage: UsageData,
  thresholds: AutoSwitchThresholds,
  nowMs: number
): ThresholdReading[] {
  return accountWindows(usage)
    .filter((w) => !hasResetSince(w.resets_at, nowMs))
    .map((w) => ({
      group: w.group,
      percent: w.utilization,
      thresholdPercent: thresholdForGroup(thresholds, w.group)
    }))
}

/**
 * The reading nearest its threshold, or furthest past it — the one that
 * decides "whichever comes first": some window is at/over its threshold
 * exactly when this one is, and every window is at least N points under its
 * threshold exactly when this one is. With one shared threshold it is simply
 * the highest utilization. Null without readings.
 */
export function bindingReading(readings: ThresholdReading[]): ThresholdReading | null {
  let binding: ThresholdReading | null = null
  for (const reading of readings) {
    if (
      binding === null ||
      reading.thresholdPercent - reading.percent < binding.thresholdPercent - binding.percent
    ) {
      binding = reading
    }
  }
  return binding
}

/**
 * True when the account has current usage data and every current window sits
 * more than `marginPercent` points below its threshold (strictly below it
 * for the default margin of 0).
 */
export function isBelowThresholds(
  usage: UsageData,
  thresholds: AutoSwitchThresholds,
  nowMs: number,
  marginPercent = 0
): boolean {
  const binding = bindingReading(thresholdReadings(usage, thresholds, nowMs))
  return binding !== null && binding.percent < binding.thresholdPercent - marginPercent
}

/**
 * True when the account provably sits at/over a threshold right now:
 * some window's cached utilization is at/over its threshold AND that window's reset time
 * is known to still be in the future — utilization only accrues until a
 * window resets, so a refresh cannot reveal a viable account. A window whose
 * reset time is null, invalid, or already passed offers no such guarantee and
 * never qualifies. Used to skip pointless refreshes in the auto-switch sweep.
 */
export function isProvablyAtOrAbove(
  usage: UsageData,
  thresholds: AutoSwitchThresholds,
  nowMs: number
): boolean {
  return accountWindows(usage).some((w) => {
    if (w.utilization < thresholdForGroup(thresholds, w.group)) return false
    if (!w.resets_at) return false
    const resetTime = new Date(w.resets_at).getTime()
    return !isNaN(resetTime) && resetTime > nowMs
  })
}

/**
 * 0-100 "how long will this account last" score used to pick the auto-switch
 * target: a weighted geometric mean of each window's remaining headroom.
 * Geometric (not arithmetic) so a single nearly-exhausted window drags the
 * score toward 0 no matter how empty the others are — an account at 95% Fable
 * usage must not win on the strength of an untouched 5h window. The scoped
 * component uses the WORST model window for the same reason. Only the windows
 * the plan has take part: a null 5h/7d slot contributes neither headroom nor
 * weight.
 */
export function scoreAccountHeadroom(usage: UsageData, nowMs: number): number {
  const components: { headroom: number; weight: number }[] = []
  if (usage.five_hour) {
    components.push({ headroom: headroom(usage.five_hour, nowMs), weight: FIVE_HOUR_WEIGHT })
  }
  if (usage.seven_day) {
    components.push({ headroom: headroom(usage.seven_day, nowMs), weight: SEVEN_DAY_WEIGHT })
  }

  const scoped = usage.scoped ?? []
  if (scoped.length > 0) {
    const worst = Math.min(
      ...scoped.map((s) => headroom({ utilization: s.used_percent, resets_at: s.resets_at }, nowMs))
    )
    components.push({ headroom: worst, weight: SCOPED_WEIGHT })
  }

  // No window at all (both slots null, nothing scoped): nothing reported can
  // run out, so the account has full headroom — and the renormalization
  // below never divides by a zero total weight.
  if (components.length === 0) return 100

  const totalWeight = components.reduce((sum, c) => sum + c.weight, 0)
  return components.reduce(
    (score, c) => score * Math.pow(c.headroom, c.weight / totalWeight),
    1
  )
}

// A candidate is "comfortable" when every window sits at least this many
// points below its armed threshold (under 80% for a 90% threshold): hopping
// there buys real runway instead of re-triggering a few prompts later.
export const AUTO_SWITCH_TARGET_MARGIN_PERCENT = 10

// When the account's running 7-day window resets; Infinity when none is
// running (the plan reports no weekly window, or the reset time is missing,
// invalid or already passed — the weekly usage is fresh, so nothing there is
// about to expire).
function sevenDayResetMs(usage: UsageData, nowMs: number): number {
  const resetsAt = usage.seven_day?.resets_at
  if (!resetsAt) return Infinity
  const time = new Date(resetsAt).getTime()
  return isNaN(time) || time < nowMs ? Infinity : time
}

// What an account someone else is already on costs it in the "soonest 7-day
// reset first" order: it is ranked as if its weekly window reset this much
// later, so an account nobody is on wins even when it resets up to a day
// after a shared one. The same flat day whether one person is on the account
// or several.
export const AUTO_SWITCH_SHARED_ACCOUNT_PENALTY_MS = 24 * 60 * 60_000

/** What pickAutoSwitchTarget reads of a candidate account. */
export interface AutoSwitchCandidate {
  usage: UsageData
  /**
   * How many OTHER people are on the account right now (the organisation's
   * members the usage popover draws on its row, without the caller). Absent
   * or 0 when nobody is, or when that is not known.
   */
  otherUsers?: number
}

function otherUsersOf(candidate: AutoSwitchCandidate): number {
  const count = candidate.otherUsers ?? 0
  return Number.isFinite(count) && count > 0 ? count : 0
}

/**
 * Picks the auto-switch target among eligible candidates (all already below
 * `thresholds`). Comfortable candidates — every window at least
 * AUTO_SWITCH_TARGET_MARGIN_PERCENT points under its threshold — win, and
 * among them the one whose 7-day window resets soonest: its remaining weekly
 * usage is the first to expire, so it gets burned first, while accounts with
 * no running weekly window are kept in reserve. An account other people are
 * already on counts as resetting AUTO_SWITCH_SHARED_ACCOUNT_PENALTY_MS later,
 * which spreads people over the accounts instead of piling them onto one.
 * Ties go to the account with fewer other people on it, then to the higher
 * headroom score. With no comfortable candidate the pick falls back to the
 * best headroom score (an exact tie going to fewer other people). Null when
 * there are no candidates.
 */
export function pickAutoSwitchTarget<T extends AutoSwitchCandidate>(
  candidates: T[],
  thresholds: AutoSwitchThresholds,
  nowMs: number
): T | null {
  const byHeadroomDesc = (a: T, b: T): number =>
    scoreAccountHeadroom(b.usage, nowMs) - scoreAccountHeadroom(a.usage, nowMs)
  const byFewerOtherUsers = (a: T, b: T): number => otherUsersOf(a) - otherUsersOf(b)
  // Infinity (no running weekly window) stays Infinity: such an account is
  // kept in reserve whoever is on it.
  const rankedResetMs = (c: T): number =>
    sevenDayResetMs(c.usage, nowMs) +
    (otherUsersOf(c) > 0 ? AUTO_SWITCH_SHARED_ACCOUNT_PENALTY_MS : 0)

  const comfortable = candidates.filter((c) =>
    isBelowThresholds(c.usage, thresholds, nowMs, AUTO_SWITCH_TARGET_MARGIN_PERCENT)
  )
  if (comfortable.length > 0) {
    return [...comfortable].sort((a, b) => {
      const resetA = rankedResetMs(a)
      const resetB = rankedResetMs(b)
      // Infinity - Infinity is NaN, so equal resets must short-circuit.
      return resetA === resetB
        ? byFewerOtherUsers(a, b) || byHeadroomDesc(a, b)
        : resetA - resetB
    })[0]
  }
  return [...candidates].sort((a, b) => byHeadroomDesc(a, b) || byFewerOtherUsers(a, b))[0] ?? null
}

/** Why an account the user removed from auto-switch can't be its target. */
export const AUTO_SWITCH_EXCLUDED_REASON = 'Removed from auto-switch — never an auto-switch target'

/**
 * Why an account can't be an auto-switch target right now, mirroring the
 * candidate filter in useAccountScheduleStore's sweep: the account must not be
 * removed from auto-switch, the token must be valid and every usage window
 * must sit below its armed threshold. Null when
 * the account is (or may turn out to be, once refreshed) a viable target —
 * unknown usage is not dimmed since the sweep refreshes it before deciding.
 * The active account is never a candidate, but it's the one being left, so
 * it isn't dimmed either.
 */
export function autoSwitchIneligibilityReason(
  row: { usage: UsageData | null; status: SavedUsageStatus; isActive: boolean },
  thresholds: AutoSwitchThresholds | undefined,
  nowMs: number,
  ignoreFable = false,
  excludedFromAutoSwitch = false
): string | null {
  if (thresholds === undefined || row.isActive) return null
  if (excludedFromAutoSwitch) return AUTO_SWITCH_EXCLUDED_REASON
  if (row.status === 'stale') return 'Expired — not an auto-switch target'
  if (row.status === 'error') return 'Refresh failed — not an auto-switch target'
  if (!row.usage) return null
  const binding = bindingReading(
    thresholdReadings(autoSwitchUsage(row.usage, ignoreFable), thresholds, nowMs)
  )
  if (binding === null || binding.percent < binding.thresholdPercent) return null
  // Split thresholds: name the window, since "below 90%" alone would read as
  // wrong next to a weekly bar the user allowed up to 97%.
  const at =
    thresholds.fiveHourPercent === thresholds.weeklyPercent
      ? 'At'
      : binding.group === 'fiveHour'
        ? '5h usage at'
        : 'Weekly usage at'
  return `${at} ${Math.round(binding.percent)}% — auto-switch only targets accounts below ${binding.thresholdPercent}%`
}
