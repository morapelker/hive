import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppNotification } from '@shared/notification-inbox'

const api = vi.hoisted(() => ({
  list: vi.fn(),
  setRead: vi.fn(),
  markAllRead: vi.fn(),
  delete: vi.fn(),
  clear: vi.fn()
}))
vi.mock('@/api/notifications-api', () => ({ notificationsApi: api }))

import { selectUnreadCount, useNotificationInboxStore } from '../useNotificationInboxStore'

const make = (id: string, read_at: string | null = null): AppNotification => ({
  id,
  kind: 'session_completed',
  title: 'Hive',
  body: `"${id}" completed`,
  project_id: 'p1',
  worktree_id: 'w1',
  session_id: id,
  created_at: '2026-11-19T00:00:00.000Z',
  read_at
})

describe('useNotificationInboxStore', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.setRead.mockResolvedValue(null)
    api.markAllRead.mockResolvedValue(0)
    api.delete.mockResolvedValue(true)
    api.clear.mockResolvedValue(0)
    useNotificationInboxStore.setState({ items: [], loaded: false, panelOpen: false })
  })

  it('loads the inbox and derives the unread count', async () => {
    api.list.mockResolvedValue([make('a'), make('b', '2026-11-19T01:00:00.000Z'), make('c')])
    await useNotificationInboxStore.getState().load()
    const state = useNotificationInboxStore.getState()
    expect(state.loaded).toBe(true)
    expect(state.items).toHaveLength(3)
    expect(selectUnreadCount(state)).toBe(2)
  })

  it('keeps the current items when loading fails', async () => {
    useNotificationInboxStore.setState({ items: [make('a')] })
    api.list.mockRejectedValue(new Error('offline'))
    await useNotificationInboxStore.getState().load()
    expect(useNotificationInboxStore.getState().items).toHaveLength(1)
    expect(useNotificationInboxStore.getState().loaded).toBe(true)
  })

  it('marks one notification read and unread again', async () => {
    useNotificationInboxStore.setState({ items: [make('a')] })
    await useNotificationInboxStore.getState().setRead('a', true)
    expect(useNotificationInboxStore.getState().items[0].read_at).not.toBeNull()
    expect(api.setRead).toHaveBeenLastCalledWith('a', true)

    await useNotificationInboxStore.getState().setRead('a', false)
    expect(useNotificationInboxStore.getState().items[0].read_at).toBeNull()
    expect(api.setRead).toHaveBeenLastCalledWith('a', false)
  })

  it('rolls back an optimistic update when the server call fails', async () => {
    useNotificationInboxStore.setState({ items: [make('a')] })
    api.setRead.mockRejectedValue(new Error('boom'))
    await useNotificationInboxStore.getState().setRead('a', true)
    expect(useNotificationInboxStore.getState().items[0].read_at).toBeNull()
  })

  it('marks everything read, deletes one and clears all', async () => {
    useNotificationInboxStore.setState({ items: [make('a'), make('b')] })
    await useNotificationInboxStore.getState().markAllRead()
    expect(selectUnreadCount(useNotificationInboxStore.getState())).toBe(0)

    await useNotificationInboxStore.getState().remove('a')
    expect(useNotificationInboxStore.getState().items.map((n) => n.id)).toEqual(['b'])

    await useNotificationInboxStore.getState().clear()
    expect(useNotificationInboxStore.getState().items).toEqual([])
    expect(api.clear).toHaveBeenCalledOnce()
  })

  it('restores the list when a delete fails', async () => {
    useNotificationInboxStore.setState({ items: [make('a'), make('b')] })
    api.delete.mockRejectedValue(new Error('boom'))
    await useNotificationInboxStore.getState().remove('a')
    expect(useNotificationInboxStore.getState().items).toHaveLength(2)
  })
})
