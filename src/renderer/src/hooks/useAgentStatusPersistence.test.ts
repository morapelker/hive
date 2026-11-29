import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { sync, history } = vi.hoisted(() => ({
  sync: vi.fn(async () => undefined),
  history: vi.fn(async () => [] as unknown[])
}))
vi.mock('@/api/agent-status-api', () => ({ agentStatusApi: { sync, history } }))

import { useAgentStatusPersistence } from './useAgentStatusPersistence'
import { useAgentHistoryStore } from '@/stores/useAgentHistoryStore'
import { useWorktreeStatusStore } from '@/stores/useWorktreeStatusStore'
import { useSessionStore } from '@/stores/useSessionStore'

beforeEach(() => {
  vi.useFakeTimers()
  sync.mockClear()
  history.mockClear()
  useWorktreeStatusStore.setState({ sessionStatuses: {} })
  useAgentHistoryStore.setState({ rows: [], superseded: new Set() })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('useAgentStatusPersistence', () => {
  it('loads the saved history on mount without saving anything', () => {
    renderHook(() => useAgentStatusPersistence())
    expect(history).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(2000)
    expect(sync).not.toHaveBeenCalled()
  })

  it('saves status changes in one debounced batch and supersedes the saved row', () => {
    renderHook(() => useAgentStatusPersistence())
    act(() => {
      useWorktreeStatusStore.setState({
        sessionStatuses: { a: { status: 'working', timestamp: 1 } }
      })
      useWorktreeStatusStore.setState({
        sessionStatuses: {
          a: { status: 'completed', timestamp: 2 },
          b: { status: 'permission', timestamp: 2 }
        }
      })
    })
    expect(sync).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(600)
    })
    expect(sync).toHaveBeenCalledTimes(1)
    const batch = (sync.mock.calls[0] as unknown[])[0] as {
      upserts: Array<{ session_id: string; status: string }>
      removes: string[]
    }
    expect(batch.upserts.map((u) => `${u.session_id}:${u.status}`).sort()).toEqual([
      'a:completed',
      'b:permission'
    ])
    expect(batch.removes).toEqual([])
    expect(useAgentHistoryStore.getState().superseded.has('a')).toBe(true)
  })

  it('removes a session whose status was cleared', () => {
    renderHook(() => useAgentStatusPersistence())
    act(() => {
      useWorktreeStatusStore.setState({
        sessionStatuses: { a: { status: 'completed', timestamp: 1 } }
      })
      vi.advanceTimersByTime(600)
    })
    act(() => {
      useWorktreeStatusStore.setState({ sessionStatuses: {} })
      vi.advanceTimersByTime(600)
    })
    expect(sync).toHaveBeenCalledTimes(2)
    expect((sync.mock.calls[1] as unknown[])[0]).toEqual({ upserts: [], removes: ['a'] })
  })

  it('drops a restored session from the saved board when it is opened', () => {
    useAgentHistoryStore.setState({
      rows: [{ session_id: 'old' } as never],
      superseded: new Set()
    })
    renderHook(() => useAgentStatusPersistence())
    act(() => {
      useSessionStore.setState({ activeSessionId: 'old' })
      vi.advanceTimersByTime(600)
    })
    expect(useAgentHistoryStore.getState().superseded.has('old')).toBe(true)
    expect((sync.mock.calls[0] as unknown[])[0]).toEqual({ upserts: [], removes: ['old'] })
  })

  it('keeps a batch that could not be saved and tries again', () => {
    sync.mockRejectedValueOnce(new Error('connection lost'))
    renderHook(() => useAgentStatusPersistence())
    act(() => {
      useWorktreeStatusStore.setState({
        sessionStatuses: { a: { status: 'completed', timestamp: 3 } }
      })
    })
    act(() => {
      vi.advanceTimersByTime(600)
    })
    expect(sync).toHaveBeenCalledTimes(1)
    // Let the rejection settle, then the retry fires.
    return Promise.resolve().then(() => {
      act(() => {
        vi.advanceTimersByTime(5000)
      })
      expect(sync).toHaveBeenCalledTimes(2)
      expect((sync.mock.calls[1] as unknown[])[0]).toEqual({
        upserts: [{ session_id: 'a', status: 'completed', updated_at: 3 }],
        removes: []
      })
    })
  })
})
