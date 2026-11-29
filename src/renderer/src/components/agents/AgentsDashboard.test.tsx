// The Agents view is a board: one column per activity state, always shown, one card per session.

import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentsDashboard } from './AgentsDashboard'
import { useProjectStore } from '@/stores/useProjectStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'
import { useSessionStore } from '@/stores/useSessionStore'
import { useWorktreeStatusStore } from '@/stores/useWorktreeStatusStore'
import { useAgentHistoryStore } from '@/stores/useAgentHistoryStore'
import type { AgentStatusHistoryRow } from '@shared/agent-status-history'

const session = (id: string, name: string): unknown => ({
  id,
  name,
  agent_sdk: 'claude-code',
  model_id: 'sonnet',
  session_type: null
})

function seed(statuses: Record<string, 'working' | 'permission' | 'completed'>): void {
  act(() => {
    useProjectStore.setState({ projects: [{ id: 'p1', name: 'alpha' }] as never })
    useWorktreeStore.setState({
      worktreesByProject: new Map([['p1', [{ id: 'w1', project_id: 'p1', name: 'feat' }]]]) as never
    })
    useSessionStore.setState({
      sessionsByWorktree: new Map([
        ['w1', [session('s1', 'First'), session('s2', 'Second'), session('s3', 'Third')]]
      ]) as never
    })
    useWorktreeStatusStore.setState({
      sessionStatuses: Object.fromEntries(
        Object.entries(statuses).map(([id, status]) => [id, { status, timestamp: Date.now() }])
      )
    })
  })
}

afterEach(() => {
  cleanup()
  useWorktreeStatusStore.setState({ sessionStatuses: {} })
  useAgentHistoryStore.setState({ rows: [], superseded: new Set() })
})

describe('AgentsDashboard board', () => {
  it('shows the empty state when no session has reported a status', () => {
    seed({})
    render(<AgentsDashboard />)
    expect(screen.getByTestId('agents-dashboard-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('agents-board')).not.toBeInTheDocument()
  })

  it('puts each session card in the column for its state and keeps empty columns', () => {
    seed({ s1: 'working', s2: 'permission' })
    render(<AgentsDashboard />)

    const running = screen.getByTestId('agents-dashboard-section-running')
    const attention = screen.getByTestId('agents-dashboard-section-attention')
    const done = screen.getByTestId('agents-dashboard-section-done')

    expect(within(running).getByTestId('agents-dashboard-row-s1')).toBeInTheDocument()
    expect(within(attention).getByTestId('agents-dashboard-row-s2')).toBeInTheDocument()
    expect(within(done).getByText('Nothing here')).toBeInTheDocument()
    expect(screen.queryByTestId('agents-dashboard-row-s3')).not.toBeInTheDocument()
  })

  it('moves a card to the Done column when its agent finishes', () => {
    seed({ s1: 'working' })
    render(<AgentsDashboard />)
    act(() => {
      useWorktreeStatusStore.setState({
        sessionStatuses: { s1: { status: 'completed', timestamp: Date.now() } }
      })
    })
    const done = screen.getByTestId('agents-dashboard-section-done')
    expect(within(done).getByTestId('agents-dashboard-row-s1')).toBeInTheDocument()
  })
})

describe('AgentsDashboard restored sessions', () => {
  const saved = (id: string, status: AgentStatusHistoryRow['status']): AgentStatusHistoryRow => ({
    session_id: id,
    status,
    updated_at: Date.now() - 3_600_000,
    name: `Saved ${id}`,
    worktree_id: 'w1',
    project_id: 'p1',
    connection_id: null,
    model_id: 'sonnet',
    agent_sdk: 'claude-code',
    session_type: 'default'
  })

  it('shows saved sessions after a restart under Done, interrupted ones tagged Idle', () => {
    seed({})
    useAgentHistoryStore.setState({
      rows: [saved('old-done', 'completed'), saved('old-run', 'working')]
    })
    render(<AgentsDashboard />)

    const done = screen.getByTestId('agents-dashboard-section-done')
    expect(within(done).getByTestId('agents-dashboard-row-old-done')).toBeInTheDocument()
    const card = within(done).getByTestId('agents-dashboard-row-old-run')
    expect(card).toHaveTextContent('Interrupted, was working')
    expect(within(card).getByTestId('agents-done-tag-idle')).toBeInTheDocument()
    expect(screen.queryByTestId('agents-dashboard-section-stopped')).not.toBeInTheDocument()
    expect(screen.queryByTestId('agents-dashboard-empty')).not.toBeInTheDocument()
  })

  it('prefers the live status over a saved one for the same session', () => {
    seed({ s1: 'working' })
    useAgentHistoryStore.setState({ rows: [saved('s1', 'completed')] })
    render(<AgentsDashboard />)
    const running = screen.getByTestId('agents-dashboard-section-running')
    expect(within(running).getByTestId('agents-dashboard-row-s1')).toBeInTheDocument()
    expect(screen.getAllByTestId('agents-dashboard-row-s1')).toHaveLength(1)
  })

  it('drops a saved session once this run has superseded it', () => {
    seed({})
    useAgentHistoryStore.setState({ rows: [saved('old-done', 'completed')] })
    render(<AgentsDashboard />)
    expect(screen.getByTestId('agents-dashboard-row-old-done')).toBeInTheDocument()
    act(() => useAgentHistoryStore.getState().supersede(['old-done']))
    expect(screen.queryByTestId('agents-dashboard-row-old-done')).not.toBeInTheDocument()
  })
})

describe('AgentsDashboard Done tags', () => {
  it('tells a just-finished session from one that has been idle a while', () => {
    seed({})
    const base = {
      status: 'completed' as const,
      name: 'x',
      worktree_id: 'w1',
      project_id: 'p1',
      connection_id: null,
      model_id: 'sonnet',
      agent_sdk: 'claude-code',
      session_type: 'default'
    }
    useAgentHistoryStore.setState({
      rows: [
        { ...base, session_id: 'fresh', updated_at: Date.now() - 60_000 },
        { ...base, session_id: 'old', updated_at: Date.now() - 3 * 3_600_000 }
      ]
    })
    render(<AgentsDashboard />)
    expect(
      within(screen.getByTestId('agents-dashboard-row-fresh')).getByTestId(
        'agents-done-tag-finished'
      )
    ).toHaveTextContent('Just finished')
    expect(
      within(screen.getByTestId('agents-dashboard-row-old')).getByTestId('agents-done-tag-idle')
    ).toHaveTextContent('Idle')
  })

  it('only tags cards in the Done column', () => {
    seed({ s1: 'working' })
    render(<AgentsDashboard />)
    expect(screen.queryByTestId('agents-done-tag-finished')).not.toBeInTheDocument()
    expect(screen.queryByTestId('agents-done-tag-idle')).not.toBeInTheDocument()
  })
})
