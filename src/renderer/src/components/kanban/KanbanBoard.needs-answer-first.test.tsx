/**
 * "Sort order" (Settings › General, on by default): a sorted In Progress column lists the tickets
 * that need an answer from the user first, above the orchestrators too, and puts each back in
 * its place once it was answered. What counts as needing an answer, which columns and boards it
 * applies to, and that turning the setting off (or sorting the column by hand) leaves the order
 * as it was. Real board, real stores; the columns only list what they get.
 */
import type { PropsWithChildren } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KanbanBoard } from '@/components/kanban/KanbanBoard'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useKanbanStore } from '@/stores/useKanbanStore'
import { usePinnedStore } from '@/stores/usePinnedStore'
import { useQuestionStore, type QuestionRequest } from '@/stores/useQuestionStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useWorktreeStatusStore } from '@/stores/useWorktreeStatusStore'
import type { SessionStatusType } from '@shared/types/session-status'
import type { KanbanTicket, KanbanTicketColumn } from '../../../../main/db/types'

// The board's dependency lines measure with it; jsdom has none.
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
;(globalThis as unknown as { ResizeObserver: typeof ResizeObserverStub }).ResizeObserver =
  ResizeObserverStub

const columnRenders = vi.hoisted(() => ({ count: 0 }))

vi.mock('@/api/kanban-api', () => ({
  kanbanApi: {
    watch: {
      start: vi.fn().mockResolvedValue({ success: true }),
      stop: vi.fn().mockResolvedValue({ success: true }),
      onChanged: vi.fn(() => () => {})
    }
  }
}))

vi.mock('motion/react', () => ({
  LayoutGroup: ({ children }: PropsWithChildren) => <>{children}</>,
  motion: {
    div: ({
      children,
      layoutScroll: _layoutScroll,
      ...props
    }: PropsWithChildren<{
      layoutScroll?: boolean
      [key: string]: unknown
    }>) => <div {...props}>{children}</div>
  }
}))

vi.mock('@/components/kanban/KanbanColumn', () => ({
  KanbanColumn: ({ column, tickets }: { column: string; tickets: Array<{ id: string }> }) => {
    columnRenders.count += 1
    return (
      <div data-testid={`kanban-column-${column}`}>
        {tickets.map((ticket) => ticket.id).join(',')}
      </div>
    )
  }
}))
vi.mock('@/components/kanban/KanbanTicketModal', () => ({ KanbanTicketModal: () => null }))
vi.mock('@/components/kanban/MergeOnDoneDialog', () => ({ MergeOnDoneDialog: () => null }))
vi.mock('@/components/kanban/BoardChatLauncher', () => ({ BoardChatLauncher: () => null }))

const PROJECT = 'project-1'

/** A ticket with a session of its own (`session-<id>`), moved into its column on `day` of March. */
const ticket = (
  id: string,
  day: number,
  overrides: Partial<KanbanTicket> = {}
): KanbanTicket =>
  ({
    id,
    project_id: PROJECT,
    title: id,
    description: null,
    column: 'in_progress',
    sort_order: day,
    archived_at: null,
    current_session_id: `session-${id}`,
    parent_ticket_id: null,
    external_provider: null,
    external_id: null,
    updated_at: '2026-01-01T00:00:00.000Z',
    column_changed_at: `2026-03-${String(day).padStart(2, '0')}T00:00:00.000Z`,
    ...overrides
  }) as unknown as KanbanTicket

/** An orchestrator: the ticket of a document run. It has no session. */
const orchestrator = (id: string, day: number, overrides: Partial<KanbanTicket> = {}): KanbanTicket =>
  ticket(id, day, {
    current_session_id: null,
    external_provider: 'document-run',
    external_id: `run-${id}`,
    ...overrides
  })

const question = (id: string): QuestionRequest => ({ id, sessionID: 'unused', questions: [] })

const setStatus = (sessionId: string, status: SessionStatusType | null): void => {
  act(() => {
    useWorktreeStatusStore.setState((state) => ({
      sessionStatuses: {
        ...state.sessionStatuses,
        [sessionId]: status ? { status, timestamp: 1 } : null
      }
    }))
  })
}

const seed = (tickets: KanbanTicket[], projectId = PROJECT): void => {
  useKanbanStore.setState((state) => ({
    tickets: new Map(state.tickets).set(projectId, tickets)
  }))
}

const renderBoard = (
  props: Parameters<typeof KanbanBoard>[0] = { projectId: PROJECT }
): ReturnType<typeof render> =>
  render(
    <TooltipProvider>
      <KanbanBoard {...props} />
    </TooltipProvider>
  )

const listed = (column: KanbanTicketColumn = 'in_progress'): string[] =>
  (screen.getByTestId(`kanban-column-${column}`).textContent ?? '').split(',').filter(Boolean)

beforeEach(() => {
  usePinnedStore.setState({ pinnedProjectIds: new Set([PROJECT]), loaded: true })
  useQuestionStore.setState({ pendingBySession: new Map() })
  useWorktreeStatusStore.setState({ sessionStatuses: {} })
  useSettingsStore.setState({ sortNeedsAnswerFirst: true, nestDocumentRunTickets: false })
  useKanbanStore.setState({
    transitionSortByColumn: {},
    tickets: new Map(),
    loadTickets: vi.fn().mockResolvedValue(undefined),
    loadTicketsForPinnedProjects: vi.fn().mockResolvedValue(undefined),
    loadTicketsForProjectInAggregate: vi.fn().mockResolvedValue(undefined)
  })
  // Sorted by latest transition: run (an orchestrator, on top), then newest, middle, oldest
  seed([ticket('oldest', 1), ticket('middle', 2), orchestrator('run', 3), ticket('newest', 4)])
})

afterEach(() => {
  cleanup()
  useSettingsStore.setState({ sortNeedsAnswerFirst: true, nestDocumentRunTickets: false })
  useKanbanStore.setState({ transitionSortByColumn: {}, tickets: new Map() })
})

describe('a ticket that needs an answer', () => {
  it('without one, In Progress is sorted as before: orchestrators, then latest transition', () => {
    renderBoard()
    expect(listed()).toEqual(['run', 'newest', 'middle', 'oldest'])
  })

  it('goes first, above the orchestrator, when its session asks a question', () => {
    renderBoard()
    act(() => useQuestionStore.getState().addQuestion('session-oldest', question('q1')))
    expect(listed()).toEqual(['oldest', 'run', 'newest', 'middle'])
  })

  it('goes back to its place once the question is answered', () => {
    renderBoard()
    act(() => useQuestionStore.getState().addQuestion('session-oldest', question('q1')))
    act(() => useQuestionStore.getState().removeQuestion('session-oldest', 'q1'))
    expect(listed()).toEqual(['run', 'newest', 'middle', 'oldest'])
  })

  it.each(['answering', 'permission', 'command_approval'] as const)(
    'goes first while its session is %s, and back once it works again',
    (status) => {
      renderBoard()
      setStatus('session-middle', status)
      expect(listed()).toEqual(['middle', 'run', 'newest', 'oldest'])
      setStatus('session-middle', 'working')
      expect(listed()).toEqual(['run', 'newest', 'middle', 'oldest'])
    }
  )

  it.each(['working', 'planning', 'completed', 'plan_ready', 'unread'] as const)(
    'stays where it is while its session is %s',
    (status) => {
      renderBoard()
      setStatus('session-oldest', status)
      expect(listed()).toEqual(['run', 'newest', 'middle', 'oldest'])
    }
  )

  it('several of them keep the latest transition first among themselves', () => {
    renderBoard()
    setStatus('session-oldest', 'answering')
    setStatus('session-middle', 'permission')
    expect(listed()).toEqual(['middle', 'oldest', 'run', 'newest'])
  })

  it('is already first when the board opens', () => {
    useQuestionStore.getState().addQuestion('session-middle', question('q1'))
    renderBoard()
    expect(listed()).toEqual(['middle', 'run', 'newest', 'oldest'])
  })
})

describe('where it applies', () => {
  it('only In Progress: a ticket in Review that needs an answer stays in its place', () => {
    seed([
      ticket('review-old', 1, { column: 'review' }),
      ticket('review-new', 2, { column: 'review' })
    ])
    renderBoard()
    setStatus('session-review-old', 'answering')
    expect(listed('review')).toEqual(['review-new', 'review-old'])
  })

  it('not a column sorted by hand: its manual order is kept', () => {
    useKanbanStore.getState().setTransitionSort(PROJECT, 'in_progress', false)
    renderBoard()
    setStatus('session-newest', 'answering')
    expect(listed()).toEqual(['oldest', 'middle', 'run', 'newest'])
  })

  it('the pinned board, across its projects', () => {
    usePinnedStore.setState({ pinnedProjectIds: new Set([PROJECT, 'project-2']), loaded: true })
    seed([ticket('other-old', 0, { project_id: 'project-2' })], 'project-2')
    renderBoard({ isPinnedMode: true })
    expect(listed()).toEqual(['run', 'newest', 'middle', 'oldest', 'other-old'])
    setStatus('session-other-old', 'answering')
    expect(listed()).toEqual(['other-old', 'run', 'newest', 'middle', 'oldest'])
  })

  it('a board search keeps them first among the matches', () => {
    renderBoard()
    setStatus('session-oldest', 'answering')
    act(() => {
      useKanbanStore.setState((state) => ({
        boardSearch: { ...state.boardSearch, open: true, query: 'e' }
      }))
    })
    expect(listed()).toEqual(['oldest', 'newest', 'middle'])
  })
})

describe('tickets folded into their orchestrator', () => {
  beforeEach(() => {
    useSettingsStore.setState({ nestDocumentRunTickets: true })
    seed([
      orchestrator('run-quiet', 5),
      orchestrator('run-asked', 3),
      ticket('child', 2, { parent_ticket_id: 'run-asked', column: 'review' }),
      ticket('newest', 4)
    ])
  })

  it('the orchestrator goes first while a ticket inside it needs an answer', () => {
    renderBoard()
    expect(listed()).toEqual(['run-quiet', 'run-asked', 'newest'])
    setStatus('session-child', 'answering')
    expect(listed()).toEqual(['run-asked', 'run-quiet', 'newest'])
    setStatus('session-child', 'working')
    expect(listed()).toEqual(['run-quiet', 'run-asked', 'newest'])
  })

  it('laid out as cards of their own, only the ticket that asks is lifted', () => {
    useSettingsStore.setState({ nestDocumentRunTickets: false })
    seed([
      orchestrator('run-asked', 3),
      ticket('child', 2, { parent_ticket_id: 'run-asked' }),
      ticket('newest', 4)
    ])
    renderBoard()
    setStatus('session-child', 'answering')
    expect(listed()).toEqual(['child', 'run-asked', 'newest'])
  })
})

describe('the setting turned off', () => {
  beforeEach(() => {
    useSettingsStore.setState({ sortNeedsAnswerFirst: false })
  })

  it('keeps the order as it was: orchestrators, then latest transition', () => {
    renderBoard()
    setStatus('session-oldest', 'answering')
    act(() => useQuestionStore.getState().addQuestion('session-middle', question('q1')))
    expect(listed()).toEqual(['run', 'newest', 'middle', 'oldest'])
  })

  it('does not redraw the columns when a session starts waiting', () => {
    renderBoard()
    columnRenders.count = 0
    setStatus('session-oldest', 'answering')
    expect(columnRenders.count).toBe(0)
  })

  it('turned back on, the waiting ticket goes first at once', () => {
    renderBoard()
    setStatus('session-oldest', 'answering')
    act(() => useSettingsStore.setState({ sortNeedsAnswerFirst: true }))
    expect(listed()).toEqual(['oldest', 'run', 'newest', 'middle'])
  })
})

describe('redraws', () => {
  it('a session changing between two statuses that need no answer does not redraw the columns', () => {
    renderBoard()
    setStatus('session-oldest', 'working')
    columnRenders.count = 0
    setStatus('session-oldest', 'planning')
    expect(columnRenders.count).toBe(0)
  })
})
