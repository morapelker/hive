import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { KanbanTicket } from '../../../main/db/types'

const pins = vi.hoisted(() => ({
  autoPinForSessionFollowup: vi.fn(async (_sessionId: string): Promise<void> => {})
}))

vi.mock('@/lib/auto-pin', () => ({
  autoPinForSessionFollowup: pins.autoPinForSessionFollowup
}))
vi.mock('@/api/kanban-api', () => ({
  kanbanApi: {
    ticket: {
      move: vi.fn().mockResolvedValue(undefined),
      update: vi.fn().mockResolvedValue(null),
      approvePlan: vi.fn().mockResolvedValue(true),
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
// A reopened done ticket revives its session through the session store.
vi.mock('./useSessionStore', () => ({
  useSessionStore: { getState: () => ({ reactivateSession: vi.fn().mockResolvedValue(undefined) }) }
}))

import { useKanbanStore } from './useKanbanStore'
import { useWorktreeStatusStore } from './useWorktreeStatusStore'
import { userExplicitSendTimes } from '@/lib/message-send-times'

const SESSION_ID = 'sess-1'
const PROJECT_ID = 'proj-1'

function seed(overrides: Partial<KanbanTicket> = {}): void {
  const ticket = {
    id: 'ticket-1',
    project_id: PROJECT_ID,
    title: 'A ticket',
    column: 'review',
    sort_order: 0,
    current_session_id: SESSION_ID,
    worktree_id: 'wt-1',
    mode: 'build',
    plan_ready: false,
    archived_at: null,
    auto_approve_plan: false,
    awaiting_completion: false,
    ...overrides
  } as KanbanTicket
  useKanbanStore.setState({ tickets: new Map([[PROJECT_ID, [ticket]]]) })
}

// The pin is reached through a dynamic import.
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20))

beforeEach(() => {
  vi.clearAllMocks()
  userExplicitSendTimes.clear()
  useKanbanStore.setState({ tickets: new Map() })
  useWorktreeStatusStore.setState({ sessionStatuses: {} })
})

describe('auto-pin on a follow-up prompt', () => {
  it('pins when a follow-up puts a review ticket back to work', async () => {
    seed({ column: 'review' })

    useKanbanStore
      .getState()
      .syncTicketWithSession(SESSION_ID, { type: 'session_working', explicitSend: true })
    await flush()

    expect(pins.autoPinForSessionFollowup).toHaveBeenCalledTimes(1)
    expect(pins.autoPinForSessionFollowup).toHaveBeenCalledWith(SESSION_ID)
  })

  it('pins when a follow-up reopens a done ticket', async () => {
    seed({ column: 'done' })

    useKanbanStore
      .getState()
      .syncTicketWithSession(SESSION_ID, { type: 'session_working', explicitSend: true })
    await flush()

    expect(pins.autoPinForSessionFollowup).toHaveBeenCalledWith(SESSION_ID)
  })

  it('pins for a follow-up to a session whose project has no tickets loaded', async () => {
    useKanbanStore
      .getState()
      .syncTicketWithSession(SESSION_ID, { type: 'session_working', explicitSend: true })
    await flush()

    expect(pins.autoPinForSessionFollowup).toHaveBeenCalledWith(SESSION_ID)
  })

  it('does not pin when the session resumes on its own (a wakeup, a status replay)', async () => {
    seed({ column: 'review' })

    useKanbanStore
      .getState()
      .syncTicketWithSession(SESSION_ID, { type: 'session_working', explicitSend: false })
    useKanbanStore.getState().syncTicketWithSession(SESSION_ID, { type: 'session_working' })
    await flush()

    expect(pins.autoPinForSessionFollowup).not.toHaveBeenCalled()
  })

  it('does not pin when the session finishes, fails or is cleared', async () => {
    seed({ column: 'in_progress' })

    const sync = useKanbanStore.getState().syncTicketWithSession
    sync(SESSION_ID, { type: 'session_completed', sessionMode: 'build' })
    sync(SESSION_ID, { type: 'plan_ready' })
    sync(SESSION_ID, { type: 'session_error' })
    sync(SESSION_ID, { type: 'status_cleared' })
    sync(SESSION_ID, { type: 'mode_change', sessionMode: 'plan' })
    await flush()

    expect(pins.autoPinForSessionFollowup).not.toHaveBeenCalled()
  })

  it('pins when the user approves a plan', async () => {
    seed({ column: 'review', mode: 'plan', plan_ready: true })

    useKanbanStore.getState().syncTicketWithSession(SESSION_ID, { type: 'implement' })
    await flush()

    expect(pins.autoPinForSessionFollowup).toHaveBeenCalledWith(SESSION_ID)
  })

  it('does not pin for a plan the armed auto-approve answered', async () => {
    seed({ column: 'in_progress', mode: 'plan', auto_approve_plan: true })

    useKanbanStore.getState().syncTicketWithSession(SESSION_ID, { type: 'implement' })
    await flush()

    expect(pins.autoPinForSessionFollowup).not.toHaveBeenCalled()
  })

  it('pins for a prompt sent from the session view (the send stamp makes it explicit)', async () => {
    seed({ column: 'review' })

    userExplicitSendTimes.set(SESSION_ID, Date.now())
    useWorktreeStatusStore.getState().setSessionStatus(SESSION_ID, 'working')
    await flush()

    expect(pins.autoPinForSessionFollowup).toHaveBeenCalledWith(SESSION_ID)
  })

  it('pins for a prompt typed into a CLI terminal (UserPromptSubmit)', async () => {
    seed({ column: 'review' })

    useWorktreeStatusStore
      .getState()
      .setSessionStatus(SESSION_ID, 'working', { hookEventName: 'UserPromptSubmit' })
    await flush()

    expect(pins.autoPinForSessionFollowup).toHaveBeenCalledWith(SESSION_ID)
  })

  it('does not pin when a background task wakes a CLI session', async () => {
    seed({ column: 'review' })

    useWorktreeStatusStore.getState().setSessionStatus(SESSION_ID, 'working', {
      hookEventName: 'UserPromptSubmit',
      taskNotification: true
    })
    await flush()

    expect(pins.autoPinForSessionFollowup).not.toHaveBeenCalled()
  })
})
