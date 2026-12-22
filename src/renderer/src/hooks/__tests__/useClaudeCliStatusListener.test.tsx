import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  onClaudeCliStatus: vi.fn(),
  onClaudeCliBackgroundWork: vi.fn().mockReturnValue(() => {}),
  onClaudeCliApiError: vi.fn().mockReturnValue(() => {}),
  onClaudeCliAutoResume: vi.fn().mockReturnValue(() => {}),
  onClaudeCliLaunch: vi.fn().mockReturnValue(() => {}),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
  setSessionApiError: vi.fn(),
  clearSessionApiError: vi.fn(),
  setSessionLaunchState: vi.fn(),
  launchStateBySession: {} as Record<string, string>,
  setSessionBackgroundWork: vi.fn(),
  setClaudeCliPlanAutoApprove: vi.fn().mockResolvedValue({ success: true }),
  setSessionStatus: vi.fn(),
  setPendingPlan: vi.fn(),
  clearPendingPlan: vi.fn(),
  setSessionMode: vi.fn().mockResolvedValue(undefined),
  notifyKanbanSessionSync: vi.fn(),
  setSelectedTicketId: vi.fn(),
  fetchUsageForProvider: vi.fn(),
  resolveUsageProvider: vi.fn().mockReturnValue('anthropic'),
  sessionById: new Map<string, { id: string; agent_sdk: string; name?: string }>(),
  lastSendMode: new Map<string, 'plan' | 'build'>(),
  modeBySession: new Map<string, 'build' | 'plan' | 'super-plan'>(),
  sessionStatuses: {} as Record<string, { status: string } | null>,
  kanbanState: {
    selectedTicketId: null as string | null,
    tickets: new Map<
      string,
      Array<{
        id: string
        current_session_id: string | null
        auto_approve_plan?: boolean
        mode?: 'build' | 'plan' | 'super-plan' | null
        goal_mode?: boolean
      }>
    >()
  }
}))

vi.mock('@/stores/useWorktreeStatusStore', () => ({
  useWorktreeStatusStore: {
    getState: () => ({
      sessionStatuses: mocks.sessionStatuses,
      setSessionStatus: mocks.setSessionStatus,
      setSessionApiError: mocks.setSessionApiError,
      clearSessionApiError: mocks.clearSessionApiError,
      setSessionLaunchState: mocks.setSessionLaunchState,
      launchStateBySession: mocks.launchStateBySession,
      setSessionBackgroundWork: mocks.setSessionBackgroundWork
    })
  }
}))

vi.mock('@/stores/useSessionStore', () => ({
  useSessionStore: {
    getState: () => ({
      modeBySession: mocks.modeBySession,
      setPendingPlan: mocks.setPendingPlan,
      clearPendingPlan: mocks.clearPendingPlan,
      setSessionMode: mocks.setSessionMode,
      getSessionById: (id: string) => mocks.sessionById.get(id) ?? null
    })
  }
}))

vi.mock('@/stores/useSettingsStore', () => ({
  useSettingsStore: {
    getState: () => ({
      usageIndicatorMode: 'current-agent',
      usageIndicatorProviders: []
    })
  }
}))

vi.mock('@/stores/useUsageStore', () => ({
  useUsageStore: {
    getState: () => ({
      fetchUsageForProvider: mocks.fetchUsageForProvider
    })
  },
  resolveUsageProvider: mocks.resolveUsageProvider
}))

vi.mock('@/api/terminal-api', () => ({
  terminalApi: {
    onClaudeCliStatus: mocks.onClaudeCliStatus,
    onClaudeCliBackgroundWork: mocks.onClaudeCliBackgroundWork,
    onClaudeCliApiError: mocks.onClaudeCliApiError,
    onClaudeCliAutoResume: mocks.onClaudeCliAutoResume,
    onClaudeCliLaunch: mocks.onClaudeCliLaunch,
    setClaudeCliPlanAutoApprove: mocks.setClaudeCliPlanAutoApprove
  }
}))

vi.mock('@/lib/toast', () => ({
  toast: {
    error: mocks.toastError,
    warning: mocks.toastWarning
  }
}))

vi.mock('@/stores/useKanbanStore', () => ({
  useKanbanStore: Object.assign(
    (selector: (state: typeof mocks.kanbanState) => unknown) => selector(mocks.kanbanState),
    {
      getState: () => ({
        ...mocks.kanbanState,
        setSelectedTicketId: mocks.setSelectedTicketId
      })
    }
  )
}))

vi.mock('@/stores/store-coordination', () => ({
  notifyKanbanSessionSync: mocks.notifyKanbanSessionSync
}))

vi.mock('@/lib/message-send-times', () => ({
  lastSendMode: mocks.lastSendMode
}))

type SubscribedPayload = {
  sessionId: string
  status:
    | 'working'
    | 'planning'
    | 'answering'
    | 'permission'
    | 'command_approval'
    | 'unread'
    | 'completed'
    | 'plan_ready'
  metadata?: {
    reason?: string
    hookEventName?: string
    hookPath?: string
    toolName?: string
    plan?: string
    taskNotification?: boolean
    apiError?: string
  }
}

import { useClaudeCliStatusListener } from '../useClaudeCliStatusListener'
import { resetHandoffPickerState, setHandoffPickerOpen } from '@/lib/handoff-ui-state'

describe('useClaudeCliStatusListener', () => {
  let subscribedCallback: ((payload: SubscribedPayload) => void) | null
  const unsubscribe = vi.fn()

  beforeEach(() => {
    subscribedCallback = null
    mocks.onClaudeCliStatus.mockReset()
    mocks.onClaudeCliStatus.mockImplementation((callback: (payload: SubscribedPayload) => void) => {
      subscribedCallback = callback
      return unsubscribe
    })
    unsubscribe.mockClear()
    mocks.onClaudeCliApiError.mockReset()
    mocks.onClaudeCliApiError.mockReturnValue(() => {})
    mocks.onClaudeCliAutoResume.mockReset()
    mocks.onClaudeCliAutoResume.mockReturnValue(() => {})
    mocks.onClaudeCliLaunch.mockReset()
    mocks.onClaudeCliLaunch.mockReturnValue(() => {})
    mocks.toastError.mockClear()
    mocks.toastWarning.mockClear()
    mocks.setSessionLaunchState.mockClear()
    mocks.launchStateBySession = {}
    mocks.setClaudeCliPlanAutoApprove.mockClear()
    mocks.setSessionStatus.mockClear()
    mocks.setPendingPlan.mockClear()
    mocks.clearPendingPlan.mockClear()
    mocks.setSessionMode.mockClear()
    mocks.setSelectedTicketId.mockClear()
    mocks.notifyKanbanSessionSync.mockClear()
    mocks.fetchUsageForProvider.mockClear()
    mocks.resolveUsageProvider.mockClear()
    mocks.resolveUsageProvider.mockReturnValue('anthropic')
    mocks.sessionById.clear()
    mocks.lastSendMode.clear()
    mocks.modeBySession.clear()
    mocks.sessionStatuses = {}
    mocks.kanbanState = {
      selectedTicketId: null,
      tickets: new Map()
    }
  })

  afterEach(() => {
    mocks.onClaudeCliStatus.mockReset()
    resetHandoffPickerState()
  })

  it('subscribes to Claude CLI status events and writes payloads into the worktree status store', () => {
    const { unmount } = renderHook(() => useClaudeCliStatusListener())

    subscribedCallback?.({
      sessionId: 'hive-session-1',
      status: 'plan_ready',
      metadata: { hookEventName: 'PreToolUse', hookPath: 'tool' }
    })

    expect(mocks.onClaudeCliStatus).toHaveBeenCalledTimes(1)
    expect(mocks.setSessionStatus).toHaveBeenCalledWith('hive-session-1', 'plan_ready', {
      hookEventName: 'PreToolUse',
      hookPath: 'tool'
    })

    unmount()
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  it('stores raw ExitPlanMode plan text when a Claude CLI plan becomes ready', () => {
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallback?.({
      sessionId: 'hive-session-1',
      status: 'plan_ready',
      metadata: {
        hookEventName: 'PreToolUse',
        hookPath: 'tool',
        toolName: 'ExitPlanMode',
        plan: '# Plan\n\n1. Add CLI card.'
      }
    })

    expect(mocks.setPendingPlan).toHaveBeenCalledWith('hive-session-1', {
      requestId: 'claude-cli:hive-session-1',
      planContent: '# Plan\n\n1. Add CLI card.',
      toolUseID: 'claude-cli:hive-session-1'
    })
    expect(mocks.setSessionStatus).toHaveBeenCalledWith('hive-session-1', 'plan_ready', {
      hookEventName: 'PreToolUse',
      hookPath: 'tool',
      toolName: 'ExitPlanMode',
      plan: '# Plan\n\n1. Add CLI card.'
    })
  })

  it('implements the pending plan when terminal approval completes ExitPlanMode', () => {
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallback?.({
      sessionId: 'hive-session-1',
      status: 'working',
      metadata: {
        hookEventName: 'PostToolUse',
        hookPath: 'tool',
        toolName: 'ExitPlanMode'
      }
    })

    expect(mocks.clearPendingPlan).toHaveBeenCalledWith('hive-session-1')
    expect(mocks.notifyKanbanSessionSync).toHaveBeenCalledWith('hive-session-1', {
      type: 'implement'
    })
    expect(mocks.lastSendMode.get('hive-session-1')).toBe('build')
    expect(mocks.setSessionStatus).toHaveBeenCalledWith('hive-session-1', 'working', {
      hookEventName: 'PostToolUse',
      hookPath: 'tool',
      toolName: 'ExitPlanMode'
    })
  })

  it('persists the session to build mode without PTY sync when a plan-mode terminal approval completes ExitPlanMode', () => {
    mocks.modeBySession.set('hive-session-1', 'plan')
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallback?.({
      sessionId: 'hive-session-1',
      status: 'working',
      metadata: {
        hookEventName: 'PostToolUse',
        hookPath: 'tool',
        toolName: 'ExitPlanMode'
      }
    })

    expect(mocks.setSessionMode).toHaveBeenCalledWith('hive-session-1', 'build', {
      syncCliPermissionMode: false
    })
  })

  it('persists super-plan sessions to build mode on terminal plan approval', () => {
    mocks.modeBySession.set('hive-session-1', 'super-plan')
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallback?.({
      sessionId: 'hive-session-1',
      status: 'working',
      metadata: {
        hookEventName: 'PostToolUse',
        hookPath: 'tool',
        toolName: 'ExitPlanMode'
      }
    })

    expect(mocks.setSessionMode).toHaveBeenCalledWith('hive-session-1', 'build', {
      syncCliPermissionMode: false
    })
  })

  it('leaves session mode untouched when ExitPlanMode completes for a build-mode session', () => {
    mocks.modeBySession.set('hive-session-1', 'build')
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallback?.({
      sessionId: 'hive-session-1',
      status: 'working',
      metadata: {
        hookEventName: 'PostToolUse',
        hookPath: 'tool',
        toolName: 'ExitPlanMode'
      }
    })

    expect(mocks.setSessionMode).not.toHaveBeenCalled()
  })

  it('derives planning and plan_ready for Claude CLI plan-mode hook sequences', () => {
    mocks.modeBySession.set('hive-session-1', 'plan')
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallback?.({
      sessionId: 'hive-session-1',
      status: 'working',
      metadata: { hookEventName: 'UserPromptSubmit', hookPath: 'start' }
    })
    mocks.sessionStatuses = { 'hive-session-1': { status: 'planning' } }

    subscribedCallback?.({
      sessionId: 'hive-session-1',
      status: 'completed',
      metadata: { hookEventName: 'Stop', hookPath: 'stop' }
    })

    expect(mocks.lastSendMode.get('hive-session-1')).toBe('plan')
    expect(mocks.setSessionStatus).toHaveBeenNthCalledWith(1, 'hive-session-1', 'planning', {
      hookEventName: 'UserPromptSubmit',
      hookPath: 'start'
    })
    expect(mocks.setSessionStatus).toHaveBeenNthCalledWith(2, 'hive-session-1', 'plan_ready', {
      hookEventName: 'Stop',
      hookPath: 'stop'
    })
  })

  it('treats a prompt submitted while plan_ready as plan approval work', () => {
    mocks.modeBySession.set('hive-session-1', 'plan')
    mocks.sessionStatuses = { 'hive-session-1': { status: 'plan_ready' } }
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallback?.({
      sessionId: 'hive-session-1',
      status: 'working',
      metadata: { hookEventName: 'UserPromptSubmit', hookPath: 'start' }
    })
    mocks.sessionStatuses = { 'hive-session-1': { status: 'working' } }

    subscribedCallback?.({
      sessionId: 'hive-session-1',
      status: 'completed',
      metadata: { hookEventName: 'Stop', hookPath: 'stop' }
    })

    expect(mocks.lastSendMode.get('hive-session-1')).toBe('build')
    expect(mocks.setSessionStatus).toHaveBeenNthCalledWith(1, 'hive-session-1', 'working', {
      hookEventName: 'UserPromptSubmit',
      hookPath: 'start'
    })
    expect(mocks.setSessionStatus).toHaveBeenNthCalledWith(2, 'hive-session-1', 'completed', {
      hookEventName: 'Stop',
      hookPath: 'stop'
    })
  })

  it('handles transcript-detected plan followups by returning the session and ticket to planning', () => {
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallback?.({
      sessionId: 'hive-session-1',
      status: 'planning',
      metadata: { reason: 'claude_cli_plan_followup' }
    })

    expect(mocks.clearPendingPlan).toHaveBeenCalledWith('hive-session-1')
    expect(mocks.notifyKanbanSessionSync).toHaveBeenCalledWith('hive-session-1', {
      type: 'plan_followup'
    })
    expect(mocks.lastSendMode.get('hive-session-1')).toBe('plan')
    expect(mocks.setSessionStatus).toHaveBeenCalledWith('hive-session-1', 'planning', {
      reason: 'claude_cli_plan_followup'
    })
  })

  it('closes the selected ticket modal when a linked Claude CLI plan followup is detected', () => {
    mocks.kanbanState = {
      selectedTicketId: 'ticket-plan',
      tickets: new Map([
        ['project-1', [{ id: 'ticket-plan', current_session_id: 'hive-session-1' }]]
      ])
    }
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallback?.({
      sessionId: 'hive-session-1',
      status: 'planning',
      metadata: { reason: 'claude_cli_plan_followup' }
    })

    expect(mocks.setSelectedTicketId).toHaveBeenCalledWith(null)
  })

  it('defers plan-followup teardown while a handoff picker for the session is open', () => {
    mocks.kanbanState = {
      selectedTicketId: 'ticket-plan',
      tickets: new Map([
        ['project-1', [{ id: 'ticket-plan', current_session_id: 'hive-session-1' }]]
      ])
    }
    setHandoffPickerOpen('picker-1', 'hive-session-1', true)
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallback?.({
      sessionId: 'hive-session-1',
      status: 'planning',
      metadata: { reason: 'claude_cli_plan_followup' }
    })

    // The user is mid-handoff: keep the modal, plan card, and ticket state up.
    expect(mocks.clearPendingPlan).not.toHaveBeenCalled()
    expect(mocks.notifyKanbanSessionSync).not.toHaveBeenCalled()
    expect(mocks.setSelectedTicketId).not.toHaveBeenCalled()
    // Status bookkeeping still proceeds.
    expect(mocks.setSessionStatus).toHaveBeenCalledWith('hive-session-1', 'planning', {
      reason: 'claude_cli_plan_followup'
    })
  })

  it('defers terminal plan-approval teardown while a handoff picker for the session is open', () => {
    mocks.kanbanState = {
      selectedTicketId: 'ticket-plan',
      tickets: new Map([
        ['project-1', [{ id: 'ticket-plan', current_session_id: 'hive-session-1' }]]
      ])
    }
    setHandoffPickerOpen('picker-1', 'hive-session-1', true)
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallback?.({
      sessionId: 'hive-session-1',
      status: 'working',
      metadata: { hookEventName: 'PostToolUse', hookPath: 'tool', toolName: 'ExitPlanMode' }
    })

    expect(mocks.clearPendingPlan).not.toHaveBeenCalled()
    expect(mocks.notifyKanbanSessionSync).not.toHaveBeenCalled()
    expect(mocks.setSelectedTicketId).not.toHaveBeenCalled()
    expect(mocks.setSessionStatus).toHaveBeenCalledWith('hive-session-1', 'working', {
      hookEventName: 'PostToolUse',
      hookPath: 'tool',
      toolName: 'ExitPlanMode'
    })
  })

  it('tears down normally when the open handoff picker belongs to another session', () => {
    setHandoffPickerOpen('picker-1', 'other-session', true)
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallback?.({
      sessionId: 'hive-session-1',
      status: 'planning',
      metadata: { reason: 'claude_cli_plan_followup' }
    })

    expect(mocks.clearPendingPlan).toHaveBeenCalledWith('hive-session-1')
    expect(mocks.notifyKanbanSessionSync).toHaveBeenCalledWith('hive-session-1', {
      type: 'plan_followup'
    })
  })

  it('does not close the selected ticket modal for a different session followup', () => {
    mocks.kanbanState = {
      selectedTicketId: 'ticket-plan',
      tickets: new Map([
        ['project-1', [{ id: 'ticket-plan', current_session_id: 'other-session' }]]
      ])
    }
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallback?.({
      sessionId: 'hive-session-1',
      status: 'planning',
      metadata: { reason: 'claude_cli_plan_followup' }
    })

    expect(mocks.setSelectedTicketId).not.toHaveBeenCalled()
  })

  it('handles ExitPlanMode failure hooks as plan followups', () => {
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallback?.({
      sessionId: 'hive-session-1',
      status: 'planning',
      metadata: {
        hookEventName: 'PostToolUseFailure',
        hookPath: 'tool',
        toolName: 'ExitPlanMode'
      }
    })

    expect(mocks.clearPendingPlan).toHaveBeenCalledWith('hive-session-1')
    expect(mocks.notifyKanbanSessionSync).toHaveBeenCalledWith('hive-session-1', {
      type: 'plan_followup'
    })
    expect(mocks.lastSendMode.get('hive-session-1')).toBe('plan')
    expect(mocks.setSessionStatus).toHaveBeenCalledWith('hive-session-1', 'planning', {
      hookEventName: 'PostToolUseFailure',
      hookPath: 'tool',
      toolName: 'ExitPlanMode'
    })
  })

  describe('background subagent auto-resume (task-notification) publishes', () => {
    it('preserves plan_ready and does not clear the pending plan when a subagent resume arrives while plan_ready', () => {
      mocks.sessionStatuses = { 'hive-session-1': { status: 'plan_ready' } }
      renderHook(() => useClaudeCliStatusListener())

      subscribedCallback?.({
        sessionId: 'hive-session-1',
        status: 'working',
        metadata: { hookEventName: 'UserPromptSubmit', hookPath: 'start', taskNotification: true }
      })

      expect(mocks.clearPendingPlan).not.toHaveBeenCalled()
      expect(mocks.lastSendMode.get('hive-session-1')).toBeUndefined()
      expect(mocks.setSessionStatus).not.toHaveBeenCalled()
    })

    it('falls through to a plain working status when a subagent resume arrives while not plan_ready', () => {
      mocks.sessionStatuses = { 'hive-session-1': { status: 'working' } }
      renderHook(() => useClaudeCliStatusListener())

      subscribedCallback?.({
        sessionId: 'hive-session-1',
        status: 'working',
        metadata: { hookEventName: 'UserPromptSubmit', hookPath: 'start', taskNotification: true }
      })

      expect(mocks.setSessionStatus).toHaveBeenCalledWith('hive-session-1', 'working', {
        hookEventName: 'UserPromptSubmit',
        hookPath: 'start',
        taskNotification: true
      })
    })

    it('falls through to a plain working status when a subagent resume arrives with no prior status', () => {
      renderHook(() => useClaudeCliStatusListener())

      subscribedCallback?.({
        sessionId: 'hive-session-1',
        status: 'working',
        metadata: { hookEventName: 'UserPromptSubmit', hookPath: 'start', taskNotification: true }
      })

      expect(mocks.setSessionStatus).toHaveBeenCalledWith('hive-session-1', 'working', {
        hookEventName: 'UserPromptSubmit',
        hookPath: 'start',
        taskNotification: true
      })
    })

    it('still performs the human plan-approval transition when a real UserPromptSubmit arrives while plan_ready', () => {
      mocks.sessionStatuses = { 'hive-session-1': { status: 'plan_ready' } }
      renderHook(() => useClaudeCliStatusListener())

      subscribedCallback?.({
        sessionId: 'hive-session-1',
        status: 'working',
        metadata: { hookEventName: 'UserPromptSubmit', hookPath: 'start' }
      })

      expect(mocks.lastSendMode.get('hive-session-1')).toBe('build')
      expect(mocks.setSessionStatus).toHaveBeenCalledWith('hive-session-1', 'working', {
        hookEventName: 'UserPromptSubmit',
        hookPath: 'start'
      })
    })

    it('does not trigger a plan followup for an auto-resume planning publish while plan_ready', () => {
      mocks.sessionStatuses = { 'hive-session-1': { status: 'plan_ready' } }
      renderHook(() => useClaudeCliStatusListener())

      subscribedCallback?.({
        sessionId: 'hive-session-1',
        status: 'planning',
        metadata: { hookEventName: 'UserPromptSubmit', hookPath: 'start', taskNotification: true }
      })

      expect(mocks.clearPendingPlan).not.toHaveBeenCalled()
      expect(mocks.notifyKanbanSessionSync).not.toHaveBeenCalled()
      expect(mocks.setSessionStatus).not.toHaveBeenCalled()
    })
  })
})

describe('useClaudeCliStatusListener — plan auto-approve arming', () => {
  let subscribedCallbackForAutoApprove: ((payload: SubscribedPayload) => void) | null = null

  beforeEach(() => {
    subscribedCallbackForAutoApprove = null
    mocks.setClaudeCliPlanAutoApprove.mockClear()
    mocks.sessionStatuses = {}
    mocks.kanbanState = { selectedTicketId: null, tickets: new Map() }
    mocks.onClaudeCliStatus.mockReset()
    mocks.onClaudeCliStatus.mockImplementation((callback: (payload: SubscribedPayload) => void) => {
      subscribedCallbackForAutoApprove = callback
      return vi.fn()
    })
  })

  it('re-asserts server-side arming on planning for an armed plan-like ticket', () => {
    mocks.kanbanState.tickets = new Map([
      [
        'proj-1',
        [
          {
            id: 'ticket-1',
            current_session_id: 'hive-session-1',
            auto_approve_plan: true,
            mode: 'plan',
            goal_mode: false
          }
        ]
      ]
    ])
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallbackForAutoApprove?.({
      sessionId: 'hive-session-1',
      status: 'planning',
      metadata: { hookEventName: 'UserPromptSubmit', hookPath: 'start' }
    })

    expect(mocks.setClaudeCliPlanAutoApprove).toHaveBeenCalledWith('hive-session-1', true)
  })

  it('does not arm on planning when the linked ticket is not flagged', () => {
    mocks.kanbanState.tickets = new Map([
      [
        'proj-1',
        [
          {
            id: 'ticket-1',
            current_session_id: 'hive-session-1',
            auto_approve_plan: false,
            mode: 'plan',
            goal_mode: false
          }
        ]
      ]
    ])
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallbackForAutoApprove?.({
      sessionId: 'hive-session-1',
      status: 'planning',
      metadata: { hookEventName: 'UserPromptSubmit', hookPath: 'start' }
    })

    expect(mocks.setClaudeCliPlanAutoApprove).not.toHaveBeenCalled()
  })

  it('does not arm on planning for a goal-mode ticket', () => {
    mocks.kanbanState.tickets = new Map([
      [
        'proj-1',
        [
          {
            id: 'ticket-1',
            current_session_id: 'hive-session-1',
            auto_approve_plan: true,
            mode: 'plan',
            goal_mode: true
          }
        ]
      ]
    ])
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallbackForAutoApprove?.({
      sessionId: 'hive-session-1',
      status: 'planning',
      metadata: { hookEventName: 'UserPromptSubmit', hookPath: 'start' }
    })

    expect(mocks.setClaudeCliPlanAutoApprove).not.toHaveBeenCalled()
  })

  it('disarms server-side on PostToolUse ExitPlanMode (any plan approval)', () => {
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallbackForAutoApprove?.({
      sessionId: 'hive-session-1',
      status: 'working',
      metadata: { hookEventName: 'PostToolUse', hookPath: 'tool', toolName: 'ExitPlanMode' }
    })

    expect(mocks.setClaudeCliPlanAutoApprove).toHaveBeenCalledWith('hive-session-1', false)
  })
})

describe('useClaudeCliStatusListener — usage refresh on completion', () => {
  let subscribedCallbackForUsage: ((payload: SubscribedPayload) => void) | null = null

  beforeEach(() => {
    subscribedCallbackForUsage = null
    mocks.onClaudeCliStatus.mockReset()
    mocks.onClaudeCliStatus.mockImplementation((callback: (payload: SubscribedPayload) => void) => {
      subscribedCallbackForUsage = callback
      return vi.fn()
    })
    mocks.fetchUsageForProvider.mockClear()
    mocks.resolveUsageProvider.mockClear()
    mocks.resolveUsageProvider.mockReturnValue('anthropic')
    mocks.sessionById.clear()
    mocks.lastSendMode.clear()
    mocks.sessionStatuses = {}
  })

  it('refreshes the session-resolved usage provider when a turn completes', () => {
    mocks.sessionById.set('hive-session-1', { id: 'hive-session-1', agent_sdk: 'claude-code-cli' })
    mocks.resolveUsageProvider.mockReturnValue('openai')
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallbackForUsage?.({
      sessionId: 'hive-session-1',
      status: 'completed',
      metadata: { hookEventName: 'Stop', hookPath: 'stop' }
    })

    expect(mocks.resolveUsageProvider).toHaveBeenCalledWith({
      id: 'hive-session-1',
      agent_sdk: 'claude-code-cli'
    })
    expect(mocks.fetchUsageForProvider).toHaveBeenCalledWith('openai')
  })

  it('also refreshes when a plan-mode Stop maps to plan_ready', () => {
    mocks.sessionById.set('hive-session-1', { id: 'hive-session-1', agent_sdk: 'claude-code-cli' })
    mocks.lastSendMode.set('hive-session-1', 'plan')
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallbackForUsage?.({
      sessionId: 'hive-session-1',
      status: 'completed',
      metadata: { hookEventName: 'Stop', hookPath: 'stop' }
    })

    expect(mocks.setSessionStatus).toHaveBeenCalledWith(
      'hive-session-1',
      'plan_ready',
      expect.anything()
    )
    expect(mocks.fetchUsageForProvider).toHaveBeenCalledWith('anthropic')
  })

  it('skips the refresh when the provider resolves to none', () => {
    mocks.sessionById.set('hive-session-1', { id: 'hive-session-1', agent_sdk: 'claude-code-cli' })
    mocks.resolveUsageProvider.mockReturnValue(null)
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallbackForUsage?.({
      sessionId: 'hive-session-1',
      status: 'completed',
      metadata: { hookEventName: 'Stop', hookPath: 'stop' }
    })

    expect(mocks.fetchUsageForProvider).not.toHaveBeenCalled()
  })

  it('does not refresh on non-completion statuses', () => {
    mocks.sessionById.set('hive-session-1', { id: 'hive-session-1', agent_sdk: 'claude-code-cli' })
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallbackForUsage?.({
      sessionId: 'hive-session-1',
      status: 'working',
      metadata: { hookEventName: 'UserPromptSubmit', hookPath: 'start' }
    })

    expect(mocks.fetchUsageForProvider).not.toHaveBeenCalled()
  })
})

describe('useClaudeCliStatusListener — background work counts', () => {
  beforeEach(() => {
    mocks.onClaudeCliStatus.mockReturnValue(() => {})
  })

  it('routes background-work payloads into the store', () => {
    let subscribed: ((payload: {
      sessionId: string
      runningShells: number
      runningMonitors: number
      runningSubagents: number
    }) => void) | null = null
    mocks.onClaudeCliBackgroundWork.mockImplementation((callback) => {
      subscribed = callback
      return () => {}
    })

    renderHook(() => useClaudeCliStatusListener())

    subscribed?.({
      sessionId: 'hive-session-1',
      runningShells: 2,
      runningMonitors: 1,
      runningSubagents: 3
    })

    expect(mocks.setSessionBackgroundWork).toHaveBeenCalledWith('hive-session-1', {
      runningShells: 2,
      runningMonitors: 1,
      runningSubagents: 3
    })
  })

  it('unsubscribes from background-work events on unmount', () => {
    const unsubscribeBackgroundWork = vi.fn()
    mocks.onClaudeCliBackgroundWork.mockReturnValue(unsubscribeBackgroundWork)

    const { unmount } = renderHook(() => useClaudeCliStatusListener())
    unmount()

    expect(unsubscribeBackgroundWork).toHaveBeenCalledTimes(1)
  })
})

describe('useClaudeCliStatusListener — API errors', () => {
  type ApiErrorPayload = {
    sessionId: string
    error: string
    errorDetails?: string
    lastAssistantMessage?: string
  }

  let subscribedApiError: ((payload: ApiErrorPayload) => void) | null = null
  let subscribedStatus: ((payload: SubscribedPayload) => void) | null = null

  beforeEach(() => {
    subscribedStatus = null
    mocks.onClaudeCliStatus.mockReturnValue(() => {})
    mocks.toastError.mockClear()
    mocks.setSessionStatus.mockClear()
    mocks.setSessionApiError.mockClear()
    mocks.clearSessionApiError.mockClear()
    mocks.sessionById.clear()
    mocks.lastSendMode.clear()
    mocks.modeBySession.clear()
    mocks.sessionStatuses = {}
    subscribedApiError = null
    mocks.onClaudeCliApiError.mockImplementation((callback: (payload: ApiErrorPayload) => void) => {
      subscribedApiError = callback
      return () => {}
    })
  })

  it('raises an error toast with the classification, session name, and rendered message', () => {
    mocks.sessionById.set('hive-session-1', {
      id: 'hive-session-1',
      agent_sdk: 'claude-code-cli',
      name: 'My session'
    })

    renderHook(() => useClaudeCliStatusListener())

    subscribedApiError?.({
      sessionId: 'hive-session-1',
      error: 'server_error',
      errorDetails: '500 Internal Server Error',
      lastAssistantMessage: 'API Error: 500 Internal server error.'
    })

    expect(mocks.toastError).toHaveBeenCalledWith(
      'Claude API error (internal server error) in "My session"',
      {
        description: 'API Error: 500 Internal server error.',
        duration: 8000
      }
    )
    expect(mocks.setSessionApiError).toHaveBeenCalledWith('hive-session-1', 'server_error')
  })

  it('falls back to a bare title for unknown classifications and unnamed sessions', () => {
    renderHook(() => useClaudeCliStatusListener())

    subscribedApiError?.({
      sessionId: 'hive-session-1',
      error: 'unknown'
    })

    expect(mocks.toastError).toHaveBeenCalledWith('Claude API error', {
      description: undefined,
      duration: 8000
    })
  })

  it('unsubscribes from api-error events on unmount', () => {
    const unsubscribeApiError = vi.fn()
    mocks.onClaudeCliApiError.mockReturnValue(unsubscribeApiError)

    const { unmount } = renderHook(() => useClaudeCliStatusListener())
    unmount()

    expect(unsubscribeApiError).toHaveBeenCalledTimes(1)
  })

  it('does not rewrite a StopFailure completion to plan_ready in plan mode', () => {
    mocks.onClaudeCliStatus.mockImplementation(
      (callback: (payload: SubscribedPayload) => void) => {
        subscribedStatus = callback
        return () => {}
      }
    )
    mocks.lastSendMode.set('hive-session-1', 'plan')

    renderHook(() => useClaudeCliStatusListener())

    subscribedStatus?.({
      sessionId: 'hive-session-1',
      status: 'completed',
      metadata: { hookEventName: 'StopFailure', hookPath: 'stop', apiError: 'server_error' }
    })

    expect(mocks.setSessionStatus).toHaveBeenCalledWith('hive-session-1', 'completed', {
      hookEventName: 'StopFailure',
      hookPath: 'stop',
      apiError: 'server_error'
    })
  })

  describe('clearing the error mark', () => {
    const SESSION = 'hive-session-1'

    function mountWithStatus(): void {
      mocks.onClaudeCliStatus.mockImplementation(
        (callback: (payload: SubscribedPayload) => void) => {
          subscribedStatus = callback
          return () => {}
        }
      )
      renderHook(() => useClaudeCliStatusListener())
    }

    // Every way the CLI says "at work again". Only the first carries the prompt
    // hook: main dedups same-status publishes, so a session that a tool hook
    // already moved to 'working' never sends it.
    it.each<[string, SubscribedPayload['status'], SubscribedPayload['metadata']]>([
      ['a submitted prompt', 'working', { hookEventName: 'UserPromptSubmit', hookPath: 'start' }],
      ['a tool call of a resumed turn', 'working', { hookEventName: 'PostToolUse', hookPath: 'tool', toolName: 'Bash' }],
      ['a failed tool call of a resumed turn', 'working', { hookEventName: 'PostToolUseFailure', hookPath: 'tool', toolName: 'Bash' }],
      ['a background task waking the session', 'working', { hookEventName: 'UserPromptSubmit', hookPath: 'start', taskNotification: true }],
      ['a plan approved in the terminal', 'working', { hookEventName: 'PostToolUse', hookPath: 'tool', toolName: 'ExitPlanMode' }],
      ['codex at work by its title', 'working', { reason: 'codex_title_working' }],
      ['a codex question answered', 'working', { reason: 'codex_title_action_resolved' }],
      ['a prompt submitted in plan mode', 'planning', { hookEventName: 'UserPromptSubmit', hookPath: 'start' }],
      ['a plan followup read from the transcript', 'planning', { reason: 'claude_cli_plan_followup' }],
      ['a working publish with no metadata', 'working', undefined]
    ])('drops the mark on %s', (_name, status, metadata) => {
      mountWithStatus()

      subscribedStatus?.({ sessionId: SESSION, status, ...(metadata ? { metadata } : {}) })

      expect(mocks.clearSessionApiError).toHaveBeenCalledExactlyOnceWith(SESSION)
    })

    it('drops the mark before the status is written, so nobody sees a working session still marked', () => {
      mountWithStatus()

      subscribedStatus?.({
        sessionId: SESSION,
        status: 'working',
        metadata: { hookEventName: 'PostToolUse', hookPath: 'tool', toolName: 'Bash' }
      })

      expect(mocks.clearSessionApiError.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.setSessionStatus.mock.invocationCallOrder[0]
      )
    })

    it('drops the mark on a background wake-up that leaves a waiting plan in place', () => {
      mocks.sessionStatuses = { [SESSION]: { status: 'plan_ready' } }
      mountWithStatus()

      subscribedStatus?.({
        sessionId: SESSION,
        status: 'working',
        metadata: { hookEventName: 'UserPromptSubmit', hookPath: 'start', taskNotification: true }
      })

      expect(mocks.setSessionStatus).not.toHaveBeenCalled()
      expect(mocks.clearSessionApiError).toHaveBeenCalledExactlyOnceWith(SESSION)
    })

    it.each<[SubscribedPayload['status'], SubscribedPayload['metadata']]>([
      ['completed', { hookEventName: 'StopFailure', hookPath: 'stop', apiError: 'server_error' }],
      ['completed', { hookEventName: 'Stop', hookPath: 'stop' }],
      ['completed', { reason: 'pty_exit' }],
      ['unread', undefined],
      ['answering', { hookEventName: 'PreToolUse', hookPath: 'tool', toolName: 'AskUserQuestion' }],
      ['permission', { hookEventName: 'PermissionRequest', hookPath: 'permission', toolName: 'Bash' }],
      ['plan_ready', { hookEventName: 'PreToolUse', hookPath: 'tool', toolName: 'ExitPlanMode' }]
    ])('keeps the mark on %s (%o): the session is not at work', (status, metadata) => {
      mountWithStatus()

      subscribedStatus?.({ sessionId: SESSION, status, ...(metadata ? { metadata } : {}) })

      expect(mocks.clearSessionApiError).not.toHaveBeenCalled()
    })
  })
})

describe('useClaudeCliStatusListener — completion detection stamping', () => {
  let subscribedCallbackForCompletion: ((payload: SubscribedPayload) => void) | null = null

  beforeEach(() => {
    subscribedCallbackForCompletion = null
    mocks.setSessionStatus.mockClear()
    mocks.sessionById.clear()
    mocks.lastSendMode.clear()
    mocks.sessionStatuses = {}
    mocks.kanbanState = { selectedTicketId: null, tickets: new Map() }
    mocks.onClaudeCliStatus.mockReset()
    mocks.onClaudeCliStatus.mockImplementation((callback: (payload: SubscribedPayload) => void) => {
      subscribedCallbackForCompletion = callback
      return vi.fn()
    })
  })

  it('passes a Stop-hook classification through untouched', () => {
    mocks.sessionById.set('hive-session-1', { id: 'hive-session-1', agent_sdk: 'claude-code-cli' })
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallbackForCompletion?.({
      sessionId: 'hive-session-1',
      status: 'completed',
      metadata: {
        hookEventName: 'Stop',
        hookPath: 'stop',
        completion: 'waiting',
        pendingTasks: 1,
        pendingWakeups: 0
      } as SubscribedPayload['metadata']
    })

    expect(mocks.setSessionStatus).toHaveBeenCalledWith('hive-session-1', 'completed', {
      hookEventName: 'Stop',
      hookPath: 'stop',
      completion: 'waiting',
      pendingTasks: 1,
      pendingWakeups: 0
    })
  })

  it('stamps a claude-cli completed status that did not come from a Stop hook as "none"', () => {
    mocks.sessionById.set('hive-session-1', { id: 'hive-session-1', agent_sdk: 'claude-code-cli' })
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallbackForCompletion?.({
      sessionId: 'hive-session-1',
      status: 'completed',
      metadata: { reason: 'user_interrupt' }
    })

    expect(mocks.setSessionStatus).toHaveBeenCalledWith('hive-session-1', 'completed', {
      reason: 'user_interrupt',
      completion: 'none'
    })
  })

  it('leaves codex-cli and unknown sessions unstamped, and never stamps non-completed statuses', () => {
    mocks.sessionById.set('codex-session', { id: 'codex-session', agent_sdk: 'codex-cli' })
    mocks.sessionById.set('claude-session', { id: 'claude-session', agent_sdk: 'claude-code-cli' })
    renderHook(() => useClaudeCliStatusListener())

    subscribedCallbackForCompletion?.({
      sessionId: 'codex-session',
      status: 'completed',
      metadata: { hookEventName: 'Stop', hookPath: 'stop' }
    })
    expect(mocks.setSessionStatus).toHaveBeenLastCalledWith('codex-session', 'completed', {
      hookEventName: 'Stop',
      hookPath: 'stop'
    })

    subscribedCallbackForCompletion?.({
      sessionId: 'unknown-session',
      status: 'completed',
      metadata: { reason: 'pty_exit' }
    })
    expect(mocks.setSessionStatus).toHaveBeenLastCalledWith('unknown-session', 'completed', {
      reason: 'pty_exit'
    })

    subscribedCallbackForCompletion?.({
      sessionId: 'claude-session',
      status: 'working',
      metadata: { hookEventName: 'UserPromptSubmit', hookPath: 'start' }
    })
    expect(mocks.setSessionStatus).toHaveBeenLastCalledWith('claude-session', 'working', {
      hookEventName: 'UserPromptSubmit',
      hookPath: 'start'
    })
  })
})

describe('useClaudeCliStatusListener launch stalls', () => {
  type LaunchPayload = { sessionId: string; state: 'awaiting_trust' | 'not_started' | 'clear'; detail?: string }
  let subscribedLaunch: ((payload: LaunchPayload) => void) | null

  beforeEach(() => {
    subscribedLaunch = null
    mocks.sessionById.clear()
    mocks.toastWarning.mockClear()
    mocks.setSessionLaunchState.mockClear()
    mocks.launchStateBySession = {}
    mocks.onClaudeCliLaunch.mockReset()
    mocks.onClaudeCliLaunch.mockImplementation((callback: (payload: LaunchPayload) => void) => {
      subscribedLaunch = callback
      return () => {}
    })
  })

  it('marks the session as waiting on the trust prompt and warns the user once', () => {
    mocks.sessionById.set('hive-session-1', {
      id: 'hive-session-1',
      agent_sdk: 'claude-code-cli',
      name: 'Project scaffold'
    })
    renderHook(() => useClaudeCliStatusListener())

    subscribedLaunch?.({ sessionId: 'hive-session-1', state: 'awaiting_trust', detail: 'trust_dialog' })

    expect(mocks.setSessionLaunchState).toHaveBeenCalledWith('hive-session-1', 'awaiting_trust')
    expect(mocks.toastWarning).toHaveBeenCalledTimes(1)
    expect(mocks.toastWarning.mock.calls[0][0]).toBe(
      'Claude has not started in "Project scaffold": it is waiting on its folder-trust prompt'
    )

    // A repeat of the same state (a re-publish) is not a second toast.
    mocks.launchStateBySession = { 'hive-session-1': 'awaiting_trust' }
    subscribedLaunch?.({ sessionId: 'hive-session-1', state: 'awaiting_trust', detail: 'trust_dialog' })
    expect(mocks.toastWarning).toHaveBeenCalledTimes(1)
  })

  it('marks a silent launch as not started', () => {
    renderHook(() => useClaudeCliStatusListener())

    subscribedLaunch?.({ sessionId: 'hive-session-1', state: 'not_started', detail: 'no_session_start' })

    expect(mocks.setSessionLaunchState).toHaveBeenCalledWith('hive-session-1', 'not_started')
    expect(mocks.toastWarning.mock.calls[0][0]).toBe('Claude has not started')
  })

  it('drops the mark on clear without a toast', () => {
    renderHook(() => useClaudeCliStatusListener())

    subscribedLaunch?.({ sessionId: 'hive-session-1', state: 'clear', detail: 'hook:SessionStart' })

    expect(mocks.setSessionLaunchState).toHaveBeenCalledWith('hive-session-1', null)
    expect(mocks.toastWarning).not.toHaveBeenCalled()
  })

  it('unsubscribes from launch events on unmount', () => {
    const unsubscribeLaunch = vi.fn()
    mocks.onClaudeCliLaunch.mockReturnValue(unsubscribeLaunch)

    const { unmount } = renderHook(() => useClaudeCliStatusListener())
    unmount()

    expect(unsubscribeLaunch).toHaveBeenCalledTimes(1)
  })
})
