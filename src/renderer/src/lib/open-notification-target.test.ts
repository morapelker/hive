import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls: string[] = []

const sessions = vi.hoisted(() => ({
  sessionsByWorktree: new Map<string, { id: string; project_id: string }[]>(),
  sessionsByConnection: new Map<string, { id: string }[]>(),
  setActiveWorktree: vi.fn(),
  setActiveConnection: vi.fn(),
  setActiveSession: vi.fn()
}))
const worktrees = vi.hoisted(() => ({
  worktreesByProject: new Map<string, { id: string }[]>(),
  selectWorktree: vi.fn()
}))
const connections = vi.hoisted(() => ({ selectConnection: vi.fn() }))
const projects = vi.hoisted(() => ({ selectProject: vi.fn() }))
const board = vi.hoisted(() => ({ leaveBoardViews: vi.fn() }))

vi.mock('@/stores/useSessionStore', () => ({ useSessionStore: { getState: () => sessions } }))
vi.mock('@/stores/useWorktreeStore', () => ({ useWorktreeStore: { getState: () => worktrees } }))
vi.mock('@/stores/useConnectionStore', () => ({
  useConnectionStore: { getState: () => connections }
}))
vi.mock('@/stores/useProjectStore', () => ({ useProjectStore: { getState: () => projects } }))
vi.mock('@/lib/board-navigation', () => board)

import { openNotificationTarget } from './open-notification-target'

const record = (name: string) => () => {
  calls.push(name)
}

describe('openNotificationTarget', () => {
  beforeEach(() => {
    calls.length = 0
    sessions.sessionsByWorktree = new Map()
    sessions.sessionsByConnection = new Map()
    worktrees.worktreesByProject = new Map()
    board.leaveBoardViews.mockImplementation(record('leaveBoardViews'))
    projects.selectProject.mockImplementation(record('selectProject'))
    worktrees.selectWorktree.mockImplementation(record('selectWorktree'))
    sessions.setActiveWorktree.mockImplementation(record('setActiveWorktree'))
    connections.selectConnection.mockImplementation(record('selectConnection'))
    sessions.setActiveConnection.mockImplementation(record('setActiveConnection'))
    sessions.setActiveSession.mockImplementation(record('setActiveSession'))
  })

  it('opens a worktree session: select the worktree, tell the session store, then activate', () => {
    sessions.sessionsByWorktree = new Map([['w1', [{ id: 's1', project_id: 'p1' }]]])
    expect(openNotificationTarget({ project_id: 'p1', worktree_id: 'w1', session_id: 's1' })).toBe(
      true
    )
    // Without setActiveWorktree the session store restores the worktree's own tab (the board).
    expect(calls).toEqual([
      'leaveBoardViews',
      'selectProject',
      'selectWorktree',
      'setActiveWorktree',
      'setActiveSession'
    ])
    expect(worktrees.selectWorktree).toHaveBeenCalledWith('w1')
    expect(sessions.setActiveWorktree).toHaveBeenCalledWith('w1')
    expect(sessions.setActiveSession).toHaveBeenCalledWith('s1')
  })

  it('opens a connection session the same way', () => {
    sessions.sessionsByConnection = new Map([['c1', [{ id: 's9' }]]])
    expect(openNotificationTarget({ project_id: null, worktree_id: null, session_id: 's9' })).toBe(
      true
    )
    expect(calls).toEqual([
      'leaveBoardViews',
      'selectConnection',
      'setActiveConnection',
      'setActiveSession'
    ])
  })

  it('falls back to the worktree when the session is not loaded', () => {
    worktrees.worktreesByProject = new Map([['p1', [{ id: 'w1' }]]])
    expect(
      openNotificationTarget({ project_id: 'p1', worktree_id: 'w1', session_id: 'gone' })
    ).toBe(true)
    expect(sessions.setActiveWorktree).toHaveBeenCalledWith('w1')
  })

  it('does nothing when neither the session nor the worktree exists any more', () => {
    expect(
      openNotificationTarget({ project_id: 'p1', worktree_id: 'w1', session_id: 'gone' })
    ).toBe(false)
    expect(calls).toEqual([])
  })
})
