/**
 * Cron schedules for automations: parsing, time-zone aware "next run" and human descriptions.
 *
 * Hand-rolled (no dependency) so that daylight-saving behaviour is explicit:
 * - a wall time that does not exist (spring forward) fires at the first instant after the gap;
 * - a wall time that happens twice (fall back) fires on its first pass only.
 */

export const SCHEDULE_PRESETS = ['hourly', 'daily', 'weekdays', 'weekly', 'custom'] as const
export type SchedulePreset = (typeof SCHEDULE_PRESETS)[number]

export const MAX_CRON_LENGTH = 200

const MINUTE_MS = 60_000
/** How far ahead a schedule is searched: enough for Feb 29 (a 8-year gap across a century). */
const SEARCH_DAYS = 366 * 9

// ── Parsing ────────────────────────────────────────────────────────────────

export interface CronSpec {
  minutes: readonly number[]
  hours: readonly number[]
  /** 1-31 */
  daysOfMonth: readonly number[]
  /** 1-12 */
  months: readonly number[]
  /** 0-6, Sunday = 0 */
  daysOfWeek: readonly number[]
  /** Both day fields restricted: a day matches when EITHER does (standard cron). */
  dayFieldsOr: boolean
}

export type CronParseResult = { ok: true; spec: CronSpec } | { ok: false; error: string }

const MONTH_NAMES = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC'
]
const DOW_NAMES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']

interface FieldSpec {
  label: string
  min: number
  max: number
  names?: readonly string[]
  /** Offset of the first name (months start at 1). */
  nameBase?: number
}

const FIELDS: readonly FieldSpec[] = [
  { label: 'minute', min: 0, max: 59 },
  { label: 'hour', min: 0, max: 23 },
  { label: 'day of month', min: 1, max: 31 },
  { label: 'month', min: 1, max: 12, names: MONTH_NAMES, nameBase: 1 },
  { label: 'day of week', min: 0, max: 7, names: DOW_NAMES, nameBase: 0 }
]

function parseValue(raw: string, field: FieldSpec): number | null {
  const upper = raw.toUpperCase()
  if (field.names) {
    const index = field.names.indexOf(upper)
    if (index !== -1) return index + (field.nameBase ?? 0)
  }
  return /^\d{1,2}$/.test(raw) ? Number(raw) : null
}

function parseField(text: string, field: FieldSpec): number[] | string {
  const values = new Set<number>()
  for (const part of text.split(',')) {
    if (!part) return `Empty value in the ${field.label} field`
    const [rangeText, stepText, ...extra] = part.split('/')
    if (extra.length > 0) return `Invalid step in the ${field.label} field`
    let step = 1
    if (stepText !== undefined) {
      if (!/^\d+$/.test(stepText) || Number(stepText) < 1)
        return `Invalid step in the ${field.label} field`
      step = Number(stepText)
    }

    let start: number
    let end: number
    if (rangeText === '*' || rangeText === '?') {
      start = field.min
      // Day of week 7 is Sunday again, so `*` stops at 6.
      end = field.label === 'day of week' ? 6 : field.max
    } else if (rangeText.includes('-')) {
      const [a, b, ...more] = rangeText.split('-')
      const from = parseValue(a, field)
      const to = parseValue(b, field)
      if (more.length > 0 || from === null || to === null)
        return `Invalid range in the ${field.label} field`
      start = from
      end = to
    } else {
      const single = parseValue(rangeText, field)
      if (single === null) return `Invalid value "${rangeText}" in the ${field.label} field`
      start = single
      // "5/15" means "from 5, every 15".
      end = stepText !== undefined ? (field.label === 'day of week' ? 6 : field.max) : single
    }

    if (start < field.min || end > field.max || start > end) {
      return `${field.label} must be between ${field.min} and ${field.max}`
    }
    for (let v = start; v <= end; v += step)
      values.add(field.label === 'day of week' && v === 7 ? 0 : v)
  }
  return [...values].sort((a, b) => a - b)
}

export function parseCron(expression: string): CronParseResult {
  const trimmed = expression.trim()
  if (!trimmed) return { ok: false, error: 'Enter a cron expression' }
  if (trimmed.length > MAX_CRON_LENGTH)
    return { ok: false, error: 'The cron expression is too long' }
  const parts = trimmed.split(/\s+/)
  if (parts.length !== 5) {
    return {
      ok: false,
      error: 'A cron expression has 5 fields: minute hour day-of-month month day-of-week'
    }
  }

  const parsed: number[][] = []
  for (let i = 0; i < 5; i++) {
    const result = parseField(parts[i], FIELDS[i])
    if (typeof result === 'string') return { ok: false, error: result }
    parsed.push(result)
  }
  const domRestricted = parts[2] !== '*' && parts[2] !== '?'
  const dowRestricted = parts[4] !== '*' && parts[4] !== '?'
  return {
    ok: true,
    spec: {
      minutes: parsed[0],
      hours: parsed[1],
      daysOfMonth: parsed[2],
      months: parsed[3],
      daysOfWeek: parsed[4],
      dayFieldsOr: domRestricted && dowRestricted
    }
  }
}

// ── Time zones ─────────────────────────────────────────────────────────────

export function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone })
    return true
  } catch {
    return false
  }
}

export function systemTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

interface ZonedParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
}

const formatterCache = new Map<string, Intl.DateTimeFormat>()

function formatterFor(timezone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timezone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric'
    })
    formatterCache.set(timezone, formatter)
  }
  return formatter
}

function zonedParts(instant: number, timezone: string): ZonedParts {
  const parts: Record<string, number> = {}
  for (const part of formatterFor(timezone).formatToParts(new Date(instant))) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value)
  }
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    // Some engines report midnight as 24 even with h23.
    hour: parts.hour === 24 ? 0 : parts.hour,
    minute: parts.minute
  }
}

/** Offset of `timezone` from UTC at `instant`, in ms (positive = ahead of UTC). */
function offsetAt(instant: number, timezone: string): number {
  const p = zonedParts(instant, timezone)
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute)
  return asUtc - Math.floor(instant / MINUTE_MS) * MINUTE_MS
}

/** The instant a wall-clock time happens in `timezone` (see the file header for DST rules). */
export function zonedToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone: string
): number {
  const wall = Date.UTC(year, month - 1, day, hour, minute)
  // Offsets just before and after the day: they bracket any transition within it.
  const before = offsetAt(wall - 24 * 3_600_000, timezone)
  const after = offsetAt(wall + 24 * 3_600_000, timezone)
  const candidates = [...new Set([wall - before, wall - after])].filter((instant) => {
    const p = zonedParts(instant, timezone)
    return (
      p.year === year &&
      p.month === month &&
      p.day === day &&
      p.hour === hour &&
      p.minute === minute
    )
  })
  // Fall back: both candidates are valid, the earlier one is the first pass.
  if (candidates.length > 0) return Math.min(...candidates)
  // Spring forward: the wall time does not exist; land just after the gap.
  return wall - before
}

// ── Occurrences ────────────────────────────────────────────────────────────

function dayMatches(spec: CronSpec, month: number, day: number, weekday: number): boolean {
  if (!spec.months.includes(month)) return false
  const domMatch = spec.daysOfMonth.includes(day)
  const dowMatch = spec.daysOfWeek.includes(weekday)
  if (spec.dayFieldsOr) return domMatch || dowMatch
  return domMatch && dowMatch
}

/** The first run strictly after `after` (epoch ms), or null when the schedule never fires. */
export function nextOccurrenceAfter(
  spec: CronSpec,
  after: number,
  timezone: string
): number | null {
  const start = zonedParts(after, timezone)
  for (let offset = 0; offset < SEARCH_DAYS; offset++) {
    const date = new Date(Date.UTC(start.year, start.month - 1, start.day + offset))
    const year = date.getUTCFullYear()
    const month = date.getUTCMonth() + 1
    const day = date.getUTCDate()
    if (!dayMatches(spec, month, day, date.getUTCDay())) continue
    for (const hour of spec.hours) {
      for (const minute of spec.minutes) {
        const instant = zonedToUtc(year, month, day, hour, minute, timezone)
        if (instant > after) return instant
      }
    }
  }
  return null
}

/**
 * The latest run at or before `now`, but not before `from` (a known occurrence, usually the
 * stored `next_run_at`). Several missed slots therefore collapse into one. Searches backwards
 * from `now` day by day, so a long gap on a minutely schedule costs one day's slots, not one
 * search per missed minute.
 */
export function latestOccurrenceAtOrBefore(
  spec: CronSpec,
  from: number,
  now: number,
  timezone: string
): number {
  if (now <= from) return from
  const end = zonedParts(now, timezone)
  for (let offset = 0; offset < SEARCH_DAYS; offset++) {
    const date = new Date(Date.UTC(end.year, end.month - 1, end.day - offset))
    const year = date.getUTCFullYear()
    const month = date.getUTCMonth() + 1
    const day = date.getUTCDate()
    // The whole day is before `from`: nothing later than `from` is left to find.
    if (zonedToUtc(year, month, day, 23, 59, timezone) < from) break
    if (!dayMatches(spec, month, day, date.getUTCDay())) continue
    // Compare real instants, not wall times: across a clock change a later wall time can be an
    // earlier instant (a shifted slot in a skipped hour), so the latest one is not the first found.
    let latest: number | null = null
    for (const hour of spec.hours) {
      for (const minute of spec.minutes) {
        const instant = zonedToUtc(year, month, day, hour, minute, timezone)
        if (instant <= now && (latest === null || instant > latest)) latest = instant
      }
    }
    if (latest !== null) return latest > from ? latest : from
  }
  return from
}

/** The next `count` runs after `after`, for the UI preview. */
export function previewOccurrences(
  spec: CronSpec,
  after: number,
  timezone: string,
  count: number
): number[] {
  const out: number[] = []
  let cursor = after
  for (let i = 0; i < count; i++) {
    const next = nextOccurrenceAfter(spec, cursor, timezone)
    if (next === null) break
    out.push(next)
    cursor = next
  }
  return out
}

// ── Presets ────────────────────────────────────────────────────────────────

export interface ScheduleInput {
  preset: SchedulePreset
  /** `HH:MM` for daily / weekdays / weekly; hourly uses only the minutes. */
  time: string
  /** 0 (Sunday) - 6, weekly only. */
  day: number
  /** 5-field cron, custom only. */
  cron: string
}

export const DEFAULT_SCHEDULE: ScheduleInput = {
  preset: 'daily',
  time: '09:00',
  day: 1,
  cron: '0 9 * * *'
}

export function parseTime(time: string): { hour: number; minute: number } | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim())
  if (!match) return null
  const hour = Number(match[1])
  const minute = Number(match[2])
  return hour <= 23 && minute <= 59 ? { hour, minute } : null
}

/** The cron expression a schedule input compiles to, or an error. */
export function scheduleToCron(
  input: ScheduleInput
): { ok: true; cron: string } | { ok: false; error: string } {
  if (input.preset === 'custom') {
    const parsed = parseCron(input.cron)
    return parsed.ok ? { ok: true, cron: input.cron.trim() } : { ok: false, error: parsed.error }
  }
  const time = parseTime(input.time)
  if (!time) return { ok: false, error: 'Time must look like 09:30' }
  switch (input.preset) {
    case 'hourly':
      return { ok: true, cron: `${time.minute} * * * *` }
    case 'daily':
      return { ok: true, cron: `${time.minute} ${time.hour} * * *` }
    case 'weekdays':
      return { ok: true, cron: `${time.minute} ${time.hour} * * 1-5` }
    case 'weekly':
      if (!Number.isInteger(input.day) || input.day < 0 || input.day > 6) {
        return { ok: false, error: 'Pick a day of the week' }
      }
      return { ok: true, cron: `${time.minute} ${time.hour} * * ${input.day}` }
  }
}

const WEEKDAY_LABEL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

export function describeSchedule(input: ScheduleInput): string {
  const time = parseTime(input.time)
  const at = time
    ? `${String(time.hour).padStart(2, '0')}:${String(time.minute).padStart(2, '0')}`
    : input.time
  switch (input.preset) {
    case 'hourly':
      return `Every hour at :${String(time?.minute ?? 0).padStart(2, '0')}`
    case 'daily':
      return `Every day at ${at}`
    case 'weekdays':
      return `Weekdays at ${at}`
    case 'weekly':
      return `Every ${WEEKDAY_LABEL[input.day] ?? 'week'} at ${at}`
    case 'custom':
      return `Cron ${input.cron.trim()}`
  }
}

/** Compact "in 2h" / "in 3d" label for a future instant. */
export function formatUntil(target: number, now: number): string {
  const diff = target - now
  if (diff <= 0) return 'now'
  const minutes = Math.round(diff / MINUTE_MS)
  if (minutes < 60) return `in ${Math.max(minutes, 1)}m`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `in ${hours}h`
  return `in ${Math.round(hours / 24)}d`
}
