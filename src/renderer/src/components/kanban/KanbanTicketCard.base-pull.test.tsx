/**
 * ⌘ + middle-click on a ticket (Ctrl elsewhere) pulls the base branch of the ticket's project
 * and shows how it goes in the band at the card's foot. Middle-click alone keeps selecting the
 * ticket's worktree.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { KanbanTicket } from '../../../../main/db/types'

const { pullTicketBase, holdTicketBasePull } = vi.hoisted(() => ({
  pullTicketBase: vi.fn(async () => undefined),
  holdTicketBasePull: vi.fn()
}))

vi.mock('@/lib/ticket-base-pull', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ticket-base-pull')>()
  return { ...actual, pullTicketBase, holdTicketBasePull }
})

import { KanbanTicketCard } from './KanbanTicketCard'
import { resetTicketBasePullsForTests, useTicketBasePullStore } from '@/lib/ticket-base-pull'
import { useWorktreeStore } from '@/stores/useWorktreeStore'

const now = '2026-01-01T00:00:00.000Z'

function makeTicket(overrides: Partial<KanbanTicket> = {}): KanbanTicket {
  return {
    id: 'ticket-1',
    project_id: 'project-1',
    title: 'Add dark mode toggle',
    description: null,
    attachments: [],
    column: 'todo',
    sort_order: 0,
    current_session_id: null,
    worktree_id: null,
    mode: null,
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

const card = (): HTMLElement => screen.getByTestId('kanban-ticket-ticket-1')

describe('KanbanTicketCard: ⌘ + middle-click pulls the base branch', () => {
  afterEach(() => {
    cleanup()
    resetTicketBasePullsForTests()
    pullTicketBase.mockClear()
    holdTicketBasePull.mockClear()
    vi.restoreAllMocks()
  })

  it("asks for the pull of its project's base, held by the pointer that clicked", () => {
    render(<KanbanTicketCard ticket={makeTicket()} />)

    const event = fireEvent.mouseDown(card(), { button: 1, metaKey: true })

    expect(pullTicketBase).toHaveBeenCalledExactlyOnceWith({
      ticketKey: 'project-1:ticket-1',
      projectId: 'project-1',
      connectionId: null,
      onWorktree: false,
      held: true
    })
    // No autoscroll cursor under the middle button
    expect(event).toBe(false)
  })

  it('takes Ctrl for ⌘, and says when the ticket is on a worktree or a connection board', () => {
    render(<KanbanTicketCard ticket={makeTicket({ worktree_id: 'wt-1' })} connectionId="conn-1" />)

    fireEvent.mouseDown(card(), { button: 1, ctrlKey: true })

    expect(pullTicketBase).toHaveBeenCalledExactlyOnceWith({
      ticketKey: 'project-1:ticket-1',
      projectId: 'project-1',
      connectionId: 'conn-1',
      onWorktree: true,
      held: true
    })
  })

  it('does not select the worktree as a plain middle-click does', () => {
    const selectWorktree = vi.spyOn(useWorktreeStore.getState(), 'selectWorktree')
    render(<KanbanTicketCard ticket={makeTicket({ worktree_id: 'wt-1' })} />)

    fireEvent.mouseDown(card(), { button: 1, metaKey: true })
    expect(selectWorktree).not.toHaveBeenCalled()
  })

  it('pulls nothing on a middle-click without ⌘, or on any other button with it', () => {
    render(<KanbanTicketCard ticket={makeTicket()} />)

    fireEvent.mouseDown(card(), { button: 1 })
    fireEvent.mouseDown(card(), { button: 0, metaKey: true })

    expect(pullTicketBase).not.toHaveBeenCalled()
  })

  it('pulls nothing for an archived ticket', () => {
    render(<KanbanTicketCard ticket={makeTicket()} isArchived />)

    fireEvent.mouseDown(card(), { button: 1, metaKey: true })

    expect(pullTicketBase).not.toHaveBeenCalled()
  })

  it('shows the pull in the band at its foot, and tells the store while the pointer is on it', () => {
    render(<KanbanTicketCard ticket={makeTicket()} />)
    expect(screen.queryByTestId('kanban-ticket-base-pull')).toBeNull()

    act(() => {
      useTicketBasePullStore.setState({
        pulls: {
          'project-1:ticket-1': {
            phase: 'pulling',
            repos: [{ worktreePath: '/web', name: 'Web', branch: 'main', status: 'pulling' }]
          }
        }
      })
    })

    const band = screen.getByTestId('kanban-ticket-base-pull')
    expect(card().contains(band)).toBe(true)
    expect(band.textContent).toBe('mainPulling…')

    fireEvent.mouseEnter(card())
    expect(holdTicketBasePull).toHaveBeenLastCalledWith('project-1:ticket-1', true)
    fireEvent.mouseLeave(card())
    expect(holdTicketBasePull).toHaveBeenLastCalledWith('project-1:ticket-1', false)
  })
})
