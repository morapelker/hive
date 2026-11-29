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

vi.mock('@/lib/notification-sounds', () => ({
  playNotificationSound: vi.fn(),
  soundGroupForKind: () => 'done'
}))

const session = { id: 's1', name: 'Fix login', project_id: 'p1', worktree_id: 'w1' }

beforeEach(() => {
  vi.spyOn(notificationsApi, 'create').mockResolvedValue(undefined as never)
  vi.spyOn(notificationsApi, 'onChanged').mockReturnValue(() => {})
  vi.spyOn(useNotificationInboxStore.getState(), 'load').mockResolvedValue()
  useSessionStore.setState({
    getSessionById: (id: string) => (id === 's1' ? session : undefined),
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
    const markSessionRead = vi
      .spyOn(useNotificationInboxStore.getState(), 'markSessionRead')
      .mockResolvedValue()
    renderHook(() => useNotificationInbox())
    act(() => useSessionStore.setState({ activeSessionId: 's1' } as never))
    expect(markSessionRead).toHaveBeenCalledWith('s1')
  })

  it('does not mark anything read while the window is in the background', () => {
    useSettingsStore.setState({ showNotificationsInbox: true })
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    const markSessionRead = vi
      .spyOn(useNotificationInboxStore.getState(), 'markSessionRead')
      .mockResolvedValue()
    renderHook(() => useNotificationInbox())
    act(() => useSessionStore.setState({ activeSessionId: 's1' } as never))
    expect(markSessionRead).not.toHaveBeenCalled()
  })
})
