import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KanbanTicketCard } from './KanbanTicketCard'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useSessionStore } from '@/stores/useSessionStore'
import type { Session } from '@/stores/useSessionStore'
import { useSessionConnectionStore } from '@/stores/useSessionConnectionStore'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useProjectStore } from '@/stores/useProjectStore'
import { usePinnedStore } from '@/stores/usePinnedStore'
import { setRendererRpcClient, resetRendererRpcClientForTests } from '@/api/rpc-client'
import type { KanbanTicket } from '../../../../main/db/types'

const now = '2026-01-01T00:00:00.000Z'
const TAG = 'kanban-ticket-connection'
const DOT = 'kanban-ticket-connection-dot'
// [inactiveBg, activeBg, inactiveText, activeText]: the dot is the active background
const COLOR = JSON.stringify(['#dbeafe', '#2563eb', '#1e3a8a', '#ffffff'])

type StoreConnection = ReturnType<typeof useConnectionStore.getState>['connections'][number]
type StoreMember = StoreConnection['members'][number]
type StoreProject = ReturnType<typeof useProjectStore.getState>['projects'][number]

function makeTicket(overrides: Partial<KanbanTicket> = {}): KanbanTicket {
  return {
    id: 'ticket-1',
    project_id: 'proj-a',
    title: 'Connection ticket',
    description: null,
    attachments: [],
    column: 'in_progress',
    sort_order: 0,
    current_session_id: 'sess-1',
    worktree_id: null,
    mode: 'build',
    plan_ready: false,
    created_at: now,
    updated_at: now,
    column_changed_at: null,
    archived_at: null,
    external_provider: null,
    external_id: null,
    external_url: null,
    github_pr_number: null,
    github_pr_url: null,
    mark: null,
    total_tokens: 0,
    pending_launch_config: null,
    goal_mode: false,
    goal_success_criteria: null,
    note: null,
    created_from_session: false,
    auto_approve_plan: false,
    unread: false,
    awaiting_completion: false,
    model_provider_id: null,
    model_id: null,
    model_variant: null,
    variant_group_id: null,
    ticket_prefix: null,
    ticket_number: null,
    parent_ticket_id: null,
    parent_ticket_key: null,
    ...overrides
  }
}

function makeMember(projectId: string, projectName: string, branch = 'feature'): StoreMember {
  return {
    id: `m-${projectId}-${branch}`,
    connection_id: 'conn-1',
    worktree_id: `wt-${projectId}-${branch}`,
    project_id: projectId,
    symlink_name: projectName.toLowerCase(),
    added_at: now,
    worktree_name: branch,
    worktree_branch: branch,
    worktree_path: `/${projectName.toLowerCase()}/${branch}`,
    project_name: projectName
  }
}

function makeConnection(overrides: Partial<StoreConnection> = {}): StoreConnection {
  return {
    id: 'conn-1',
    name: 'golden-retriever',
    custom_name: null,
    status: 'active',
    path: '/connections/conn-1',
    color: COLOR,
    created_at: now,
    updated_at: now,
    members: [makeMember('proj-a', 'Alpha'), makeMember('proj-b', 'Beta')],
    ...overrides
  }
}

/** Every `db.session.get` the cards made, by session id. */
let sessionReads: string[] = []

/** Answer `db.session.get` from these rows (session id → connection id); nothing else. */
const serveSessions = (rows: Record<string, string | null>): void => {
  setRendererRpcClient({
    request: async <T,>(method: string, params?: unknown): Promise<T> => {
      if (method !== 'db.session.get') return undefined as T
      const { id } = params as { id: string }
      sessionReads.push(id)
      return (id in rows ? { id, worktree_id: null, connection_id: rows[id] } : null) as T
    },
    subscribe: () => () => {}
  })
}

const sessionsLoadedIn = (connectionId: string, sessionId = 'sess-1'): void => {
  useSessionStore.setState({
    sessionsByConnection: new Map([[connectionId, [{ id: sessionId } as Session]]])
  })
}

const renderCard = (
  ticket: KanbanTicket,
  board: { connectionId?: string; isPinnedMode?: boolean } = {}
): void => {
  render(
    <TooltipProvider>
      <KanbanTicketCard ticket={ticket} {...board} />
    </TooltipProvider>
  )
}

describe('KanbanTicketCard connection tag', () => {
  beforeEach(() => {
    sessionReads = []
    useProjectStore.setState({
      projects: [
        { id: 'proj-a', name: 'Alpha', path: '/alpha', kind: 'git' } as StoreProject,
        { id: 'proj-b', name: 'Beta', path: '/beta', kind: 'git' } as StoreProject
      ]
    })
    useConnectionStore.setState({ loaded: true, connections: [makeConnection()] })
    useSessionStore.setState({ sessionsByConnection: new Map(), sessionsByWorktree: new Map() })
    useSessionConnectionStore.setState({ connectionBySession: {} })
    usePinnedStore.setState({ pinnedProjectIds: new Set() })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    resetRendererRpcClientForTests()
  })

  it('shows the connection color dot and its project names on a project board', () => {
    sessionsLoadedIn('conn-1')
    renderCard(makeTicket())

    const tag = screen.getByTestId(TAG)
    expect(tag).toHaveTextContent('Alpha + Beta')
    expect(tag).toHaveAttribute('data-connection-id', 'conn-1')
    expect(screen.getByTestId(DOT)).toHaveStyle({ backgroundColor: '#2563eb' })
  })

  it('reads the session row when the connection sessions were never loaded', async () => {
    serveSessions({ 'sess-1': 'conn-1' })
    renderCard(makeTicket())

    expect(await screen.findByTestId(TAG)).toHaveTextContent('Alpha + Beta')
    expect(screen.getByTestId(DOT)).toHaveStyle({ backgroundColor: '#2563eb' })
  })

  it('shows the tag on the pinned board without its sessions loaded', async () => {
    usePinnedStore.setState({ pinnedProjectIds: new Set(['proj-a']) })
    serveSessions({ 'sess-1': 'conn-1' })
    renderCard(makeTicket(), { isPinnedMode: true })

    expect(await screen.findByTestId(TAG)).toHaveTextContent('Alpha + Beta')
  })

  it('shows the tag on a connection board too', async () => {
    serveSessions({ 'sess-1': 'conn-1' })
    renderCard(makeTicket(), { connectionId: 'conn-1' })

    expect(await screen.findByTestId(TAG)).toHaveTextContent('Alpha + Beta')
  })

  it('names the connection of the session, not the one of the board it is shown on', () => {
    useConnectionStore.setState({
      connections: [
        makeConnection(),
        makeConnection({
          id: 'conn-2',
          members: [makeMember('proj-a', 'Alpha'), makeMember('proj-c', 'Gamma')]
        })
      ]
    })
    sessionsLoadedIn('conn-2')
    renderCard(makeTicket(), { connectionId: 'conn-1' })

    expect(screen.getByTestId(TAG)).toHaveTextContent('Alpha + Gamma')
    expect(screen.getByTestId(TAG)).toHaveAttribute('data-connection-id', 'conn-2')
  })

  it('reads a session row once for every card that shows the session', async () => {
    serveSessions({ 'sess-1': 'conn-1' })
    render(
      <TooltipProvider>
        <KanbanTicketCard ticket={makeTicket()} />
        <KanbanTicketCard ticket={makeTicket({ id: 'ticket-2' })} />
      </TooltipProvider>
    )

    await waitFor(() => expect(screen.getAllByTestId(TAG)).toHaveLength(2))
    expect(sessionReads).toEqual(['sess-1'])
  })

  it('keeps the project names when the connection was given a name of its own', () => {
    useConnectionStore.setState({ connections: [makeConnection({ custom_name: 'Checkout' })] })
    sessionsLoadedIn('conn-1')
    renderCard(makeTicket())

    expect(screen.getByTestId(TAG)).toHaveTextContent('Alpha + Beta')
  })

  it('names a project once when the connection holds two of its worktrees', () => {
    useConnectionStore.setState({
      connections: [
        makeConnection({
          members: [
            makeMember('proj-a', 'Alpha', 'feature'),
            makeMember('proj-a', 'Alpha', 'hotfix'),
            makeMember('proj-b', 'Beta')
          ]
        })
      ]
    })
    sessionsLoadedIn('conn-1')
    renderCard(makeTicket())

    expect(screen.getByTestId(TAG)).toHaveTextContent(/^Alpha \+ Beta$/)
  })

  it('shows the link glyph in place of the dot for a connection without a color', () => {
    useConnectionStore.setState({ connections: [makeConnection({ color: null })] })
    sessionsLoadedIn('conn-1')
    renderCard(makeTicket())

    expect(screen.getByTestId(TAG)).toHaveTextContent('Alpha + Beta')
    expect(screen.queryByTestId(DOT)).toBeNull()
    expect(screen.getByTestId(TAG).querySelector('svg')).not.toBeNull()
  })

  it('shows no tag for a ticket whose session runs in no connection', async () => {
    serveSessions({ 'sess-1': null })
    renderCard(makeTicket())

    await waitFor(() => expect(sessionReads).toEqual(['sess-1']))
    await waitFor(() =>
      expect(useSessionConnectionStore.getState().connectionBySession).toEqual({ 'sess-1': null })
    )
    expect(screen.queryByTestId(TAG)).toBeNull()
  })

  it('does not read the session row of a ticket that runs on a worktree', async () => {
    serveSessions({ 'sess-1': 'conn-1' })
    renderCard(makeTicket({ worktree_id: 'wt-proj-a-feature' }))

    // Let the mount effects run
    await waitFor(() => expect(screen.getByTestId('kanban-ticket-ticket-1')).toBeInTheDocument())
    expect(sessionReads).toEqual([])
    expect(screen.queryByTestId(TAG)).toBeNull()
  })

  it('does not read the row of a session the store holds under a worktree', async () => {
    serveSessions({ 'sess-1': 'conn-1' })
    useSessionStore.setState({
      sessionsByWorktree: new Map([['wt-main', [{ id: 'sess-1' } as Session]]])
    })
    renderCard(makeTicket())

    await waitFor(() => expect(screen.getByTestId('kanban-ticket-ticket-1')).toBeInTheDocument())
    expect(sessionReads).toEqual([])
    expect(screen.queryByTestId(TAG)).toBeNull()
  })

  it('shows no tag for a connection the store does not know', async () => {
    serveSessions({ 'sess-1': 'conn-gone' })
    renderCard(makeTicket())

    await waitFor(() =>
      expect(useSessionConnectionStore.getState().connectionBySession).toEqual({
        'sess-1': 'conn-gone'
      })
    )
    expect(screen.queryByTestId(TAG)).toBeNull()
  })

  it('shows no tag when the session row cannot be read', async () => {
    setRendererRpcClient({
      request: async <T,>(method: string): Promise<T> => {
        if (method === 'db.session.get') {
          sessionReads.push('failed')
          throw new Error('offline')
        }
        return undefined as T
      },
      subscribe: () => () => {}
    })
    renderCard(makeTicket())

    await waitFor(() => expect(sessionReads).toEqual(['failed']))
    expect(screen.queryByTestId(TAG)).toBeNull()
    // Not kept as an answer: the next card that mounts asks again
    expect(useSessionConnectionStore.getState().connectionBySession).toEqual({})
  })
})
