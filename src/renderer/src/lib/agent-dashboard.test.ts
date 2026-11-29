import { describe, expect, it } from 'vitest'
import type { AgentStatusHistoryRow } from '@shared/agent-status-history'
import {
  buildAgentRows,
  buildHistoryRows,
  doneKind,
  groupRowsByActivity,
  RECENTLY_FINISHED_MS,
  type AgentDashboardInput,
  type AgentRow,
  type DashboardSession,
  restorableHistory
} from './agent-dashboard'

const session = (id: string, overrides: Partial<DashboardSession> = {}): DashboardSession => ({
  id,
  name: `Session ${id}`,
  agent_sdk: 'claude-code',
  model_id: 'opus',
  session_type: 'default',
  ...overrides
})

const baseInput = (overrides: Partial<AgentDashboardInput> = {}): AgentDashboardInput => ({
  sessionsByWorktree: new Map(),
  sessionsByConnection: new Map(),
  sessionStatuses: {},
  worktrees: [{ id: 'w1', project_id: 'p1', name: 'city', branch_name: 'feat/login' }],
  connections: [{ id: 'c1', name: 'api+web', custom_name: null }],
  projectNames: new Map([['p1', 'Hive']]),
  ...overrides
})

describe('buildAgentRows', () => {
  it('lists only sessions that reported a status and labels them with project and branch', () => {
    const rows = buildAgentRows(
      baseInput({
        sessionsByWorktree: new Map([['w1', [session('s1'), session('s2')]]]),
        sessionStatuses: { s1: { status: 'working', timestamp: 10 } }
      })
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      sessionId: 's1',
      projectName: 'Hive',
      workspaceLabel: 'feat/login',
      activity: 'running',
      scope: { kind: 'worktree', worktreeId: 'w1', projectId: 'p1' }
    })
  })

  it('orders by priority first, then newest', () => {
    const rows = buildAgentRows(
      baseInput({
        sessionsByWorktree: new Map([
          ['w1', [session('done-old'), session('done-new'), session('blocked'), session('busy')]]
        ]),
        sessionStatuses: {
          'done-old': { status: 'completed', timestamp: 1 },
          'done-new': { status: 'completed', timestamp: 5 },
          blocked: { status: 'permission', timestamp: 2 },
          busy: { status: 'working', timestamp: 9 }
        }
      })
    )
    expect(rows.map((r) => r.sessionId)).toEqual(['blocked', 'busy', 'done-new', 'done-old'])
  })

  it('includes connection sessions and skips board-assistant sessions', () => {
    const rows = buildAgentRows(
      baseInput({
        sessionsByConnection: new Map([
          ['c1', [session('conn'), session('assistant', { session_type: 'board-assistant' })]]
        ]),
        sessionStatuses: {
          conn: { status: 'answering', timestamp: 3 },
          assistant: { status: 'working', timestamp: 4 }
        }
      })
    )
    expect(rows.map((r) => r.sessionId)).toEqual(['conn'])
    expect(rows[0].scope).toEqual({ kind: 'connection', connectionId: 'c1' })
    expect(rows[0].workspaceLabel).toBe('api+web')
  })

  it('ignores sessions of unknown worktrees and names untitled sessions', () => {
    const rows = buildAgentRows(
      baseInput({
        sessionsByWorktree: new Map([
          ['gone', [session('orphan')]],
          ['w1', [session('s1', { name: '  ' })]]
        ]),
        sessionStatuses: {
          orphan: { status: 'working', timestamp: 1 },
          s1: { status: 'working', timestamp: 1 }
        }
      })
    )
    expect(rows.map((r) => r.sessionId)).toEqual(['s1'])
    expect(rows[0].sessionName).toBe('Untitled session')
  })
})

describe('groupRowsByActivity', () => {
  it('buckets rows into attention / running / done sections', () => {
    const rows = buildAgentRows(
      baseInput({
        sessionsByWorktree: new Map([['w1', [session('a'), session('b'), session('c')]]]),
        sessionStatuses: {
          a: { status: 'plan_ready', timestamp: 1 },
          b: { status: 'planning', timestamp: 1 },
          c: { status: 'unread', timestamp: 1 }
        }
      })
    )
    const grouped = groupRowsByActivity(rows)
    expect(grouped.get('attention')?.map((r) => r.sessionId)).toEqual(['a'])
    expect(grouped.get('running')?.map((r) => r.sessionId)).toEqual(['b'])
    expect(grouped.get('done')?.map((r) => r.sessionId)).toEqual(['c'])
  })
})

describe('buildHistoryRows', () => {
  const lookups = {
    worktrees: [{ id: 'w1', project_id: 'p1', name: 'city', branch_name: 'feat/login' }],
    connections: [{ id: 'c1', name: 'api+web', custom_name: null }],
    projectNames: new Map([['p1', 'Hive']])
  }
  const saved = (
    id: string,
    status: AgentStatusHistoryRow['status'],
    overrides: Partial<AgentStatusHistoryRow> = {}
  ): AgentStatusHistoryRow => ({
    session_id: id,
    status,
    updated_at: 10,
    name: `Session ${id}`,
    worktree_id: 'w1',
    project_id: 'p1',
    connection_id: null,
    model_id: 'opus',
    agent_sdk: 'claude-code',
    session_type: 'default',
    ...overrides
  })

  it('labels restored rows like live ones', () => {
    const [row] = buildHistoryRows([saved('s1', 'completed')], lookups)
    expect(row).toMatchObject({
      sessionId: 's1',
      projectName: 'Hive',
      workspaceLabel: 'feat/login',
      scope: { kind: 'worktree', worktreeId: 'w1', projectId: 'p1' }
    })
  })

  it('marks sessions that were working or waiting on a prompt as stopped', () => {
    const rows = buildHistoryRows(
      ['working', 'planning', 'answering', 'permission', 'command_approval'].map((status, i) =>
        saved(`s${i}`, status as AgentStatusHistoryRow['status'])
      ),
      lookups
    )
    expect(rows).toHaveLength(5)
    expect(rows.every((r) => r.stopped)).toBe(true)
  })

  it('keeps completed, unread and plan-ready sessions as they were', () => {
    const rows = buildHistoryRows(
      [saved('a', 'completed'), saved('b', 'unread'), saved('c', 'plan_ready')],
      lookups
    )
    expect(rows.every((r) => !r.stopped)).toBe(true)
    const grouped = groupRowsByActivity(rows)
    expect(
      grouped
        .get('done')
        ?.map((r) => r.sessionId)
        .sort()
    ).toEqual(['a', 'b'])
    expect(grouped.get('attention')?.map((r) => r.sessionId)).toEqual(['c'])
  })

  it('lists interrupted rows under Done, not Running, and flags them stopped', () => {
    const rows = buildHistoryRows([saved('a', 'working'), saved('b', 'completed')], lookups)
    const grouped = groupRowsByActivity(rows)
    expect(grouped.get('running')).toEqual([])
    expect(
      grouped
        .get('done')
        ?.map((r) => `${r.sessionId}:${r.stopped}`)
        .sort()
    ).toEqual(['a:true', 'b:false'])
  })

  it('opens connection sessions through their connection and skips rows it cannot place', () => {
    const rows = buildHistoryRows(
      [
        saved('conn', 'completed', { worktree_id: null, connection_id: 'c1' }),
        saved('lost', 'completed', { worktree_id: 'gone' }),
        saved('orphan', 'completed', { worktree_id: null, connection_id: null }),
        saved('board', 'completed', { session_type: 'board-assistant' })
      ],
      lookups
    )
    expect(rows.map((r) => r.sessionId)).toEqual(['conn'])
    expect(rows[0].scope).toEqual({ kind: 'connection', connectionId: 'c1' })
  })
})

describe('doneKind', () => {
  const row = (overrides: Partial<AgentRow> = {}): AgentRow => ({
    sessionId: 's',
    scope: { kind: 'worktree', worktreeId: 'w1', projectId: 'p1' },
    projectName: 'Hive',
    workspaceLabel: 'main',
    sessionName: 'x',
    status: 'completed',
    activity: 'done',
    stopped: false,
    timestamp: 1_000_000,
    agentSdk: 'claude-code',
    modelId: null,
    ...overrides
  })

  it('is finished shortly after the turn ended and idle once the window passes', () => {
    expect(doneKind(row(), 1_000_000 + 60_000)).toBe('finished')
    expect(doneKind(row(), 1_000_000 + RECENTLY_FINISHED_MS - 1)).toBe('finished')
    expect(doneKind(row(), 1_000_000 + RECENTLY_FINISHED_MS)).toBe('idle')
  })

  it('is always idle for a session interrupted by a restart', () => {
    expect(doneKind(row({ stopped: true }), 1_000_000 + 1000)).toBe('idle')
  })
})

describe('groupRowsByActivity ordering', () => {
  it('lists Done newest first even when an older row has a higher status priority', () => {
    const rows = buildHistoryRows(
      [
        {
          session_id: 'interrupted',
          status: 'working',
          updated_at: 100,
          name: 'a',
          worktree_id: 'w1',
          project_id: 'p1',
          connection_id: null,
          model_id: null,
          agent_sdk: 'claude-code',
          session_type: 'default'
        },
        {
          session_id: 'fresh',
          status: 'completed',
          updated_at: 200,
          name: 'b',
          worktree_id: 'w1',
          project_id: 'p1',
          connection_id: null,
          model_id: null,
          agent_sdk: 'claude-code',
          session_type: 'default'
        }
      ],
      {
        worktrees: [{ id: 'w1', project_id: 'p1', name: 'city', branch_name: 'main' }],
        connections: [],
        projectNames: new Map([['p1', 'Hive']])
      }
    )
    expect(
      groupRowsByActivity(rows)
        .get('done')
        ?.map((r) => r.sessionId)
    ).toEqual(['fresh', 'interrupted'])
  })
})

describe('saved statuses next to live rows', () => {
  const row = (
    session_id: string,
    status: AgentStatusHistoryRow['status']
  ): AgentStatusHistoryRow =>
    ({
      session_id,
      status,
      updated_at: 100,
      name: session_id,
      agent_sdk: 'claude-code',
      model_id: null,
      worktree_id: 'w1',
      connection_id: null,
      project_id: 'p1'
    }) as AgentStatusHistoryRow

  it('shows a saved row unless a live row shows the session or this run already cleared it', () => {
    const history = [row('a', 'completed'), row('b', 'completed'), row('c', 'completed')]
    expect(
      restorableHistory(history, new Set(['b']), {}, new Set(['c'])).map((r) => r.session_id)
    ).toEqual(['a'])
  })

  it('labels a session known now but not loaded here from its saved row, with the status known now', () => {
    const history = [row('~h[box]~s1', 'completed')]
    const shown = restorableHistory(
      history,
      // Superseded because this run saw it change: the saved row still names it.
      new Set(['~h[box]~s1']),
      { '~h[box]~s1': { status: 'working', timestamp: 500 } },
      new Set()
    )
    expect(shown).toEqual([{ ...history[0], status: 'working', updated_at: 500 }])
  })
})

describe('saved "working" rows', () => {
  const lookups = {
    worktrees: [
      { id: 'w1', project_id: 'p1', name: 'main', branch_name: 'main', path: '/a' },
      { id: '~h[box]~w1', project_id: '~h[box]~p1', name: 'main', branch_name: 'main', path: '/b' }
    ],
    connections: [],
    projectNames: new Map([
      ['p1', 'api'],
      ['~h[box]~p1', 'api']
    ])
  }
  const saved = (
    session_id: string,
    worktree_id: string,
    project_id: string
  ): AgentStatusHistoryRow =>
    ({
      session_id,
      status: 'working',
      updated_at: 100,
      name: 'Chat',
      agent_sdk: 'claude-code',
      model_id: null,
      worktree_id,
      connection_id: null,
      project_id
    }) as AgentStatusHistoryRow

  it('are interrupted after a restart unless known to be in that state now', () => {
    const rows = buildHistoryRows(
      [saved('s-local', 'w1', 'p1'), saved('s-now', 'w1', 'p1')],
      lookups as never,
      new Set(['s-now'])
    )
    const bySession = Object.fromEntries(rows.map((r) => [r.sessionId, r]))
    expect(bySession['s-local']).toMatchObject({ stopped: true, activity: 'done' })
    expect(bySession['s-now'].stopped).toBeFalsy()
    expect(bySession['s-now'].activity).toBe('running')
  })
})
