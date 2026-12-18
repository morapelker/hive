/**
 * ⌘ + middle-click on a ticket (Ctrl elsewhere) pulls the base branch of the ticket's project
 * and shows how it goes in the band at the card's foot. Middle-click alone keeps selecting the
 * ticket's worktree. ⌥ + right-click is the same pull, for a mouse with no middle button; a
 * right-click alone keeps opening the card's menu. ⌘ + right-click and Ctrl + right-click are
 * the same pull again, unless the press becomes the ⌘ + right-drag that launches the ticket.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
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

// See ProjectItem.shell-commands.test.tsx: jsdom cannot answer floating-ui's top-layer probes
const TOP_LAYER_PROBES = new Set([':popover-open', ':modal'])
const originalMatches = Element.prototype.matches

const menu = (): HTMLElement | null => document.querySelector<HTMLElement>('[role="menu"]')

describe('KanbanTicketCard: ⌥ + right-click pulls the base branch', () => {
  beforeAll(() => {
    Element.prototype.matches = function (this: Element, selectors: string): boolean {
      return TOP_LAYER_PROBES.has(selectors) ? false : originalMatches.call(this, selectors)
    }
  })

  afterAll(() => {
    Element.prototype.matches = originalMatches
  })

  afterEach(() => {
    // A right-button press a test left down
    fireEvent.mouseUp(window, { button: 2 })
    cleanup()
    resetTicketBasePullsForTests()
    pullTicketBase.mockClear()
    holdTicketBasePull.mockClear()
    vi.restoreAllMocks()
  })

  it('asks for the same pull as ⌘ + middle-click', () => {
    render(<KanbanTicketCard ticket={makeTicket({ worktree_id: 'wt-1' })} connectionId="conn-1" />)

    fireEvent.mouseDown(card(), { button: 2, altKey: true })

    expect(pullTicketBase).toHaveBeenCalledExactlyOnceWith({
      ticketKey: 'project-1:ticket-1',
      projectId: 'project-1',
      connectionId: 'conn-1',
      onWorktree: true,
      held: true
    })
  })

  it('opens no menu, on the press (macOS) or after the release (elsewhere)', () => {
    render(<KanbanTicketCard ticket={makeTicket()} />)

    // macOS: contextmenu comes with the press
    fireEvent.mouseDown(card(), { button: 2, altKey: true })
    expect(fireEvent.contextMenu(card(), { button: 2, altKey: true })).toBe(false)
    fireEvent.mouseUp(window, { button: 2, altKey: true })
    expect(menu()).toBeNull()

    // Elsewhere: after the release, by when ⌥ may be up again
    fireEvent.mouseDown(card(), { button: 2, altKey: true })
    fireEvent.mouseUp(window, { button: 2 })
    expect(fireEvent.contextMenu(card(), { button: 2 })).toBe(false)
    expect(menu()).toBeNull()

    expect(pullTicketBase).toHaveBeenCalledTimes(2)
  })

  it('starts no right-drag', () => {
    // jsdom has no elementFromPoint, which the right-drag asks for the column under the pointer
    const hadElementFromPoint = 'elementFromPoint' in document
    const elementFromPoint = document.elementFromPoint
    document.elementFromPoint = () => null
    onTestFinished(() => {
      fireEvent.mouseUp(window, { button: 2 })
      if (hadElementFromPoint) document.elementFromPoint = elementFromPoint
      else delete (document as Partial<Document>).elementFromPoint
    })
    render(<KanbanTicketCard ticket={makeTicket()} />)

    fireEvent.mouseDown(card(), { button: 2, altKey: true, clientX: 10, clientY: 10 })
    fireEvent.mouseMove(window, { clientX: 120, clientY: 90 })
    expect(document.body.style.cursor).not.toBe('grabbing')

    // The same move after a right press without ⌥ is a drag
    fireEvent.mouseUp(window, { button: 2 })
    fireEvent.mouseDown(card(), { button: 2, clientX: 10, clientY: 10 })
    fireEvent.mouseMove(window, { clientX: 120, clientY: 90 })
    expect(document.body.style.cursor).toBe('grabbing')
  })

  it('leaves the right-click that follows to the menu', () => {
    render(<KanbanTicketCard ticket={makeTicket()} />)

    fireEvent.mouseDown(card(), { button: 2, altKey: true })
    fireEvent.contextMenu(card(), { button: 2, altKey: true })
    fireEvent.mouseUp(window, { button: 2, altKey: true })

    fireEvent.mouseDown(card(), { button: 2 })
    fireEvent.contextMenu(card(), { button: 2 })
    fireEvent.mouseUp(window, { button: 2 })

    expect(menu()).not.toBeNull()
    expect(pullTicketBase).toHaveBeenCalledTimes(1)
  })

  it('pulls nothing on a right-click without ⌥, or on a click with it', () => {
    render(<KanbanTicketCard ticket={makeTicket()} />)

    fireEvent.mouseDown(card(), { button: 2 })
    fireEvent.mouseUp(window, { button: 2 })
    fireEvent.mouseDown(card(), { button: 0, altKey: true })

    expect(pullTicketBase).not.toHaveBeenCalled()
  })

  it('pulls nothing for an archived ticket, whose menu still opens', () => {
    render(<KanbanTicketCard ticket={makeTicket()} isArchived />)

    fireEvent.mouseDown(card(), { button: 2, altKey: true })
    fireEvent.contextMenu(card(), { button: 2, altKey: true })

    expect(menu()).not.toBeNull()
    expect(pullTicketBase).not.toHaveBeenCalled()
  })

  describe.each([
    ['⌘', { metaKey: true }],
    ['Ctrl', { ctrlKey: true }]
  ])('%s + right-click', (_name, modifier) => {
    const press = { button: 2, ...modifier }
    const stubElementFromPoint = (): void => {
      // jsdom has no elementFromPoint, which the right-drag asks for the column under the pointer
      const hadElementFromPoint = 'elementFromPoint' in document
      const elementFromPoint = document.elementFromPoint
      document.elementFromPoint = () => null
      onTestFinished(() => {
        if (hadElementFromPoint) document.elementFromPoint = elementFromPoint
        else delete (document as Partial<Document>).elementFromPoint
      })
    }

    it('pulls on the release, in place of the menu (macOS: contextmenu comes with the press)', () => {
      render(<KanbanTicketCard ticket={makeTicket({ worktree_id: 'wt-1' })} connectionId="conn-1" />)

      fireEvent.mouseDown(card(), press)
      // Held back while the press may still become a drag
      expect(fireEvent.contextMenu(card(), press)).toBe(false)
      expect(pullTicketBase).not.toHaveBeenCalled()
      fireEvent.mouseUp(window, press)

      expect(menu()).toBeNull()
      expect(pullTicketBase).toHaveBeenCalledExactlyOnceWith({
        ticketKey: 'project-1:ticket-1',
        projectId: 'project-1',
        connectionId: 'conn-1',
        onWorktree: true,
        held: true
      })
    })

    it('pulls in place of the menu where contextmenu comes after the release', () => {
      render(<KanbanTicketCard ticket={makeTicket()} />)

      fireEvent.mouseDown(card(), press)
      fireEvent.mouseUp(window, { button: 2 })
      // By now the modifier may be up again
      expect(fireEvent.contextMenu(card(), { button: 2 })).toBe(false)

      expect(menu()).toBeNull()
      expect(pullTicketBase).toHaveBeenCalledTimes(1)
    })

    it('pulls nothing once the press became a right-drag', () => {
      stubElementFromPoint()
      render(<KanbanTicketCard ticket={makeTicket()} />)

      fireEvent.mouseDown(card(), { ...press, clientX: 10, clientY: 10 })
      fireEvent.contextMenu(card(), press)
      fireEvent.mouseMove(window, { ...modifier, clientX: 120, clientY: 90 })
      expect(document.body.style.cursor).toBe('grabbing')
      fireEvent.mouseUp(window, { ...press, clientX: 120, clientY: 90 })
      // Elsewhere a contextmenu follows the release of a drag
      fireEvent.contextMenu(card(), press)

      expect(menu()).toBeNull()
      expect(pullTicketBase).not.toHaveBeenCalled()
    })

    it('leaves the right-click that follows to the menu', () => {
      render(<KanbanTicketCard ticket={makeTicket()} />)

      fireEvent.mouseDown(card(), press)
      fireEvent.contextMenu(card(), press)
      fireEvent.mouseUp(window, press)

      fireEvent.mouseDown(card(), { button: 2 })
      fireEvent.contextMenu(card(), { button: 2 })
      fireEvent.mouseUp(window, { button: 2 })

      expect(menu()).not.toBeNull()
      expect(pullTicketBase).toHaveBeenCalledTimes(1)
    })

    it('pulls nothing on a click with it', () => {
      render(<KanbanTicketCard ticket={makeTicket()} />)

      fireEvent.mouseDown(card(), { button: 0, ...modifier })
      fireEvent.mouseUp(card(), { button: 0, ...modifier })
      fireEvent.click(card(), { button: 0, ...modifier })

      expect(pullTicketBase).not.toHaveBeenCalled()
    })

    it('pulls nothing for an archived ticket, whose menu still opens', () => {
      render(<KanbanTicketCard ticket={makeTicket()} isArchived />)

      fireEvent.mouseDown(card(), press)
      fireEvent.contextMenu(card(), press)
      fireEvent.mouseUp(window, press)

      expect(menu()).not.toBeNull()
      expect(pullTicketBase).not.toHaveBeenCalled()
    })
  })

  it('Ctrl + click (the menu on macOS: a contextmenu with no right button) still opens the menu', () => {
    render(<KanbanTicketCard ticket={makeTicket()} />)

    fireEvent.mouseDown(card(), { button: 0, ctrlKey: true })
    fireEvent.contextMenu(card(), { button: 0, ctrlKey: true })

    expect(menu()).not.toBeNull()
    expect(pullTicketBase).not.toHaveBeenCalled()
  })
})
