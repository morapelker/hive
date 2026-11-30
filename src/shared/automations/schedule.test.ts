import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SCHEDULE,
  describeSchedule,
  isValidTimezone,
  latestOccurrenceAtOrBefore,
  nextOccurrenceAfter,
  parseCron,
  previewOccurrences,
  scheduleToCron,
  zonedToUtc,
  type CronSpec
} from './schedule'

const spec = (expr: string): CronSpec => {
  const parsed = parseCron(expr)
  if (!parsed.ok) throw new Error(parsed.error)
  return parsed.spec
}
const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString())
const at = (value: string): number => Date.parse(value)

describe('parseCron', () => {
  it('parses stars, lists, ranges and steps', () => {
    expect(spec('*/15 9-17 * * 1-5')).toMatchObject({
      minutes: [0, 15, 30, 45],
      hours: [9, 10, 11, 12, 13, 14, 15, 16, 17],
      daysOfWeek: [1, 2, 3, 4, 5],
      dayFieldsOr: false
    })
    expect(spec('0,30 8 1,15 * *').minutes).toEqual([0, 30])
    expect(spec('5/20 * * * *').minutes).toEqual([5, 25, 45])
    expect(spec('0 0 * JAN,MAR *').months).toEqual([1, 3])
    expect(spec('0 0 * * MON-FRI').daysOfWeek).toEqual([1, 2, 3, 4, 5])
  })

  it('treats day-of-week 7 as Sunday and ORs restricted day fields', () => {
    expect(spec('0 0 * * 7').daysOfWeek).toEqual([0])
    expect(spec('0 0 13 * 5').dayFieldsOr).toBe(true)
    expect(spec('0 0 13 * *').dayFieldsOr).toBe(false)
  })

  it.each([
    ['', 'Enter'],
    ['* * * *', '5 fields'],
    ['60 * * * *', 'between'],
    ['* 24 * * *', 'between'],
    ['*/0 * * * *', 'step'],
    ['5-1 * * * *', 'between'],
    ['a * * * *', 'Invalid value'],
    ['1,,2 * * * *', 'Empty'],
    ['* * * * * *', '5 fields']
  ])('rejects %j', (expr, message) => {
    const result = parseCron(expr)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain(message)
  })

  it('rejects an oversized expression', () => {
    expect(parseCron('1 '.repeat(200)).ok).toBe(false)
  })
})

describe('nextOccurrenceAfter (UTC)', () => {
  it('finds the next daily run, strictly after the reference', () => {
    const s = spec('30 9 * * *')
    expect(iso(nextOccurrenceAfter(s, at('2026-11-19T08:00:00Z'), 'UTC'))).toBe(
      '2026-11-19T09:30:00.000Z'
    )
    expect(iso(nextOccurrenceAfter(s, at('2026-11-19T09:30:00Z'), 'UTC'))).toBe(
      '2026-11-20T09:30:00.000Z'
    )
    expect(iso(nextOccurrenceAfter(s, at('2026-11-19T09:30:30Z'), 'UTC'))).toBe(
      '2026-11-20T09:30:00.000Z'
    )
  })

  it('handles weekdays, weekly and month boundaries', () => {
    // 2026-11-20 is a Friday.
    expect(iso(nextOccurrenceAfter(spec('0 9 * * 1-5'), at('2026-11-20T10:00:00Z'), 'UTC'))).toBe(
      '2026-11-23T09:00:00.000Z'
    )
    expect(iso(nextOccurrenceAfter(spec('0 9 * * 0'), at('2026-11-20T10:00:00Z'), 'UTC'))).toBe(
      '2026-11-22T09:00:00.000Z'
    )
    expect(iso(nextOccurrenceAfter(spec('0 0 1 * *'), at('2026-11-30T12:00:00Z'), 'UTC'))).toBe(
      '2026-12-01T00:00:00.000Z'
    )
  })

  it('uses OR semantics when both day fields are restricted', () => {
    // "the 13th, or any Friday": from Mon Nov 9 the first match is Fri Nov 13 (both), then Fri Nov 20.
    const s = spec('0 0 13 * 5')
    expect(iso(nextOccurrenceAfter(s, at('2026-11-09T00:00:00Z'), 'UTC'))).toBe(
      '2026-11-13T00:00:00.000Z'
    )
    expect(iso(nextOccurrenceAfter(s, at('2026-11-13T00:00:00Z'), 'UTC'))).toBe(
      '2026-11-20T00:00:00.000Z'
    )
    // A Tuesday the 13th (Oct 2026 has Tue Oct 13) matches by day-of-month alone.
    expect(iso(nextOccurrenceAfter(s, at('2026-10-10T00:00:00Z'), 'UTC'))).toBe(
      '2026-10-13T00:00:00.000Z'
    )
  })

  it('finds Feb 29 across years and returns null for impossible dates', () => {
    expect(iso(nextOccurrenceAfter(spec('0 0 29 2 *'), at('2026-03-01T00:00:00Z'), 'UTC'))).toBe(
      '2028-02-29T00:00:00.000Z'
    )
    expect(nextOccurrenceAfter(spec('0 0 31 2 *'), at('2026-01-01T00:00:00Z'), 'UTC')).toBeNull()
  })

  it('supports every-N-minute schedules', () => {
    expect(iso(nextOccurrenceAfter(spec('*/20 * * * *'), at('2026-11-19T10:41:00Z'), 'UTC'))).toBe(
      '2026-11-19T11:00:00.000Z'
    )
  })
})

describe('time zones and DST (America/New_York)', () => {
  const tz = 'America/New_York'

  it('runs at the local wall time, not UTC', () => {
    // Nov 19 is EST (UTC-5): 09:00 local = 14:00Z.
    expect(iso(nextOccurrenceAfter(spec('0 9 * * *'), at('2026-11-19T00:00:00Z'), tz))).toBe(
      '2026-11-19T14:00:00.000Z'
    )
    // Jul 1 is EDT (UTC-4): 09:00 local = 13:00Z.
    expect(iso(nextOccurrenceAfter(spec('0 9 * * *'), at('2026-07-01T00:00:00Z'), tz))).toBe(
      '2026-07-01T13:00:00.000Z'
    )
  })

  it('keeps the local time across the spring-forward change', () => {
    // US DST starts Mar 8 2026. 09:00 local is 14:00Z on Mar 7 (EST), 13:00Z on Mar 9 (EDT).
    const s = spec('0 9 * * *')
    expect(iso(nextOccurrenceAfter(s, at('2026-03-07T15:00:00Z'), tz))).toBe(
      '2026-03-08T13:00:00.000Z'
    )
    expect(iso(nextOccurrenceAfter(s, at('2026-03-08T13:00:00Z'), tz))).toBe(
      '2026-03-09T13:00:00.000Z'
    )
  })

  it('moves a skipped wall time (02:30 on spring-forward day) to just after the gap', () => {
    // 02:30 does not exist on Mar 8 2026; the run lands at 03:30 EDT = 07:30Z.
    expect(iso(nextOccurrenceAfter(spec('30 2 * * *'), at('2026-03-08T00:00:00Z'), tz))).toBe(
      '2026-03-08T07:30:00.000Z'
    )
  })

  it('fires a repeated wall time (01:30 on fall-back day) only once, on its first pass', () => {
    // DST ends Nov 1 2026: 01:30 happens at 05:30Z (EDT) and again at 06:30Z (EST).
    const s = spec('30 1 * * *')
    const first = nextOccurrenceAfter(s, at('2026-11-01T00:00:00Z'), tz)
    expect(iso(first)).toBe('2026-11-01T05:30:00.000Z')
    expect(iso(nextOccurrenceAfter(s, first!, tz))).toBe('2026-11-02T06:30:00.000Z')
  })

  it('zonedToUtc agrees with plain offsets away from transitions', () => {
    expect(iso(zonedToUtc(2026, 11, 19, 9, 0, tz))).toBe('2026-11-19T14:00:00.000Z')
    expect(iso(zonedToUtc(2026, 6, 15, 9, 0, 'Asia/Tokyo'))).toBe('2026-06-15T00:00:00.000Z')
    expect(iso(zonedToUtc(2026, 6, 15, 9, 0, 'Asia/Kolkata'))).toBe('2026-06-15T03:30:00.000Z')
  })

  it('validates time zone names', () => {
    expect(isValidTimezone('Europe/Berlin')).toBe(true)
    expect(isValidTimezone('Mars/Olympus')).toBe(false)
  })
})

describe('latestOccurrenceAtOrBefore', () => {
  it('collapses several missed slots into the latest one', () => {
    const s = spec('0 * * * *')
    const missedFirst = at('2026-11-19T01:00:00Z')
    const now = at('2026-11-19T05:20:00Z')
    expect(iso(latestOccurrenceAtOrBefore(s, missedFirst, now, 'UTC'))).toBe(
      '2026-11-19T05:00:00.000Z'
    )
  })

  it('returns the start when nothing later is due', () => {
    const s = spec('0 9 * * *')
    const due = at('2026-11-19T09:00:00Z')
    expect(iso(latestOccurrenceAtOrBefore(s, due, at('2026-11-19T09:00:20Z'), 'UTC'))).toBe(
      '2026-11-19T09:00:00.000Z'
    )
  })

  it('finds the latest minute of a long minutely gap quickly', () => {
    const s = spec('* * * * *')
    const started = Date.now()
    const latest = latestOccurrenceAtOrBefore(
      s,
      at('2026-10-01T00:00:00Z'),
      at('2026-11-19T05:20:30Z'),
      'UTC'
    )
    expect(iso(latest)).toBe('2026-11-19T05:20:00.000Z')
    expect(Date.now() - started).toBeLessThan(500)
  })

  it('skips back over days the schedule does not run', () => {
    // Weekdays at 09:00; Sunday 2026-11-22 looks back to Friday the 20th.
    const s = spec('0 9 * * 1-5')
    expect(
      iso(
        latestOccurrenceAtOrBefore(s, at('2026-11-18T09:00:00Z'), at('2026-11-22T12:00:00Z'), 'UTC')
      )
    ).toBe('2026-11-20T09:00:00.000Z')
  })

  it('works in a zone with an offset', () => {
    const s = spec('30 8 * * *')
    expect(
      iso(
        latestOccurrenceAtOrBefore(
          s,
          at('2026-11-10T06:30:00Z'),
          at('2026-11-19T07:00:00Z'),
          'Asia/Jerusalem'
        )
      )
    ).toBe('2026-11-19T06:30:00.000Z')
  })
})

describe('latestOccurrenceAtOrBefore across a clock change', () => {
  it('returns the latest real instant when a shifted slot lands after a later wall time', () => {
    // Lord Howe jumps 02:00 -> 02:30 on 2026-10-04: 02:20 does not exist and is shifted
    // forward, landing after the real 02:40.
    const s = spec('20,40 2 * * *')
    const now = at('2026-10-03T15:55:00Z')
    const a = latestOccurrenceAtOrBefore(s, at('2026-10-02T15:00:00Z'), now, 'Australia/Lord_Howe')
    const slots = [20, 40]
      .map((m) => zonedToUtc(2026, 10, 4, 2, m, 'Australia/Lord_Howe'))
      .filter((t) => t <= now)
    // The case only matters when the shifted 02:20 really lands after 02:40.
    expect(slots).toHaveLength(2)
    expect(slots[0]).toBeGreaterThan(slots[1])
    expect(a).toBe(slots[0])
  })
})

describe('previewOccurrences', () => {
  it('lists the next runs in order', () => {
    const runs = previewOccurrences(spec('0 9 * * 1-5'), at('2026-11-20T10:00:00Z'), 'UTC', 3)
    expect(runs.map(iso)).toEqual([
      '2026-11-23T09:00:00.000Z',
      '2026-11-24T09:00:00.000Z',
      '2026-11-25T09:00:00.000Z'
    ])
  })
})

describe('presets', () => {
  const base = DEFAULT_SCHEDULE
  it.each([
    [{ ...base, preset: 'hourly', time: '00:15' }, '15 * * * *'],
    [{ ...base, preset: 'daily', time: '09:05' }, '5 9 * * *'],
    [{ ...base, preset: 'weekdays', time: '18:30' }, '30 18 * * 1-5'],
    [{ ...base, preset: 'weekly', time: '07:00', day: 3 }, '0 7 * * 3'],
    [{ ...base, preset: 'custom', cron: ' */10 * * * * ' }, '*/10 * * * *']
  ] as const)('compiles %j to %s', (input, cron) => {
    expect(scheduleToCron(input)).toEqual({ ok: true, cron })
  })

  it('rejects bad input', () => {
    expect(scheduleToCron({ ...base, time: '25:00' }).ok).toBe(false)
    expect(scheduleToCron({ ...base, preset: 'weekly', day: 9 }).ok).toBe(false)
    expect(scheduleToCron({ ...base, preset: 'custom', cron: 'nope' }).ok).toBe(false)
  })

  it('describes schedules for humans', () => {
    expect(describeSchedule({ ...base, preset: 'weekdays', time: '9:00' })).toBe(
      'Weekdays at 09:00'
    )
    expect(describeSchedule({ ...base, preset: 'weekly', time: '07:00', day: 1 })).toBe(
      'Every Monday at 07:00'
    )
    expect(describeSchedule({ ...base, preset: 'hourly', time: '00:05' })).toBe('Every hour at :05')
    expect(describeSchedule({ ...base, preset: 'custom', cron: '0 0 * * *' })).toBe(
      'Cron 0 0 * * *'
    )
  })
})
