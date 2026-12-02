import React from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useWorktreeStatusStore } from '@/stores/useWorktreeStatusStore'

type StatusPayload = {
  sessionId: string
  status: string
  metadata?: Record<string, unknown>
}
type ApiErrorPayload = { sessionId: string; error: string; errorDetails?: string }

const apiMocks = vi.hoisted(() => ({
  terminalApi: {
    onClaudeCliStatus: vi.fn(),
    onClaudeCliBackgroundWork: vi.fn(),
    onClaudeCliApiError: vi.fn(),
    onClaudeCliAutoResume: vi.fn(),
    onClaudeCliLaunch: vi.fn(),
    setClaudeCliPlanAutoApprove: vi.fn()
  },
  notifyKanbanSessionSync: vi.fn()
}))

vi.mock('@/api/terminal-api', () => ({ terminalApi: apiMocks.terminalApi }))
vi.mock('@/lib/toast', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), info: vi.fn(), success: vi.fn() }
}))
vi.mock('@/stores/store-coordination', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/stores/store-coordination')>()),
  notifyKanbanSessionSync: apiMocks.notifyKanbanSessionSync
}))

const SESSION = 'session-1'

// The error mark of a CLI session (Claude CLI, Codex CLI), as the kanban card reads it from
// the real status store: set by the turn's failure, gone once the CLI reports work again.
describe('useClaudeCliStatusListener CLI session error mark', () => {
  let publishStatus: (payload: StatusPayload) => void
  let publishApiError: (payload: ApiErrorPayload) => void

  const mark = (): string | undefined =>
    useWorktreeStatusStore.getState().sessionApiErrors[SESSION]
  const status = (): string | undefined =>
    useWorktreeStatusStore.getState().sessionStatuses[SESSION]?.status

  beforeEach(async () => {
    vi.clearAllMocks()
    apiMocks.terminalApi.setClaudeCliPlanAutoApprove.mockResolvedValue({ success: true })
    apiMocks.terminalApi.onClaudeCliBackgroundWork.mockReturnValue(vi.fn())
    apiMocks.terminalApi.onClaudeCliAutoResume.mockReturnValue(vi.fn())
    apiMocks.terminalApi.onClaudeCliLaunch.mockReturnValue(vi.fn())
    apiMocks.terminalApi.onClaudeCliStatus.mockImplementation(
      (listener: (payload: StatusPayload) => void) => {
        publishStatus = listener
        return vi.fn()
      }
    )
    apiMocks.terminalApi.onClaudeCliApiError.mockImplementation(
      (listener: (payload: ApiErrorPayload) => void) => {
        publishApiError = listener
        return vi.fn()
      }
    )
    useWorktreeStatusStore.setState({ sessionStatuses: {}, sessionApiErrors: {} })

    const { useClaudeCliStatusListener } = await import('@/hooks/useClaudeCliStatusListener')
    function ListenerHarness(): null {
      useClaudeCliStatusListener()
      return null
    }
    render(<ListenerHarness />)
  })

  afterEach(() => {
    cleanup()
  })

  /** A turn that dies of an API error, as main publishes it: the mark, then the turn's end. */
  function failTurn(): void {
    publishStatus({
      sessionId: SESSION,
      status: 'working',
      metadata: { hookEventName: 'UserPromptSubmit', hookPath: 'start' }
    })
    publishApiError({ sessionId: SESSION, error: 'server_error' })
    publishStatus({
      sessionId: SESSION,
      status: 'completed',
      metadata: { hookEventName: 'StopFailure', hookPath: 'stop', apiError: 'server_error' }
    })
    expect(mark()).toBe('server_error')
    expect(status()).toBe('completed')
  }

  it('keeps the mark while the failed session sits idle', () => {
    failTurn()

    useWorktreeStatusStore.getState().setSessionStatus(SESSION, 'unread')

    expect(mark()).toBe('server_error')
  })

  it('clears the mark when the next prompt is submitted', () => {
    failTurn()

    publishStatus({
      sessionId: SESSION,
      status: 'working',
      metadata: { hookEventName: 'UserPromptSubmit', hookPath: 'start' }
    })

    expect(status()).toBe('working')
    expect(mark()).toBeUndefined()
  })

  // What main sends when the session goes back to work without a prompt hook of its own: a
  // prompt queued before the failure, a wake-up, a subagent that outlived the failed turn.
  // The prompt hook that may follow never arrives: main drops a publish of the same status.
  it('clears the mark when the session resumes with a tool call and no prompt hook', () => {
    failTurn()

    publishStatus({
      sessionId: SESSION,
      status: 'working',
      metadata: { hookEventName: 'PostToolUse', hookPath: 'tool', toolName: 'Bash' }
    })

    expect(status()).toBe('working')
    expect(mark()).toBeUndefined()
  })

  it('clears the mark of a codex session whose title says it is at work', () => {
    publishApiError({ sessionId: SESSION, error: 'codex_turn_failed' })
    publishStatus({
      sessionId: SESSION,
      status: 'completed',
      metadata: { reason: 'codex_turn_ended', apiError: 'codex_turn_failed' }
    })
    expect(mark()).toBe('codex_turn_failed')

    publishStatus({
      sessionId: SESSION,
      status: 'working',
      metadata: { reason: 'codex_title_working' }
    })

    expect(mark()).toBeUndefined()
  })

  it('keeps the mark through a send that never reached the CLI', () => {
    failTurn()

    // The ticket's Continue / modal follow-up: an optimistic 'working' before the send, and
    // its rollback when the send fails. Neither is the CLI reporting work.
    useWorktreeStatusStore.getState().setSessionStatus(SESSION, 'working')
    expect(mark()).toBe('server_error')
    useWorktreeStatusStore.getState().clearSessionStatus(SESSION)

    expect(mark()).toBe('server_error')
  })

  it('marks the session again when the resumed turn fails too', () => {
    failTurn()
    publishStatus({
      sessionId: SESSION,
      status: 'working',
      metadata: { hookEventName: 'PostToolUse', hookPath: 'tool', toolName: 'Bash' }
    })
    expect(mark()).toBeUndefined()

    publishApiError({ sessionId: SESSION, error: 'overloaded' })
    publishStatus({
      sessionId: SESSION,
      status: 'completed',
      metadata: { hookEventName: 'StopFailure', hookPath: 'stop', apiError: 'overloaded' }
    })

    expect(mark()).toBe('overloaded')
  })
})
