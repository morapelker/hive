import { describe, expect, it } from 'vitest'
import { diffStatuses, type StatusMap } from './agent-status-persistence'

const entry = (status: 'working' | 'completed' | 'unread', timestamp: number) => ({
  status,
  timestamp
})

describe('diffStatuses', () => {
  it('saves a new status once and not again while it is unchanged', () => {
    const saved = new Map<string, string>()
    const first = diffStatuses({}, { a: entry('working', 1) }, saved)
    expect(first.upserts).toEqual([{ session_id: 'a', status: 'working', updated_at: 1 }])

    // A new object with the same status and timestamp is not a change.
    const again = diffStatuses({ a: entry('working', 1) }, { a: entry('working', 1) }, saved)
    expect(again).toEqual({ upserts: [], removes: [] })
  })

  it('saves a status that changed', () => {
    const saved = new Map<string, string>()
    const prev: StatusMap = { a: entry('working', 1) }
    diffStatuses({}, prev, saved)
    const diff = diffStatuses(prev, { a: entry('completed', 2) }, saved)
    expect(diff.upserts).toEqual([{ session_id: 'a', status: 'completed', updated_at: 2 }])
  })

  it('removes a session whose key is gone or whose entry became null', () => {
    const saved = new Map<string, string>()
    const prev: StatusMap = { a: entry('completed', 1), b: entry('unread', 1) }
    diffStatuses({}, prev, saved)
    const diff = diffStatuses(prev, { b: null }, saved)
    expect(diff.removes.sort()).toEqual(['a', 'b'])
    expect(diff.upserts).toEqual([])
  })

  it('ignores a null entry for a session that was never saved', () => {
    const diff = diffStatuses({}, { a: null }, new Map())
    expect(diff).toEqual({ upserts: [], removes: [] })
  })
})
