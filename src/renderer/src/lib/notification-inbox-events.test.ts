import { describe, expect, it } from 'vitest'
import { buildInboxNotification, inboxKindForTransition } from './notification-inbox-events'

describe('inboxKindForTransition', () => {
  it('notifies when a busy session completes', () => {
    expect(inboxKindForTransition('working', 'completed')).toBe('session_completed')
    expect(inboxKindForTransition('planning', 'completed')).toBe('session_completed')
  })

  it('does not notify for a replayed or non-busy completion', () => {
    expect(inboxKindForTransition(null, 'completed')).toBeNull()
    expect(inboxKindForTransition('unread', 'completed')).toBeNull()
  })

  it.each([
    ['answering', 'question'],
    ['permission', 'permission'],
    ['command_approval', 'command_approval'],
    ['plan_ready', 'plan_ready']
  ] as const)('always notifies for blocking state %s', (status, kind) => {
    expect(inboxKindForTransition(null, status)).toBe(kind)
    expect(inboxKindForTransition('working', status)).toBe(kind)
  })

  it('ignores unchanged, cleared and non-notable statuses', () => {
    expect(inboxKindForTransition('answering', 'answering')).toBeNull()
    expect(inboxKindForTransition('working', null)).toBeNull()
    expect(inboxKindForTransition(null, 'working')).toBeNull()
    expect(inboxKindForTransition('completed', 'unread')).toBeNull()
  })
})

describe('buildInboxNotification', () => {
  it('titles with the project and carries navigation ids', () => {
    expect(
      buildInboxNotification('permission', {
        projectName: 'Hive',
        sessionName: 'Fix login',
        projectId: 'p1',
        worktreeId: 'w1',
        sessionId: 's1'
      })
    ).toEqual({
      kind: 'permission',
      title: 'Hive',
      body: '"Fix login" needs your permission',
      project_id: 'p1',
      worktree_id: 'w1',
      session_id: 's1',
      connection_id: null
    })
  })

  it('carries the connection of a chat in a connection', () => {
    expect(
      buildInboxNotification('session_completed', {
        projectName: 'alpha + beta',
        sessionName: 'Chat',
        projectId: 'p1',
        worktreeId: null,
        sessionId: 's1',
        connectionId: 'c1'
      })
    ).toMatchObject({ title: 'alpha + beta', connection_id: 'c1', worktree_id: null })
  })
})
