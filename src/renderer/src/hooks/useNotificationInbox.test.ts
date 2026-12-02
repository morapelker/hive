// The inbox (Settings → General) and the sounds (Settings → Notifications) are separate
// switches, both off by default.

import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useNotificationInbox } from './useNotificationInbox'
import { notificationsApi } from '@/api/notifications-api'
import { playNotificationSound } from '@/lib/notification-sounds'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useSessionStore } from '@/stores/useSessionStore'
import { useWorktreeStatusStore } from '@/stores/useWorktreeStatusStore'
import { useNotificationInboxStore } from '@/stores/useNotificationInboxStore'
import { useKanbanStore } from '@/stores/useKanbanStore'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'
import { emitSessionClosed } from '@/lib/session-close-events'

vi.mock('@/lib/notification-sounds', () => ({
  playNotificationSound: vi.fn(),
  soundGroupForKind: () => 'done'
}))

const session = { id: 's1', name: 'Fix login', project_id: 'p1', worktree_id: 'w1' }
const connectionSession = {
  id: 'c-s1',
  name: 'Conn chat',
  project_id: 'p1',
  worktree_id: null,
  connection_id: 'c1'
}
const sessionsById: Record<string, unknown> = { s1: session, 'c-s1': connectionSession }

beforeEach(() => {
  vi.spyOn(notificationsApi, 'create').mockResolvedValue(undefined as never)
  vi.spyOn(notificationsApi, 'onChanged').mockReturnValue(() => {})
  vi.spyOn(useNotificationInboxStore.getState(), 'load').mockResolvedValue()
  useSessionStore.setState({
    getSessionById: (id: string) => sessionsById[id],
    pendingFollowUpMessages: new Map(),
    activeSessionId: null
  } as never)
  useWorktreeStatusStore.setState({
    sessionStatuses: { s1: { status: 'working' } },
    sessionApiErrors: {}
  } as never)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(playNotificationSound).mockClear()
  useSettingsStore.setState({ showNotificationsInbox: false, notificationSoundEnabled: false })
})

const finish = (): void =>
  act(() => {
    useWorktreeStatusStore.setState({ sessionStatuses: { s1: { status: 'completed' } } } as never)
  })

describe('useNotificationInbox', () => {
  it('does nothing with both switches off (the default)', () => {
    renderHook(() => useNotificationInbox())
    finish()
    expect(notificationsApi.create).not.toHaveBeenCalled()
    expect(playNotificationSound).not.toHaveBeenCalled()
  })

  it('plays a sound without recording when only sounds are on', () => {
    useSettingsStore.setState({ notificationSoundEnabled: true })
    renderHook(() => useNotificationInbox())
    finish()
    expect(playNotificationSound).toHaveBeenCalledTimes(1)
    expect(notificationsApi.create).not.toHaveBeenCalled()
  })

  it('records a finished agent once the inbox is on', () => {
    useSettingsStore.setState({ showNotificationsInbox: true })
    renderHook(() => useNotificationInbox())
    finish()
    expect(notificationsApi.create).toHaveBeenCalledTimes(1)
    expect(playNotificationSound).not.toHaveBeenCalled()
    expect(vi.mocked(notificationsApi.create).mock.calls[0][0]).toMatchObject({
      kind: 'session_completed',
      session_id: 's1'
    })
  })

  it('records no "finished" entry for a turn the Claude SDK reported as failed', () => {
    useSettingsStore.setState({ showNotificationsInbox: true, notificationSoundEnabled: true })
    renderHook(() => useNotificationInbox())
    act(() => useWorktreeStatusStore.setState({ sessionApiErrors: { s1: 'overloaded' } }))
    finish()
    expect(notificationsApi.create).not.toHaveBeenCalled()
    expect(playNotificationSound).not.toHaveBeenCalled()
  })

  it('still records the active session while a board covers it', () => {
    useSettingsStore.setState({ showNotificationsInbox: true })
    useSessionStore.setState({ activeSessionId: 's1', activePinnedSessionId: null } as never)
    useKanbanStore.setState({ isBoardViewActive: true })
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    try {
      renderHook(() => useNotificationInbox())
      finish()
      expect(notificationsApi.create).toHaveBeenCalledTimes(1)
    } finally {
      useKanbanStore.setState({ isBoardViewActive: false })
    }
  })

  it('skips the session the user is looking at', () => {
    useSettingsStore.setState({ showNotificationsInbox: true })
    useSessionStore.setState({ activeSessionId: 's1' } as never)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    renderHook(() => useNotificationInbox())
    finish()
    expect(notificationsApi.create).not.toHaveBeenCalled()
  })

  it('marks the entries of the session on screen read, however it was opened', () => {
    useSettingsStore.setState({ showNotificationsInbox: true })
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const markScopeRead = vi
      .spyOn(useNotificationInboxStore.getState(), 'markScopeRead')
      .mockResolvedValue()
    renderHook(() => useNotificationInbox())
    act(() => useSessionStore.setState({ activeSessionId: 's1' } as never))
    expect(markScopeRead).toHaveBeenCalledWith({
      sessionId: 's1',
      connectionId: null,
      worktreeId: 'w1'
    })
  })

  it('marks the whole connection read when one of its chats is on screen', () => {
    useSettingsStore.setState({ showNotificationsInbox: true })
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const markScopeRead = vi
      .spyOn(useNotificationInboxStore.getState(), 'markScopeRead')
      .mockResolvedValue()
    renderHook(() => useNotificationInbox())
    act(() => useSessionStore.setState({ activeSessionId: 'c-s1' } as never))
    expect(markScopeRead).toHaveBeenCalledWith({
      sessionId: 'c-s1',
      connectionId: 'c1',
      worktreeId: null
    })
  })

  it('records a chat in a connection under the connection, titled with its name', () => {
    useSettingsStore.setState({ showNotificationsInbox: true })
    const connections = useConnectionStore.getState().connections
    useConnectionStore.setState({
      connections: [{ id: 'c1', name: 'alpha + beta', custom_name: null }]
    } as never)
    useWorktreeStatusStore.setState({ sessionStatuses: { 'c-s1': { status: 'working' } } } as never)
    try {
      renderHook(() => useNotificationInbox())
      act(() => {
        useWorktreeStatusStore.setState({
          sessionStatuses: { 'c-s1': { status: 'completed' } }
        } as never)
      })
      expect(vi.mocked(notificationsApi.create).mock.calls[0][0]).toMatchObject({
        title: 'alpha + beta',
        session_id: 'c-s1',
        connection_id: 'c1',
        worktree_id: null
      })
    } finally {
      useConnectionStore.setState({ connections } as never)
    }
  })

  it('deletes the entries of a session the user sends a new prompt to', () => {
    useSettingsStore.setState({ showNotificationsInbox: true })
    const removeForSession = vi
      .spyOn(useNotificationInboxStore.getState(), 'removeForSession')
      .mockResolvedValue()
    renderHook(() => useNotificationInbox())
    // A UserPromptSubmit hook event is what a prompt typed into the chat reports.
    act(() =>
      useWorktreeStatusStore
        .getState()
        .setSessionStatus('s1', 'working', { hookEventName: 'UserPromptSubmit' })
    )
    expect(removeForSession).toHaveBeenCalledWith('s1')
  })

  it('keeps the entries when an agent resumes on its own', () => {
    useSettingsStore.setState({ showNotificationsInbox: true })
    useWorktreeStatusStore.setState({ sessionStatuses: { s1: { status: 'completed' } } } as never)
    const removeForSession = vi
      .spyOn(useNotificationInboxStore.getState(), 'removeForSession')
      .mockResolvedValue()
    renderHook(() => useNotificationInbox())
    act(() =>
      useWorktreeStatusStore
        .getState()
        .setSessionStatus('s1', 'working', { taskNotification: true })
    )
    expect(removeForSession).not.toHaveBeenCalled()
  })

  it('deletes the entries of a session that is closed', () => {
    useSettingsStore.setState({ showNotificationsInbox: true })
    const removeForSession = vi
      .spyOn(useNotificationInboxStore.getState(), 'removeForSession')
      .mockResolvedValue()
    renderHook(() => useNotificationInbox())
    emitSessionClosed('s1')
    expect(removeForSession).toHaveBeenCalledWith('s1')
  })

  it('reloads the inbox when a worktree it may point at is archived', async () => {
    vi.useFakeTimers()
    const worktrees = useWorktreeStore.getState().worktreesByProject
    try {
      useSettingsStore.setState({ showNotificationsInbox: true })
      useWorktreeStore.setState({
        worktreesByProject: new Map([['p1', [{ id: 'w1' }]]])
      } as never)
      const load = vi.mocked(useNotificationInboxStore.getState().load)
      renderHook(() => useNotificationInbox())
      load.mockClear()
      act(() => useWorktreeStore.setState({ worktreesByProject: new Map([['p1', []]]) } as never))
      expect(load).not.toHaveBeenCalled()
      await act(async () => {
        vi.advanceTimersByTime(600)
      })
      expect(load).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
      useWorktreeStore.setState({ worktreesByProject: worktrees })
    }
  })

  it('does not mark anything read while the window is in the background', () => {
    useSettingsStore.setState({ showNotificationsInbox: true })
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    const markScopeRead = vi
      .spyOn(useNotificationInboxStore.getState(), 'markScopeRead')
      .mockResolvedValue()
    renderHook(() => useNotificationInbox())
    act(() => useSessionStore.setState({ activeSessionId: 's1' } as never))
    expect(markScopeRead).not.toHaveBeenCalled()
  })
})
