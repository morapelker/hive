import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppNotification } from '@shared/notification-inbox'

const api = vi.hoisted(() => ({
  list: vi.fn(),
  setRead: vi.fn(),
  markAllRead: vi.fn(),
  markSessionRead: vi.fn(),
  markScopeRead: vi.fn(),
  deleteForSession: vi.fn(),
  delete: vi.fn(),
  clear: vi.fn()
}))
vi.mock('@/api/notifications-api', () => ({ notificationsApi: api }))

import { selectUnreadCount, useNotificationInboxStore } from '../useNotificationInboxStore'

const make = (
  id: string,
  read_at: string | null = null,
  target: Partial<Pick<AppNotification, 'worktree_id' | 'connection_id'>> = {}
): AppNotification => ({
  id,
  kind: 'session_completed',
  title: 'Hive',
  body: `"${id}" completed`,
  project_id: 'p1',
  worktree_id: 'w1',
  session_id: id,
  connection_id: null,
  ...target,
  created_at: '2026-11-19T00:00:00.000Z',
  read_at
})

describe('useNotificationInboxStore', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.setRead.mockResolvedValue(null)
    api.markAllRead.mockResolvedValue(0)
    api.markSessionRead.mockResolvedValue(0)
    api.markScopeRead.mockResolvedValue(0)
    api.deleteForSession.mockResolvedValue(0)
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

  it('marks the unread entries of one session read', async () => {
    useNotificationInboxStore.setState({
      items: [make('a'), { ...make('b'), session_id: 'a' }, make('c')]
    })
    await useNotificationInboxStore.getState().markSessionRead('a')
    const items = useNotificationInboxStore.getState().items
    expect(items.filter((i) => i.read_at !== null).map((i) => i.id)).toEqual(['a', 'b'])
    expect(api.markSessionRead).toHaveBeenCalledWith('a')
  })

  it('sends nothing when the session has no unread entry', async () => {
    useNotificationInboxStore.setState({ items: [make('a', '2026-11-19T01:00:00.000Z')] })
    await useNotificationInboxStore.getState().markSessionRead('a')
    expect(api.markSessionRead).not.toHaveBeenCalled()
  })

  it('marks every entry of the entered connection read, whichever chat it came from', async () => {
    useNotificationInboxStore.setState({
      items: [
        make('a', null, { worktree_id: null, connection_id: 'c1' }),
        make('b', null, { worktree_id: 'w2' })
      ]
    })
    const scope = { sessionId: 'other', connectionId: 'c1', worktreeId: null }
    await useNotificationInboxStore.getState().markScopeRead(scope)
    const items = useNotificationInboxStore.getState().items
    expect(items.find((i) => i.id === 'a')?.read_at).not.toBeNull()
    expect(items.find((i) => i.id === 'b')?.read_at).toBeNull()
    expect(api.markScopeRead).toHaveBeenCalledWith(scope)
  })

  it('marks every entry of the entered worktree read', async () => {
    useNotificationInboxStore.setState({
      items: [make('a'), make('b', null, { worktree_id: 'w2' })]
    })
    await useNotificationInboxStore.getState().markScopeRead({ sessionId: 'x', worktreeId: 'w1' })
    expect(selectUnreadCount(useNotificationInboxStore.getState())).toBe(1)
  })

  it('sends nothing when the scope has no unread entry', async () => {
    useNotificationInboxStore.setState({ items: [make('a', '2026-11-19T00:00:00.000Z')] })
    await useNotificationInboxStore.getState().markScopeRead({ worktreeId: 'w1' })
    expect(api.markScopeRead).not.toHaveBeenCalled()
  })

  it('drops entries read more than an hour ago and keeps the rest', () => {
    const now = Date.parse('2026-11-19T12:00:00.000Z')
    useNotificationInboxStore.setState({
      items: [
        make('unread'),
        make('recent', '2026-11-19T11:30:00.000Z'),
        make('old', '2026-11-19T10:59:00.000Z')
      ]
    })
    useNotificationInboxStore.getState().dropExpired(now)
    expect(useNotificationInboxStore.getState().items.map((i) => i.id)).toEqual([
      'unread',
      'recent'
    ])
  })

  it('drops unread "completed" entries a day old, but keeps unread ones that wait on the user', () => {
    const now = Date.parse('2026-11-20T01:00:00.000Z')
    const waiting: AppNotification = { ...make('waiting'), kind: 'permission' }
    useNotificationInboxStore.setState({
      items: [make('stale'), waiting, { ...make('fresh'), created_at: '2026-11-19T12:00:00.000Z' }]
    })
    useNotificationInboxStore.getState().dropExpired(now)
    expect(useNotificationInboxStore.getState().items.map((i) => i.id)).toEqual([
      'waiting',
      'fresh'
    ])
  })

  it('deletes the entries of a session the user replied to', async () => {
    useNotificationInboxStore.setState({
      items: [make('a'), make('b', '2026-11-19T01:00:00.000Z')]
    })
    await useNotificationInboxStore.getState().removeForSession('b')
    expect(useNotificationInboxStore.getState().items.map((i) => i.id)).toEqual(['a'])
    expect(api.deleteForSession).toHaveBeenCalledWith('b')
    // Nothing loaded for it (the inbox may still be loading): the server is asked anyway.
    await useNotificationInboxStore.getState().removeForSession('none')
    expect(api.deleteForSession).toHaveBeenCalledWith('none')
  })

  it('sends one request when marking a session read fails, and keeps the entries read', async () => {
    api.markSessionRead.mockRejectedValue(new Error('offline'))
    useNotificationInboxStore.setState({ items: [make('a')] })
    const retried = vi.fn()
    const unsubscribe = useNotificationInboxStore.subscribe(() => {
      retried()
      void useNotificationInboxStore.getState().markSessionRead('a')
    })
    await useNotificationInboxStore.getState().markSessionRead('a')
    await Promise.resolve()
    unsubscribe()
    expect(api.markSessionRead).toHaveBeenCalledTimes(1)
    expect(useNotificationInboxStore.getState().items[0].read_at).not.toBeNull()
  })
})
