import { encodeCliPromptSubmission } from '@shared/cli-prompt-submission'
import { getRendererRpcClient } from './rpc-client'
import type {
  TerminalGhosttyAvailabilityResult,
  TerminalGhosttyCreateSurfaceOptions,
  TerminalGhosttyCreateSurfaceResult,
  TerminalGhosttyFocusDiagnosticsResult,
  TerminalGhosttyInitResult,
  TerminalGhosttyKeyEvent,
  TerminalGhosttyRect
} from '@shared/desktop-command'
import type { ServerEvent } from '@shared/rpc/protocol'
import type { Envelope } from '@shared/types/ipc-envelope'
import type { GhosttyTerminalConfig } from '@shared/types/terminal'
import type { ClaudeCliStopCompletionKind } from '@shared/types/claude-cli-stop-completion'
import {
  CLAUDE_CLI_BACKGROUND_WORK_CHANNEL,
  isClaudeCliBackgroundWorkPayload,
  type ClaudeCliBackgroundWorkPayload
} from '@shared/types/claude-cli-background-work'
import {
  CLAUDE_CLI_API_ERROR_CHANNEL,
  CLAUDE_CLI_AUTO_RESUME_CHANNEL,
  isClaudeCliApiErrorPayload,
  isClaudeCliAutoResumePayload,
  type ClaudeCliApiErrorPayload,
  type ClaudeCliAutoResumePayload
} from '@shared/types/claude-cli-api-error'
import {
  CLAUDE_CLI_LAUNCH_CHANNEL,
  isClaudeCliLaunchPayload,
  type ClaudeCliLaunchPayload
} from '@shared/types/claude-cli-launch'
import {
  SHELL_COMMAND_STATUS_CHANNEL,
  isShellCommandStatusPayload,
  type ShellCommandStatusPayload
} from '@shared/shell-command-events'
import type { ShellCommandRunState } from '@shared/lib/shell-commands'

export type {
  ClaudeCliBackgroundWorkPayload,
  ClaudeCliApiErrorPayload,
  ClaudeCliLaunchPayload,
  ShellCommandStatusPayload
}

export type ClaudeCliSessionStatusType =
  | 'working'
  | 'planning'
  | 'answering'
  | 'permission'
  | 'command_approval'
  | 'unread'
  | 'completed'
  | 'plan_ready'

export interface ClaudeCliStatusPayload {
  readonly sessionId: string
  readonly status: ClaudeCliSessionStatusType
  readonly metadata?: {
    readonly reason?: string
    readonly hookEventName?: string
    readonly hookPath?: string
    readonly toolName?: string
    readonly plan?: string
    readonly taskNotification?: boolean
    readonly apiError?: string
    /** Main-agent Stop (claude-cli): detected completion vs pause with pending work. */
    readonly completion?: ClaudeCliStopCompletionKind
    readonly pendingTasks?: number
    readonly pendingWakeups?: number
    readonly laterWakeups?: number
    readonly nextWakeupAt?: number
    readonly ignoredShells?: number
  }
}

export interface ShellCommandRunResult {
  success: boolean
  cols?: number
  rows?: number
  error?: string
  /** The session already has a live run: nothing was started and no state changed. */
  alreadyRunning?: boolean
}

export interface ShellCommandAttachResult {
  success: boolean
  cols?: number
  rows?: number
  error?: string
  /** Persisted run state at attach time. The transcript itself arrives on terminal:data. */
  state?: ShellCommandRunState
  exitCode?: number | null
  runId?: string | null
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null

const isClaudeCliStatusPayload = (value: unknown): value is ClaudeCliStatusPayload => {
  if (!isRecord(value)) return false
  if (typeof value.sessionId !== 'string') return false
  if (
    ![
      'working',
      'planning',
      'answering',
      'permission',
      'command_approval',
      'unread',
      'completed',
      'plan_ready'
    ].includes(typeof value.status === 'string' ? value.status : '')
  ) {
    return false
  }

  return value.metadata === undefined || isRecord(value.metadata)
}

export const terminalApi = {
  create: async (
    terminalId: string,
    cwd: string,
    shell?: string
  ): Promise<Envelope<{ success: boolean; cols?: number; rows?: number; error?: string }>> => {
    const result = await getRendererRpcClient().request<{
      success: boolean
      cols?: number
      rows?: number
      error?: string
    }>('terminalOps.create', { terminalId, cwd, shell })
    return { success: true, value: result }
  },
  createClaudeCli: async (
    sessionId: string,
    opts?: { pendingPrompt?: string | null }
  ): Promise<Envelope<{ success: boolean; cols?: number; rows?: number; error?: string }>> => {
    const result = await getRendererRpcClient().request<{
      success: boolean
      cols?: number
      rows?: number
      error?: string
    }>('terminalOps.createClaudeCli', { sessionId, opts })
    return { success: true, value: result }
  },
  /**
   * Start (or re-start) the run of a shell-command session. The main process reads the
   * script from the session's own snapshot: command text is never sent from here.
   */
  runShellCommand: async (sessionId: string): Promise<Envelope<ShellCommandRunResult>> => {
    const result = await getRendererRpcClient().request<ShellCommandRunResult>(
      'terminalOps.runShellCommand',
      { sessionId }
    )
    return { success: true, value: result }
  },
  /**
   * Attach a view to a shell-command session's terminal. Never starts anything: the
   * main process answers by publishing the transcript on terminal:data:<sessionId>.
   */
  attachShellCommand: async (sessionId: string): Promise<Envelope<ShellCommandAttachResult>> => {
    const result = await getRendererRpcClient().request<ShellCommandAttachResult>(
      'terminalOps.attachShellCommand',
      { sessionId }
    )
    return { success: true, value: result }
  },
  /**
   * IDs of sessions/terminals whose PTY is alive in the backend right now.
   * Fail-soft: RPC errors resolve to an empty list so callers can treat the
   * result as "known-live" rather than authoritative.
   */
  getLiveTerminalIds: async (): Promise<string[]> => {
    try {
      const result = await getRendererRpcClient().request<{ terminalIds: string[] }>(
        'terminalOps.getLiveTerminalIds',
        {}
      )
      return Array.isArray(result?.terminalIds) ? result.terminalIds : []
    } catch {
      return []
    }
  },
  setClaudeCliPlanAutoApprove: async (
    sessionId: string,
    enabled: boolean
  ): Promise<Envelope<{ success: boolean; error?: string }>> => {
    const result = await getRendererRpcClient().request<{
      success: boolean
      error?: string
    }>('terminalOps.setClaudeCliPlanAutoApprove', { sessionId, enabled })
    return { success: true, value: result }
  },
  /** `lead` is typed ahead of the pasted prompt (see `encodeCliPromptSubmission`). */
  sendClaudeCliPrompt: async (
    sessionId: string,
    prompt: string,
    options?: { lead?: string }
  ): Promise<Envelope<{ delivered: boolean }>> => {
    try {
      await getRendererRpcClient().request<void>('terminalOps.write', {
        terminalId: sessionId,
        data: encodeCliPromptSubmission(prompt, options?.lead)
      })
      return { success: true, value: { delivered: true } }
    } catch {
      return { success: true, value: { delivered: false } }
    }
  },
  destroy: async (terminalId: string): Promise<Envelope<void>> => {
    await getRendererRpcClient().request<void>('terminalOps.destroy', { terminalId })
    return { success: true, value: undefined }
  },
  write: (terminalId: string, data: string): void => {
    void getRendererRpcClient()
      .request<void>('terminalOps.write', { terminalId, data })
      .catch(() => undefined)
  },
  resize: async (terminalId: string, cols: number, rows: number): Promise<Envelope<void>> => {
    await getRendererRpcClient().request<void>('terminalOps.resize', { terminalId, cols, rows })
    return { success: true, value: undefined }
  },
  onData: (terminalId: string, callback: (data: string) => void): (() => void) => {
    return getRendererRpcClient().subscribe(`terminal:data:${terminalId}`, (event: ServerEvent) => {
      if (typeof event.payload === 'string') callback(event.payload)
    })
  },
  onExit: (terminalId: string, callback: (code: number) => void): (() => void) => {
    return getRendererRpcClient().subscribe(`terminal:exit:${terminalId}`, (event: ServerEvent) => {
      if (typeof event.payload === 'number') callback(event.payload)
    })
  },
  onClaudeSessionId: (
    sessionId: string,
    callback: (claudeSessionId: string) => void
  ): (() => void) => {
    return getRendererRpcClient().subscribe(
      `terminal:claude-session-id:${sessionId}`,
      (event: ServerEvent) => {
        if (typeof event.payload === 'string') callback(event.payload)
      }
    )
  },
  onClaudeCliStatus: (callback: (payload: ClaudeCliStatusPayload) => void): (() => void) => {
    return getRendererRpcClient().subscribe('claude-cli:status', (event: ServerEvent) => {
      if (isClaudeCliStatusPayload(event.payload)) callback(event.payload)
    })
  },
  onClaudeCliBackgroundWork: (
    callback: (payload: ClaudeCliBackgroundWorkPayload) => void
  ): (() => void) => {
    return getRendererRpcClient().subscribe(
      CLAUDE_CLI_BACKGROUND_WORK_CHANNEL,
      (event: ServerEvent) => {
        if (isClaudeCliBackgroundWorkPayload(event.payload)) callback(event.payload)
      }
    )
  },
  onClaudeCliApiError: (
    callback: (payload: ClaudeCliApiErrorPayload) => void
  ): (() => void) => {
    return getRendererRpcClient().subscribe(CLAUDE_CLI_API_ERROR_CHANNEL, (event: ServerEvent) => {
      if (isClaudeCliApiErrorPayload(event.payload)) callback(event.payload)
    })
  },
  onClaudeCliAutoResume: (
    callback: (payload: ClaudeCliAutoResumePayload) => void
  ): (() => void) => {
    return getRendererRpcClient().subscribe(CLAUDE_CLI_AUTO_RESUME_CHANNEL, (event: ServerEvent) => {
      if (isClaudeCliAutoResumePayload(event.payload)) callback(event.payload)
    })
  },
  onClaudeCliLaunch: (callback: (payload: ClaudeCliLaunchPayload) => void): (() => void) => {
    return getRendererRpcClient().subscribe(CLAUDE_CLI_LAUNCH_CHANNEL, (event: ServerEvent) => {
      if (isClaudeCliLaunchPayload(event.payload)) callback(event.payload)
    })
  },
  onShellCommandStatus: (callback: (payload: ShellCommandStatusPayload) => void): (() => void) => {
    return getRendererRpcClient().subscribe(SHELL_COMMAND_STATUS_CHANNEL, (event: ServerEvent) => {
      if (isShellCommandStatusPayload(event.payload)) callback(event.payload)
    })
  },
  ghosttyPasteText: async (terminalId: string, text: string): Promise<Envelope<void>> => {
    await getRendererRpcClient().request<void>('terminalOps.ghosttyPasteText', { terminalId, text })
    return { success: true, value: undefined }
  },
  ghosttyFocusDiagnostics: async (): Promise<TerminalGhosttyFocusDiagnosticsResult> => {
    return getRendererRpcClient().request<TerminalGhosttyFocusDiagnosticsResult>(
      'terminalOps.ghosttyFocusDiagnostics',
      {}
    )
  },
  getConfig: async (): Promise<Envelope<GhosttyTerminalConfig>> => {
    const config = await getRendererRpcClient().request<GhosttyTerminalConfig>(
      'terminalOps.getConfig',
      {}
    )
    return { success: true, value: config }
  },
  /** Force a fresh read of the Ghostty config (used by the settings "Sync from Ghostty" toggle). */
  resyncGhosttyConfig: async (): Promise<Envelope<GhosttyTerminalConfig>> => {
    const config = await getRendererRpcClient().request<GhosttyTerminalConfig>(
      'terminalOps.resyncGhosttyConfig',
      {}
    )
    return { success: true, value: config }
  },
  /**
   * Fire-and-forget: persist renderer-side terminal diagnostics (font
   * resolution, renderer fallback, fitted dimensions) into the main-process
   * log so support reports from affected machines include them.
   */
  logClientDiagnostics: (event: string, data: Record<string, unknown>): void => {
    void getRendererRpcClient()
      .request<void>('terminalOps.logDiagnostics', { event, data })
      .catch(() => {})
  },
  ghosttyIsAvailable: async (): Promise<TerminalGhosttyAvailabilityResult> => {
    return getRendererRpcClient().request<TerminalGhosttyAvailabilityResult>(
      'terminalOps.ghosttyIsAvailable',
      {}
    )
  },
  ghosttyInit: async (): Promise<TerminalGhosttyInitResult> => {
    return getRendererRpcClient().request<TerminalGhosttyInitResult>('terminalOps.ghosttyInit', {})
  },
  ghosttyCreateSurface: async (
    terminalId: string,
    rect: TerminalGhosttyRect,
    opts?: TerminalGhosttyCreateSurfaceOptions
  ): Promise<TerminalGhosttyCreateSurfaceResult> => {
    return getRendererRpcClient().request<TerminalGhosttyCreateSurfaceResult>(
      'terminalOps.ghosttyCreateSurface',
      {
        terminalId,
        rect,
        opts
      }
    )
  },
  ghosttyDestroySurface: async (terminalId: string): Promise<void> => {
    return getRendererRpcClient().request<void>('terminalOps.ghosttyDestroySurface', {
      terminalId
    })
  },
  ghosttyShutdown: async (): Promise<void> => {
    return getRendererRpcClient().request<void>('terminalOps.ghosttyShutdown', {})
  },
  ghosttySetFocus: async (terminalId: string, focused: boolean): Promise<void> => {
    return getRendererRpcClient().request<void>('terminalOps.ghosttySetFocus', {
      terminalId,
      focused
    })
  },
  ghosttySetFrame: async (terminalId: string, rect: TerminalGhosttyRect): Promise<void> => {
    return getRendererRpcClient().request<void>('terminalOps.ghosttySetFrame', {
      terminalId,
      rect
    })
  },
  ghosttySetSize: async (terminalId: string, width: number, height: number): Promise<void> => {
    return getRendererRpcClient().request<void>('terminalOps.ghosttySetSize', {
      terminalId,
      width,
      height
    })
  },
  ghosttyKeyEvent: async (terminalId: string, event: TerminalGhosttyKeyEvent): Promise<boolean> => {
    return getRendererRpcClient().request<boolean>('terminalOps.ghosttyKeyEvent', {
      terminalId,
      event
    })
  },
  ghosttyMouseButton: async (
    terminalId: string,
    state: number,
    button: number,
    mods: number
  ): Promise<void> => {
    return getRendererRpcClient().request<void>('terminalOps.ghosttyMouseButton', {
      terminalId,
      state,
      button,
      mods
    })
  },
  ghosttyMousePos: async (
    terminalId: string,
    x: number,
    y: number,
    mods: number
  ): Promise<void> => {
    return getRendererRpcClient().request<void>('terminalOps.ghosttyMousePos', {
      terminalId,
      x,
      y,
      mods
    })
  },
  ghosttyMouseScroll: async (
    terminalId: string,
    dx: number,
    dy: number,
    mods: number
  ): Promise<void> => {
    return getRendererRpcClient().request<void>('terminalOps.ghosttyMouseScroll', {
      terminalId,
      dx,
      dy,
      mods
    })
  }
}
