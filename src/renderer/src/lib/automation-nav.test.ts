import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AutomationRun } from '@shared/automations/types'

const openNotificationTarget = vi.hoisted(() => vi.fn(() => true))
vi.mock('@/lib/open-notification-target', () => ({ openNotificationTarget }))

import { openAutomationRun } from './automation-nav'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useSessionStore } from '@/stores/useSessionStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'

const run = (overrides: Partial<AutomationRun>): AutomationRun =>
  ({
    id: 'r1',
    worktree_id: null,
    connection_id: null,
    session_id: null,
    ...overrides
  }) as AutomationRun

describe('openAutomationRun', () => {
  const loadWorktrees = vi.fn(async () => undefined)
  const loadSessions = vi.fn(async () => undefined)
  const loadConnectionSessions = vi.fn(async () => undefined)
  const loadConnections = vi.fn(async () => undefined)

  beforeEach(() => {
    vi.clearAllMocks()
    useWorktreeStore.setState({ loadWorktrees } as never)
    useSessionStore.setState({ loadSessions, loadConnectionSessions } as never)
    useConnectionStore.setState({
      loadConnections,
      connections: [{ id: 'c1', members: [{ project_id: 'pa' }, { project_id: 'pb' }] }]
    } as never)
  })

  it('returns false for a run that never got a session', async () => {
    expect(await openAutomationRun('p1', run({ worktree_id: 'w1' }))).toBe(false)
    expect(openNotificationTarget).not.toHaveBeenCalled()
  })

  it('opens a worktree run after loading its worktree and sessions', async () => {
    expect(await openAutomationRun('p1', run({ worktree_id: 'w1', session_id: 's1' }))).toBe(true)
    expect(loadWorktrees).toHaveBeenCalledWith('p1', { force: true })
    expect(loadSessions).toHaveBeenCalledWith('w1', 'p1')
    expect(openNotificationTarget).toHaveBeenCalledWith({
      project_id: 'p1',
      worktree_id: 'w1',
      session_id: 's1'
    })
  })

  it('opens a connection run after loading the connection, its worktrees and sessions', async () => {
    expect(await openAutomationRun('p1', run({ connection_id: 'c1', session_id: 's1' }))).toBe(true)
    expect(loadConnections).toHaveBeenCalledOnce()
    expect(loadWorktrees.mock.calls.map((c) => (c as unknown[])[0]).sort()).toEqual(['pa', 'pb'])
    expect(loadConnectionSessions).toHaveBeenCalledWith('c1')
    expect(loadSessions).not.toHaveBeenCalled()
    expect(openNotificationTarget).toHaveBeenCalledWith({
      project_id: 'p1',
      worktree_id: null,
      session_id: 's1'
    })
  })

  it('returns false when the run’s connection was deleted', async () => {
    expect(await openAutomationRun('p1', run({ connection_id: 'gone', session_id: 's1' }))).toBe(
      false
    )
    expect(openNotificationTarget).not.toHaveBeenCalled()
  })
})
