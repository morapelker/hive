import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls: string[] = []

const sessions = vi.hoisted(() => ({
  sessionsByWorktree: new Map<string, { id: string; project_id: string }[]>(),
  sessionsByConnection: new Map<string, { id: string }[]>(),
  setActiveWorktree: vi.fn(),
  setActiveConnection: vi.fn(),
  setActiveSession: vi.fn(),
  loadSessions: vi.fn(),
  loadConnectionSessions: vi.fn(),
  reopenSession: vi.fn(),
  reopenConnectionSession: vi.fn()
}))
const worktrees = vi.hoisted(() => ({
  worktreesByProject: new Map<string, { id: string }[]>(),
  selectedWorktreeId: null as string | null,
  selectWorktree: vi.fn()
}))
const connections = vi.hoisted(() => ({
  connections: [] as { id: string }[],
  selectedConnectionId: null as string | null,
  selectConnection: vi.fn()
}))
const projects = vi.hoisted(() => ({ selectProject: vi.fn() }))
const board = vi.hoisted(() => ({ leaveBoardViews: vi.fn() }))
const db = vi.hoisted(() => ({ get: vi.fn() }))

vi.mock('@/stores/useSessionStore', () => ({ useSessionStore: { getState: () => sessions } }))
vi.mock('@/stores/useWorktreeStore', () => ({ useWorktreeStore: { getState: () => worktrees } }))
vi.mock('@/stores/useConnectionStore', () => ({
  useConnectionStore: { getState: () => connections }
}))
vi.mock('@/stores/useProjectStore', () => ({ useProjectStore: { getState: () => projects } }))
vi.mock('@/lib/board-navigation', () => board)
vi.mock('@/api/db-api', () => ({ dbApi: { session: { get: db.get } } }))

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
    connections.connections = []
    db.get.mockReset().mockResolvedValue(null)
    board.leaveBoardViews.mockImplementation(record('leaveBoardViews'))
    projects.selectProject.mockImplementation(record('selectProject'))
    worktrees.selectedWorktreeId = null
    connections.selectedConnectionId = null
    worktrees.selectWorktree.mockImplementation((id: string) => {
      worktrees.selectedWorktreeId = id
      calls.push('selectWorktree')
    })
    sessions.setActiveWorktree.mockImplementation(record('setActiveWorktree'))
    connections.selectConnection.mockImplementation((id: string) => {
      connections.selectedConnectionId = id
      calls.push('selectConnection')
    })
    sessions.setActiveConnection.mockImplementation(record('setActiveConnection'))
    sessions.setActiveSession.mockImplementation(record('setActiveSession'))
    sessions.loadSessions.mockImplementation(async () => record('loadSessions')())
    sessions.loadConnectionSessions.mockImplementation(async () =>
      record('loadConnectionSessions')()
    )
    sessions.reopenSession.mockImplementation(async () => {
      calls.push('reopenSession')
      return { success: true }
    })
    sessions.reopenConnectionSession.mockImplementation(async () => {
      calls.push('reopenConnectionSession')
      return { success: true }
    })
  })

  it('opens a loaded worktree session: select the worktree, tell the session store, then activate', async () => {
    sessions.sessionsByWorktree = new Map([['w1', [{ id: 's1', project_id: 'p1' }]]])
    await expect(
      openNotificationTarget({ project_id: 'p1', worktree_id: 'w1', session_id: 's1' })
    ).resolves.toBe(true)
    expect(calls).toEqual([
      'leaveBoardViews',
      'selectProject',
      'selectWorktree',
      'setActiveWorktree',
      'setActiveSession'
    ])
    expect(db.get).not.toHaveBeenCalled()
  })

  it('opens a loaded connection session the same way', async () => {
    sessions.sessionsByConnection = new Map([['c1', [{ id: 's9' }]]])
    await expect(
      openNotificationTarget({ project_id: null, worktree_id: null, session_id: 's9' })
    ).resolves.toBe(true)
    expect(calls).toEqual([
      'leaveBoardViews',
      'selectConnection',
      'setActiveConnection',
      'setActiveSession'
    ])
  })

  it('loads an open session that is not in memory yet (after a restart)', async () => {
    worktrees.worktreesByProject = new Map([['p1', [{ id: 'w1' }]]])
    db.get.mockResolvedValue({ id: 's1', project_id: 'p1', worktree_id: 'w1', status: 'active' })
    await expect(
      openNotificationTarget({ project_id: 'p1', worktree_id: 'w1', session_id: 's1' })
    ).resolves.toBe(true)
    expect(calls.slice(-2)).toEqual(['loadSessions', 'setActiveSession'])
    expect(sessions.setActiveSession).toHaveBeenCalledWith('s1')
  })

  it('reopens a closed worktree session, then activates it', async () => {
    worktrees.worktreesByProject = new Map([['p1', [{ id: 'w1' }]]])
    db.get.mockResolvedValue({ id: 's1', project_id: 'p1', worktree_id: 'w1', status: 'completed' })
    await expect(
      openNotificationTarget({ project_id: 'p1', worktree_id: 'w1', session_id: 's1' })
    ).resolves.toBe(true)
    expect(sessions.reopenSession).toHaveBeenCalledWith('s1', 'w1', { activate: false })
    expect(calls.slice(-2)).toEqual(['reopenSession', 'setActiveSession'])
  })

  it('leaves a newer selection alone when the user switches worktrees while it loads', async () => {
    worktrees.worktreesByProject = new Map([['p1', [{ id: 'w1' }]]])
    db.get.mockResolvedValue({ id: 's1', project_id: 'p1', worktree_id: 'w1', status: 'active' })
    sessions.loadSessions.mockImplementation(async () => {
      worktrees.selectedWorktreeId = 'w2'
    })
    await openNotificationTarget({ project_id: 'p1', worktree_id: 'w1', session_id: 's1' })
    expect(calls).not.toContain('setActiveSession')
  })

  it('does the same for a closed session being reopened', async () => {
    worktrees.worktreesByProject = new Map([['p1', [{ id: 'w1' }]]])
    db.get.mockResolvedValue({ id: 's1', project_id: 'p1', worktree_id: 'w1', status: 'completed' })
    sessions.reopenSession.mockImplementation(async () => {
      worktrees.selectedWorktreeId = 'w2'
      return { success: true }
    })
    await openNotificationTarget({ project_id: 'p1', worktree_id: 'w1', session_id: 's1' })
    expect(calls).not.toContain('setActiveSession')
  })

  it('does the same for a connection the user leaves while it loads', async () => {
    connections.connections = [{ id: 'c1' }]
    db.get.mockResolvedValue({
      id: 's9',
      project_id: 'p1',
      worktree_id: null,
      connection_id: 'c1',
      status: 'active'
    })
    sessions.loadConnectionSessions.mockImplementation(async () => {
      connections.selectedConnectionId = 'c2'
    })
    await openNotificationTarget({ project_id: 'p1', worktree_id: null, session_id: 's9' })
    expect(calls).not.toContain('setActiveSession')
  })

  it('loads the connection of a connection session that was never opened', async () => {
    connections.connections = [{ id: 'c1' }]
    db.get.mockResolvedValue({
      id: 's9',
      project_id: 'p1',
      worktree_id: null,
      connection_id: 'c1',
      status: 'active'
    })
    await expect(
      openNotificationTarget({ project_id: 'p1', worktree_id: null, session_id: 's9' })
    ).resolves.toBe(true)
    expect(calls).toEqual([
      'leaveBoardViews',
      'selectConnection',
      'setActiveConnection',
      'loadConnectionSessions',
      'setActiveSession'
    ])
  })

  it('does nothing for a deleted session, even when its worktree is still there', async () => {
    worktrees.worktreesByProject = new Map([['p1', [{ id: 'w1' }]]])
    await expect(
      openNotificationTarget({ project_id: 'p1', worktree_id: 'w1', session_id: 'gone' })
    ).resolves.toBe(false)
    expect(calls).toEqual([])
  })

  it('does nothing when the session’s worktree was archived', async () => {
    db.get.mockResolvedValue({ id: 's1', project_id: 'p1', worktree_id: 'w1', status: 'active' })
    await expect(
      openNotificationTarget({ project_id: 'p1', worktree_id: 'w1', session_id: 's1' })
    ).resolves.toBe(false)
    expect(calls).toEqual([])
  })
})
