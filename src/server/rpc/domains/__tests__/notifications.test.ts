import { Effect } from 'effect'
import { describe, expect, it, vi } from 'vitest'

import type { AppNotification } from '../../../../shared/notification-inbox'
import type { RpcContext } from '../../router'
import { makeNotificationsRpcHandlers, type NotificationsRpcService } from '../notifications'

const notification: AppNotification = {
  id: 'n1',
  kind: 'session_completed',
  title: 'Hive',
  body: '"Fix login" completed',
  project_id: 'p1',
  worktree_id: 'w1',
  session_id: 's1',
  connection_id: null,
  created_at: '2026-11-19T00:00:00.000Z',
  read_at: null
}

const context = { eventBus: null } as unknown as RpcContext

function makeService(overrides: Partial<NotificationsRpcService> = {}): NotificationsRpcService {
  return {
    list: () => Effect.succeed([notification]),
    unreadCount: () => Effect.succeed(1),
    create: () => Effect.succeed(notification),
    setRead: () => Effect.succeed(notification),
    markAllRead: () => Effect.succeed(1),
    markSessionRead: () => Effect.succeed(1),
    markScopeRead: () => Effect.succeed(1),
    deleteForSession: () => Effect.succeed(1),
    delete: () => Effect.succeed(true),
    clear: () => Effect.succeed(1),
    ...overrides
  }
}

function run(service: NotificationsRpcService, method: string, params: unknown): Promise<unknown> {
  const handler = makeNotificationsRpcHandlers(service).get(method)
  if (!handler) throw new Error(`missing handler for ${method}`)
  return Effect.runPromise(handler(params, context) as Effect.Effect<unknown, never, never>)
}

describe('notifications RPC handlers', () => {
  it('registers every method', () => {
    expect([...makeNotificationsRpcHandlers(makeService()).keys()].sort()).toEqual([
      'notifications.clear',
      'notifications.create',
      'notifications.delete',
      'notifications.deleteForSession',
      'notifications.list',
      'notifications.markAllRead',
      'notifications.markScopeRead',
      'notifications.markSessionRead',
      'notifications.setRead',
      'notifications.unreadCount'
    ])
  })

  it('marks a connection or worktree read, and rejects unknown fields', async () => {
    const markScopeRead = vi.fn(() => Effect.succeed(2))
    const service = makeService({ markScopeRead })
    await expect(
      run(service, 'notifications.markScopeRead', { sessionId: 's1', connectionId: 'c1' })
    ).resolves.toBe(2)
    expect(markScopeRead).toHaveBeenCalledWith({ sessionId: 's1', connectionId: 'c1' })
    await expect(run(service, 'notifications.markScopeRead', { other: 'x' })).rejects.toBeDefined()
  })

  it('deletes the entries of one session', async () => {
    const deleteForSession = vi.fn(() => Effect.succeed(2))
    const service = makeService({ deleteForSession })
    await expect(run(service, 'notifications.deleteForSession', { sessionId: 's1' })).resolves.toBe(
      2
    )
    expect(deleteForSession).toHaveBeenCalledWith('s1')
    await expect(run(service, 'notifications.deleteForSession', {})).rejects.toBeDefined()
  })

  it('accepts a connection id on create', async () => {
    const create = vi.fn(() => Effect.succeed(notification))
    await run(makeService({ create }), 'notifications.create', {
      kind: 'session_completed',
      title: 'alpha + beta',
      body: '"Chat" completed',
      session_id: 's1',
      connection_id: 'c1'
    })
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ connection_id: 'c1' }))
  })

  it('lists with and without a limit', async () => {
    const list = vi.fn(() => Effect.succeed([notification]))
    const service = makeService({ list })
    await run(service, 'notifications.list', {})
    await run(service, 'notifications.list', { limit: 50 })
    expect(list).toHaveBeenNthCalledWith(1, undefined)
    expect(list).toHaveBeenNthCalledWith(2, 50)
  })

  it('rejects an out-of-range limit', async () => {
    await expect(run(makeService(), 'notifications.list', { limit: 100000 })).rejects.toBeDefined()
  })

  it('creates from flat params', async () => {
    const create = vi.fn(() => Effect.succeed(notification))
    const params = { kind: 'question', title: 'Hive', body: 'needs your answer', session_id: 's1' }
    await run(makeService({ create }), 'notifications.create', params)
    expect(create).toHaveBeenCalledWith(params)
  })

  it('rejects an unknown kind and extra fields', async () => {
    const service = makeService()
    await expect(
      run(service, 'notifications.create', { kind: 'bogus', title: 't', body: 'b' })
    ).rejects.toBeDefined()
    await expect(
      run(service, 'notifications.create', { kind: 'info', title: 't', body: 'b', extra: 1 })
    ).rejects.toBeDefined()
  })

  it('marks read and unread', async () => {
    const setRead = vi.fn(() => Effect.succeed(notification))
    const service = makeService({ setRead })
    await run(service, 'notifications.setRead', { id: 'n1', read: false })
    expect(setRead).toHaveBeenCalledWith('n1', false)
  })

  it('deletes by id and rejects a missing id', async () => {
    const del = vi.fn(() => Effect.succeed(true))
    const service = makeService({ delete: del })
    await expect(run(service, 'notifications.delete', { id: 'n1' })).resolves.toBe(true)
    expect(del).toHaveBeenCalledWith('n1')
    await expect(run(service, 'notifications.delete', {})).rejects.toBeDefined()
  })

  it('returns counts for unread, mark-all and clear', async () => {
    const service = makeService()
    await expect(run(service, 'notifications.unreadCount', {})).resolves.toBe(1)
    await expect(run(service, 'notifications.markAllRead', undefined)).resolves.toBe(1)
    await expect(run(service, 'notifications.clear', null)).resolves.toBe(1)
  })

  it('marks one session read and rejects a missing session id', async () => {
    const markSessionRead = vi.fn(() => Effect.succeed(2))
    const service = makeService({ markSessionRead })
    await expect(run(service, 'notifications.markSessionRead', { sessionId: 's1' })).resolves.toBe(
      2
    )
    expect(markSessionRead).toHaveBeenCalledWith('s1')
    await expect(run(service, 'notifications.markSessionRead', {})).rejects.toBeDefined()
  })
})
