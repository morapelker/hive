/**
 * The shortcut tag: the follow-up shortcut last sent to a ticket's session stays on the card
 * from the click, through the turn it started and the Review that follows, until another
 * prompt goes to that session.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { KanbanTicket } from '../../../main/db/types'
import type { TicketShortcutTag } from '@shared/lib/ticket-shortcut-tag'

// Mock the kanban RPC API so moveTicket/updateTicket don't hit a real client.
vi.mock('@/api/kanban-api', () => ({
  kanbanApi: {
    ticket: {
      move: vi.fn().mockResolvedValue(undefined),
      update: vi.fn().mockResolvedValue(null),
      reorder: vi.fn().mockResolvedValue(undefined),
      addTokens: vi.fn().mockResolvedValue(null),
      getBySession: vi.fn().mockResolvedValue([])
    }
  }
}))

// moveTicket dynamically imports useSettingsStore for the follow-up trigger.
vi.mock('./useSettingsStore', () => ({
  useSettingsStore: { getState: () => ({ followUpTriggerColumn: 'done' }) }
}))

import { useKanbanStore } from './useKanbanStore'
import { useWorktreeStatusStore } from './useWorktreeStatusStore'
import { kanbanApi } from '@/api/kanban-api'
import { userExplicitSendTimes } from '@/lib/message-send-times'

const SESSION_ID = 'sess-1'
const PROJECT_ID = 'proj-1'

const inFlight: TicketShortcutTag = { title: 'Production', color: 'green', in_flight: true }
const settled: TicketShortcutTag = { title: 'Production', color: 'green', in_flight: false }

function makeTicket(overrides: Partial<KanbanTicket> = {}): KanbanTicket {
  return {
    id: 'ticket-1',
    project_id: PROJECT_ID,
    title: 'A ticket',
    description: null,
    attachments: [],
    column: 'in_progress',
    sort_order: 0,
    current_session_id: SESSION_ID,
    worktree_id: null,
    mode: 'build',
    plan_ready: false,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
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
    created_from_session: true,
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

function seed(...tickets: KanbanTicket[]): void {
  useKanbanStore.setState({ tickets: new Map([[PROJECT_ID, tickets]]) })
}

function getTicket(ticketId = 'ticket-1'): KanbanTicket {
  const ticket = useKanbanStore
    .getState()
    .tickets.get(PROJECT_ID)
    ?.find((t) => t.id === ticketId)
  if (!ticket) throw new Error(`Ticket ${ticketId} not found`)
  return ticket
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

/** A prompt the session reports: a send from the app, or one typed into a CLI terminal. */
function promptSent(): void {
  useKanbanStore
    .getState()
    .syncTicketWithSession(SESSION_ID, { type: 'session_working', explicitSend: true })
}

/** The session at work with no prompt behind it: a streaming re-emit, a background resume. */
function workingWithoutPrompt(): void {
  useKanbanStore.getState().syncTicketWithSession(SESSION_ID, { type: 'session_working' })
}

beforeEach(() => {
  vi.clearAllMocks()
  useKanbanStore.setState({ tickets: new Map() })
  useWorktreeStatusStore.setState({ sessionStatuses: {} })
  userExplicitSendTimes.clear()
})

afterEach(() => {
  useKanbanStore.setState({ tickets: new Map() })
  useWorktreeStatusStore.setState({ sessionStatuses: {} })
  userExplicitSendTimes.clear()
})

describe("the shortcut's own turn", () => {
  it('keeps the tag however often the send is reported while the turn runs', async () => {
    seed(makeTicket({ shortcut_tag: inFlight }))

    // The dialog, the delivery and a CLI's prompt hook each report the one send
    promptSent()
    promptSent()
    promptSent()
    await flush()

    expect(getTicket().shortcut_tag).toEqual(inFlight)
    expect(kanbanApi.ticket.update).not.toHaveBeenCalled()
  })

  it('keeps the tag, no longer in flight, when the turn ends and the ticket goes to Review', async () => {
    seed(makeTicket({ shortcut_tag: inFlight }))

    useKanbanStore
      .getState()
      .syncTicketWithSession(SESSION_ID, { type: 'session_completed', sessionMode: 'build' })
    await flush()

    expect(getTicket().column).toBe('review')
    expect(getTicket().shortcut_tag).toEqual(settled)
    // The backend ends the flight with the move: the board writes nothing for it
    expect(kanbanApi.ticket.update).not.toHaveBeenCalled()
  })

  it('keeps the tag through a pause and the background resume that follows it', async () => {
    seed(makeTicket({ shortcut_tag: inFlight }))

    useKanbanStore.getState().syncTicketWithSession(SESSION_ID, {
      type: 'session_completed',
      sessionMode: 'build',
      completion: 'waiting'
    })
    await flush()
    expect(getTicket().awaiting_completion).toBe(true)

    workingWithoutPrompt()
    await flush()

    expect(getTicket().column).toBe('in_progress')
    expect(getTicket().shortcut_tag).toEqual(inFlight)
  })
})

describe('another prompt to the session', () => {
  it('takes the tag away from a ticket resting in Review, and puts the ticket back to work', async () => {
    seed(makeTicket({ column: 'review', shortcut_tag: settled }))

    promptSent()
    await flush()

    expect(getTicket().shortcut_tag).toBeNull()
    expect(getTicket().column).toBe('in_progress')
    expect(kanbanApi.ticket.update).toHaveBeenCalledWith(PROJECT_ID, 'ticket-1', {
      shortcut_tag: null
    })
  })

  it.each(['merged', 'done'] as const)(
    'takes the tag away from a ticket resting in %s',
    async (column) => {
      seed(makeTicket({ column, shortcut_tag: settled }))

      promptSent()
      await flush()

      expect(getTicket().shortcut_tag).toBeNull()
    }
  )

  it('takes the tag away when the ticket was moved back to In Progress before the send', async () => {
    // The review dialog moves the ticket first and reports the send after
    seed(makeTicket({ column: 'review', shortcut_tag: settled }))
    await useKanbanStore.getState().moveTicket('ticket-1', PROJECT_ID, 'in_progress', 0)

    promptSent()
    await flush()

    expect(getTicket().shortcut_tag).toBeNull()
  })

  it('takes the tag away when it reaches a paused session', async () => {
    seed(makeTicket({ awaiting_completion: true, shortcut_tag: inFlight }))

    promptSent()
    await flush()

    expect(getTicket().shortcut_tag).toBeNull()
  })

  it('is heard through the worktree status store, as a send from the app is', async () => {
    seed(makeTicket({ column: 'review', shortcut_tag: settled }))

    userExplicitSendTimes.set(SESSION_ID, Date.now())
    useWorktreeStatusStore.getState().setSessionStatus(SESSION_ID, 'working')
    await flush()

    expect(getTicket().shortcut_tag).toBeNull()
  })

  it("is heard from a CLI's prompt hook, as a prompt typed into the terminal is", async () => {
    seed(makeTicket({ column: 'review', shortcut_tag: settled }))

    useWorktreeStatusStore
      .getState()
      .setSessionStatus(SESSION_ID, 'working', { hookEventName: 'UserPromptSubmit' })
    await flush()

    expect(getTicket().shortcut_tag).toBeNull()
  })

  it("leaves another session's ticket alone", async () => {
    seed(
      makeTicket({ column: 'review', shortcut_tag: settled }),
      makeTicket({
        id: 'ticket-2',
        column: 'review',
        current_session_id: 'sess-2',
        shortcut_tag: settled
      })
    )

    promptSent()
    await flush()

    expect(getTicket('ticket-1').shortcut_tag).toBeNull()
    expect(getTicket('ticket-2').shortcut_tag).toEqual(settled)
  })
})

describe('what is no prompt', () => {
  it('keeps the tag when the session goes back to work on its own', async () => {
    seed(makeTicket({ column: 'review', shortcut_tag: settled }))

    workingWithoutPrompt()
    await flush()

    expect(getTicket().column).toBe('in_progress')
    expect(getTicket().shortcut_tag).toEqual(settled)
    expect(kanbanApi.ticket.update).not.toHaveBeenCalled()
  })

  it("keeps the tag for a background task's auto-resume reported by a CLI", async () => {
    seed(makeTicket({ column: 'review', shortcut_tag: settled }))

    useWorktreeStatusStore.getState().setSessionStatus(SESSION_ID, 'working', {
      hookEventName: 'UserPromptSubmit',
      taskNotification: true
    })
    await flush()

    expect(getTicket().shortcut_tag).toEqual(settled)
  })

  it('writes nothing for a ticket without a tag', async () => {
    seed(makeTicket({ column: 'review' }))

    promptSent()
    await flush()

    expect(kanbanApi.ticket.update).not.toHaveBeenCalled()
    expect('shortcut_tag' in getTicket()).toBe(false)
  })
})

describe('the flight ends with any column change', () => {
  it('on a move, and the tag stays', async () => {
    seed(makeTicket({ shortcut_tag: inFlight }))

    await useKanbanStore.getState().moveTicket('ticket-1', PROJECT_ID, 'review', 0)

    expect(getTicket().shortcut_tag).toEqual(settled)
  })

  it('not on a move within the column', async () => {
    seed(makeTicket({ shortcut_tag: inFlight }))

    await useKanbanStore.getState().moveTicket('ticket-1', PROJECT_ID, 'in_progress', 5)

    expect(getTicket().shortcut_tag).toEqual(inFlight)
  })

  it('on an update that changes the column, unless it says what the tag is', async () => {
    seed(makeTicket({ shortcut_tag: inFlight }))

    await useKanbanStore.getState().updateTicket('ticket-1', PROJECT_ID, { column: 'review' })
    expect(getTicket().shortcut_tag).toEqual(settled)

    await useKanbanStore
      .getState()
      .updateTicket('ticket-1', PROJECT_ID, { column: 'in_progress', shortcut_tag: inFlight })
    expect(getTicket().shortcut_tag).toEqual(inFlight)
  })

  it('not on an update that leaves the column alone', async () => {
    seed(makeTicket({ shortcut_tag: inFlight }))

    await useKanbanStore
      .getState()
      .updateTicket('ticket-1', PROJECT_ID, { mode: 'build', plan_ready: false })

    expect(getTicket().shortcut_tag).toEqual(inFlight)
  })
})
