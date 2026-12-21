// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OPENCODE_STREAM_CHANNEL } from '@shared/opencode-events'

const backendManagerMocks = vi.hoisted(() => ({
  publishDesktopBackendEvent: vi.fn()
}))

const telemetryMocks = vi.hoisted(() => ({
  handleClaudeCliHiveTelemetryHook: vi.fn().mockResolvedValue(undefined)
}))

const ptyServiceMocks = vi.hoisted(() => ({
  has: vi.fn(() => true),
  write: vi.fn()
}))

vi.mock('../pty-service', () => ({
  ptyService: ptyServiceMocks
}))

vi.mock('../logger', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  })
}))

vi.mock('../../desktop/backend-event-publisher', () => ({
  publishDesktopBackendEvent: backendManagerMocks.publishDesktopBackendEvent
}))

vi.mock('../hive-enterprise-claude-cli-telemetry', () => ({
  handleClaudeCliHiveTelemetryHook: telemetryMocks.handleClaudeCliHiveTelemetryHook
}))

import {
  buildClaudeCliHookSettings,
  closeClaudeHookServer,
  getClaudeHookServer,
  mapHookEventToStatus,
  publishClaudeCliStatus,
  subscribeClaudeCliStatus,
  type ParsedClaudeHook
} from '../claude-hook-server'
import { hasBlockingClaudeCliInteraction } from '../claude-cli-interaction-ledger'
import {
  processClaudeCliSubagentHook,
  SUBAGENT_WATCHDOG_TIMEOUT_MS
} from '../claude-cli-subagent-tracker'
import { cliHookTransportRouter } from '../cli-hook-transport-router'
import {
  isClaudeCliPlanAutoApproveArmed,
  setClaudeCliPlanAutoApprove
} from '../claude-cli-plan-auto-approve'

async function postHook(
  port: number,
  sessionId: string,
  path: 'session' | 'start' | 'stop' | 'tool' | 'permission' | 'subagent' | 'guard',
  body: Record<string, unknown> | string
): Promise<{ status: number; text: string }> {
  const response = await fetch(`http://127.0.0.1:${port}/hook/${sessionId}/${path}`, {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: {
      'content-type': 'application/json'
    }
  })

  return { status: response.status, text: await response.text() }
}

async function getHook(
  port: number,
  sessionId: string,
  path: 'session' | 'start' | 'stop' | 'tool' | 'permission'
): Promise<{ status: number; text: string }> {
  const response = await fetch(`http://127.0.0.1:${port}/hook/${sessionId}/${path}`)

  return { status: response.status, text: await response.text() }
}

afterEach(async () => {
  await closeClaudeHookServer()
  vi.clearAllMocks()
  backendManagerMocks.publishDesktopBackendEvent.mockReset()
})

describe('mapHookEventToStatus', () => {
  it.each<[string, ParsedClaudeHook, string | null]>([
    ['SessionStart maps to completed', { hook_event_name: 'SessionStart' }, 'completed'],
    ['SessionEnd maps to completed', { hook_event_name: 'SessionEnd' }, 'completed'],
    [
      'UserPromptSubmit in plan mode maps to planning',
      { hook_event_name: 'UserPromptSubmit', permission_mode: 'plan' },
      'planning'
    ],
    [
      'UserPromptSubmit in default mode maps to working',
      { hook_event_name: 'UserPromptSubmit', permission_mode: 'default' },
      'working'
    ],
    ['Stop maps to completed', { hook_event_name: 'Stop' }, 'completed'],
    [
      'StopFailure maps to completed',
      { hook_event_name: 'StopFailure', error: 'server_error' },
      'completed'
    ],
    [
      'PreToolUse ExitPlanMode maps to plan_ready',
      { hook_event_name: 'PreToolUse', tool_name: 'ExitPlanMode' },
      'plan_ready'
    ],
    [
      'PreToolUse AskUserQuestion maps to answering',
      { hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion' },
      'answering'
    ],
    [
      'PostToolUse ExitPlanMode maps to working',
      { hook_event_name: 'PostToolUse', tool_name: 'ExitPlanMode' },
      'working'
    ],
    [
      'PostToolUse other tool maps to working',
      { hook_event_name: 'PostToolUse', tool_name: 'Read' },
      'working'
    ],
    [
      'PostToolUseFailure ExitPlanMode maps to planning',
      { hook_event_name: 'PostToolUseFailure', tool_name: 'ExitPlanMode' },
      'planning'
    ],
    ['PostToolUseFailure maps to working', { hook_event_name: 'PostToolUseFailure' }, 'working'],
    [
      'PermissionRequest maps to permission',
      { hook_event_name: 'PermissionRequest' },
      'permission'
    ],
    [
      'PermissionRequest for ExitPlanMode maps to plan_ready',
      { hook_event_name: 'PermissionRequest', tool_name: 'ExitPlanMode' },
      'plan_ready'
    ],
    [
      'PermissionRequest for AskUserQuestion maps to answering',
      { hook_event_name: 'PermissionRequest', tool_name: 'AskUserQuestion' },
      'answering'
    ],
    ['unknown events are ignored', { hook_event_name: 'BogusEvent' }, null],
    [
      'unmatched PreToolUse events are ignored',
      { hook_event_name: 'PreToolUse', tool_name: 'Read' },
      null
    ],
    ['SubagentStop maps to null', { hook_event_name: 'SubagentStop' }, null]
  ])('%s', (_name, hook, expected) => {
    expect(mapHookEventToStatus(hook)).toBe(expected)
  })
})

describe('buildClaudeCliHookSettings', () => {
  it('builds Claude hook settings with session-scoped localhost URLs and exact matchers', () => {
    const settings = JSON.parse(buildClaudeCliHookSettings(34819, 'hive-session-1'))

    expect(settings).toEqual({
      hooks: {
        SessionStart: [
          {
            hooks: [
              {
                type: 'http',
                url: 'http://127.0.0.1:34819/hook/hive-session-1/session'
              }
            ]
          }
        ],
        SessionEnd: [
          {
            hooks: [
              {
                type: 'http',
                url: 'http://127.0.0.1:34819/hook/hive-session-1/session'
              }
            ]
          }
        ],
        UserPromptSubmit: [
          {
            hooks: [
              {
                type: 'http',
                url: 'http://127.0.0.1:34819/hook/hive-session-1/start'
              }
            ]
          }
        ],
        Stop: [
          {
            hooks: [
              {
                type: 'http',
                url: 'http://127.0.0.1:34819/hook/hive-session-1/stop'
              }
            ]
          }
        ],
        StopFailure: [
          {
            matcher: '*',
            hooks: [
              {
                type: 'http',
                url: 'http://127.0.0.1:34819/hook/hive-session-1/stop'
              }
            ]
          }
        ],
        SubagentStart: [
          {
            hooks: [
              {
                type: 'http',
                url: 'http://127.0.0.1:34819/hook/hive-session-1/subagent'
              }
            ]
          }
        ],
        SubagentStop: [
          {
            hooks: [
              {
                type: 'http',
                url: 'http://127.0.0.1:34819/hook/hive-session-1/subagent'
              }
            ]
          }
        ],
        PreToolUse: [
          {
            matcher: 'ExitPlanMode|AskUserQuestion',
            hooks: [
              {
                type: 'http',
                url: 'http://127.0.0.1:34819/hook/hive-session-1/tool',
                timeout: 600
              }
            ]
          },
          {
            matcher: 'Bash|Monitor',
            hooks: [
              {
                type: 'http',
                url: 'http://127.0.0.1:34819/hook/hive-session-1/guard'
              }
            ]
          }
        ],
        PostToolUse: [
          {
            matcher: '*',
            hooks: [
              {
                type: 'http',
                url: 'http://127.0.0.1:34819/hook/hive-session-1/tool'
              }
            ]
          }
        ],
        PostToolUseFailure: [
          {
            matcher: '*',
            hooks: [
              {
                type: 'http',
                url: 'http://127.0.0.1:34819/hook/hive-session-1/tool'
              }
            ]
          }
        ],
        PermissionRequest: [
          {
            matcher: '*',
            hooks: [
              {
                type: 'http',
                url: 'http://127.0.0.1:34819/hook/hive-session-1/permission'
              }
            ]
          }
        ]
      }
    })
  })
})

describe('ClaudeHookServer HTTP round-trip', () => {
  it('publishes mapped hook status through the backend event bus without legacy renderer IPC sends', async () => {
    const { port } = await getClaudeHookServer()
    backendManagerMocks.publishDesktopBackendEvent.mockResolvedValue(true)

    const response = await postHook(port, 'hive-session-1', 'session', {
      hook_event_name: 'SessionStart'
    })

    expect(response).toEqual({ status: 200, text: '{}' })
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'claude-cli:status',
        {
          sessionId: 'hive-session-1',
          status: 'completed',
          metadata: { hookEventName: 'SessionStart', hookPath: 'session' }
        }
      )
    })
  })

  it('publishes ExitPlanMode raw plan text through the backend event bus', async () => {
    const { port } = await getClaudeHookServer()

    await postHook(port, 'hive-session-1', 'tool', {
      hook_event_name: 'PreToolUse',
      tool_name: 'ExitPlanMode',
      tool_input: {
        plan: '# Plan\n\n1. Add CLI card.'
      }
    })

    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'claude-cli:status',
        {
          sessionId: 'hive-session-1',
          status: 'plan_ready',
          metadata: {
            hookEventName: 'PreToolUse',
            hookPath: 'tool',
            toolName: 'ExitPlanMode',
            plan: '# Plan\n\n1. Add CLI card.'
          }
        }
      )
    })
  })

  it('forwards ExitPlanMode rejection as planning so plan followups can resume review', async () => {
    const { port } = await getClaudeHookServer()

    await postHook(port, 'hive-session-1', 'tool', {
      hook_event_name: 'PostToolUseFailure',
      tool_name: 'ExitPlanMode',
      tool_response: {
        content: 'Please revise the plan before implementing.'
      }
    })

    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'claude-cli:status',
        {
          sessionId: 'hive-session-1',
          status: 'planning',
          metadata: {
            hookEventName: 'PostToolUseFailure',
            hookPath: 'tool',
            toolName: 'ExitPlanMode'
          }
        }
      )
    })
  })

  it('does not publish duplicate sequential statuses for the same session', async () => {
    const { port } = await getClaudeHookServer()

    await postHook(port, 'hive-session-1', 'start', {
      hook_event_name: 'UserPromptSubmit',
      permission_mode: 'default'
    })
    await postHook(port, 'hive-session-1', 'start', {
      hook_event_name: 'UserPromptSubmit',
      permission_mode: 'default'
    })

    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledTimes(1)
    })
  })

  it('publishes again after the session status changes', async () => {
    const { port } = await getClaudeHookServer()

    await postHook(port, 'hive-session-1', 'start', {
      hook_event_name: 'UserPromptSubmit',
      permission_mode: 'default'
    })
    await postHook(port, 'hive-session-1', 'permission', {
      hook_event_name: 'PermissionRequest'
    })
    await postHook(port, 'hive-session-1', 'start', {
      hook_event_name: 'UserPromptSubmit',
      permission_mode: 'default'
    })

    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledTimes(3)
    })
    expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenNthCalledWith(
      3,
      'claude-cli:status',
      {
        sessionId: 'hive-session-1',
        status: 'working',
        metadata: { hookEventName: 'UserPromptSubmit', hookPath: 'start' }
      }
    )
  })

  it('dedupes direct PTY-exit fallback after an equivalent hook status', async () => {
    const { port } = await getClaudeHookServer()

    await postHook(port, 'hive-session-1', 'stop', {
      hook_event_name: 'Stop'
    })
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledTimes(1)
    })
    publishClaudeCliStatus({
      sessionId: 'hive-session-1',
      status: 'completed',
      metadata: { reason: 'pty_exit' }
    })

    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledTimes(1)
    })
    expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
      'claude-cli:status',
      {
        sessionId: 'hive-session-1',
        status: 'completed',
        metadata: {
          hookEventName: 'Stop',
          hookPath: 'stop',
          // A Stop without background_tasks/session_crons cannot be classified.
          completion: 'unknown',
          pendingTasks: 0,
          pendingMonitors: 0,
          pendingWakeups: 0,
          laterWakeups: 0,
          ignoredShells: 0
        }
      }
    )
  })

  it('publishes an api-error event and a completed status for StopFailure', async () => {
    const { port } = await getClaudeHookServer()

    await postHook(port, 'hive-session-1', 'stop', {
      hook_event_name: 'StopFailure',
      error: 'server_error',
      error_details: '500 Internal Server Error',
      last_assistant_message: 'API Error: 500 Internal server error.'
    })

    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'claude-cli:api-error',
        {
          sessionId: 'hive-session-1',
          error: 'server_error',
          errorDetails: '500 Internal Server Error',
          lastAssistantMessage: 'API Error: 500 Internal server error.'
        }
      )
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'claude-cli:status',
        {
          sessionId: 'hive-session-1',
          status: 'completed',
          metadata: { hookEventName: 'StopFailure', hookPath: 'stop', apiError: 'server_error' }
        }
      )
    })
  })

  it('still publishes the api-error event when the completed status is dedup-swallowed', async () => {
    const { port } = await getClaudeHookServer()

    await postHook(port, 'hive-session-1', 'stop', { hook_event_name: 'Stop' })
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'claude-cli:status',
        expect.objectContaining({ sessionId: 'hive-session-1', status: 'completed' })
      )
    })

    await postHook(port, 'hive-session-1', 'stop', {
      hook_event_name: 'StopFailure',
      error: 'overloaded'
    })

    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'claude-cli:api-error',
        { sessionId: 'hive-session-1', error: 'overloaded' }
      )
    })
    // The status publish itself is dedup-swallowed: still just the one from Stop.
    const statusCalls = backendManagerMocks.publishDesktopBackendEvent.mock.calls.filter(
      ([channel]) => channel === 'claude-cli:status'
    )
    expect(statusCalls).toHaveLength(1)
  })

  it('ignores subagent-scoped StopFailure for both channels', async () => {
    const { port } = await getClaudeHookServer()

    const response = await postHook(port, 'hive-session-1', 'stop', {
      hook_event_name: 'StopFailure',
      error: 'server_error',
      agent_id: 'agent-1'
    })

    expect(response).toEqual({ status: 200, text: '{}' })
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(backendManagerMocks.publishDesktopBackendEvent).not.toHaveBeenCalled()
  })

  it('surfaces a StopFailure immediately even while background subagents are running', async () => {
    const { port } = await getClaudeHookServer()

    await postHook(port, 'hive-session-1', 'stop', {
      hook_event_name: 'StopFailure',
      error: 'rate_limit',
      background_tasks: [{ id: 'agent-1', type: 'subagent', status: 'running' }]
    })

    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'claude-cli:status',
        {
          sessionId: 'hive-session-1',
          status: 'completed',
          metadata: { hookEventName: 'StopFailure', hookPath: 'stop', apiError: 'rate_limit' }
        }
      )
    })
  })

  it('keeps a blocked subagent question latched through a StopFailure with running subagents', async () => {
    const { port } = await getClaudeHookServer()

    await postHook(port, 'hive-session-1', 'tool', {
      hook_event_name: 'PreToolUse',
      tool_name: 'AskUserQuestion'
    })
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'claude-cli:status',
        expect.objectContaining({ sessionId: 'hive-session-1', status: 'answering' })
      )
    })

    await postHook(port, 'hive-session-1', 'stop', {
      hook_event_name: 'StopFailure',
      error: 'rate_limit',
      background_tasks: [{ id: 'agent-1', type: 'subagent', status: 'running' }]
    })

    // The api-error event still fires, but the answering latch survives — no
    // 'completed' publish while the subagent is genuinely blocked on its
    // question.
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'claude-cli:api-error',
        expect.objectContaining({ sessionId: 'hive-session-1', error: 'rate_limit' })
      )
    })
    expect(hasBlockingClaudeCliInteraction('hive-session-1')).toBe(true)
    const statusCalls = backendManagerMocks.publishDesktopBackendEvent.mock.calls.filter(
      ([channel]) => channel === 'claude-cli:status'
    )
    expect(statusCalls).toHaveLength(1)
  })

  it('keeps a pending question surfaced through unrelated sub-agent hooks until answered', async () => {
    const { port } = await getClaudeHookServer()

    await postHook(port, 'hive-session-1', 'tool', {
      hook_event_name: 'PreToolUse',
      tool_name: 'AskUserQuestion'
    })
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'claude-cli:status',
        expect.objectContaining({ sessionId: 'hive-session-1', status: 'answering' })
      )
    })

    // Parallel sub-agent tool completions must not clobber the question.
    await postHook(port, 'hive-session-1', 'tool', {
      hook_event_name: 'PostToolUse',
      tool_name: 'Read'
    })
    await postHook(port, 'hive-session-1', 'tool', {
      hook_event_name: 'PostToolUseFailure',
      tool_name: 'Bash'
    })
    expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledTimes(1)

    // Answering the question resolves the latch and publishes working.
    await postHook(port, 'hive-session-1', 'tool', {
      hook_event_name: 'PostToolUse',
      tool_name: 'AskUserQuestion'
    })
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledTimes(2)
    })
    expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenLastCalledWith(
      'claude-cli:status',
      {
        sessionId: 'hive-session-1',
        status: 'working',
        metadata: {
          hookEventName: 'PostToolUse',
          hookPath: 'tool',
          toolName: 'AskUserQuestion'
        }
      }
    )
  })

  it('re-surfaces a queued permission request after the question is answered', async () => {
    const { port } = await getClaudeHookServer()

    await postHook(port, 'hive-session-1', 'tool', {
      hook_event_name: 'PreToolUse',
      tool_name: 'AskUserQuestion'
    })
    // Permission arrives while the question is pending: queued, not published.
    await postHook(port, 'hive-session-1', 'permission', {
      hook_event_name: 'PermissionRequest',
      tool_name: 'Bash'
    })
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledTimes(1)
    })

    await postHook(port, 'hive-session-1', 'tool', {
      hook_event_name: 'PostToolUse',
      tool_name: 'AskUserQuestion'
    })
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledTimes(3)
    })
    expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenNthCalledWith(
      2,
      'claude-cli:status',
      expect.objectContaining({ sessionId: 'hive-session-1', status: 'working' })
    )
    expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenNthCalledWith(
      3,
      'claude-cli:status',
      {
        sessionId: 'hive-session-1',
        status: 'permission',
        metadata: {
          hookEventName: 'PermissionRequest',
          hookPath: 'permission',
          toolName: 'Bash',
          reason: 'interaction_resurfaced'
        }
      }
    )

    await postHook(port, 'hive-session-1', 'tool', {
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash'
    })
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledTimes(4)
    })
    expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenLastCalledWith(
      'claude-cli:status',
      expect.objectContaining({ sessionId: 'hive-session-1', status: 'working' })
    )
  })

  it('keeps plan_ready surfaced through sub-agent completions until the plan resolves', async () => {
    const { port } = await getClaudeHookServer()

    await postHook(port, 'hive-session-1', 'tool', {
      hook_event_name: 'PreToolUse',
      tool_name: 'ExitPlanMode',
      tool_input: { plan: '# Plan' }
    })
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'claude-cli:status',
        expect.objectContaining({ sessionId: 'hive-session-1', status: 'plan_ready' })
      )
    })

    await postHook(port, 'hive-session-1', 'tool', {
      hook_event_name: 'PostToolUse',
      tool_name: 'Task'
    })
    expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledTimes(1)

    await postHook(port, 'hive-session-1', 'tool', {
      hook_event_name: 'PostToolUse',
      tool_name: 'ExitPlanMode'
    })
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledTimes(2)
    })
    expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenLastCalledWith(
      'claude-cli:status',
      {
        sessionId: 'hive-session-1',
        status: 'working',
        metadata: {
          hookEventName: 'PostToolUse',
          hookPath: 'tool',
          toolName: 'ExitPlanMode'
        }
      }
    )
  })

  it('clears pending interactions on turn boundaries so later hooks publish normally', async () => {
    const { port } = await getClaudeHookServer()

    await postHook(port, 'hive-session-1', 'tool', {
      hook_event_name: 'PreToolUse',
      tool_name: 'AskUserQuestion'
    })
    await postHook(port, 'hive-session-1', 'start', {
      hook_event_name: 'UserPromptSubmit',
      permission_mode: 'default'
    })
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledTimes(2)
    })
    expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenLastCalledWith(
      'claude-cli:status',
      expect.objectContaining({ sessionId: 'hive-session-1', status: 'working' })
    )

    // The abandoned question no longer suppresses later publishes.
    await postHook(port, 'hive-session-1', 'permission', {
      hook_event_name: 'PermissionRequest',
      tool_name: 'Bash'
    })
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledTimes(3)
    })
    expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenLastCalledWith(
      'claude-cli:status',
      expect.objectContaining({ sessionId: 'hive-session-1', status: 'permission' })
    )
  })

  it('ignores unknown event names without publishing status events', async () => {
    const { port } = await getClaudeHookServer()

    const response = await postHook(port, 'hive-session-1', 'start', {
      hook_event_name: 'BogusEvent'
    })

    expect(response).toEqual({ status: 200, text: '{}' })
    expect(backendManagerMocks.publishDesktopBackendEvent).not.toHaveBeenCalled()
  })

  it('handles malformed JSON without publishing status events', async () => {
    const { port } = await getClaudeHookServer()

    const response = await postHook(port, 'hive-session-1', 'start', 'not json')

    expect(response).toEqual({ status: 200, text: '{}' })
    expect(backendManagerMocks.publishDesktopBackendEvent).not.toHaveBeenCalled()
  })

  it('rejects non-POST requests without publishing status events', async () => {
    const { port } = await getClaudeHookServer()

    const response = await getHook(port, 'hive-session-1', 'start')

    expect(response).toEqual({ status: 405, text: '{}' })
    expect(backendManagerMocks.publishDesktopBackendEvent).not.toHaveBeenCalled()
  })
})

function completedCalls(): unknown[] {
  return backendManagerMocks.publishDesktopBackendEvent.mock.calls.filter(
    ([channel, payload]) =>
      channel === 'claude-cli:status' &&
      (payload as { status?: string } | undefined)?.status === 'completed'
  )
}

describe('background subagent deferral (HTTP round-trip)', () => {
  it('defers session completion while a background subagent runs, then completes once the notification resume ends cleanly', async () => {
    const { port } = await getClaudeHookServer()

    // (No leading "real" UserPromptSubmit here: publishClaudeCliStatus dedupes
    // on status alone, so an initial 'working' would swallow the resume's
    // identically-'working' publish below and hide the very metadata this
    // test is verifying. Starting from the deferred Stop keeps the dedup
    // cache empty going into the assertions that matter.)
    await postHook(port, 'hive-session-1', 'stop', {
      hook_event_name: 'Stop',
      background_tasks: [{ id: 'a', type: 'subagent', status: 'running' }]
    })
    expect(completedCalls()).toHaveLength(0)

    // Self-listed SubagentStop: the subagent finished but the resume turn
    // hasn't started yet — still no completion.
    await postHook(port, 'hive-session-1', 'subagent', {
      hook_event_name: 'SubagentStop',
      agent_id: 'a',
      background_tasks: [{ id: 'a', type: 'subagent', status: 'running' }]
    })
    expect(completedCalls()).toHaveLength(0)

    await postHook(port, 'hive-session-1', 'start', {
      hook_event_name: 'UserPromptSubmit',
      permission_mode: 'default',
      prompt: '<task-notification>\n<task-id>a</task-id>\n</task-notification>'
    })
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'claude-cli:status',
        expect.objectContaining({
          status: 'working',
          metadata: expect.objectContaining({ taskNotification: true })
        })
      )
    })
    expect(completedCalls()).toHaveLength(0)

    await postHook(port, 'hive-session-1', 'stop', {
      hook_event_name: 'Stop',
      background_tasks: []
    })

    await vi.waitFor(() => {
      expect(completedCalls()).toHaveLength(1)
    })
    const [, completedPayload] = completedCalls()[0] as [string, { metadata?: { hookEventName?: string } }]
    expect(completedPayload.metadata?.hookEventName).toBe('Stop')
  })

  it('queued-notification gap: a clean Stop still defers when the notification has not arrived yet', async () => {
    const { port } = await getClaudeHookServer()

    // Subagent finishes mid-turn, self-listed, before the main Stop fires.
    await postHook(port, 'hive-session-1', 'subagent', {
      hook_event_name: 'SubagentStop',
      agent_id: 'a',
      background_tasks: [{ id: 'a', type: 'subagent', status: 'running' }]
    })

    await postHook(port, 'hive-session-1', 'stop', {
      hook_event_name: 'Stop',
      background_tasks: []
    })
    expect(completedCalls()).toHaveLength(0)

    await postHook(port, 'hive-session-1', 'start', {
      hook_event_name: 'UserPromptSubmit',
      permission_mode: 'default',
      prompt: '<task-notification>\n<task-id>a</task-id>\n</task-notification>'
    })
    expect(completedCalls()).toHaveLength(0)

    await postHook(port, 'hive-session-1', 'stop', {
      hook_event_name: 'Stop',
      background_tasks: []
    })

    await vi.waitFor(() => {
      expect(completedCalls()).toHaveLength(1)
    })
  })

  it('foreground subagent: a not-self-listed SubagentStop lets the following Stop complete immediately', async () => {
    const { port } = await getClaudeHookServer()

    await postHook(port, 'hive-session-1', 'subagent', {
      hook_event_name: 'SubagentStop',
      agent_id: 'a',
      background_tasks: []
    })
    expect(completedCalls()).toHaveLength(0)

    await postHook(port, 'hive-session-1', 'stop', {
      hook_event_name: 'Stop',
      background_tasks: []
    })

    await vi.waitFor(() => {
      expect(completedCalls()).toHaveLength(1)
    })
  })
})

describe('ledger survival across a deferred Stop', () => {
  it('keeps a latched question surfaced through a deferring Stop and a task-notification resume, but a plain prompt clears it', async () => {
    const { port } = await getClaudeHookServer()

    await postHook(port, 'hive-session-1', 'tool', {
      hook_event_name: 'PreToolUse',
      tool_name: 'AskUserQuestion'
    })
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'claude-cli:status',
        expect.objectContaining({ status: 'answering' })
      )
    })
    expect(hasBlockingClaudeCliInteraction('hive-session-1')).toBe(true)

    // A deferred Stop (background subagent still running) must never reach
    // the ledger — its RESET would otherwise clobber the latched question.
    await postHook(port, 'hive-session-1', 'stop', {
      hook_event_name: 'Stop',
      background_tasks: [{ id: 'a', type: 'subagent', status: 'running' }]
    })
    expect(hasBlockingClaudeCliInteraction('hive-session-1')).toBe(true)

    const callsBeforeUnrelated = backendManagerMocks.publishDesktopBackendEvent.mock.calls.length
    await postHook(port, 'hive-session-1', 'tool', {
      hook_event_name: 'PostToolUse',
      tool_name: 'Read'
    })
    expect(backendManagerMocks.publishDesktopBackendEvent.mock.calls.length).toBe(callsBeforeUnrelated)
    expect(hasBlockingClaudeCliInteraction('hive-session-1')).toBe(true)

    // A task-notification resume is not a user turn boundary either.
    const callsBeforeNotification = backendManagerMocks.publishDesktopBackendEvent.mock.calls.length
    await postHook(port, 'hive-session-1', 'start', {
      hook_event_name: 'UserPromptSubmit',
      permission_mode: 'default',
      prompt: '<task-notification>\n<task-id>a</task-id>\n</task-notification>'
    })
    expect(backendManagerMocks.publishDesktopBackendEvent.mock.calls.length).toBe(callsBeforeNotification)
    expect(hasBlockingClaudeCliInteraction('hive-session-1')).toBe(true)

    // A plain user prompt still resets it.
    await postHook(port, 'hive-session-1', 'start', {
      hook_event_name: 'UserPromptSubmit',
      permission_mode: 'default',
      prompt: 'please continue'
    })
    expect(hasBlockingClaudeCliInteraction('hive-session-1')).toBe(false)
  })
})

describe('telemetry gating for deferred Stops', () => {
  it('does not record telemetry for a deferred Stop but does for a passing one', async () => {
    const { port } = await getClaudeHookServer()

    await postHook(port, 'hive-session-1', 'stop', {
      hook_event_name: 'Stop',
      background_tasks: [{ id: 'a', type: 'subagent', status: 'running' }]
    })
    expect(telemetryMocks.handleClaudeCliHiveTelemetryHook).not.toHaveBeenCalled()

    await postHook(port, 'hive-session-1', 'subagent', {
      hook_event_name: 'SubagentStop',
      agent_id: 'a',
      background_tasks: [{ id: 'a', type: 'subagent', status: 'running' }]
    })
    await postHook(port, 'hive-session-1', 'start', {
      hook_event_name: 'UserPromptSubmit',
      permission_mode: 'default',
      prompt: '<task-notification>\n<task-id>a</task-id>\n</task-notification>'
    })
    await postHook(port, 'hive-session-1', 'stop', {
      hook_event_name: 'Stop',
      background_tasks: []
    })

    expect(telemetryMocks.handleClaudeCliHiveTelemetryHook).toHaveBeenCalledWith(
      'hive-session-1',
      expect.objectContaining({ hook_event_name: 'Stop' })
    )
  })
})

describe('transport ctx suppressIdle', () => {
  it('passes suppressIdle true for a deferred Stop and false for a passing hook', async () => {
    const { port } = await getClaudeHookServer()
    const routeHookSpy = vi.spyOn(cliHookTransportRouter, 'routeHook')

    await postHook(port, 'hive-session-1', 'stop', {
      hook_event_name: 'Stop',
      background_tasks: [{ id: 'a', type: 'subagent', status: 'running' }]
    })
    expect(routeHookSpy).toHaveBeenLastCalledWith(
      'hive-session-1',
      expect.objectContaining({ hook_event_name: 'Stop' }),
      expect.anything(),
      { suppressIdle: true }
    )

    await postHook(port, 'hive-session-1', 'start', {
      hook_event_name: 'UserPromptSubmit',
      permission_mode: 'default'
    })
    expect(routeHookSpy).toHaveBeenLastCalledWith(
      'hive-session-1',
      expect.objectContaining({ hook_event_name: 'UserPromptSubmit' }),
      expect.anything(),
      { suppressIdle: false }
    )

    routeHookSpy.mockRestore()
  })
})

describe('deferred-completion watchdog handler', () => {
  afterEach(() => {
    // Must run before the top-level afterEach's closeClaudeHookServer(), so
    // the server close (real socket I/O) happens under real timers.
    vi.useRealTimers()
  })

  it('completes via the watchdog handler after the timeout and notifies transport idle', async () => {
    await getClaudeHookServer()
    const statusListener = vi.fn()
    const unsubscribe = subscribeClaudeCliStatus(statusListener)
    const notifyIdleSpy = vi.spyOn(cliHookTransportRouter, 'notifySessionIdle')

    vi.useFakeTimers()
    try {
      const gate = processClaudeCliSubagentHook(
        'hive-session-1',
        { hook_event_name: 'Stop', background_tasks: [{ id: 'a', type: 'subagent', status: 'running' }] },
        { sessionId: 'hive-session-1', status: 'completed', metadata: { hookEventName: 'Stop' } }
      )
      expect(gate).toEqual({ kind: 'defer_stop' })

      vi.advanceTimersByTime(SUBAGENT_WATCHDOG_TIMEOUT_MS)

      expect(statusListener).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: 'hive-session-1',
          status: 'completed',
          metadata: expect.objectContaining({ reason: 'deferred_completion_watchdog' })
        })
      )
      expect(notifyIdleSpy).toHaveBeenCalledWith('hive-session-1', undefined)
    } finally {
      unsubscribe()
      notifyIdleSpy.mockRestore()
    }
  })

  it('does not complete via the watchdog while a blocking interaction is pending', async () => {
    const { port } = await getClaudeHookServer()
    await postHook(port, 'hive-session-1', 'tool', {
      hook_event_name: 'PreToolUse',
      tool_name: 'AskUserQuestion'
    })

    const statusListener = vi.fn()
    const unsubscribe = subscribeClaudeCliStatus(statusListener)
    const notifyIdleSpy = vi.spyOn(cliHookTransportRouter, 'notifySessionIdle')

    vi.useFakeTimers()
    try {
      const gate = processClaudeCliSubagentHook(
        'hive-session-1',
        { hook_event_name: 'Stop', background_tasks: [{ id: 'a', type: 'subagent', status: 'running' }] },
        { sessionId: 'hive-session-1', status: 'completed', metadata: { hookEventName: 'Stop' } }
      )
      expect(gate).toEqual({ kind: 'defer_stop' })

      vi.advanceTimersByTime(SUBAGENT_WATCHDOG_TIMEOUT_MS)

      expect(statusListener).not.toHaveBeenCalled()
      expect(notifyIdleSpy).not.toHaveBeenCalled()
    } finally {
      unsubscribe()
      notifyIdleSpy.mockRestore()
    }
  })
})

describe('first-prompt detection with task notifications', () => {
  // A dedicated session id: `firstPromptAnnounced` is a module-level Set that
  // closeClaudeHookServer() never clears (by design — a session must announce
  // at most once for the lifetime of the app, even across hook-server
  // restarts), so reusing 'hive-session-1' here would flake depending on
  // whether an earlier test in this file already sent it a real prompt.
  const SESSION = 'hive-session-first-prompt'

  it('does not treat a task-notification resume as the first prompt, but a later real prompt still announces', async () => {
    const { port } = await getClaudeHookServer()

    await postHook(port, SESSION, 'start', {
      hook_event_name: 'UserPromptSubmit',
      permission_mode: 'default',
      prompt: '<task-notification>\n<task-id>a</task-id>\n</task-notification>'
    })
    expect(backendManagerMocks.publishDesktopBackendEvent).not.toHaveBeenCalledWith(
      OPENCODE_STREAM_CHANNEL,
      expect.objectContaining({ type: 'claude-cli.first-prompt-detected' })
    )

    await postHook(port, SESSION, 'start', {
      hook_event_name: 'UserPromptSubmit',
      permission_mode: 'default',
      prompt: 'please fix the bug'
    })
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        OPENCODE_STREAM_CHANNEL,
        {
          type: 'claude-cli.first-prompt-detected',
          sessionId: SESSION,
          data: { promptText: 'please fix the bug' }
        }
      )
    })
  })
})

describe('plan auto-approve', () => {
  const exitPlanPermissionRequest = {
    hook_event_name: 'PermissionRequest',
    tool_name: 'ExitPlanMode',
    tool_input: { plan: 'The plan' }
  }

  it('approves an armed ExitPlanMode plan by pressing "1" on the dialog, one-shot', async () => {
    const { port } = await getClaudeHookServer()
    const statusListener = vi.fn()
    const unsubscribe = subscribeClaudeCliStatus(statusListener)
    setClaudeCliPlanAutoApprove('hive-session-1', true)

    try {
      const response = await postHook(port, 'hive-session-1', 'permission', exitPlanPermissionRequest)

      // The hook reply stays '{}' so claude renders its native plan dialog;
      // hook decisions do not approve the plan dialog on current claude
      // (verified empirically on v2.1.201). The approval is the delayed "1"
      // keystroke below ("Yes, and bypass permissions").
      expect(response.text).toBe('{}')
      await vi.waitFor(() => {
        expect(ptyServiceMocks.write).toHaveBeenCalledWith('hive-session-1', '1')
      })
      // plan_ready still flashes through to the in-app status flow.
      expect(statusListener).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 'hive-session-1', status: 'plan_ready' })
      )
      // One-shot: consumed on approval, a second plan is not auto-answered.
      expect(isClaudeCliPlanAutoApproveArmed('hive-session-1')).toBe(false)
      ptyServiceMocks.write.mockClear()
      const second = await postHook(port, 'hive-session-1', 'permission', exitPlanPermissionRequest)
      expect(second.text).toBe('{}')
      await new Promise((resolve) => setTimeout(resolve, 700))
      expect(ptyServiceMocks.write).not.toHaveBeenCalled()
    } finally {
      unsubscribe()
    }
  })

  it('does not auto-answer non-ExitPlanMode PermissionRequests on an armed session', async () => {
    const { port } = await getClaudeHookServer()
    setClaudeCliPlanAutoApprove('hive-session-1', true)

    const response = await postHook(port, 'hive-session-1', 'permission', {
      hook_event_name: 'PermissionRequest',
      tool_name: 'Bash',
      tool_input: { command: 'rm -rf /' }
    })

    expect(response.text).toBe('{}')
    expect(isClaudeCliPlanAutoApproveArmed('hive-session-1')).toBe(true)
  })

  it('does not auto-answer a subagent-scoped ExitPlanMode PermissionRequest', async () => {
    const { port } = await getClaudeHookServer()
    setClaudeCliPlanAutoApprove('hive-session-1', true)

    const response = await postHook(port, 'hive-session-1', 'permission', {
      ...exitPlanPermissionRequest,
      agent_id: 'subagent-1'
    })

    expect(response.text).toBe('{}')
    expect(isClaudeCliPlanAutoApproveArmed('hive-session-1')).toBe(true)
  })

  it('bypasses transport routing for armed ExitPlanMode PreToolUse, but routes when unarmed', async () => {
    const { port } = await getClaudeHookServer()
    const routeHookSpy = vi.spyOn(cliHookTransportRouter, 'routeHook')
    setClaudeCliPlanAutoApprove('hive-session-1', true)

    try {
      const armedResponse = await postHook(port, 'hive-session-1', 'tool', {
        hook_event_name: 'PreToolUse',
        tool_name: 'ExitPlanMode',
        tool_input: { plan: 'The plan' }
      })
      expect(armedResponse.text).toBe('{}')
      expect(routeHookSpy).not.toHaveBeenCalled()
      // PreToolUse does not consume the arm; only the PermissionRequest answer does.
      expect(isClaudeCliPlanAutoApproveArmed('hive-session-1')).toBe(true)

      setClaudeCliPlanAutoApprove('hive-session-1', false)
      await postHook(port, 'hive-session-1', 'tool', {
        hook_event_name: 'PreToolUse',
        tool_name: 'ExitPlanMode',
        tool_input: { plan: 'The plan' }
      })
      expect(routeHookSpy).toHaveBeenCalledTimes(1)
    } finally {
      routeHookSpy.mockRestore()
    }
  })

  it('disarms on SessionEnd', async () => {
    const { port } = await getClaudeHookServer()
    setClaudeCliPlanAutoApprove('hive-session-1', true)

    await postHook(port, 'hive-session-1', 'session', { hook_event_name: 'SessionEnd' })

    expect(isClaudeCliPlanAutoApproveArmed('hive-session-1')).toBe(false)
  })

  it('clears armed sessions when the hook server closes', async () => {
    await getClaudeHookServer()
    setClaudeCliPlanAutoApprove('hive-session-close', true)

    await closeClaudeHookServer()

    expect(isClaudeCliPlanAutoApproveArmed('hive-session-close')).toBe(false)
  })
})

describe('background shell/monitor counts (HTTP round-trip)', () => {
  const SESSION = 'hive-session-bg'

  function backgroundBashHook(taskId: string): Record<string, unknown> {
    return {
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'sleep 300', run_in_background: true },
      tool_response: { stdout: '', stderr: '', backgroundTaskId: taskId }
    }
  }

  function backgroundWorkCalls(): unknown[][] {
    return backendManagerMocks.publishDesktopBackendEvent.mock.calls.filter(
      ([channel]) => channel === 'claude-cli:background-work'
    )
  }

  it('publishes count changes for background Bash starts and TaskStop kills', async () => {
    const { port } = await getClaudeHookServer()
    backendManagerMocks.publishDesktopBackendEvent.mockResolvedValue(true)

    await postHook(port, SESSION, 'tool', backgroundBashHook('bshell1'))
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'claude-cli:background-work',
        { sessionId: SESSION, runningShells: 1, runningMonitors: 0, runningSubagents: 0 }
      )
    })

    await postHook(port, SESSION, 'tool', {
      hook_event_name: 'PostToolUse',
      tool_name: 'Monitor',
      tool_input: { command: 'gh pr checks 1 --watch', description: 'CI checks on the PR' },
      tool_response: { taskId: 'bmon1', timeoutMs: 300000, persistent: false }
    })
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'claude-cli:background-work',
        {
          sessionId: SESSION,
          runningShells: 1,
          runningMonitors: 1,
          runningSubagents: 0,
          monitors: ['CI checks on the PR']
        }
      )
    })

    await postHook(port, SESSION, 'tool', {
      hook_event_name: 'PostToolUse',
      tool_name: 'TaskStop',
      tool_input: { task_id: 'bshell1' },
      tool_response: { message: 'Successfully stopped task: bshell1', task_id: 'bshell1' }
    })
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'claude-cli:background-work',
        {
          sessionId: SESSION,
          runningShells: 0,
          runningMonitors: 1,
          runningSubagents: 0,
          monitors: ['CI checks on the PR']
        }
      )
    })
  })

  it('does not publish for foreground tool use', async () => {
    const { port } = await getClaudeHookServer()
    backendManagerMocks.publishDesktopBackendEvent.mockResolvedValue(true)

    await postHook(port, SESSION, 'tool', {
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'ls' },
      tool_response: { stdout: 'ok' }
    })
    // Flush: the later status publish proves the hook was fully processed.
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'claude-cli:status',
        expect.objectContaining({ sessionId: SESSION })
      )
    })

    expect(backgroundWorkCalls()).toEqual([])
  })

  it('zeroes counts from a Stop background_tasks snapshot and terminal notifications', async () => {
    const { port } = await getClaudeHookServer()
    backendManagerMocks.publishDesktopBackendEvent.mockResolvedValue(true)

    await postHook(port, SESSION, 'tool', backgroundBashHook('bshell1'))
    await postHook(port, SESSION, 'tool', backgroundBashHook('bshell2'))

    // bshell1 finished mid-turn (no hook fired): the Stop snapshot only lists bshell2.
    await postHook(port, SESSION, 'stop', {
      hook_event_name: 'Stop',
      last_assistant_message: 'done',
      background_tasks: [{ id: 'bshell2', type: 'shell', status: 'running' }]
    })
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'claude-cli:background-work',
        { sessionId: SESSION, runningShells: 1, runningMonitors: 0, runningSubagents: 0 }
      )
    })

    // bshell2 ends via its task-notification resume turn.
    await postHook(port, SESSION, 'start', {
      hook_event_name: 'UserPromptSubmit',
      prompt:
        '<task-notification>\n<task-id>bshell2</task-id>\n<status>completed</status>\n<summary>Background command "x" completed (exit code 0)</summary>\n</task-notification>'
    })
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'claude-cli:background-work',
        { sessionId: SESSION, runningShells: 0, runningMonitors: 0, runningSubagents: 0 }
      )
    })
  })

  it('zeroes counts when the session ends', async () => {
    const { port } = await getClaudeHookServer()
    backendManagerMocks.publishDesktopBackendEvent.mockResolvedValue(true)

    await postHook(port, SESSION, 'tool', backgroundBashHook('bshell1'))
    await postHook(port, SESSION, 'session', { hook_event_name: 'SessionEnd' })

    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'claude-cli:background-work',
        { sessionId: SESSION, runningShells: 0, runningMonitors: 0, runningSubagents: 0 }
      )
    })
  })

  it('publishes subagent count changes for SubagentStart/SubagentStop round-trips', async () => {
    const { port } = await getClaudeHookServer()
    backendManagerMocks.publishDesktopBackendEvent.mockResolvedValue(true)

    // Payload shapes captured from claude v2.1.226 (workflow-spawned agents).
    await postHook(port, SESSION, 'subagent', {
      hook_event_name: 'SubagentStart',
      agent_id: 'a01d7c67fdfa59db2',
      agent_type: 'workflow-subagent'
    })
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'claude-cli:background-work',
        { sessionId: SESSION, runningShells: 0, runningMonitors: 0, runningSubagents: 1 }
      )
    })

    await postHook(port, SESSION, 'subagent', {
      hook_event_name: 'SubagentStop',
      agent_id: 'a01d7c67fdfa59db2',
      agent_type: 'workflow-subagent',
      background_tasks: [{ id: 'w7op2i0my', type: 'workflow', status: 'running' }]
    })
    await vi.waitFor(() => {
      expect(backendManagerMocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'claude-cli:background-work',
        { sessionId: SESSION, runningShells: 0, runningMonitors: 0, runningSubagents: 0 }
      )
    })
  })
})

describe('Stop completion classification (HTTP round-trip)', () => {
  function statusPublishes(): Array<{ status: string; metadata?: Record<string, unknown> }> {
    return backendManagerMocks.publishDesktopBackendEvent.mock.calls
      .filter(([channel]) => channel === 'claude-cli:status')
      .map(([, payload]) => payload as { status: string; metadata?: Record<string, unknown> })
  }

  /** A cron schedule that fires that many minutes from now (local time), and when. */
  function wakeupIn(minutes: number): { schedule: string; at: number } {
    const at = Math.floor(Date.now() / 60_000) * 60_000 + minutes * 60_000
    const date = new Date(at)
    return { schedule: `${date.getMinutes()} ${date.getHours()} * * *`, at }
  }

  it('stamps a main-agent Stop as waiting while a Monitor or scheduled wakeup is pending, and completed once nothing will wake the agent', async () => {
    const { port } = await getClaudeHookServer()

    // A Monitor watch is still running: the turn ended, but claude will be
    // woken again with a task notification — an intermediate stop. Stop
    // bodies list monitors as `type: 'shell'`; the PostToolUse that started
    // it is what lets the server tell it apart from an ignored shell.
    await postHook(port, 'hive-session-1', 'tool', {
      hook_event_name: 'PostToolUse',
      tool_name: 'Monitor',
      tool_response: { taskId: 'bmon1', timeoutMs: 3600000, persistent: false }
    })
    await postHook(port, 'hive-session-1', 'stop', {
      hook_event_name: 'Stop',
      last_assistant_message: 'Waiting for the build to finish',
      background_tasks: [{ id: 'bmon1', type: 'shell', status: 'running' }],
      session_crons: []
    })
    await vi.waitFor(() => expect(statusPublishes()).toHaveLength(2))
    expect(statusPublishes()[1]).toMatchObject({
      status: 'completed',
      metadata: {
        hookEventName: 'Stop',
        completion: 'waiting',
        pendingTasks: 1,
        pendingWakeups: 0,
        ignoredShells: 0
      }
    })

    // The monitor fires and resumes the agent.
    await postHook(port, 'hive-session-1', 'start', {
      hook_event_name: 'UserPromptSubmit',
      permission_mode: 'default',
      prompt:
        '<task-notification>\n<task-id>bmon1</task-id>\n<status>completed</status>\n</task-notification>'
    })
    await vi.waitFor(() => expect(statusPublishes()).toHaveLength(3))
    expect(statusPublishes()[2].metadata).not.toHaveProperty('completion')

    // A one-shot scheduled wakeup that is due in a few minutes, with nothing else in
    // flight: still waiting.
    const soon = wakeupIn(5)
    await postHook(port, 'hive-session-1', 'stop', {
      hook_event_name: 'Stop',
      last_assistant_message: 'Will check back in a few minutes',
      background_tasks: [],
      session_crons: [{ id: '0512d868', schedule: soon.schedule, recurring: false, prompt: 'say WOKE' }]
    })
    await vi.waitFor(() => expect(statusPublishes()).toHaveLength(4))
    expect(statusPublishes()[3]).toMatchObject({
      status: 'completed',
      metadata: {
        completion: 'waiting',
        pendingTasks: 0,
        pendingWakeups: 1,
        laterWakeups: 0,
        nextWakeupAt: soon.at
      }
    })

    // The cron fires as an ordinary prompt, then the agent finishes for real
    // — with a dev server it started still running in the background. That
    // shell would never exit on its own, so it must not hold the ticket.
    await postHook(port, 'hive-session-1', 'start', {
      hook_event_name: 'UserPromptSubmit',
      permission_mode: 'default',
      prompt: 'say WOKE'
    })
    await postHook(port, 'hive-session-1', 'tool', {
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'npx expo start', run_in_background: true },
      tool_response: { stdout: '', stderr: '', backgroundTaskId: 'bmetro' }
    })
    await postHook(port, 'hive-session-1', 'stop', {
      hook_event_name: 'Stop',
      last_assistant_message: 'FINISHED',
      background_tasks: [{ id: 'bmetro', type: 'shell', status: 'running', command: 'npx expo start' }],
      session_crons: []
    })
    await vi.waitFor(() => expect(statusPublishes()).toHaveLength(6))
    expect(statusPublishes()[5]).toMatchObject({
      status: 'completed',
      metadata: {
        hookEventName: 'Stop',
        completion: 'completed',
        pendingTasks: 0,
        pendingWakeups: 0,
        ignoredShells: 1
      }
    })
  })

  it('stamps a main-agent Stop as completed when the only wakeup is scheduled for hours later', async () => {
    const { port } = await getClaudeHookServer()

    // The agent booked a check for tonight and went on talking to the person: this turn is
    // over, and the ticket must reach review. The wakeup is reported, so that nothing stops
    // the process it lives in.
    await postHook(port, 'hive-session-later', 'stop', {
      hook_event_name: 'Stop',
      last_assistant_message: 'Say "start" and I will build it tonight.',
      background_tasks: [],
      session_crons: [
        { id: 'c1', schedule: wakeupIn(180).schedule, recurring: false, prompt: 'check the hosts' }
      ]
    })
    await vi.waitFor(() => expect(statusPublishes()).toHaveLength(1))
    expect(statusPublishes()[0]).toMatchObject({
      status: 'completed',
      metadata: { completion: 'completed', pendingTasks: 0, pendingWakeups: 0, laterWakeups: 1 }
    })
    expect(statusPublishes()[0].metadata).not.toHaveProperty('nextWakeupAt')
  })

  it('stamps a legacy Stop (no arrays) as unknown and leaves StopFailure unclassified', async () => {
    const { port } = await getClaudeHookServer()

    await postHook(port, 'hive-session-legacy', 'stop', {
      hook_event_name: 'Stop',
      last_assistant_message: 'Done.'
    })
    await vi.waitFor(() => expect(statusPublishes()).toHaveLength(1))
    expect(statusPublishes()[0].metadata).toMatchObject({
      completion: 'unknown',
      pendingTasks: 0,
      pendingWakeups: 0
    })

    await postHook(port, 'hive-session-failure', 'stop', {
      hook_event_name: 'StopFailure',
      error: 'rate_limit',
      background_tasks: [],
      session_crons: []
    })
    await vi.waitFor(() => expect(statusPublishes()).toHaveLength(2))
    expect(statusPublishes()[1]).toMatchObject({ status: 'completed' })
    expect(statusPublishes()[1].metadata).not.toHaveProperty('completion')
  })
})

describe('process-kill guard route', () => {
  it('registers a PreToolUse Bash|Monitor hook pointing at the guard route', () => {
    const settings = JSON.parse(buildClaudeCliHookSettings(4321, 'hive-guard')) as {
      hooks: { PreToolUse: Array<{ matcher: string; hooks: Array<{ type: string; url: string }> }> }
    }
    const guard = settings.hooks.PreToolUse.find((entry) => entry.matcher === 'Bash|Monitor')
    expect(guard?.hooks).toEqual([
      { type: 'http', url: 'http://127.0.0.1:4321/hook/hive-guard/guard' }
    ])
    // The plan/question hook is still there, untouched.
    expect(
      settings.hooks.PreToolUse.some((entry) => entry.matcher === 'ExitPlanMode|AskUserQuestion')
    ).toBe(true)
  })

  it('denies a name-based kill that would reach this app or other Electron apps', async () => {
    const { port } = await getClaudeHookServer()
    const response = await postHook(port, 'hive-guard', 'guard', {
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'pkill -f electron', description: 'stop the dev app' }
    })
    expect(response.status).toBe(200)
    const body = JSON.parse(response.text) as {
      hookSpecificOutput: {
        hookEventName: string
        permissionDecision: string
        permissionDecisionReason: string
      }
    }
    expect(body.hookSpecificOutput.hookEventName).toBe('PreToolUse')
    expect(body.hookSpecificOutput.permissionDecision).toBe('deny')
    expect(body.hookSpecificOutput.permissionDecisionReason).toContain('pkill -f electron')
    expect(body.hookSpecificOutput.permissionDecisionReason).toContain('kill <pid>')
    // A pure decision: nothing is published to the session status pipeline.
    expect(backendManagerMocks.publishDesktopBackendEvent).not.toHaveBeenCalled()
  })

  it('answers {} for a scoped kill, a Monitor command, and any other event', async () => {
    const { port } = await getClaudeHookServer()
    const scoped = await postHook(port, 'hive-guard', 'guard', {
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      tool_input: { command: "pkill -f 'user-data-dir=/tmp/my-profile'; lsof -ti :3000 | xargs kill" }
    })
    expect(scoped.text).toBe('{}')

    const monitor = await postHook(port, 'hive-guard', 'guard', {
      hook_event_name: 'PreToolUse',
      tool_name: 'Monitor',
      tool_input: { command: 'until grep -q done /tmp/x.log; do sleep 2; done' }
    })
    expect(monitor.text).toBe('{}')

    const post = await postHook(port, 'hive-guard', 'guard', {
      hook_event_name: 'PostToolUse',
      tool_name: 'Bash',
      tool_input: { command: 'pkill -f electron' }
    })
    expect(post.text).toBe('{}')

    const malformed = await postHook(port, 'hive-guard', 'guard', 'not json')
    expect(malformed.status).toBe(200)
    expect(malformed.text).toBe('{}')
  })
})
