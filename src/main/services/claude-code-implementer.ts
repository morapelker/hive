import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

import { createLogger } from './logger'
import { agentEventBus } from './agent-event-bus'
import { notificationService } from './notification-service'
import { loadClaudeSDK } from './claude-sdk-loader'
import type { AgentSdkCapabilities, AgentSdkImplementer } from './agent-sdk-types'
import { CLAUDE_CODE_CAPABILITIES } from './agent-sdk-types'
import type { DatabaseService } from '../db/database'
import { readClaudeTranscript, translateEntry } from './claude-transcript-reader'
import { scheduleSessionUsageReport } from './usage/session-usage-service'
import { getUserEnvironmentVariables } from './env-vars'
import { getClaudeApiProxyEnv } from './claude-api-proxy/claude-api-proxy-env'
import { generateSessionTitle } from './claude-session-title'
import { isUltracodeEffort, normalizeClaudeCliModel } from './claude-cli-spawner'
import { autoRenameWorktreeBranch } from './git-service'
import { Options, PermissionMode } from '@anthropic-ai/claude-agent-sdk'
import { CommandFilterService, type CommandFilterSettings } from './command-filter-service'
import { APP_SETTINGS_DB_KEY } from '@shared/types/settings'
import type { OpenCodeStreamEvent } from '@shared/types/opencode'
import type { ClaudeCliBackgroundWorkPayload } from '@shared/types/claude-cli-background-work'
import { Cause, Exit } from 'effect'
import {
  claudeAgentFacade,
  type SubscriptionHandle as ClaudeSubscriptionHandle
} from '../effect/claude/facade'
import { emitSettingsUpdated } from './settings-events'
import { SETTINGS_UPDATED_CHANNEL } from '../../shared/settings-events'
import {
  WORKTREE_BRANCH_RENAMED_CHANNEL,
  type WorktreeBranchRenamedEvent
} from '../../shared/worktree-events'
import { emitWorktreeBranchRenamed } from './worktree-events'
import { evaluateProcessKillCommand, getProtectedProcesses } from './claude-cli-process-kill-guard'
import {
  ABORT_REPLY_FLUSH_MS,
  STOPPED_TOOL_OUTPUT,
  isPermissionAbortArtifact,
  runBoundedAbortStep
} from './claude-abort'

const log = createLogger({ component: 'ClaudeCodeImplementer' })

/**
 * How long the CLI may stay completely silent after a result that left
 * background work running before Hive closes stdin anyway. Pure safety net:
 * the CLI reports every change of its background-task set, so the normal path
 * closes on the next result. Without the net, one lost report would keep the
 * session busy and the CLI process alive forever.
 *
 * Deliberately generous. Closing too early brings back the bug this whole
 * mechanism exists to fix, and real sessions do go quiet for minutes at a time
 * (the longest gap between SDK messages in a day of logs here was 406s), while
 * closing too late only leaves a session busy that Stop can end at any time.
 */
const BACKGROUND_WORK_SILENCE_TIMEOUT_MS = 1_800_000

/**
 * How long the CLI must stay quiet after a result before Hive closes stdin.
 *
 * A result is not always the end. The CLI starts a follow-up turn on its own
 * when a background task finished mid-turn, too late to be folded into the
 * running turn: its notification is queued and delivered as a fresh turn. That
 * turn is already queued when the result lands, so it announces itself within
 * tens of milliseconds. Waiting a moment tells "done" from "about to continue"
 * without guessing at the queue.
 */
const CLOSE_AFTER_RESULT_QUIET_MS = 1_500

/**
 * How long a headless run waits for a client to answer a question, plan or
 * permission request. Headless Hive still serves the web UI, so an attached
 * browser client can answer, but with nothing attached the wait would never
 * end and the session would sit dead with no sign of why.
 */
const HEADLESS_INTERACTION_TIMEOUT_MS = 300_000

const CLAUDE_EFFORT_VARIANTS = { low: {}, medium: {}, high: {} }
const CLAUDE_OPUS_EFFORT_VARIANTS = { low: {}, medium: {}, high: {}, xhigh: {}, max: {} }

const CLAUDE_MODELS = [
  {
    id: 'fable',
    name: 'Fable 5.2',
    limit: { context: 1000000, output: 32000 },
    variants: CLAUDE_OPUS_EFFORT_VARIANTS,
    defaultVariant: 'high'
  },
  {
    id: 'opus',
    name: 'Opus 5.5',
    limit: { context: 1000000, output: 32000 },
    variants: CLAUDE_OPUS_EFFORT_VARIANTS,
    defaultVariant: 'high'
  },
  {
    id: 'sonnet',
    name: 'Sonnet 5.5',
    limit: { context: 200000, output: 16000 },
    variants: CLAUDE_EFFORT_VARIANTS,
    defaultVariant: 'high'
  },
  {
    id: 'haiku',
    name: 'Haiku 5.5',
    limit: { context: 200000, output: 8192 },
    variants: CLAUDE_EFFORT_VARIANTS,
    defaultVariant: 'high'
  }
]

export interface ClaudeQuery {
  interrupt(): Promise<void>
  close(): void
  return?(value?: void): Promise<IteratorResult<unknown, void>>
  next(...args: unknown[]): Promise<IteratorResult<unknown, void>>
  [Symbol.asyncIterator](): AsyncGenerator<unknown, void>
  rewindFiles?: (
    userMessageId: string,
    options?: { dryRun?: boolean }
  ) => Promise<void | {
    canRewind: boolean
    error?: string
    filesChanged?: string[]
    insertions?: number
    deletions?: number
  }>
  supportedCommands?: () => Promise<
    Array<{ name: string; description: string; argumentHint: string }>
  >
}

interface RewindFilesResult {
  canRewind?: boolean
  error?: string
  filesChanged?: string[]
  insertions?: number
  deletions?: number
}

export interface PendingQuestionState {
  requestId: string
  questions: { question: string; header: string }[]
  resolve: (response: { answers: string[][]; rejected?: boolean; timedOut?: boolean }) => void
}

export interface PendingPlanApprovalState {
  requestId: string
  resolve: (response: { approved: boolean; feedback?: string }) => void
}

/**
 * The stdin stream of one prompt turn. It yields the user message and then
 * stays open: the CLI's permission channel runs over stdin, so closing it ends
 * every later permission request with "AbortError: Stream closed".
 */
interface PromptInputStream {
  readonly iterable: AsyncIterable<Record<string, unknown>>
  readonly close: () => void
}

export interface ClaudeSessionState {
  claudeSessionId: string
  hiveSessionId: string
  worktreePath: string
  abortController: AbortController | null
  subscription: ClaudeSubscriptionHandle | null
  checkpointCounter: number
  checkpoints: Map<string, number>
  query: ClaudeQuery | null
  /** Last completed query reference for rewindFiles access */
  lastQuery: ClaudeQuery | null
  materialized: boolean
  messages: unknown[]
  /** Maps tool_use IDs to their tool names for lookup on tool_result completion */
  toolNames: Map<string, string>
  /** Pending AskUserQuestion awaiting user response */
  pendingQuestion: PendingQuestionState | null
  /** Pending ExitPlanMode awaiting user approval/rejection */
  pendingPlanApproval: PendingPlanApprovalState | null
  /** Current revert boundary message ID (hive-side), set by undo */
  revertMessageID: string | null
  /** SDK UUID of the reverted checkpoint, used for boundary lookups in subsequent undos */
  revertCheckpointUuid: string | null
  /** Diff string from last rewindFiles result */
  revertDiff: string | null
  /** Signals next prompt() should use forkSession: true to branch from the undo point */
  pendingFork: boolean
  /** SDK assistant UUID to pass as resumeSessionAt on the forked prompt.
   *  Ensures the fork's context excludes undone messages and throwaway entries. */
  pendingResumeSessionAt: string | null
  /** Title generation was skipped for the first prompt (e.g. /using-superpowers);
   *  fire on the next real user message instead. */
  titleDeferred: boolean
  /** Accumulated stderr output from the Claude Code process for the current prompt */
  stderrBuffer: string[]
  /** Open stdin of the current prompt turn; closing it lets the CLI exit */
  promptInput: PromptInputStream | null
  /** Task ids the CLI currently reports as live background work */
  liveBackgroundTasks: Set<string>
  /** Close lined up after a result, cancelled if the CLI keeps talking */
  pendingCloseTimer: NodeJS.Timeout | null
  /** Safety net that closes stdin if background work never reports done */
  backgroundWorkWatchdog: NodeJS.Timeout | null
  /** True from the turn's 'busy' publish until its 'idle' publish. reconnect()
   *  reports busy/idle from this, not from `query`: the query handle only exists
   *  once the SDK has loaded and the transcript has been read from disk, and a
   *  reconnect landing in that window (opening a ticket / focusing a session
   *  right after a send) would otherwise call an announced-running turn idle —
   *  the renderer then finalizes it and the kanban ticket lands in review. */
  turnActive: boolean
}

export class ClaudeCodeImplementer implements AgentSdkImplementer {
  readonly id = 'claude-code' as const
  readonly capabilities: AgentSdkCapabilities = CLAUDE_CODE_CAPABILITIES

  private dbService: DatabaseService | null = null
  private claudeBinaryPath: string | null = null
  private sessions = new Map<string, ClaudeSessionState>()
  private selectedModel: string | undefined = 'sonnet'
  private selectedVariant: string | undefined
  /** Tracks in-flight tool_use content blocks for input_json_delta accumulation.
   *  Keyed by hiveSessionId → Map<blockIndex, { id, name, inputJson }>. */
  private activeToolBlocks = new Map<
    string,
    Map<number, { id: string; name: string; inputJson: string }>
  >()
  /** Maps pending question requestIds to session keys for IPC routing */
  private pendingQuestionSessions = new Map<string, string>()
  /** Maps pending plan approval requestIds to session keys for IPC routing */
  private pendingPlanSessions = new Map<string, string>()
  /** Caches slash commands per worktree path, populated from SDK init messages */
  private cachedSlashCommands = new Map<
    string,
    Array<{ name: string; description: string; argumentHint: string }>
  >()
  /** In-flight CLI probes for slash commands, per worktree path (see probeSlashCommands) */
  private slashCommandProbes = new Map<
    string,
    Promise<Array<{ name: string; description: string; argumentHint: string }>>
  >()
  /** Command filter service for evaluating tool use permissions */
  private commandFilterService = new CommandFilterService()
  /** Maps pending command approval requestIds to their resolution callbacks */
  private pendingApprovals = new Map<
    string,
    {
      resolve: (response: {
        approved: boolean
        remember?: 'allow' | 'block'
        pattern?: string
        patterns?: string[]
        timedOut?: boolean
      }) => void
      toolName: string
      input: Record<string, unknown>
      commandStr: string
      hiveSessionId: string
    }
  >()
  /** True when Hive runs without a window (--headless / HIVE_HEADLESS=1) */
  private headless = false

  setDatabaseService(db: DatabaseService): void {
    this.dbService = db
  }

  setClaudeBinaryPath(path: string | null): void {
    this.claudeBinaryPath = path
  }

  setHeadless(headless: boolean): void {
    this.headless = headless
  }

  // ── Lifecycle ────────────────────────────────────────────────────

  async connect(worktreePath: string, hiveSessionId: string): Promise<{ sessionId: string }> {
    const placeholderId = `pending::${randomUUID()}`

    const key = this.getSessionKey(worktreePath, placeholderId)
    const state: ClaudeSessionState = {
      claudeSessionId: placeholderId,
      hiveSessionId,
      worktreePath,
      abortController: new AbortController(),
      subscription: null,
      checkpointCounter: 0,
      checkpoints: new Map(),
      query: null,
      lastQuery: null,
      materialized: false,
      messages: [],
      toolNames: new Map(),
      pendingQuestion: null,
      pendingPlanApproval: null,
      revertMessageID: null,
      revertCheckpointUuid: null,
      revertDiff: null,
      pendingFork: false,
      pendingResumeSessionAt: null,
      titleDeferred: false,
      stderrBuffer: [],
      promptInput: null,
      liveBackgroundTasks: new Set(),
      pendingCloseTimer: null,
      backgroundWorkWatchdog: null,
      turnActive: false
    }
    this.sessions.set(key, state)

    log.info('Connected (deferred)', { worktreePath, hiveSessionId, placeholderId })
    return { sessionId: placeholderId }
  }

  async reconnect(
    worktreePath: string,
    agentSessionId: string,
    hiveSessionId: string
  ): Promise<{
    success: boolean
    sessionStatus?: 'idle' | 'busy' | 'retry'
    revertMessageID?: string | null
  }> {
    const key = this.getSessionKey(worktreePath, agentSessionId)

    const existing = this.sessions.get(key)
    if (existing) {
      existing.hiveSessionId = hiveSessionId
      // Mirror the status the renderer was last told, not the query handle's
      // presence (see ClaudeSessionState.turnActive).
      const sessionStatus = existing.turnActive ? 'busy' : 'idle'
      log.info('Reconnect: session already registered, updated hiveSessionId', {
        worktreePath,
        agentSessionId,
        hiveSessionId,
        sessionStatus
      })
      return { success: true, sessionStatus, revertMessageID: existing.revertMessageID ?? null }
    }

    const state: ClaudeSessionState = {
      claudeSessionId: agentSessionId,
      hiveSessionId,
      worktreePath,
      abortController: new AbortController(),
      subscription: null,
      checkpointCounter: 0,
      checkpoints: new Map(),
      query: null,
      lastQuery: null,
      materialized: true,
      messages: [],
      toolNames: new Map(),
      pendingQuestion: null,
      pendingPlanApproval: null,
      revertMessageID: null,
      revertCheckpointUuid: null,
      revertDiff: null,
      pendingFork: false,
      pendingResumeSessionAt: null,
      titleDeferred: false,
      stderrBuffer: [],
      promptInput: null,
      liveBackgroundTasks: new Set(),
      pendingCloseTimer: null,
      backgroundWorkWatchdog: null,
      turnActive: false
    }
    this.sessions.set(key, state)

    log.info('Reconnected (restored from DB)', { worktreePath, agentSessionId, hiveSessionId })
    return { success: true, sessionStatus: 'idle', revertMessageID: null }
  }

  async disconnect(worktreePath: string, agentSessionId: string): Promise<void> {
    const key = this.getSessionKey(worktreePath, agentSessionId)
    const session = this.sessions.get(key)

    if (!session) {
      log.warn('Disconnect: session not found, ignoring', { worktreePath, agentSessionId })
      return
    }

    this.closePromptInput(session, 'session disconnected')

    if (session.query) {
      try {
        session.query.close()
      } catch {
        log.warn('Disconnect: query.close() threw, ignoring', { worktreePath, agentSessionId })
      }
      session.query = null
    }

    if (session.subscription) {
      await session.subscription.abort()
      session.subscription = null
    }

    if (session.abortController) {
      session.abortController.abort()
    }

    this.sessions.delete(key)
    // Clear cached slash commands so a fresh session doesn't show stale entries
    this.cachedSlashCommands.delete(worktreePath)

    log.info('Disconnected', { worktreePath, agentSessionId })
  }

  async cleanup(): Promise<void> {
    log.info('Cleaning up all Claude Code sessions', { count: this.sessions.size })
    for (const [key, session] of this.sessions) {
      this.closePromptInput(session, 'app cleanup')
      if (session.query) {
        try {
          session.query.close()
        } catch {
          log.warn('Cleanup: query.close() threw, ignoring', { key })
        }
        session.query = null
      }
      if (session.abortController) {
        log.debug('Aborting session', { key })
        session.abortController.abort()
      }
      if (session.subscription) {
        await session.subscription.abort()
        session.subscription = null
      }
    }
    this.sessions.clear()
    this.cachedSlashCommands.clear()
  }

  // ── Messaging ────────────────────────────────────────────────────

  async prompt(
    worktreePath: string,
    agentSessionId: string,
    message:
      | string
      | Array<
          | { type: 'text'; text: string }
          | { type: 'file'; mime: string; url: string; filename?: string }
        >,
    modelOverride?: { providerID: string; modelID: string; variant?: string },
    _options?: { codexFastMode?: boolean }
  ): Promise<void> {
    const session = this.getSession(worktreePath, agentSessionId)
    if (!session) {
      throw new Error(`Prompt failed: session not found for ${worktreePath} / ${agentSessionId}`)
    }

    // A previous turn can still hold the CLI open for background work. Each
    // prompt gets its own query, so retire the old one first: two live
    // processes on one session would both resume the same transcript.
    await this.retirePreviousTurn(session)

    // Clear revert boundary — a new prompt invalidates prior undo state
    session.revertMessageID = null
    session.revertCheckpointUuid = null
    session.revertDiff = null

    // Reset stderr buffer so it only captures output from this prompt
    session.stderrBuffer = []

    // Mirrors this turn's AbortController for the outer catch, which sits outside
    // the try that creates it. Stays null if we fail before the turn even starts,
    // which is how that catch tells a user stop from a real setup failure.
    let startedTurnController: AbortController | null = null

    this.emitStatus(session.hiveSessionId, 'busy')
    log.info('Prompt: starting', {
      worktreePath,
      agentSessionId,
      hiveSessionId: session.hiveSessionId,
      materialized: session.materialized,
      claudeSessionId: session.claudeSessionId
    })

    try {
      const sdk = await loadClaudeSDK()
      log.info('Prompt: SDK loaded')

      // Build prompt: use structured content blocks when file attachments are present,
      // otherwise use a plain string (preserving the existing fast path).
      const hasFiles = this.hasFileAttachments(message)

      let prompt: string
      let contentBlocks: Array<Record<string, unknown>> | null = null

      if (typeof message === 'string') {
        prompt = message
      } else if (!hasFiles) {
        // No file attachments — flatten to string (existing behavior)
        prompt = message
          .filter((part) => part.type === 'text')
          .map((part) => (part as { type: 'text'; text: string }).text)
          .join('\n')
      } else {
        // Has file attachments — build structured content blocks for the SDK
        contentBlocks = this.buildAnthropicContentBlocks(message)
        // Also build a text-only prompt string for logging and the synthetic user message
        prompt = message
          .map((part) =>
            part.type === 'text' ? part.text : `[attachment: ${part.filename ?? 'file'}]`
          )
          .join('\n')
      }

      log.info('Prompt: constructed', {
        promptLength: prompt.length,
        promptPreview: prompt.slice(0, 100)
      })

      // If title generation was deferred (e.g. first prompt was /using-superpowers),
      // fire it now on the first real user message.
      if (
        session.materialized &&
        session.titleDeferred &&
        !prompt.trimStart().startsWith('/using-superpowers')
      ) {
        session.titleDeferred = false
        this.handleTitleGeneration(session, prompt).catch(() => {})
        log.info('Prompt: firing deferred title generation', {
          hiveSessionId: session.hiveSessionId,
          promptPreview: prompt.slice(0, 80)
        })
      }

      // After undo, the fork creates a new session branch.  Clear the
      // in-memory messages so the new branch starts fresh — the SDK will
      // stream the forked conversation's messages which we'll capture.
      if (session.pendingFork) {
        session.messages = []
        log.debug('Cleared session messages for pending fork')
      } else if (session.messages.length === 0) {
        // Hydrate in-memory messages from the transcript so that
        // getMessages() returns the full history, not just this turn.
        const existing = await readClaudeTranscript(session.worktreePath, session.claudeSessionId)
        session.messages.push(...existing)
        log.debug('Hydrated session messages from transcript', {
          count: existing.length
        })
      }

      // Inject a synthetic user message into session.messages so that
      // getMessages() returns it alongside the assistant response.
      // The SDK does NOT emit a `user` type event — without this,
      // loadMessages() on idle would replace state with only the assistant
      // message, causing the user's message to vanish.
      const syntheticTimestamp = new Date().toISOString()
      const syntheticParts: Array<Record<string, unknown>> = []

      if (typeof message === 'string' || !hasFiles) {
        syntheticParts.push({ type: 'text', text: prompt, timestamp: syntheticTimestamp })
      } else {
        // Include both text and file parts so the renderer can display attachments
        for (const part of message) {
          if (part.type === 'text') {
            syntheticParts.push({ type: 'text', text: part.text, timestamp: syntheticTimestamp })
          } else {
            syntheticParts.push({
              type: 'file',
              mime: part.mime,
              url: part.url,
              filename: part.filename,
              timestamp: syntheticTimestamp
            })
          }
        }
      }

      session.messages.push({
        id: `user-${randomUUID()}`,
        role: 'user',
        timestamp: syntheticTimestamp,
        content: prompt,
        parts: syntheticParts,
        // With attachments, the CLI's echo of this message carries only the text
        // blocks, joined without separators. Matching on that text lets the echo
        // replace this placeholder instead of showing the message twice.
        ...(contentBlocks
          ? {
              echoText: contentBlocks
                .filter((block) => block.type === 'text' && typeof block.text === 'string')
                .map((block) => block.text as string)
                .join('')
            }
          : {})
      })

      // Fresh AbortController for this prompt turn. Captured in a local so the
      // callbacks below can fence themselves to THIS turn: abort() is bounded, so
      // a timed-out teardown can leave this stream running while a later prompt
      // installs a new controller. Reading session.abortController would then see
      // the new turn's un-aborted controller and let stale output merge into it.
      const turnController = new AbortController()
      startedTurnController = turnController
      session.abortController = turnController

      // Determine permission mode from DB session mode
      // 'plan' mode uses SDK-native plan mode (ExitPlanMode blocking tool)
      // 'build' mode uses 'default' so canUseTool handles AskUserQuestion
      let sdkPermissionMode: PermissionMode = 'default'
      if (this.dbService) {
        try {
          const dbSession = this.dbService.getSession(session.hiveSessionId)
          if (dbSession?.mode === 'plan') {
            sdkPermissionMode = 'plan'
          }
        } catch {
          // Fall through to default mode
        }
      }

      // Resolve effort level from variant selection (default per model)
      const requestedModel = modelOverride?.modelID ?? this.selectedModel
      const resolvedModel = normalizeClaudeCliModel(requestedModel) ?? requestedModel
      const modelDef = CLAUDE_MODELS.find((m) => m.id === resolvedModel)
      const requestedEffort =
        modelOverride?.variant ?? this.selectedVariant ?? modelDef?.defaultVariant ?? 'high'
      // `ultracode` is a CLI-only setting with no Agent SDK `effort` equivalent.
      // It should never reach here (the picker only offers it for claude-code-cli),
      // but if a stale default leaks it in, fall back to its xhigh equivalent so
      // the SDK never receives an invalid effort value.
      const effortLevel = (
        isUltracodeEffort(requestedEffort) ? 'xhigh' : requestedEffort
      ) as Options['effort']

      // Build SDK query options
      const options: Options = {
        cwd: session.worktreePath,
        permissionMode: sdkPermissionMode,
        abortController: turnController,
        maxThinkingTokens: 31999,
        includePartialMessages: true,
        enableFileCheckpointing: true,
        settingSources: ['user', 'project', 'local'],
        extraArgs: { 'replay-user-messages': null },
        thinking: { type: 'adaptive' },
        effort: effortLevel,
        debugFile: join(app.getPath('home'), '.hive', 'logs', 'claude-debug.log'),
        env: {
          ...process.env,
          ...getUserEnvironmentVariables(this.dbService),
          // Last, so the SDK's CLI reports usage through the local proxy even
          // when the user's env vars carry their own ANTHROPIC_BASE_URL.
          ...getClaudeApiProxyEnv(),
          CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: '1'
        },
        stderr: (data: string) => {
          session.stderrBuffer.push(data)
          log.warn('Claude Code stderr', {
            worktreePath,
            agentSessionId,
            stderr: data.trim().substring(0, 300)
          })
        },
        canUseTool: this.createCanUseToolCallback(session),
        ...(resolvedModel ? { model: resolvedModel } : {}),
        ...(this.claudeBinaryPath ? { pathToClaudeCodeExecutable: this.claudeBinaryPath } : {})
      }

      // If session is materialized (has real SDK ID), add resume
      if (session.materialized) {
        options.resume = session.claudeSessionId
      }

      // After an undo, fork the conversation so the SDK creates a new branch.
      // forkSession: true tells the SDK to branch from the resume point,
      // returning a new session ID.
      // resumeSessionAt tells the SDK to load history only up to a specific
      // assistant message — this ensures the fork's context excludes both
      // the undone messages and any throwaway entries from rewindWithResumedQuery().
      if (session.pendingFork && session.materialized) {
        options.forkSession = true
        if (session.pendingResumeSessionAt) {
          options.resumeSessionAt = session.pendingResumeSessionAt
          session.pendingResumeSessionAt = null
        }
      }

      // Credentials are captured when the query launches — rate-limit events
      // from this query describe whichever account was live at THIS moment,
      // and the renderer's account-switch attribution keys on it.
      const queryStartedAt = Date.now()
      log.info('Prompt: calling sdk.query()', {
        model: options.model,
        effort: options.effort,
        resume: !!options.resume,
        forkSession: !!options.forkSession,
        resumeSessionAt: options.resumeSessionAt ?? null,
        cwd: options.cwd,
        hasFileAttachments: !!contentBlocks
      })

      // File attachments travel as Anthropic content blocks (base64
      // images/documents), everything else as one text block.
      const promptInput = this.createPromptInputStream(
        contentBlocks ?? prompt,
        session.claudeSessionId
      )
      session.promptInput = promptInput
      // The CLI reports background work per process, so start from empty.
      session.liveBackgroundTasks = new Set()

      const queryData = sdk.query({
        prompt: promptInput.iterable as never,
        options
      }) as AsyncIterable<Record<string, unknown>>
      session.pendingFork = false
      session.query = queryData as unknown as ClaudeQuery

      // Capture whether this prompt was an explicit fork request (undo+resend).
      // Used to send an authoritative wasFork flag in session.materialized so the
      // renderer doesn't have to guess based on the old session ID format.
      const wasForkRequest = !!options.forkSession

      log.info('Prompt: entering async iteration loop')

      let messageIndex = 0
      let hasStreamedContent = false

      const subscription = claudeAgentFacade.startSessionEvents({
        hiveSessionId: session.hiveSessionId,
        queryIterator: queryData as unknown as AsyncIterable<unknown>,
        onMessage: async (sdkMessage) => {
          // Break if this turn was aborted, or if it is no longer the current turn
          if (turnController.signal.aborted || session.abortController !== turnController) {
            log.info('Prompt: aborted or superseded, breaking loop')
            return
          }

          this.trackBackgroundWork(session, sdkMessage)

          const msgType = sdkMessage.type as string

          // stream_event messages fire per-token — log at debug to avoid spam
          if (msgType === 'stream_event') {
            hasStreamedContent = true
            this.emitSdkMessage(session.hiveSessionId, sdkMessage, messageIndex, session.toolNames)
            return // No materialization/accumulation needed for partials
          }

          if (msgType === 'rate_limit_event') {
            const info = (sdkMessage as Record<string, unknown>).rate_limit_info
            log.info('Prompt: rate_limit_event received', {
              fullMessage: sdkMessage
            })
            this.sendToRenderer('opencode:stream', {
              type: 'session.rate_limit',
              sessionId: session.hiveSessionId,
              // queryStartedAt = when this query captured its credentials;
              // an immutable turn-start (status timestamps get rewritten on
              // permission/plan restores mid-query).
              data: { ...(info as Record<string, unknown>), queryStartedAt }
            })
            return
          }

          log.info('Prompt: received SDK message', {
            type: msgType,
            index: messageIndex,
            hasSessionId: !!sdkMessage.session_id,
            hasContent: !!sdkMessage.content,
            keys: Object.keys(sdkMessage).join(',')
          })

          // Log init messages (includes MCP server connection status) and cache slash commands
          // SDK sends init as { type: 'system', subtype: 'init' }
          const msgSubtype = (sdkMessage as Record<string, unknown>).subtype as string | undefined
          if (msgType === 'system' && msgSubtype === 'init') {
            const initMsg = sdkMessage as Record<string, unknown>
            log.info('Prompt: init message received', {
              mcpServers: initMsg.mcp_servers,
              model: initMsg.model,
              slashCommands: initMsg.slash_commands
            })

            // Phase 1: Cache command names from init message as minimal entries
            const initSlashCommandNames = initMsg.slash_commands as string[] | undefined
            if (initSlashCommandNames && Array.isArray(initSlashCommandNames)) {
              const minimal = initSlashCommandNames
                .filter((name): name is string => typeof name === 'string')
                .map((name) => ({
                  name,
                  description: '',
                  argumentHint: ''
                }))
              this.cachedSlashCommands.set(worktreePath, minimal)
              this.persistCommandsToDb(worktreePath)
              log.info('Prompt: cached slash command names from init', {
                count: minimal.length,
                names: minimal.map((c) => c.name)
              })
            }

            // Phase 2: Enrich with full metadata via supportedCommands() (fire-and-forget)
            if (session.query?.supportedCommands) {
              session.query
                .supportedCommands()
                .then((cmds) => {
                  if (cmds?.length) {
                    this.cachedSlashCommands.set(worktreePath, cmds)
                    this.persistCommandsToDb(worktreePath)
                    log.info('Prompt: cached full slash commands from supportedCommands()', {
                      count: cmds.length,
                      names: cmds.map((c) => c.name)
                    })
                  }
                })
                .catch((err) => {
                  log.warn('Prompt: supportedCommands() failed, using init names', {
                    error: err instanceof Error ? err.message : String(err)
                  })
                })
            }

            // Notify renderer that commands are now available for fetching
            this.sendToRenderer('opencode:stream', {
              type: 'session.commands_available',
              sessionId: session.hiveSessionId,
              data: {}
            })

            // Send Claude model limits so the renderer can populate contextStore
            this.sendToRenderer('opencode:stream', {
              type: 'session.model_limits',
              sessionId: session.hiveSessionId,
              data: {
                models: CLAUDE_MODELS.map((m) => ({
                  modelID: m.id,
                  providerID: 'anthropic',
                  contextLimit: m.limit.context
                }))
              }
            })

            return
          }

          // Materialize pending:: to real SDK session ID from first message,
          // or capture a new session ID after a fork (forkSession: true returns a new ID)
          const sdkSessionId = sdkMessage.session_id as string | undefined
          if (
            sdkSessionId &&
            (session.claudeSessionId.startsWith('pending::') ||
              sdkSessionId !== session.claudeSessionId)
          ) {
            const wasPending = session.claudeSessionId.startsWith('pending::')
            const oldKey = this.getSessionKey(worktreePath, session.claudeSessionId)
            session.claudeSessionId = sdkSessionId
            session.materialized = true
            this.sessions.delete(oldKey)
            const newKey = this.getSessionKey(worktreePath, sdkSessionId)
            this.sessions.set(newKey, session)
            log.info(wasPending ? 'Materialized session ID' : 'Forked session ID', {
              oldKey,
              newKey
            })

            // When forking (not initial materialization), reset checkpoints
            // since the new fork starts with its own checkpoint space
            if (!wasPending) {
              session.checkpoints = new Map()
              session.checkpointCounter = 0
              log.info('Reset checkpoints for forked session', {
                hiveSessionId: session.hiveSessionId,
                newSessionId: sdkSessionId
              })
            }

            // Update DB so future IPC calls with the new ID resolve correctly
            if (this.dbService) {
              try {
                this.dbService.updateSession(session.hiveSessionId, {
                  opencode_session_id: sdkSessionId
                })
                log.info('Updated DB opencode_session_id', {
                  hiveSessionId: session.hiveSessionId,
                  newAgentSessionId: sdkSessionId
                })
              } catch (err) {
                const error = err instanceof Error ? err : new Error(String(err))
                log.error('Failed to update opencode_session_id in DB', error, {
                  hiveSessionId: session.hiveSessionId
                })
              }
            }

            // Notify renderer so it updates its opencodeSessionId state
            // (otherwise loadMessages() after idle will use the stale pending:: ID).
            // Include wasFork so the renderer knows whether to clear old messages.
            // wasFork is true ONLY for explicit fork requests (undo+resend), not
            // for normal SDK session ID changes during resume.
            this.sendToRenderer('opencode:stream', {
              type: 'session.materialized',
              sessionId: session.hiveSessionId,
              data: { newSessionId: sdkSessionId, wasFork: !wasPending && wasForkRequest }
            })

            // Fire-and-forget: generate a title for brand-new sessions only.
            // wasPending is only true on initial materialization, not forks.
            if (wasPending) {
              if (prompt.trimStart().startsWith('/using-superpowers')) {
                session.titleDeferred = true
                log.info('Prompt: deferring title generation (superpowers hook)', {
                  hiveSessionId: session.hiveSessionId
                })
              } else {
                this.handleTitleGeneration(session, prompt).catch(() => {
                  // Swallowed — handleTitleGeneration already logs internally
                })
              }
            }
          }

          // Accumulate translated messages in-memory for getMessages()
          if (msgType === 'user' || msgType === 'assistant') {
            const sdkMsg = sdkMessage as Record<string, unknown>
            const msgContent = (
              sdkMsg.message as { content?: { type: string; [key: string]: unknown }[] } | undefined
            )?.content
            const contentBlockTypes = Array.isArray(msgContent) ? msgContent.map((b) => b.type) : []
            const isToolResultOnly =
              msgType === 'user' &&
              contentBlockTypes.length > 0 &&
              contentBlockTypes.every((t) => t === 'tool_result')

            // Capture checkpoints only from actual user prompts on the
            // main conversation thread (not subagent messages).
            // tool_result-only user messages carry UUIDs but do not represent
            // stable rewind points for file checkpointing.
            // Subagent messages have parent_tool_use_id set — their UUIDs live
            // in a separate JSONL file and are not valid fork/resume points.
            const isSubagentMessage = !!(sdkMessage as Record<string, unknown>).parent_tool_use_id
            if (msgType === 'user' && sdkMessage.uuid && !isToolResultOnly && !isSubagentMessage) {
              const checkpointUuid = sdkMessage.uuid as string
              const isFirstSeenCheckpoint = !session.checkpoints.has(checkpointUuid)
              if (isFirstSeenCheckpoint) {
                session.checkpointCounter += 1
                session.checkpoints.set(checkpointUuid, session.checkpointCounter)
                log.info('Checkpoint captured', {
                  uuid: checkpointUuid,
                  counter: session.checkpointCounter,
                  totalCheckpoints: session.checkpoints.size
                })
              }
            } else if (msgType === 'user' && sdkMessage.uuid && isSubagentMessage) {
              log.debug('Skipping subagent user message for checkpoint', {
                uuid: (sdkMessage.uuid as string).slice(0, 12),
                parentToolUseId: (sdkMessage as Record<string, unknown>).parent_tool_use_id
              })
            }

            log.debug('TOOL_LIFECYCLE: accumulate message', {
              hiveSessionId: session.hiveSessionId,
              msgType,
              contentBlockTypes,
              isToolResultOnly,
              isSubagentMessage
            })

            // Skip subagent messages from accumulation — they belong to the child
            // session's transcript and should not appear in the main conversation.
            // The renderer routes subagent content into SubtaskCards via childSessionId
            // on stream events; the in-memory cache must not include them either.
            if (isSubagentMessage) {
              log.debug('Skipping subagent message from session.messages accumulation', {
                msgType,
                parentToolUseId: (sdkMessage as Record<string, unknown>).parent_tool_use_id
              })
            } else if (isToolResultOnly) {
              // Instead of creating an empty user message, merge tool_result
              // output/error into the preceding assistant message's tool_use parts.
              const toolResults = msgContent as {
                type: string
                tool_use_id?: string
                is_error?: boolean
                content?: string | { type: string; text?: string }[]
              }[]
              // Find the last assistant message without copying the array:
              // this runs on every tool_result and histories get long.
              let lastAssistant: Record<string, unknown> | undefined
              for (let i = session.messages.length - 1; i >= 0; i--) {
                const m = session.messages[i] as Record<string, unknown>
                if (m.role === 'assistant') {
                  lastAssistant = m
                  break
                }
              }
              if (lastAssistant) {
                const parts = lastAssistant.parts as Record<string, unknown>[] | undefined
                if (Array.isArray(parts)) {
                  for (const tr of toolResults) {
                    if (tr.type !== 'tool_result' || !tr.tool_use_id) continue
                    let output: string | undefined
                    if (typeof tr.content === 'string') {
                      output = tr.content
                    } else if (Array.isArray(tr.content)) {
                      output = tr.content
                        .filter((c) => c.type === 'text')
                        .map((c) => c.text ?? '')
                        .join('\n')
                    }
                    const toolPart = parts.find(
                      (p) =>
                        p.type === 'tool_use' &&
                        (p.toolUse as Record<string, unknown> | undefined)?.id === tr.tool_use_id
                    )
                    // Keep the stored copy in sync with what the renderer shows:
                    // a broken permission round-trip is a stop, not a failure.
                    let isError = !!tr.is_error
                    if (isError && isPermissionAbortArtifact(output)) {
                      isError = false
                      output = STOPPED_TOOL_OUTPUT
                    }
                    if (toolPart) {
                      const tu = toolPart.toolUse as Record<string, unknown>
                      tu.output = output
                      tu.error = isError ? output : undefined
                      tu.status = isError ? 'error' : 'success'
                      log.debug('TOOL_LIFECYCLE: merged tool_result into assistant tool_use', {
                        toolId: tr.tool_use_id,
                        isError,
                        hasOutput: !!output
                      })
                    }
                  }
                }
              }
            } else {
              const translated = translateEntry(
                {
                  type: msgType,
                  uuid: sdkMsg.uuid as string | undefined,
                  timestamp: new Date().toISOString(),
                  message: sdkMsg.message as
                    | {
                        role?: string
                        content?: { type: string; [key: string]: unknown }[] | string
                      }
                    | undefined,
                  isSidechain: false
                },
                session.messages.length
              )
              if (translated) {
                const isUserMessage = msgType === 'user'
                const translatedContent = (translated as Record<string, unknown>).content
                let optimisticIndex = -1

                if (isUserMessage && typeof translatedContent === 'string') {
                  for (let i = session.messages.length - 1; i >= 0; i--) {
                    const candidate = session.messages[i] as Record<string, unknown>
                    if (
                      candidate.role === 'user' &&
                      typeof candidate.id === 'string' &&
                      candidate.id.startsWith('user-') &&
                      (candidate.echoText !== undefined
                        ? candidate.echoText === translatedContent
                        : candidate.content === translatedContent)
                    ) {
                      optimisticIndex = i
                      break
                    }
                  }
                }

                if (optimisticIndex >= 0) {
                  // The echo has the attachments but not their names: keep the
                  // names the user attached them with.
                  const placeholderFiles = (
                    (session.messages[optimisticIndex] as Record<string, unknown>).parts as
                      | Array<Record<string, unknown>>
                      | undefined
                  )?.filter((part) => part.type === 'file')
                  const echoFiles = (
                    (translated as Record<string, unknown>).parts as Array<Record<string, unknown>>
                  ).filter((part) => part.type === 'file')
                  echoFiles.forEach((part, index) => {
                    const name = placeholderFiles?.[index]?.filename
                    if (typeof name === 'string') part.filename = name
                  })
                  session.messages[optimisticIndex] = translated
                } else {
                  session.messages.push(translated)
                }
              }
            }
          }

          // Emit normalized event
          this.emitSdkMessage(
            session.hiveSessionId,
            sdkMessage,
            messageIndex,
            session.toolNames,
            hasStreamedContent
          )
          messageIndex++

          // Reset streaming flag after each result so the next message sequence
          // (e.g. a tool result following a streamed LLM response) gets fresh tracking.
          // Without this, a single stream_event early in the loop would suppress
          // result-text emission for all subsequent non-streamed results.
          if (msgType === 'result') {
            hasStreamedContent = false
            this.closePromptInputWhenIdle(session)
          }
        }
      })
      session.subscription = subscription

      // abort() tears down on a timeout, so this finisher can still be awaiting the
      // old stream while a later prompt owns the session. Every side effect below
      // is gated on still being the current turn: otherwise it would emit idle for
      // the new turn and null out its query handle, leaving the next stop with
      // nothing to interrupt.
      const ownsSession = (): boolean => session.abortController === turnController

      const finishPromptInBackground = async () => {
        try {
          const subscriptionExit = await subscription.awaitDone()
          if (!ownsSession()) {
            log.info('Prompt: finisher superseded by a newer turn, skipping cleanup', {
              worktreePath,
              agentSessionId
            })
            return
          }
          session.subscription = null
          if (
            Exit.isFailure(subscriptionExit) &&
            !Cause.isInterruptedOnly(subscriptionExit.cause)
          ) {
            throw new Error(Cause.pretty(subscriptionExit.cause))
          }

          log.info('Prompt: async iteration loop finished', {
            totalMessages: messageIndex,
            aborted: turnController.signal.aborted
          })

          // Safety net: if the SDK exited without throwing but stderr was captured
          // and no meaningful messages were produced, forward the stderr as an error.
          // This handles cases where Claude exits with a bad code but the SDK
          // ends iteration normally instead of throwing.
          const stderrAfterLoop = session.stderrBuffer.join('').trim()

          if (stderrAfterLoop && messageIndex === 0 && !turnController.signal.aborted) {
            log.warn('Prompt: SDK exited silently with stderr and no messages', {
              worktreePath,
              agentSessionId,
              stderr: stderrAfterLoop
            })
            this.sendToRenderer('opencode:stream', {
              type: 'session.error',
              sessionId: session.hiveSessionId,
              data: { error: 'Claude exited unexpectedly', stderr: stderrAfterLoop }
            })
          }

          this.emitStatus(session.hiveSessionId, 'idle')
        } catch (error) {
          if (!ownsSession()) {
            log.info('Prompt: superseded finisher failed, not surfacing', {
              worktreePath,
              agentSessionId
            })
            return
          }
          const errorMessage = error instanceof Error ? error.message : String(error)
          const stderrOutput = session.stderrBuffer.join('').trim() || undefined

          // Capture any extra properties the SDK may attach to the error
          const errorExtras: Record<string, unknown> = {}
          if (error && typeof error === 'object') {
            for (const key of Object.getOwnPropertyNames(error)) {
              if (!['name', 'message', 'stack'].includes(key)) {
                errorExtras[key] = (error as Record<string, unknown>)[key]
              }
            }
          }

          // A stopped turn tears the stream down on purpose. Reporting that as a
          // session error paints a red banner over what the user just asked for.
          // The signal alone is proof: each prompt gets its own controller, so an
          // aborted one cannot be attributed to a later turn.
          const stoppedByUser = turnController.signal.aborted

          if (stoppedByUser) {
            log.info('Prompt: stream ended because the turn was stopped', {
              worktreePath,
              agentSessionId,
              error: errorMessage
            })
          } else {
            log.error(
              'Prompt streaming error',
              error instanceof Error ? error : new Error(errorMessage),
              {
                worktreePath,
                agentSessionId,
                error: errorMessage,
                stderr: stderrOutput,
                ...(Object.keys(errorExtras).length > 0 ? { errorExtras } : {})
              }
            )

            this.sendToRenderer('opencode:stream', {
              type: 'session.error',
              sessionId: session.hiveSessionId,
              data: { error: errorMessage, stderr: stderrOutput }
            })
          }
          this.emitStatus(session.hiveSessionId, 'idle')
        } finally {
          if (ownsSession()) {
            this.closePromptInput(session, 'turn finished')
            session.lastQuery = session.query
            session.query = null
          }
        }
      }

      void finishPromptInBackground()
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error)
      const stderrOutput = session.stderrBuffer.join('').trim() || undefined

      // Capture any extra properties the SDK may attach to the error
      const errorExtras: Record<string, unknown> = {}
      if (error && typeof error === 'object') {
        for (const key of Object.getOwnPropertyNames(error)) {
          if (!['name', 'message', 'stack'].includes(key)) {
            errorExtras[key] = (error as Record<string, unknown>)[key]
          }
        }
      }

      // Same reasoning as in finishPromptInBackground: a stop is not an error.
      const stoppedByUser = startedTurnController?.signal.aborted ?? false

      if (stoppedByUser) {
        log.info('Prompt: setup aborted because the turn was stopped', {
          worktreePath,
          agentSessionId,
          error: errorMessage
        })
      } else {
        log.error(
          'Prompt streaming error',
          error instanceof Error ? error : new Error(errorMessage),
          {
            worktreePath,
            agentSessionId,
            error: errorMessage,
            stderr: stderrOutput,
            ...(Object.keys(errorExtras).length > 0 ? { errorExtras } : {})
          }
        )

        this.sendToRenderer('opencode:stream', {
          type: 'session.error',
          sessionId: session.hiveSessionId,
          data: { error: errorMessage, stderr: stderrOutput }
        })
      }
      this.emitStatus(session.hiveSessionId, 'idle')
      this.closePromptInput(session, 'prompt failed to start')
      session.lastQuery = session.query
      session.query = null
      throw error
    }
  }

  /**
   * Reply to whatever the CLI is blocked on, and give those replies time to
   * reach it. They go out over stdin asynchronously, so tearing the stream down
   * first makes the CLI record "Tool permission request failed: AbortError:
   * Stream closed" for the tool call instead of the denial we sent.
   *
   * Always call this before teardownStream().
   */
  private async denyAndFlushPendingRequests(
    session: ClaudeSessionState,
    reason: string
  ): Promise<void> {
    const denied = this.denyPendingRequests(session, reason)
    if (denied === 0) return
    await new Promise((resolve) => setTimeout(resolve, ABORT_REPLY_FLUSH_MS))
  }

  /**
   * Close stdin and tear the message stream down. Bounded, because a wedged
   * child process must not block the caller: the stop button has to stay
   * responsive, and a superseding prompt has to reach sdk.query().
   *
   * Shared by both paths that end a turn.
   */
  private async teardownStream(session: ClaudeSessionState, reason: string): Promise<void> {
    this.closePromptInput(session, reason)

    const subscription = session.subscription
    if (!subscription) return

    const closed = await runBoundedAbortStep(() => subscription.abort())
    if (!closed) {
      log.warn('Stream teardown did not settle in time', {
        hiveSessionId: session.hiveSessionId,
        reason
      })
    }
    session.subscription = null
  }

  /**
   * Shut down the turn that is still holding this session, if any. Only a turn
   * whose background work outlived its result can still be here.
   *
   * Same shape as abort(): reply to pending requests, then tear the stream
   * down. It differs on purpose in two places. It skips the graceful interrupt,
   * because a prompt is waiting and this process is being closed outright
   * rather than asked to stop. And it hands ownership over first, which abort()
   * must not do.
   */
  private async retirePreviousTurn(session: ClaudeSessionState): Promise<void> {
    if (!session.promptInput && !session.query) return

    log.info('Prompt: retiring the previous turn before starting a new one', {
      hiveSessionId: session.hiveSessionId,
      liveBackgroundTasks: [...(session.liveBackgroundTasks ?? [])]
    })

    await this.denyAndFlushPendingRequests(session, 'superseded by a new prompt')

    // Hand ownership over before tearing anything down. The old finisher wakes
    // from the teardown below, and while it still holds this controller it
    // passes ownsSession(), so it would publish idle over the turn that is
    // starting and null out its query handle.
    const retiredController = session.abortController
    session.abortController = null
    retiredController?.abort()

    await this.teardownStream(session, 'new prompt started')

    if (session.query) {
      try {
        session.query.close()
      } catch {
        log.warn('Prompt: query.close() on the previous turn threw, ignoring', {
          hiveSessionId: session.hiveSessionId
        })
      }
      session.lastQuery = session.query
      session.query = null
    }
  }

  async abort(worktreePath: string, agentSessionId: string): Promise<boolean> {
    const session = this.getSession(worktreePath, agentSessionId)
    if (!session) {
      log.warn('Abort: session not found', { worktreePath, agentSessionId })
      return false
    }

    await this.denyAndFlushPendingRequests(session, 'abort')

    // Graceful interrupt first, while the stream is still alive. Every step is
    // bounded: a wedged child process must not keep the stop button spinning.
    const query = session.query
    if (query) {
      const interrupted = await runBoundedAbortStep(() => query.interrupt())
      if (!interrupted) {
        log.warn('Abort: query.interrupt() did not settle in time', {
          worktreePath,
          agentSessionId
        })
      }
    }

    if (session.abortController) {
      session.abortController.abort()
    }

    // The pending replies above are already flushed, so stdin can go. With it
    // still open the CLI would idle instead of exiting.
    await this.teardownStream(session, 'session aborted')

    session.query = null
    this.emitStatus(session.hiveSessionId, 'idle')
    return true
  }

  /**
   * Resolve every human-in-the-loop request this session is blocked on with a
   * denial and clear the matching UI state. Mirrors the abort-signal listeners
   * in `canUseTool`, but runs while the SDK transport is still open so the
   * replies actually reach the CLI. Returns how many requests were settled.
   */
  private denyPendingRequests(session: ClaudeSessionState, reason: string): number {
    let denied = 0

    if (session.pendingPlanApproval) {
      const { requestId, resolve } = session.pendingPlanApproval
      session.pendingPlanApproval = null
      this.pendingPlanSessions.delete(requestId)
      this.sendToRenderer('opencode:stream', {
        type: 'plan.resolved',
        sessionId: session.hiveSessionId,
        data: { approved: false, aborted: true }
      })
      log.info('Abort: rejecting pending plan approval', { requestId, reason })
      resolve({ approved: false })
      denied++
    }

    if (session.pendingQuestion) {
      const { requestId, resolve } = session.pendingQuestion
      session.pendingQuestion = null
      this.pendingQuestionSessions.delete(requestId)
      // question.rejected is what removes the prompt from the renderer's question
      // store. Without it the store keeps a stale question, the idle that follows
      // the abort counts as blocked, and the turn never finalizes.
      this.sendToRenderer('opencode:stream', {
        type: 'question.rejected',
        sessionId: session.hiveSessionId,
        data: { requestId, id: requestId }
      })
      log.info('Abort: rejecting pending question', { requestId, reason })
      resolve({ answers: [], rejected: true })
      denied++
    }

    for (const [requestId, pending] of [...this.pendingApprovals]) {
      if (pending.hiveSessionId !== session.hiveSessionId) continue
      this.pendingApprovals.delete(requestId)
      this.sendToRenderer('opencode:stream', {
        type: 'command.approval_replied',
        sessionId: pending.hiveSessionId,
        data: { requestId, id: requestId, approved: false }
      })
      log.info('Abort: denying pending command approval', { requestId, reason })
      pending.resolve({ approved: false })
      denied++
    }

    return denied
  }

  async getMessages(worktreePath: string, agentSessionId: string): Promise<unknown[]> {
    // First: check in-memory cache
    const session = this.getSession(worktreePath, agentSessionId)
    if (session && session.messages.length > 0) {
      // Called on every renderer refresh; keep it cheap (no per-message breakdown).
      log.debug('TOOL_LIFECYCLE: getMessages returning in-memory', {
        agentSessionId,
        count: session.messages.length
      })
      return session.messages
    }
    log.info('getMessages: no in-memory messages, falling back to transcript', {
      agentSessionId,
      sessionFound: !!session
    })
    // Fallback: read from JSONL transcript on disk
    const transcript = await readClaudeTranscript(worktreePath, agentSessionId)
    // Warm the in-memory cache so future calls (and prompt() hydration)
    // don't re-read from disk and always have the latest state.
    if (session && transcript.length > 0) {
      session.messages = [...transcript]
      log.info('getMessages: warmed in-memory cache from transcript', {
        agentSessionId,
        count: transcript.length
      })
    }
    return transcript
  }

  // ── Models ───────────────────────────────────────────────────────

  async getAvailableModels(): Promise<unknown> {
    return [
      {
        id: 'claude-code',
        name: 'Claude Code',
        models: Object.fromEntries(
          CLAUDE_MODELS.map((m) => [
            m.id,
            { id: m.id, name: m.name, limit: m.limit, variants: m.variants }
          ])
        )
      }
    ]
  }

  async getModelInfo(
    _worktreePath: string,
    modelId: string
  ): Promise<{
    id: string
    name: string
    limit: { context: number; input?: number; output: number }
  } | null> {
    const model = CLAUDE_MODELS.find((m) => m.id === modelId)
    if (!model) return null
    return { id: model.id, name: model.name, limit: model.limit }
  }

  setSelectedModel(model: { providerID: string; modelID: string; variant?: string }): void {
    this.selectedModel = model.modelID
    this.selectedVariant = model.variant
    log.info('Selected model set', { model: model.modelID, variant: model.variant })
  }

  clearSelectedModel(): void {
    this.selectedModel = undefined
    this.selectedVariant = undefined
    log.info('Selected model cleared')
  }

  // ── Session info ─────────────────────────────────────────────────

  async getSessionInfo(
    worktreePath: string,
    agentSessionId: string
  ): Promise<{
    revertMessageID: string | null
    revertDiff: string | null
  }> {
    const session = this.getSession(worktreePath, agentSessionId)
    return {
      revertMessageID: session?.revertMessageID ?? null,
      revertDiff: session?.revertDiff ?? null
    }
  }

  // ── Human-in-the-loop ────────────────────────────────────────────

  async questionReply(
    requestId: string,
    answers: string[][],
    _worktreePath?: string
  ): Promise<void> {
    const sessionKey = this.pendingQuestionSessions.get(requestId)
    if (!sessionKey) {
      throw new Error(`No pending question found for requestId: ${requestId}`)
    }

    const session = this.sessions.get(sessionKey)
    if (!session?.pendingQuestion || session.pendingQuestion.requestId !== requestId) {
      throw new Error(`Session pending question mismatch for requestId: ${requestId}`)
    }

    log.info('questionReply: resolving pending question', {
      requestId,
      hiveSessionId: session.hiveSessionId,
      answerCount: answers.length
    })

    // Resolve the blocked canUseTool Promise with the user's answers
    session.pendingQuestion.resolve({ answers })

    // Emit question.replied so the renderer removes the QuestionPrompt
    this.sendToRenderer('opencode:stream', {
      type: 'question.replied',
      sessionId: session.hiveSessionId,
      data: { requestId, id: requestId }
    })
  }

  async questionReject(requestId: string, _worktreePath?: string): Promise<void> {
    const sessionKey = this.pendingQuestionSessions.get(requestId)
    if (!sessionKey) {
      throw new Error(`No pending question found for requestId: ${requestId}`)
    }

    const session = this.sessions.get(sessionKey)
    if (!session?.pendingQuestion || session.pendingQuestion.requestId !== requestId) {
      throw new Error(`Session pending question mismatch for requestId: ${requestId}`)
    }

    log.info('questionReject: rejecting pending question', {
      requestId,
      hiveSessionId: session.hiveSessionId
    })

    // Resolve the blocked canUseTool Promise with rejection
    session.pendingQuestion.resolve({ answers: [], rejected: true })

    // Emit question.rejected so the renderer removes the QuestionPrompt
    this.sendToRenderer('opencode:stream', {
      type: 'question.rejected',
      sessionId: session.hiveSessionId,
      data: { requestId, id: requestId }
    })
  }

  async permissionReply(
    requestId: string,
    _decision: 'once' | 'always' | 'reject',
    _worktreePath?: string
  ): Promise<void> {
    // Claude Code handles permissions inline via the canUseTool callback
    // during prompt() streaming. There are no separate pending permission
    // requests to reply to — canUseTool auto-allows all non-question tools.
    log.warn('permissionReply: no-op for Claude Code (permissions handled via canUseTool)', {
      requestId
    })
  }

  async permissionList(_worktreePath?: string): Promise<unknown[]> {
    // Claude Code handles permissions inline via canUseTool during prompt()
    // streaming. There is no separate permission queue to list.
    return []
  }

  /** Check if a question requestId belongs to this implementer */
  hasPendingQuestion(requestId: string): boolean {
    return this.pendingQuestionSessions.has(requestId)
  }

  // ── Plan approval ───────────────────────────────────────────────

  /** Check if a plan requestId belongs to this implementer */
  hasPendingPlan(requestId: string): boolean {
    return this.pendingPlanSessions.has(requestId)
  }

  /** Check if a session (by hiveSessionId) has a pending plan */
  hasPendingPlanForSession(hiveSessionId: string): boolean {
    for (const session of this.sessions.values()) {
      if (session.hiveSessionId === hiveSessionId && session.pendingPlanApproval) {
        return true
      }
    }
    return false
  }

  /** Find a session state by hiveSessionId */
  findSessionByHiveId(hiveSessionId: string): ClaudeSessionState | undefined {
    for (const session of this.sessions.values()) {
      if (session.hiveSessionId === hiveSessionId) {
        return session
      }
    }
    return undefined
  }

  /** Find a session state by pending plan requestId */
  private findSessionByPendingPlanRequestId(requestId: string): ClaudeSessionState | undefined {
    const sessionKey = this.pendingPlanSessions.get(requestId)
    if (!sessionKey) return undefined
    return this.sessions.get(sessionKey)
  }

  /** Approve a pending plan — unblocks the SDK to continue implementation */
  async planApprove(
    _worktreePath: string,
    hiveSessionId: string,
    requestId?: string
  ): Promise<void> {
    // Prefer requestId routing (stable and specific) when available.
    // Fall back to hiveSessionId scan for compatibility.
    let session: ClaudeSessionState | undefined = requestId
      ? this.findSessionByPendingPlanRequestId(requestId)
      : undefined

    if (!session) {
      for (const s of this.sessions.values()) {
        if (s.hiveSessionId === hiveSessionId && s.pendingPlanApproval) {
          session = s
          break
        }
      }
    }

    if (!session || !session.pendingPlanApproval) {
      throw new Error(`planApprove: no pending plan for session: ${hiveSessionId}`)
    }

    log.info('planApprove: approving plan', {
      hiveSessionId,
      requestId: session.pendingPlanApproval.requestId
    })

    const resolvedRequestId = session.pendingPlanApproval.requestId

    // Resolve the blocked canUseTool Promise with approval
    session.pendingPlanApproval.resolve({ approved: true })
    session.pendingPlanApproval = null
    this.pendingPlanSessions.delete(resolvedRequestId)

    // Emit plan.resolved so the renderer clears the plan UI
    this.sendToRenderer('opencode:stream', {
      type: 'plan.resolved',
      sessionId: hiveSessionId,
      data: { approved: true }
    })
  }

  /** Reject a pending plan with user feedback — Claude will revise */
  async planReject(
    _worktreePath: string,
    hiveSessionId: string,
    feedback?: string,
    requestId?: string
  ): Promise<void> {
    // Prefer requestId routing (stable and specific) when available.
    let session: ClaudeSessionState | undefined = requestId
      ? this.findSessionByPendingPlanRequestId(requestId)
      : undefined

    if (!session) {
      for (const s of this.sessions.values()) {
        if (s.hiveSessionId === hiveSessionId && s.pendingPlanApproval) {
          session = s
          break
        }
      }
    }

    if (!session || !session.pendingPlanApproval) {
      throw new Error(`planReject: no pending plan for session: ${hiveSessionId}`)
    }

    log.info('planReject: rejecting plan with feedback', {
      hiveSessionId,
      requestId: session.pendingPlanApproval.requestId,
      hasFeedback: !!feedback
    })

    const resolvedRequestId = session.pendingPlanApproval.requestId

    // Resolve the blocked canUseTool Promise with rejection + feedback
    session.pendingPlanApproval.resolve({ approved: false, feedback })
    session.pendingPlanApproval = null
    this.pendingPlanSessions.delete(resolvedRequestId)

    // Emit plan.resolved so the renderer clears the plan UI
    this.sendToRenderer('opencode:stream', {
      type: 'plan.resolved',
      sessionId: hiveSessionId,
      data: { approved: false, feedback }
    })
  }

  // ── Undo/Redo ────────────────────────────────────────────────────

  async undo(
    worktreePath: string,
    agentSessionId: string,
    _hiveSessionId: string
  ): Promise<{ revertMessageID: string; restoredPrompt: string; revertDiff: string | null }> {
    const session = this.getSession(worktreePath, agentSessionId)
    if (!session) {
      throw new Error(`Undo failed: session not found for ${worktreePath} / ${agentSessionId}`)
    }

    if (session.checkpoints.size === 0) {
      throw new Error('Nothing to undo')
    }

    // Find the current revert boundary's checkpoint index (if any).
    // Use revertCheckpointUuid (SDK UUID) directly against checkpoints map
    // to avoid roundabout hive-side ID lookups that can fail when IDs diverge.
    const currentBoundaryCheckpointIdx = session.revertCheckpointUuid
      ? (session.checkpoints.get(session.revertCheckpointUuid) ?? null)
      : null

    // Walk checkpoints in reverse order (by checkpoint counter, descending)
    // to find the last user message UUID BEFORE the current revert boundary.
    // After finding the undo target, also locate the checkpoint immediately
    // before it — used as context for the fork boundary on the next prompt().
    const sortedCheckpoints = [...session.checkpoints.entries()].sort(
      ([, idxA], [, idxB]) => idxB - idxA
    )

    let targetUuid: string | null = null
    let targetCheckpointIdx: number | null = null
    let targetMessage: Record<string, unknown> | undefined
    let previousCheckpointUuid: string | null = null
    let foundTarget = false
    for (const [uuid, msgIndex] of sortedCheckpoints) {
      // Skip checkpoints at or after the current boundary
      if (currentBoundaryCheckpointIdx !== null && msgIndex >= currentBoundaryCheckpointIdx) {
        continue
      }

      // Ignore UUIDs that don't map to a real rendered user message.
      // This filters out tool_result-only user messages that can carry UUIDs
      // but are not reliable file rewind checkpoints.
      const candidateMessage = this.findMessageByUuid(session, uuid)
      if (!candidateMessage || candidateMessage.role !== 'user') {
        continue
      }

      if (!foundTarget) {
        targetUuid = uuid
        targetCheckpointIdx = msgIndex
        targetMessage = candidateMessage
        foundTarget = true
      } else {
        // This is the checkpoint BEFORE the target — the one we keep.
        previousCheckpointUuid = uuid
        break
      }
    }

    if (!targetUuid || targetCheckpointIdx === null || !targetMessage) {
      throw new Error('Nothing to undo')
    }

    let rawRewindResult: void | RewindFilesResult | undefined
    let usedConversationOnlyFallback = false

    try {
      // During an active stream, rewind on the live query transport.
      if (session.query) {
        if (!session.query.rewindFiles) {
          throw new Error('Cannot undo: SDK query does not support rewindFiles')
        }
        rawRewindResult = await session.query.rewindFiles(targetUuid)
      } else {
        // After stream completion, the previous transport is closed.
        // Resume with an empty prompt and rewind on the new query.
        rawRewindResult = await this.rewindWithResumedQuery(session, targetUuid)
      }
    } catch (error) {
      if (!this.isNoFileCheckpointFoundError(error)) {
        throw error
      }

      // Fallback path: conversation-only rewind boundary.
      // We cannot restore files for this UUID, but we can still continue the
      // session from this checkpoint on the next prompt.
      usedConversationOnlyFallback = true
      log.info('Undo: falling back to conversation-only checkpoint boundary', {
        worktreePath,
        agentSessionId,
        targetUuid,
        previousCheckpointUuid
      })
    }

    const rewindResult = usedConversationOnlyFallback
      ? null
      : this.normalizeRewindResult(rawRewindResult)
    if (rewindResult?.canRewind === false) {
      throw new Error(rewindResult.error ?? 'Cannot rewind to this point')
    }

    // Build a diff summary string
    const diffParts: string[] = []
    if (rewindResult?.filesChanged && rewindResult.filesChanged.length > 0) {
      diffParts.push(`${rewindResult.filesChanged.length} file(s) changed`)
    }
    if (rewindResult?.insertions) {
      diffParts.push(`+${rewindResult.insertions}`)
    }
    if (rewindResult?.deletions) {
      diffParts.push(`-${rewindResult.deletions}`)
    }
    const revertDiff = diffParts.length > 0 ? diffParts.join(', ') : null

    const restoredPrompt = this.extractPromptFromMessage(targetMessage)

    // Use the hive-side message ID, or fall back to the SDK UUID
    const revertMessageID = (targetMessage?.id as string) ?? targetUuid

    // Update session revert state
    session.revertMessageID = revertMessageID
    session.revertCheckpointUuid = targetUuid
    session.revertDiff = revertDiff

    // Don't splice in-memory messages or delete checkpoints during undo.
    // The SDK's JSONL is append-only with parentUuid branching; the fork
    // on next prompt() creates a new branch and the messages array will be
    // cleared at that point.  Leaving messages intact lets getMessages()
    // continue to work (the renderer's visibleMessages filter handles
    // hiding the reverted tail via revertMessageID).

    // Signal the next prompt() to use forkSession: true + resumeSessionAt.
    //
    // forkSession tells the SDK to create a new conversation branch.
    // resumeSessionAt tells the SDK to load history only up to a specific
    // assistant message, so the fork's context excludes both the undone
    // messages AND the throwaway entries from rewindWithResumedQuery().
    //
    // We need the assistant message UUID immediately preceding the target
    // user message — that's the last "good" assistant response.
    //
    // When undoing the very first prompt (no previous checkpoint exists),
    // we de-materialize the session so the next prompt() starts a completely
    // fresh SDK conversation instead of resuming the old one.  No fork is
    // needed in that case since there's nothing to fork from.
    if (previousCheckpointUuid) {
      session.pendingFork = true

      // Find the assistant UUID preceding the undo target in session.messages.
      // Walk backward from the target to find the nearest assistant message.
      const targetMsgIndex = session.messages.findIndex(
        (m) => (m as Record<string, unknown>).id === targetUuid
      )
      let precedingAssistantUuid: string | null = null
      if (targetMsgIndex > 0) {
        for (let i = targetMsgIndex - 1; i >= 0; i--) {
          const msg = session.messages[i] as Record<string, unknown>
          if (
            msg.role === 'assistant' &&
            typeof msg.id === 'string' &&
            !msg.id.startsWith('user-')
          ) {
            precedingAssistantUuid = msg.id
            break
          }
        }
      }
      session.pendingResumeSessionAt = precedingAssistantUuid
      log.info('Undo: set pendingResumeSessionAt', {
        precedingAssistantUuid,
        targetUuid,
        targetMsgIndex
      })
    } else {
      // Undoing the very first prompt — nothing before it to resume to.
      // Clear materialisation so the next prompt() starts a fresh session.
      session.pendingFork = false
      session.pendingResumeSessionAt = null
      session.materialized = false
      log.info('Undo: de-materialized session (undoing first prompt)', {
        oldClaudeSessionId: session.claudeSessionId
      })
    }

    log.info('Undo: rewindFiles succeeded', {
      worktreePath,
      agentSessionId,
      targetUuid,
      targetCheckpointIdx,
      revertMessageID,
      pendingFork: session.pendingFork,
      previousCheckpointUuid,
      messagesRemaining: session.messages.length,
      checkpointsRemaining: session.checkpoints.size,
      filesChanged: rewindResult?.filesChanged?.length ?? 0
    })

    return { revertMessageID, restoredPrompt, revertDiff }
  }

  async redo(
    _worktreePath: string,
    _agentSessionId: string,
    _hiveSessionId: string
  ): Promise<unknown> {
    throw new Error('Redo is not supported for Claude Code sessions')
  }

  // ── Commands ─────────────────────────────────────────────────────

  private toHiveCommandFormat(cmd: { name: string; description: string; argumentHint: string }) {
    return {
      name: cmd.name,
      description: cmd.description || undefined,
      template: `/${cmd.name}${cmd.argumentHint ? ' ' + cmd.argumentHint : ''}`
    }
  }

  async listCommands(worktreePath: string): Promise<unknown[]> {
    // 1. Check in-memory cache (populated after SDK init in current session)
    const cached = this.cachedSlashCommands.get(worktreePath)
    if (cached?.length) {
      const commands = cached.map((cmd) => this.toHiveCommandFormat(cmd))
      // Sync DB so removed commands are pruned from the persisted cache
      this.persistCommandsToDb(worktreePath, commands)
      return commands
    }

    // 2. Fallback: load from DB (persisted from a previous session)
    if (this.dbService) {
      try {
        const dbKey = `slash_commands:${worktreePath}`
        const json = this.dbService.getSetting(dbKey)
        if (json) {
          const commands = JSON.parse(json) as unknown[]
          if (Array.isArray(commands) && commands.length > 0) {
            log.info('listCommands: loaded from DB cache', {
              worktreePath,
              count: commands.length
            })
            return commands
          }
        }
      } catch (err) {
        log.warn('listCommands: DB cache read failed', {
          error: err instanceof Error ? err.message : String(err)
        })
      }
    }

    // 3. Nothing cached yet (no prompt has run in this worktree): ask the CLI
    // directly, so a brand-new session can list skills before its first message.
    const probed = await this.probeSlashCommands(worktreePath)
    if (probed.length > 0) {
      // A real turn may have cached a fresher list while the probe ran.
      if (!this.cachedSlashCommands.get(worktreePath)?.length) {
        this.cachedSlashCommands.set(worktreePath, probed)
        this.persistCommandsToDb(worktreePath)
      }
      return this.cachedSlashCommands.get(worktreePath)!.map((cmd) => this.toHiveCommandFormat(cmd))
    }

    log.info('listCommands: no cached commands', { worktreePath })
    return []
  }

  /**
   * Start a throwaway CLI in streaming-input mode and read its command list.
   * The CLI initializes (loading skills, commands and plugins) without any
   * prompt, so this costs no API tokens. One probe per worktree at a time.
   */
  private probeSlashCommands(
    worktreePath: string
  ): Promise<Array<{ name: string; description: string; argumentHint: string }>> {
    const running = this.slashCommandProbes.get(worktreePath)
    if (running) return running

    const probe = (async () => {
      const abortController = new AbortController()
      // Never yields: keeps stdin open so the CLI waits instead of exiting, and
      // finishes once the probe is aborted.
      const aborted = new Promise<IteratorResult<never, void>>((resolve) =>
        abortController.signal.addEventListener(
          'abort',
          () => resolve({ done: true, value: undefined }),
          { once: true }
        )
      )
      const idleInput: AsyncIterable<never> = {
        [Symbol.asyncIterator]: () => ({ next: () => aborted })
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      let probeQuery: ClaudeQuery | undefined
      try {
        const sdk = await loadClaudeSDK()
        probeQuery = sdk.query({
          prompt: idleInput as never,
          options: {
            cwd: worktreePath,
            abortController,
            settingSources: ['user', 'project', 'local'],
            env: {
              ...process.env,
              ...getUserEnvironmentVariables(this.dbService),
              ...getClaudeApiProxyEnv()
            },
            ...(this.claudeBinaryPath ? { pathToClaudeCodeExecutable: this.claudeBinaryPath } : {})
          }
        }) as unknown as ClaudeQuery
        if (!probeQuery.supportedCommands) return []
        const commands = await Promise.race([
          probeQuery.supportedCommands(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('timed out')), 30_000)
          })
        ])
        log.info('listCommands: probed CLI for slash commands', {
          worktreePath,
          count: commands?.length ?? 0
        })
        return commands ?? []
      } catch (err) {
        log.warn('listCommands: slash command probe failed', {
          worktreePath,
          error: err instanceof Error ? err.message : String(err)
        })
        return []
      } finally {
        if (timer) clearTimeout(timer)
        abortController.abort()
        try {
          probeQuery?.close()
        } catch {
          // Already closed
        }
      }
    })().finally(() => this.slashCommandProbes.delete(worktreePath))

    this.slashCommandProbes.set(worktreePath, probe)
    return probe
  }

  private persistCommandsToDb(worktreePath: string, commands?: unknown[]): void {
    if (!this.dbService) return

    // If no pre-mapped commands provided, map from the in-memory cache
    if (!commands) {
      const cached = this.cachedSlashCommands.get(worktreePath)
      if (!cached?.length) return
      commands = cached.map((cmd) => this.toHiveCommandFormat(cmd))
    }

    try {
      const dbKey = `slash_commands:${worktreePath}`
      this.dbService.setSetting(dbKey, JSON.stringify(commands))
      log.info('persistCommandsToDb: saved to DB', {
        worktreePath,
        count: commands.length
      })
    } catch (err) {
      log.warn('persistCommandsToDb: failed', {
        error: err instanceof Error ? err.message : String(err)
      })
    }
  }

  async sendCommand(
    worktreePath: string,
    agentSessionId: string,
    command: string,
    args?: string
  ): Promise<void> {
    // Translate slash command into a prompt message. The Claude CLI
    // subprocess parses slash command prefixes from prompt text.
    const prompt = args ? `/${command} ${args}` : `/${command}`
    log.info('sendCommand: dispatching as prompt', {
      worktreePath,
      agentSessionId,
      command,
      hasArgs: !!args
    })
    await this.prompt(worktreePath, agentSessionId, prompt)
  }

  // ── Session management ───────────────────────────────────────────

  async renameSession(_worktreePath: string, agentSessionId: string, name: string): Promise<void> {
    // The Claude SDK has no session rename API. Session titles are stored
    // in Hive's local DB only. Find the session and update via dbService.
    if (!this.dbService) {
      log.warn('renameSession: no dbService available', { agentSessionId })
      return
    }

    // Find the hive session ID from our session map
    let hiveSessionId: string | null = null
    for (const session of this.sessions.values()) {
      if (session.claudeSessionId === agentSessionId) {
        hiveSessionId = session.hiveSessionId
        break
      }
    }

    if (!hiveSessionId) {
      log.warn('renameSession: session not found in active map', { agentSessionId })
      return
    }

    try {
      this.dbService.updateSession(hiveSessionId, { name })
      log.info('renameSession: updated title in DB', { hiveSessionId, name })
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err))
      log.error('renameSession: failed to update title', error, { hiveSessionId })
    }
  }

  // ── Title generation ────────────────────────────────────────────

  /**
   * Asynchronously generate a session title via Agent SDK with Haiku.
   * On success: updates DB, notifies renderer, and auto-renames branch if applicable.
   * Fire-and-forget — errors are logged and swallowed.
   */
  private async handleTitleGeneration(
    session: ClaudeSessionState,
    userMessage: string
  ): Promise<void> {
    try {
      log.info('handleTitleGeneration: starting', {
        hiveSessionId: session.hiveSessionId,
        claudeBinaryPath: this.claudeBinaryPath,
        messagePreview: userMessage.slice(0, 80)
      })
      const title = await generateSessionTitle(userMessage, this.claudeBinaryPath)
      log.info('handleTitleGeneration: generateSessionTitle returned', {
        hiveSessionId: session.hiveSessionId,
        title
      })
      if (!title) return

      // 1. Update session name in DB
      if (this.dbService) {
        this.dbService.updateSession(session.hiveSessionId, { name: title })
        log.info('handleTitleGeneration: updated DB', {
          hiveSessionId: session.hiveSessionId,
          title
        })
      }

      // 2. Notify renderer with session.updated event (same format as OpenCode)
      // The renderer's SessionView.tsx and useOpenCodeGlobalListener.ts both
      // read: event.data?.info?.title || event.data?.title
      log.info('handleTitleGeneration: sending session.updated to renderer', {
        hiveSessionId: session.hiveSessionId,
        title
      })
      this.sendToRenderer('opencode:stream', {
        type: 'session.updated',
        sessionId: session.hiveSessionId,
        data: {
          title,
          info: { title }
        }
      })

      // 3. Auto-rename branch for the session's direct worktree
      if (!this.dbService) return
      const worktree = this.dbService.getWorktreeBySessionId(session.hiveSessionId)
      if (worktree && !worktree.branch_renamed) {
        try {
          const result = await autoRenameWorktreeBranch({
            worktreeId: worktree.id,
            worktreePath: worktree.path,
            currentBranchName: worktree.branch_name,
            sessionTitle: title,
            db: this.dbService
          })
          if (result.renamed) {
            this.sendToRenderer(WORKTREE_BRANCH_RENAMED_CHANNEL, {
              worktreeId: worktree.id,
              newBranch: result.newBranch,
              worktreePath: worktree.path,
              oldBranch: result.oldBranch,
              projectId: result.projectId
            })
            log.info('handleTitleGeneration: auto-renamed branch', {
              oldBranch: worktree.branch_name,
              newBranch: result.newBranch
            })
          } else if (result.error) {
            log.warn('handleTitleGeneration: rename failed', { error: result.error })
          }
        } catch (err) {
          if (this.dbService) {
            this.dbService.updateWorktree(worktree.id, { branch_renamed: 1 })
          }
          log.warn('handleTitleGeneration: branch rename error', { err })
        }
      }

      // 4. Auto-rename branches for all connection member worktrees
      if (this.dbService) {
        const dbSession = this.dbService.getSession(session.hiveSessionId)
        if (dbSession?.connection_id) {
          const connection = this.dbService.getConnection(dbSession.connection_id)
          if (connection) {
            for (const member of connection.members) {
              if (worktree && member.worktree_id === worktree.id) continue
              try {
                const memberWorktree = this.dbService.getWorktree(member.worktree_id)
                if (!memberWorktree || memberWorktree.branch_renamed) continue

                const result = await autoRenameWorktreeBranch({
                  worktreeId: memberWorktree.id,
                  worktreePath: memberWorktree.path,
                  currentBranchName: memberWorktree.branch_name,
                  sessionTitle: title,
                  db: this.dbService
                })
                if (result.renamed) {
                  this.sendToRenderer(WORKTREE_BRANCH_RENAMED_CHANNEL, {
                    worktreeId: memberWorktree.id,
                    newBranch: result.newBranch,
                    worktreePath: memberWorktree.path,
                    oldBranch: result.oldBranch,
                    projectId: result.projectId
                  })
                  log.info('handleTitleGeneration: auto-renamed connection member', {
                    connectionId: dbSession.connection_id,
                    worktreeId: memberWorktree.id,
                    oldBranch: memberWorktree.branch_name,
                    newBranch: result.newBranch
                  })
                } else if (result.error) {
                  log.warn('handleTitleGeneration: connection member rename failed', {
                    connectionId: dbSession.connection_id,
                    worktreeId: memberWorktree.id,
                    error: result.error
                  })
                }
              } catch (err) {
                log.warn('handleTitleGeneration: connection member rename error', {
                  worktreeId: member.worktree_id,
                  err
                })
              }
            }
          }
        }
      }
    } catch (err) {
      log.warn('handleTitleGeneration: unexpected error', {
        error: err instanceof Error ? err.message : String(err)
      })
    }
  }

  // ── Internal helpers ─────────────────────────────────────────────

  /**
   * Handles ExitPlanMode tool invocation from the SDK.
   * Blocks execution with a Promise that waits for user approval/rejection
   * via the plan approval IPC handlers. If approved, allows the tool to proceed
   * (SDK exits plan mode and continues with implementation). If rejected,
   * denies the tool with feedback so Claude revises the plan.
   */
  private async handleExitPlanMode(
    session: ClaudeSessionState,
    input: Record<string, unknown>,
    options: { signal: AbortSignal; toolUseID: string; [key: string]: unknown }
  ): Promise<
    | { behavior: 'allow'; updatedInput?: Record<string, unknown> }
    | { behavior: 'deny'; message: string }
  > {
    const requestId = `plan-${Date.now()}-${randomUUID().slice(0, 8)}`
    const toolUseID = options.toolUseID

    log.info('canUseTool: ExitPlanMode intercepted', {
      hiveSessionId: session.hiveSessionId,
      requestId,
      toolUseID,
      inputKeys: Object.keys(input).join(',')
    })

    // Track this pending plan for IPC routing
    const sessionKey = this.getSessionKey(session.worktreePath, session.claudeSessionId)
    this.pendingPlanSessions.set(requestId, sessionKey)

    let cancelHeadlessTimeout: () => void = () => {}

    // Block execution with a Promise that waits for user response
    const userResponse = await new Promise<{ approved: boolean; feedback?: string }>((resolve) => {
      session.pendingPlanApproval = { requestId, resolve }

      // Emit plan.ready event to renderer — include plan content from tool input
      // The renderer reads data.id, data.plan, data.toolUseID
      const planContent =
        typeof input.plan === 'string'
          ? input.plan
          : input.plan !== undefined
            ? JSON.stringify(input.plan, null, 2)
            : ''

      this.sendToRenderer('opencode:stream', {
        type: 'plan.ready',
        sessionId: session.hiveSessionId,
        data: {
          id: requestId,
          plan: planContent,
          toolUseID
        }
      })

      log.info('canUseTool: emitted plan.ready, waiting for approval', {
        requestId,
        hiveSessionId: session.hiveSessionId
      })

      this.maybeNotifyUserFeedbackNeeded(session.hiveSessionId, 'permission')

      // If the session is aborted while waiting, auto-reject and notify renderer
      const onAbort = (): void => {
        if (session.pendingPlanApproval?.requestId === requestId) {
          log.info('canUseTool: session aborted while plan pending, auto-rejecting', { requestId })
          session.pendingPlanApproval = null
          this.pendingPlanSessions.delete(requestId)
          // Notify renderer to clear stale pending plan UI
          this.sendToRenderer('opencode:stream', {
            type: 'plan.resolved',
            sessionId: session.hiveSessionId,
            data: { approved: false, aborted: true }
          })
          resolve({ approved: false })
        }
      }
      options.signal.addEventListener('abort', onAbort, { once: true })

      cancelHeadlessTimeout = this.armHeadlessInteractionTimeout(
        session,
        'plan approval',
        requestId,
        () => {
          if (session.pendingPlanApproval?.requestId !== requestId) return
          session.pendingPlanApproval = null
          this.pendingPlanSessions.delete(requestId)
          this.sendToRenderer('opencode:stream', {
            type: 'plan.resolved',
            sessionId: session.hiveSessionId,
            data: { approved: false, aborted: true }
          })
          resolve({ approved: false, feedback: headlessTimeoutMessage('plan approval') })
        }
      )
    })
    cancelHeadlessTimeout()

    // Clean up tracking state
    session.pendingPlanApproval = null
    this.pendingPlanSessions.delete(requestId)

    if (userResponse.approved) {
      log.info('canUseTool: ExitPlanMode approved by user', { requestId })
      return { behavior: 'allow' as const, updatedInput: input }
    }

    log.info('canUseTool: ExitPlanMode rejected by user', {
      requestId,
      hasFeedback: !!userResponse.feedback
    })
    return {
      behavior: 'deny' as const,
      message: userResponse.feedback || 'The user rejected the plan. Please revise.'
    }
  }

  /**
   * Creates a canUseTool callback for the Claude Agent SDK.
   * Intercepts AskUserQuestion and ExitPlanMode to block execution and wait
   * for user input, translating between the SDK format and Hive's event format.
   */
  private createCanUseToolCallback(
    session: ClaudeSessionState
  ): (
    toolName: string,
    input: Record<string, unknown>,
    options: { signal: AbortSignal; toolUseID: string; [key: string]: unknown }
  ) => Promise<
    | { behavior: 'allow'; updatedInput?: Record<string, unknown> }
    | { behavior: 'deny'; message: string }
  > {
    return async (toolName, input, options) => {
      // A decision request proves the CLI is working, so never close stdin
      // from under it: the answer travels back over that same stdin.
      this.holdPromptInputOpen(session, `permission request for ${toolName}`)

      // Handle ExitPlanMode — blocks until user approves or rejects the plan
      if (toolName === 'ExitPlanMode') {
        return this.handleExitPlanMode(session, input, options)
      }

      // Handle AskUserQuestion (intercept and block for user response)
      if (toolName === 'AskUserQuestion') {
        // Continue to existing AskUserQuestion handling below...
      } else {
        // Process-kill guard (same rule the CLI sessions get through the
        // PreToolUse hook): a `pkill -f chrome` / `killall Electron` would
        // take this app and every other Electron app down with it.
        if ((toolName === 'Bash' || toolName === 'Monitor') && typeof input.command === 'string') {
          const denial = evaluateProcessKillCommand(input.command, getProtectedProcesses())
          if (denial) {
            log.warn('Blocked a process-wide kill from an SDK session', {
              toolName,
              offender: denial.offender,
              victim: denial.victim?.label ?? 'every process',
              sessionId: session.hiveSessionId
            })
            return { behavior: 'deny' as const, message: denial.reason }
          }
        }

        // For all other tools, evaluate against command filter
        const commandStr = this.commandFilterService.formatCommandString(toolName, input)
        log.info('SECURITY CHECK: Evaluating tool use', {
          toolName,
          commandStr,
          sessionId: session.hiveSessionId
        })

        const settings = await this.getCommandFilterSettings()
        const action = this.commandFilterService.evaluateToolUse(toolName, input, settings)

        log.info('SECURITY CHECK: Evaluation result', {
          toolName,
          commandStr,
          action,
          enabled: settings.enabled,
          defaultBehavior: settings.defaultBehavior,
          sessionId: session.hiveSessionId
        })

        if (action === 'allow') {
          log.info('SECURITY CHECK: Tool allowed', { toolName, commandStr })
          return { behavior: 'allow' as const, updatedInput: input }
        }

        if (action === 'block') {
          log.info('SECURITY CHECK: Tool blocked by command filter', {
            toolName,
            commandStr,
            sessionId: session.hiveSessionId
          })
          return {
            behavior: 'deny' as const,
            message: `Command blocked by security policy: ${commandStr}`
          }
        }

        // action === 'ask' - show approval prompt
        log.info('SECURITY CHECK: Requesting user approval', {
          toolName,
          commandStr,
          sessionId: session.hiveSessionId
        })
        return this.handleCommandApproval(session, toolName, input, options)
      }

      // Continue with AskUserQuestion handling (existing code below)...

      const requestId = `askuser-${Date.now()}-${randomUUID().slice(0, 8)}`
      const toolUseID = options.toolUseID

      log.info('canUseTool: AskUserQuestion intercepted', {
        hiveSessionId: session.hiveSessionId,
        requestId,
        toolUseID,
        questionCount: (input.questions as unknown[])?.length ?? 0
      })

      // Translate SDK AskUserQuestionInput to Hive QuestionRequest format
      const sdkQuestions = input.questions as Array<{
        question: string
        header: string
        options: Array<{ label: string; description: string }>
        multiSelect?: boolean
      }>

      const questionRequest = {
        id: requestId,
        sessionID: session.hiveSessionId,
        questions: sdkQuestions.map((q) => ({
          question: q.question,
          header: q.header,
          options: q.options,
          multiple: q.multiSelect ?? false,
          custom: true // SDK says "Other" option is auto-provided by client
        })),
        tool: { messageID: `msg-${Date.now()}`, callID: toolUseID }
      }

      // Track this pending question for IPC routing
      const sessionKey = this.getSessionKey(session.worktreePath, session.claudeSessionId)
      this.pendingQuestionSessions.set(requestId, sessionKey)

      let cancelHeadlessTimeout: () => void = () => {}

      // Block execution with a Promise that waits for user response
      const userResponse = await new Promise<{
        answers: string[][]
        rejected?: boolean
        timedOut?: boolean
      }>((resolve) => {
        session.pendingQuestion = {
          requestId,
          questions: sdkQuestions.map((q) => ({ question: q.question, header: q.header })),
          resolve
        }

        // Emit question.asked event to renderer (matches OpenCode event format)
        this.sendToRenderer('opencode:stream', {
          type: 'question.asked',
          sessionId: session.hiveSessionId,
          data: questionRequest
        })

        log.info('canUseTool: emitted question.asked, waiting for response', {
          requestId,
          hiveSessionId: session.hiveSessionId
        })

        this.maybeNotifyUserFeedbackNeeded(session.hiveSessionId, 'question')

        // If the session is aborted while waiting, auto-reject
        const onAbort = (): void => {
          if (session.pendingQuestion?.requestId === requestId) {
            log.info('canUseTool: session aborted while question pending, auto-rejecting', {
              requestId
            })
            session.pendingQuestion = null
            this.pendingQuestionSessions.delete(requestId)
            resolve({ answers: [], rejected: true })
          }
        }
        options.signal.addEventListener('abort', onAbort, { once: true })

        cancelHeadlessTimeout = this.armHeadlessInteractionTimeout(
          session,
          'question',
          requestId,
          () => {
            if (session.pendingQuestion?.requestId !== requestId) return
            session.pendingQuestion = null
            this.pendingQuestionSessions.delete(requestId)
            // question.rejected is what drops the prompt from the renderer's
            // question store. Without it a late-arriving client still sees the
            // question, answering it fails, and the session stays blocked.
            this.sendToRenderer('opencode:stream', {
              type: 'question.rejected',
              sessionId: session.hiveSessionId,
              data: { requestId, id: requestId }
            })
            resolve({ answers: [], timedOut: true })
          }
        )
      })
      cancelHeadlessTimeout()

      // Clean up tracking state
      session.pendingQuestion = null
      this.pendingQuestionSessions.delete(requestId)

      if (userResponse.timedOut) {
        return { behavior: 'deny' as const, message: headlessTimeoutMessage('question') }
      }

      if (userResponse.rejected) {
        log.info('canUseTool: AskUserQuestion rejected by user', { requestId })
        return {
          behavior: 'deny' as const,
          message: 'The user dismissed the question without answering.'
        }
      }

      // Translate Hive string[][] answers back to SDK Record<string, string> format
      // The SDK expects { answers: { "question text": "selected label(s)" } }
      const sdkAnswers: Record<string, string> = {}
      sdkQuestions.forEach((q, i) => {
        const selected = userResponse.answers[i] || []
        sdkAnswers[q.question] = selected.join(', ')
      })

      log.info('canUseTool: AskUserQuestion answered', {
        requestId,
        answerCount: Object.keys(sdkAnswers).length
      })

      return {
        behavior: 'allow' as const,
        updatedInput: { ...input, answers: sdkAnswers }
      }
    }
  }

  /**
   * Handle command approval flow for tool uses requiring user permission
   * Blocks execution until user approves or denies, optionally adding to allowlist/blocklist
   */
  private async handleCommandApproval(
    session: ClaudeSessionState,
    toolName: string,
    input: Record<string, unknown>,
    options: { signal: AbortSignal; toolUseID: string }
  ): Promise<
    | { behavior: 'allow'; updatedInput?: Record<string, unknown> }
    | { behavior: 'deny'; message: string }
  > {
    const requestId = `approval-${Date.now()}-${randomUUID().slice(0, 8)}`
    const commandStr = this.commandFilterService.formatCommandString(toolName, input)

    log.info('APPROVAL FLOW: Starting approval request', {
      requestId,
      toolName,
      commandStr,
      hiveSessionId: session.hiveSessionId
    })

    const patternSuggestions = this.commandFilterService.generatePatternSuggestions(toolName, input)
    const subCommandPatterns = this.commandFilterService.generateSubCommandSuggestions(
      toolName,
      input
    )

    const approvalRequest = {
      id: requestId,
      sessionID: session.hiveSessionId,
      toolName,
      commandStr,
      input,
      patternSuggestions,
      subCommandPatterns: subCommandPatterns ?? undefined,
      tool: { messageID: `msg-${Date.now()}`, callID: options.toolUseID }
    }

    // Emit command.approval_needed event to renderer
    log.info('APPROVAL FLOW: Sending event to renderer', {
      requestId,
      sessionId: session.hiveSessionId
    })
    this.sendToRenderer('opencode:stream', {
      type: 'command.approval_needed',
      sessionId: session.hiveSessionId,
      data: approvalRequest
    })

    // Log timestamp for debugging approval dialog issues
    log.info('APPROVAL FLOW: Waiting for user response', {
      requestId,
      commandStr,
      waitStartTime: new Date().toISOString()
    })

    this.maybeNotifyUserFeedbackNeeded(session.hiveSessionId, 'permission')

    let cancelHeadlessTimeout: () => void = () => {}

    // Block execution with a Promise that waits for user response
    // (only headless runs time out, see armHeadlessInteractionTimeout)
    const userResponse = await new Promise<{
      approved: boolean
      remember?: 'allow' | 'block'
      pattern?: string
      patterns?: string[]
      timedOut?: boolean
    }>((resolve) => {
      this.pendingApprovals.set(requestId, {
        resolve: (response) => {
          log.info('APPROVAL FLOW: User response received', {
            requestId,
            approved: response.approved
          })
          resolve(response)
        },
        toolName,
        input,
        commandStr,
        hiveSessionId: session.hiveSessionId
      })

      // If the session is aborted while waiting, auto-deny
      const onAbort = (): void => {
        const pending = this.pendingApprovals.get(requestId)
        if (pending) {
          log.info('APPROVAL FLOW: Session aborted while approval pending, auto-denying', {
            requestId
          })

          // Send command.approval_replied event to clear the UI state
          this.sendToRenderer('opencode:stream', {
            type: 'command.approval_replied',
            sessionId: pending.hiveSessionId,
            data: { requestId, id: requestId, approved: false }
          })

          this.pendingApprovals.delete(requestId)
          resolve({ approved: false })
        }
      }
      options.signal.addEventListener('abort', onAbort, { once: true })

      cancelHeadlessTimeout = this.armHeadlessInteractionTimeout(
        session,
        'command approval',
        requestId,
        () => {
          if (!this.pendingApprovals.has(requestId)) return
          this.sendToRenderer('opencode:stream', {
            type: 'command.approval_replied',
            sessionId: session.hiveSessionId,
            data: { requestId, id: requestId, approved: false }
          })
          this.pendingApprovals.delete(requestId)
          resolve({ approved: false, timedOut: true })
        }
      )
    })
    cancelHeadlessTimeout()

    // Clean up tracking state
    this.pendingApprovals.delete(requestId)

    if (userResponse.timedOut) {
      return { behavior: 'deny' as const, message: headlessTimeoutMessage('command approval') }
    }

    // Handle "remember" choice - update settings with user-selected pattern(s)
    if (userResponse.remember) {
      if (userResponse.patterns && userResponse.patterns.length > 0) {
        // Multi-pattern (per sub-command "Allow always")
        for (const p of userResponse.patterns) {
          await this.updateCommandFilter(p, userResponse.remember)
        }
      } else {
        // Single pattern or fallback to full command string
        const patternToSave = userResponse.pattern || commandStr
        await this.updateCommandFilter(patternToSave, userResponse.remember)
      }
    }

    if (!userResponse.approved) {
      log.info('APPROVAL FLOW: User denied command', { requestId, commandStr })
      return {
        behavior: 'deny' as const,
        message: `Command rejected by user: ${commandStr}`
      }
    }

    log.info('APPROVAL FLOW: User approved command', { requestId, commandStr })
    return { behavior: 'allow' as const, updatedInput: input }
  }

  /**
   * Load command filter settings from database
   */
  private async getCommandFilterSettings(): Promise<CommandFilterSettings> {
    if (!this.dbService) {
      log.warn('getCommandFilterSettings: no database service available, using defaults')
      return {
        allowlist: [],
        blocklist: [],
        defaultBehavior: 'ask',
        enabled: true
      }
    }

    try {
      const settingsJson = this.dbService.getSetting(APP_SETTINGS_DB_KEY)
      if (!settingsJson) {
        log.warn('getCommandFilterSettings: no app_settings found in DB, using defaults')
        return {
          allowlist: [],
          blocklist: [],
          defaultBehavior: 'ask',
          enabled: true
        }
      }

      const settings = JSON.parse(settingsJson)
      // Deep-merge so new fields (e.g. `enabled`) always have defaults even for
      // users whose saved settings pre-date those fields being added.
      const filterSettings: CommandFilterSettings = {
        allowlist: [],
        blocklist: [],
        defaultBehavior: 'ask',
        enabled: false,
        ...(settings.commandFilter || {})
      }

      log.info('getCommandFilterSettings: loaded from DB', {
        enabled: filterSettings.enabled,
        allowlistCount: filterSettings.allowlist?.length,
        blocklistCount: filterSettings.blocklist?.length,
        allowlist: filterSettings.allowlist,
        blocklist: filterSettings.blocklist,
        defaultBehavior: filterSettings.defaultBehavior
      })

      return filterSettings
    } catch (error) {
      log.error(
        'getCommandFilterSettings: failed to load settings',
        error instanceof Error ? error : new Error(String(error))
      )
      return {
        allowlist: [],
        blocklist: [],
        defaultBehavior: 'ask',
        enabled: true
      }
    }
  }

  /**
   * Update command filter settings by adding a pattern to allowlist or blocklist
   */
  private async updateCommandFilter(pattern: string, action: 'allow' | 'block'): Promise<void> {
    if (!this.dbService) {
      log.error('updateCommandFilter: no database service available')
      return
    }

    try {
      const settingsJson = this.dbService.getSetting(APP_SETTINGS_DB_KEY) || '{}'
      const settings = JSON.parse(settingsJson)

      if (!settings.commandFilter) {
        settings.commandFilter = {
          allowlist: [],
          blocklist: [],
          defaultBehavior: 'ask',
          enabled: true
        }
      }

      const list =
        action === 'allow' ? settings.commandFilter.allowlist : settings.commandFilter.blocklist

      if (!list.includes(pattern)) {
        list.push(pattern)
        this.dbService.setSetting(APP_SETTINGS_DB_KEY, JSON.stringify(settings))

        log.info('updateCommandFilter: added pattern', {
          pattern,
          action,
          updatedAllowlist: settings.commandFilter.allowlist,
          updatedBlocklist: settings.commandFilter.blocklist
        })

        // Notify renderer to update settings store
        this.sendToRenderer('settings:updated', {
          commandFilter: settings.commandFilter
        })
      } else {
        log.info('updateCommandFilter: pattern already exists', {
          pattern,
          action,
          currentAllowlist: settings.commandFilter.allowlist,
          currentBlocklist: settings.commandFilter.blocklist
        })
      }
    } catch (error) {
      log.error(
        'updateCommandFilter: failed to update settings',
        error instanceof Error ? error : new Error(String(error))
      )
    }
  }

  /**
   * Handle approval reply from OpenCode session commands.
   */
  handleApprovalReply(
    requestId: string,
    approved: boolean,
    remember?: 'allow' | 'block',
    pattern?: string,
    patterns?: string[]
  ): void {
    const pendingApproval = this.pendingApprovals.get(requestId)
    if (!pendingApproval) {
      log.warn('handleApprovalReply: no pending approval found', { requestId })
      return
    }

    log.info('handleApprovalReply: user responded', {
      requestId,
      approved,
      remember,
      pattern,
      patterns
    })

    // Send command.approval_replied event to renderer so it can clear the pending approval
    // We know which session this approval belongs to from the stored data
    this.sendToRenderer('opencode:stream', {
      type: 'command.approval_replied',
      sessionId: pendingApproval.hiveSessionId,
      data: { requestId, id: requestId, approved }
    })

    pendingApproval.resolve({ approved, remember, pattern, patterns })
  }

  private emitStatus(
    hiveSessionId: string,
    status: 'idle' | 'busy' | 'retry',
    extra?: { attempt?: number; message?: string; next?: number }
  ): void {
    const statusPayload = { type: status, ...extra }
    // Keep the reconnect answer in step with what is being published.
    for (const session of this.sessions.values()) {
      if (session.hiveSessionId === hiveSessionId) {
        session.turnActive = status !== 'idle'
      }
    }
    this.sendToRenderer('opencode:stream', {
      type: 'session.status',
      sessionId: hiveSessionId,
      data: { status: statusPayload },
      statusPayload
    })

    if (status === 'idle') {
      this.maybeNotifySessionComplete(hiveSessionId)
      scheduleSessionUsageReport(hiveSessionId, 'claude-sdk-idle')
    }
  }

  /**
   * Show a native notification when a session completes while the app window is unfocused
   */
  private maybeNotifySessionComplete(hiveSessionId: string): void {
    try {
      if (!notificationService.shouldNotifyWhenWindowUnfocused()) {
        return
      }

      if (!this.dbService) return

      const session = this.dbService.getSession(hiveSessionId)
      if (!session) {
        log.warn('Cannot notify: session not found', { hiveSessionId })
        return
      }

      const project = this.dbService.getProject(session.project_id)
      if (!project) {
        log.warn('Cannot notify: project not found', { projectId: session.project_id })
        return
      }

      notificationService.showSessionComplete({
        projectName: project.name,
        sessionName: session.name || 'Untitled',
        projectId: session.project_id,
        worktreeId: session.worktree_id || '',
        sessionId: hiveSessionId
      })
    } catch (error) {
      log.warn('Failed to show session completion notification', { hiveSessionId, error })
    }
  }

  /**
   * Show a native notification when a session is blocked waiting for user
   * feedback (question, plan approval, or command permission) while the app
   * window is unfocused. Mirrors maybeNotifySessionComplete.
   */
  private maybeNotifyUserFeedbackNeeded(
    hiveSessionId: string,
    kind: 'question' | 'permission'
  ): void {
    try {
      if (!notificationService.shouldNotifyWhenWindowUnfocused()) {
        return
      }

      if (!this.dbService) return

      const session = this.dbService.getSession(hiveSessionId)
      if (!session) {
        log.warn('Cannot notify: session not found', { hiveSessionId })
        return
      }

      const project = this.dbService.getProject(session.project_id)
      if (!project) {
        log.warn('Cannot notify: project not found', { projectId: session.project_id })
        return
      }

      notificationService.showPendingUserFeedback(
        {
          projectName: project.name,
          sessionName: session.name || 'Untitled',
          projectId: session.project_id,
          worktreeId: session.worktree_id || '',
          sessionId: hiveSessionId
        },
        kind
      )
    } catch (error) {
      log.warn('Failed to show pending user feedback notification', { hiveSessionId, error, kind })
    }
  }

  private emitSdkMessage(
    hiveSessionId: string,
    msg: Record<string, unknown>,
    messageIndex: number,
    toolNames?: Map<string, string>,
    hasStreamedContent?: boolean
  ): void {
    const msgType = msg.type as string
    const childSessionId = (msg.parent_tool_use_id as string) || undefined

    // SDK messages nest content under `msg.message.content` for assistant/user,
    // and under `msg.result` for result messages (NOT top-level `msg.content`).
    const innerMessage = msg.message as Record<string, unknown> | undefined
    const innerContent = innerMessage?.content as unknown[] | undefined

    switch (msgType) {
      // ── Token-level streaming events (includePartialMessages: true) ──
      case 'stream_event': {
        const rawEvent = msg.event as Record<string, unknown> | undefined
        if (!rawEvent) break

        const eventType = rawEvent.type as string

        switch (eventType) {
          case 'content_block_delta': {
            const delta = rawEvent.delta as Record<string, unknown> | undefined
            if (!delta) break
            const deltaType = delta.type as string

            if (deltaType === 'text_delta') {
              const text = delta.text as string
              this.sendToRenderer('opencode:stream', {
                type: 'message.part.updated',
                sessionId: hiveSessionId,
                childSessionId,
                data: {
                  part: { type: 'text', text },
                  delta: text
                }
              })
            } else if (deltaType === 'thinking_delta') {
              const thinking = delta.thinking as string
              this.sendToRenderer('opencode:stream', {
                type: 'message.part.updated',
                sessionId: hiveSessionId,
                childSessionId,
                data: {
                  part: { type: 'reasoning', text: thinking },
                  delta: thinking
                }
              })
            } else if (deltaType === 'input_json_delta') {
              // Tool input arrives as incremental JSON chunks.
              // Accumulate in the active tool block tracker so we can
              // emit a tool update with input once the block stops.
              const partialJson = delta.partial_json as string
              if (partialJson && this.activeToolBlocks.has(hiveSessionId)) {
                const tools = this.activeToolBlocks.get(hiveSessionId)!
                const blockIdx = rawEvent.index as number | undefined
                if (blockIdx !== undefined && tools.has(blockIdx)) {
                  const tool = tools.get(blockIdx)!
                  tool.inputJson += partialJson
                }
              }
            }
            break
          }
          case 'content_block_start': {
            const contentBlock = rawEvent.content_block as Record<string, unknown> | undefined
            if (!contentBlock) break
            const blockType = contentBlock.type as string
            const blockIdx = rawEvent.index as number | undefined

            if (blockType === 'tool_use') {
              const toolId = contentBlock.id as string
              const toolName = contentBlock.name as string
              log.info('TOOL_LIFECYCLE: content_block_start', {
                hiveSessionId,
                toolId,
                toolName,
                blockIdx
              })
              // Remember tool name for later lookup on tool_result
              if (toolNames) {
                toolNames.set(toolId, toolName)
              }
              // Track active tool block for input_json_delta accumulation
              if (!this.activeToolBlocks.has(hiveSessionId)) {
                this.activeToolBlocks.set(hiveSessionId, new Map())
              }
              if (blockIdx !== undefined) {
                this.activeToolBlocks.get(hiveSessionId)!.set(blockIdx, {
                  id: toolId,
                  name: toolName,
                  inputJson: ''
                })
              }
              this.sendToRenderer('opencode:stream', {
                type: 'message.part.updated',
                sessionId: hiveSessionId,
                childSessionId,
                data: {
                  part: {
                    type: 'tool',
                    callID: toolId,
                    tool: toolName,
                    state: { status: 'running', input: undefined }
                  }
                }
              })
            } else if (blockType === 'thinking') {
              // Start of a thinking/reasoning block — the actual content
              // arrives via content_block_delta thinking_delta events.
              // Nothing to emit here; the first delta creates the part.
            }
            break
          }
          case 'content_block_stop': {
            const blockIdx = rawEvent.index as number | undefined
            if (blockIdx !== undefined && this.activeToolBlocks.has(hiveSessionId)) {
              const tools = this.activeToolBlocks.get(hiveSessionId)!
              const tool = tools.get(blockIdx)
              if (tool) {
                log.info('TOOL_LIFECYCLE: content_block_stop', {
                  hiveSessionId,
                  toolId: tool.id,
                  toolName: tool.name,
                  hasInput: !!tool.inputJson,
                  inputLength: tool.inputJson.length
                })
                // Emit tool with accumulated input now that the block is complete
                let parsedInput: unknown = undefined
                if (tool.inputJson) {
                  try {
                    parsedInput = JSON.parse(tool.inputJson)
                  } catch {
                    parsedInput = tool.inputJson
                  }
                }
                this.sendToRenderer('opencode:stream', {
                  type: 'message.part.updated',
                  sessionId: hiveSessionId,
                  childSessionId,
                  data: {
                    part: {
                      type: 'tool',
                      callID: tool.id,
                      tool: tool.name,
                      state: { status: 'running', input: parsedInput }
                    }
                  }
                })
                tools.delete(blockIdx)
              }
              if (tools.size === 0) {
                this.activeToolBlocks.delete(hiveSessionId)
              }
            }
            break
          }
          default: {
            // message_start, message_delta, message_stop — no action needed
            break
          }
        }
        break
      }

      // ── Complete assistant message (arrives AFTER all stream_events) ──
      // With includePartialMessages the renderer already accumulated text/tools
      // via stream_event deltas.  Emit as message.updated for metadata/usage only.
      case 'assistant': {
        const usage = innerMessage?.usage as Record<string, unknown> | undefined
        log.info('emitSdkMessage: assistant (complete)', {
          hiveSessionId,
          messageIndex,
          contentBlocks: Array.isArray(innerContent) ? innerContent.length : 0,
          hasUsage: !!usage
        })
        this.sendToRenderer('opencode:stream', {
          type: 'message.updated',
          sessionId: hiveSessionId,
          childSessionId,
          data: {
            role: 'assistant',
            messageIndex,
            // Pass usage/model info so the renderer can extract tokens
            info: {
              time: { completed: new Date().toISOString() },
              usage: usage
                ? {
                    input: usage.input_tokens,
                    output: usage.output_tokens,
                    cacheRead: usage.cache_read_input_tokens,
                    cacheCreation: usage.cache_creation_input_tokens
                  }
                : undefined,
              model: innerMessage?.model
            }
          }
        })

        // When no stream_event deltas were produced (e.g. fast/cached responses,
        // SDK-internal handling), emit text blocks as message.part.updated so the
        // renderer has content to display.
        if (!hasStreamedContent && Array.isArray(innerContent)) {
          for (const block of innerContent) {
            const b = block as Record<string, unknown>
            if (b.type === 'text' && typeof b.text === 'string' && (b.text as string).length > 0) {
              this.sendToRenderer('opencode:stream', {
                type: 'message.part.updated',
                sessionId: hiveSessionId,
                childSessionId,
                data: {
                  part: { type: 'text', text: b.text as string },
                  delta: b.text as string,
                  messageIndex,
                  role: 'assistant'
                }
              })
            }
          }
        }

        // Also emit tool result status updates.  When the complete assistant
        // message arrives, user-type messages with tool_result content follow.
        // But the tool_use blocks inside the assistant message carry the final
        // input which the renderer needs for tool cards.
        if (Array.isArray(innerContent)) {
          for (const block of innerContent) {
            const b = block as Record<string, unknown>
            if (b.type === 'tool_use') {
              this.sendToRenderer('opencode:stream', {
                type: 'message.part.updated',
                sessionId: hiveSessionId,
                childSessionId,
                data: {
                  part: {
                    type: 'tool',
                    callID: b.id as string,
                    tool: b.name as string,
                    state: { status: 'running', input: b.input }
                  }
                }
              })
            }
          }
        }
        break
      }

      case 'result': {
        // Result content is in msg.result (array of content blocks or text)
        const resultContent = msg.result as unknown[] | unknown
        const resultArray = Array.isArray(resultContent) ? resultContent : undefined
        log.info('emitSdkMessage: result', {
          hiveSessionId,
          messageIndex,
          isError: msg.is_error,
          resultType: typeof resultContent,
          isArray: Array.isArray(resultContent),
          contentLength: resultArray?.length ?? 0
        })

        // When the SDK handles a command internally (e.g. unknown slash command),
        // no stream_event deltas are produced, so the result text is the only
        // source of content.  Emit it as message.part.updated so it appears in chat.
        // For normal LLM conversations, content was already streamed via stream_event
        // deltas, so we skip this to avoid duplicates.
        if (!hasStreamedContent) {
          // Extract text from result — can be an array of content blocks or a plain string
          const textParts: string[] = []
          if (resultArray) {
            for (const block of resultArray) {
              const b = block as Record<string, unknown>
              if (b.type === 'text' && typeof b.text === 'string' && b.text.length > 0) {
                textParts.push(b.text)
              }
            }
          } else if (typeof resultContent === 'string' && resultContent.length > 0) {
            textParts.push(resultContent)
          }

          for (const text of textParts) {
            this.sendToRenderer('opencode:stream', {
              type: 'message.part.updated',
              sessionId: hiveSessionId,
              childSessionId,
              data: {
                part: { type: 'text', text },
                delta: text,
                messageIndex,
                role: 'assistant'
              }
            })
          }
        }

        this.sendToRenderer('opencode:stream', {
          type: 'message.updated',
          sessionId: hiveSessionId,
          childSessionId,
          data: {
            role: 'assistant',
            content: resultArray ?? resultContent,
            isError: msg.is_error ?? false,
            messageIndex,
            // Include cost/usage from result for token tracking
            info: {
              time: { completed: new Date().toISOString() },
              cost: msg.total_cost_usd,
              usage: msg.usage
                ? {
                    input: (msg.usage as Record<string, unknown>).input_tokens,
                    output: (msg.usage as Record<string, unknown>).output_tokens,
                    cacheRead: (msg.usage as Record<string, unknown>).cache_read_input_tokens,
                    cacheCreation: (msg.usage as Record<string, unknown>)
                      .cache_creation_input_tokens
                  }
                : undefined,
              modelUsage: msg.modelUsage
            }
          }
        })
        break
      }

      case 'user': {
        // User messages are echoes from the SDK; the renderer already has
        // the user message locally.  However we still emit them so the
        // renderer can track tool_result content for tool card completion.
        if (Array.isArray(innerContent)) {
          for (const block of innerContent) {
            const b = block as Record<string, unknown>
            if (b.type === 'tool_result') {
              const toolId = b.tool_use_id as string
              let isError = b.is_error as boolean | undefined
              log.debug('TOOL_LIFECYCLE: tool_result received', {
                hiveSessionId,
                toolId,
                isError: !!isError
              })
              // Extract text content from tool result
              let output: string | undefined
              if (typeof b.content === 'string') {
                output = b.content
              } else if (Array.isArray(b.content)) {
                output = (b.content as Record<string, unknown>[])
                  .filter((c) => c.type === 'text')
                  .map((c) => c.text as string)
                  .join('\n')
              }
              // Stopping a turn can break the CLI's own permission round-trip.
              // That is the stop, not a tool failure, so don't paint it red.
              if (isError && isPermissionAbortArtifact(output)) {
                isError = false
                output = STOPPED_TOOL_OUTPUT
              }
              log.debug('TOOL_LIFECYCLE: emitting tool_result to renderer', {
                hiveSessionId,
                toolId,
                isError: !!isError,
                hasOutput: !!output,
                outputLength: output?.length ?? 0
              })
              this.sendToRenderer('opencode:stream', {
                type: 'message.part.updated',
                sessionId: hiveSessionId,
                childSessionId,
                data: {
                  part: {
                    type: 'tool',
                    callID: toolId,
                    tool: toolNames?.get(toolId) ?? '',
                    state: {
                      status: isError ? 'error' : 'completed',
                      output: output,
                      error: isError ? output : undefined
                    }
                  }
                }
              })
            }
          }
        }
        break
      }

      // ── System messages (compaction, status) ──
      case 'system': {
        const subtype = msg.subtype as string | undefined
        if (subtype === 'compact_boundary') {
          const meta = msg.compact_metadata as Record<string, unknown> | undefined
          this.sendToRenderer('opencode:stream', {
            type: 'message.part.updated',
            sessionId: hiveSessionId,
            childSessionId,
            data: {
              part: {
                type: 'compaction',
                auto: meta?.trigger === 'auto'
              }
            }
          })
        } else if (subtype === 'status') {
          const status = (msg as Record<string, unknown>).status as string | undefined
          if (status === 'compacting') {
            this.sendToRenderer('opencode:stream', {
              type: 'message.part.updated',
              sessionId: hiveSessionId,
              childSessionId,
              data: {
                part: {
                  type: 'compaction_started'
                }
              }
            })
          }
        }
        break
      }

      // ── Tool progress heartbeats ──
      case 'tool_progress': {
        const toolId = msg.tool_use_id as string
        const toolName = msg.tool_name as string
        this.sendToRenderer('opencode:stream', {
          type: 'message.part.updated',
          sessionId: hiveSessionId,
          childSessionId,
          data: {
            part: {
              type: 'tool',
              callID: toolId,
              tool: toolName,
              state: { status: 'running' }
            }
          }
        })
        break
      }

      case 'tool_use': {
        log.info('emitSdkMessage: tool_use', { hiveSessionId, messageIndex })
        this.sendToRenderer('opencode:stream', {
          type: 'message.part.updated',
          sessionId: hiveSessionId,
          childSessionId,
          data: {
            part: {
              type: 'tool',
              callID: ((msg as Record<string, unknown>).id as string) || `tool-${Date.now()}`,
              tool: ((msg as Record<string, unknown>).name as string) || 'unknown',
              state: { status: 'running', input: (msg as Record<string, unknown>).input }
            }
          }
        })
        break
      }

      default: {
        log.warn('emitSdkMessage: unhandled type', {
          type: msgType,
          messageIndex,
          keys: Object.keys(msg).join(',')
        })
      }
    }
  }

  private normalizeRewindResult(result: void | RewindFilesResult): RewindFilesResult | null {
    if (!result || typeof result !== 'object') return null
    return result
  }

  private isNoFileCheckpointFoundError(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error)
    return message.toLowerCase().includes('no file checkpoint found')
  }

  /**
   * Resume the session solely to get access to `rewindFiles()`, then
   * immediately close the query.
   *
   * This follows the official SDK file-checkpointing pattern: resume
   * with a lightweight prompt, iterate one message to establish the
   * transport, call rewindFiles(), then close.
   *
   * We use `prompt: '.'` because the SDK documented pattern uses an
   * empty string, but the API rejects both empty and whitespace-only
   * text blocks.  A single dot is the minimal non-whitespace prompt.
   * See: https://github.com/anthropics/claude-agent-sdk-typescript/issues
   *
   * The throwaway entries this writes to the JSONL don't matter — the
   * next prompt uses `forkSession: true` + `resumeSessionAt` to branch
   * from the correct point, so the throwaway entries are excluded from
   * the forked session's context entirely.
   *
   * `maxTurns: 1` prevents the assistant from doing real work.
   */
  private async rewindWithResumedQuery(
    session: ClaudeSessionState,
    targetUuid: string
  ): Promise<void | RewindFilesResult> {
    const sdk = await loadClaudeSDK()

    const rewindQueryRaw = sdk.query({
      prompt: '.',
      options: {
        cwd: session.worktreePath,
        resume: session.claudeSessionId,
        enableFileCheckpointing: true,
        maxTurns: 1,
        env: {
          ...process.env,
          ...getUserEnvironmentVariables(this.dbService),
          ...getClaudeApiProxyEnv(),
          CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: '1'
        },
        ...(this.claudeBinaryPath ? { pathToClaudeCodeExecutable: this.claudeBinaryPath } : {})
      }
    })

    if (
      !rewindQueryRaw ||
      typeof (rewindQueryRaw as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] !==
        'function'
    ) {
      throw new Error('Cannot undo: failed to resume session for rewinding')
    }

    const rewindQuery = rewindQueryRaw as AsyncIterable<Record<string, unknown>>
    const queryObj = rewindQueryRaw as unknown as ClaudeQuery
    if (!queryObj.rewindFiles) {
      throw new Error('Cannot undo: SDK query does not support rewindFiles')
    }

    let result: void | RewindFilesResult | undefined
    let gotMessage = false
    try {
      for await (const _message of rewindQuery) {
        gotMessage = true
        result = await queryObj.rewindFiles(targetUuid)
        break
      }
    } finally {
      // Forcefully terminate the throwaway query subprocess
      if (queryObj.close) {
        queryObj.close()
      } else if (queryObj.return) {
        await queryObj.return().catch(() => {})
      }
    }

    if (!gotMessage) {
      throw new Error('Cannot undo: failed to resume session for rewinding')
    }

    return result
  }

  /**
   * Extract prompt text from a session message's parts array or content string.
   */
  private extractPromptFromMessage(msg: Record<string, unknown> | undefined): string {
    if (!msg) return ''

    // Try parts array first
    const parts = msg.parts as Array<Record<string, unknown>> | undefined
    if (Array.isArray(parts)) {
      const textParts = parts
        .filter((p) => p.type === 'text' && typeof p.text === 'string')
        .map((p) => p.text as string)
      if (textParts.length > 0) return textParts.join('\n')
    }

    // Fall back to content string
    if (typeof msg.content === 'string') return msg.content

    return ''
  }

  /**
   * Find a message in session.messages by UUID (checking the `id` field).
   * Returns the message object or undefined if not found.
   */
  private findMessageByUuid(
    session: ClaudeSessionState,
    uuid: string
  ): Record<string, unknown> | undefined {
    for (const msg of session.messages) {
      const m = msg as Record<string, unknown>
      if (m.id === uuid) return m
    }
    return undefined
  }

  protected getSessionKey(worktreePath: string, claudeSessionId: string): string {
    return `${worktreePath}::${claudeSessionId}`
  }

  protected getSession(
    worktreePath: string,
    claudeSessionId: string
  ): ClaudeSessionState | undefined {
    return this.sessions.get(this.getSessionKey(worktreePath, claudeSessionId))
  }

  protected sendToRenderer(channel: string, data: unknown): void {
    if (channel === 'opencode:stream') {
      agentEventBus.publish(data as OpenCodeStreamEvent)
      return
    }
    if (channel === WORKTREE_BRANCH_RENAMED_CHANNEL) {
      emitWorktreeBranchRenamed(data as WorktreeBranchRenamedEvent)
      return
    }
    if (channel === SETTINGS_UPDATED_CHANNEL) {
      emitSettingsUpdated(data)
      return
    }
  }

  // ── File attachment helpers ──────────────────────────────────────

  /**
   * Returns true if the message array contains at least one file part (image/PDF).
   */
  private hasFileAttachments(
    message:
      | string
      | Array<
          | { type: 'text'; text: string }
          | { type: 'file'; mime: string; url: string; filename?: string }
        >
  ): boolean {
    if (typeof message === 'string') return false
    return message.some((part) => part.type === 'file')
  }

  /**
   * Parse a data URL into its media type and raw base64 data.
   * Input format: "data:<mime>;base64,<data>"
   * Returns { mediaType, data } or null if the URL is not a valid data URL.
   */
  private parseDataUrl(url: string): { mediaType: string; data: string } | null {
    const match = url.match(/^data:([^;]+);base64,(.+)$/)
    if (!match) return null
    return { mediaType: match[1], data: match[2] }
  }

  /**
   * Convert Hive message parts into Anthropic API content blocks.
   * - Text parts → { type: 'text', text }
   * - Image files (image/*) → { type: 'image', source: { type: 'base64', media_type, data } }
   * - PDF files (application/pdf) → { type: 'document', source: { type: 'base64', media_type, data } }
   * - Unrecognized file types → text placeholder fallback
   */
  private buildAnthropicContentBlocks(
    message: Array<
      | { type: 'text'; text: string }
      | { type: 'file'; mime: string; url: string; filename?: string }
    >
  ): Array<Record<string, unknown>> {
    const blocks: Array<Record<string, unknown>> = []

    for (const part of message) {
      if (part.type === 'text') {
        if (part.text.trim()) {
          blocks.push({ type: 'text', text: part.text })
        }
        continue
      }

      // part.type === 'file'
      const parsed = this.parseDataUrl(part.url)
      if (!parsed) {
        // Fallback for non-data URLs: include as text placeholder
        blocks.push({ type: 'text', text: `[file: ${part.filename ?? part.url}]` })
        continue
      }

      const { mediaType, data } = parsed

      if (mediaType.startsWith('image/')) {
        blocks.push({
          type: 'image',
          source: {
            type: 'base64',
            media_type: mediaType,
            data
          }
        })
      } else if (mediaType === 'application/pdf') {
        blocks.push({
          type: 'document',
          source: {
            type: 'base64',
            media_type: mediaType,
            data
          }
        })
      } else {
        // Unsupported file type fallback
        blocks.push({ type: 'text', text: `[file: ${part.filename ?? 'attachment'}]` })
      }
    }

    return blocks
  }

  /**
   * Build the stdin stream for one prompt turn: one SDKUserMessage, then the
   * stream parks until close() is called.
   *
   * A plain string prompt would make the SDK run in single-turn mode and close
   * stdin on the first result. Stdin also carries the permission channel, so
   * every later decision request would fail with "AbortError: Stream closed",
   * and background subagents keep asking long after the result. An iterable
   * that simply ends is no better: the SDK closes stdin once it is exhausted.
   */
  private createPromptInputStream(
    content: string | Array<Record<string, unknown>>,
    sessionId: string
  ): PromptInputStream {
    const message = {
      type: 'user' as const,
      message: {
        role: 'user' as const,
        content: typeof content === 'string' ? [{ type: 'text', text: content }] : content
      },
      parent_tool_use_id: null,
      session_id: sessionId
    }

    let release: () => void = () => {}
    const closed = new Promise<void>((resolve) => {
      release = resolve
    })

    async function* stream(): AsyncGenerator<Record<string, unknown>> {
      yield message
      await closed
    }

    return { iterable: stream(), close: () => release() }
  }

  // ── Background work and stdin lifetime ───────────────────────────

  /**
   * Mirror the CLI's live background work into the session, and treat any
   * output as proof that the CLI is not done: a close lined up after a result
   * is called off and the silence watchdog starts over.
   *
   * `background_tasks_changed` carries the full live set on every membership
   * change (replace semantics), so a single lost message cannot wedge the
   * count. That is why the per-task start/stop events are not tracked. CLI
   * builds that do not send it leave the set empty, so stdin closes on the
   * result exactly as it did before.
   */
  private trackBackgroundWork(
    session: ClaudeSessionState,
    sdkMessage: Record<string, unknown>
  ): void {
    this.holdPromptInputOpen(session, 'CLI is still sending messages')

    if (sdkMessage.type !== 'system' || sdkMessage.subtype !== 'background_tasks_changed') return

    const tasks = (Array.isArray(sdkMessage.tasks) ? sdkMessage.tasks : []).filter(
      (task): task is { task_id: string; task_type?: string } =>
        typeof (task as { task_id?: unknown }).task_id === 'string' &&
        (task as { task_id: string }).task_id.length > 0
    )
    session.liveBackgroundTasks = new Set(tasks.map((task) => task.task_id))

    log.debug('Prompt: background work changed', {
      hiveSessionId: session.hiveSessionId,
      liveBackgroundTasks: [...session.liveBackgroundTasks]
    })

    // A background subagent writes to its own transcript, so between the result
    // and its follow-up turn there is nothing to draw. Report the same counts
    // the claude-cli hook path reports, so both feed one store and one set of
    // indicators instead of the UI looking finished.
    const isShell = (type?: string): boolean => !!type && /bash|shell/.test(type)
    const isMonitor = (type?: string): boolean => !!type && /monitor/.test(type)
    const work: Omit<ClaudeCliBackgroundWorkPayload, 'sessionId'> = {
      runningShells: tasks.filter((t) => isShell(t.task_type)).length,
      runningMonitors: tasks.filter((t) => isMonitor(t.task_type)).length,
      runningSubagents: tasks.filter((t) => !isShell(t.task_type) && !isMonitor(t.task_type)).length
    }
    this.sendToRenderer('opencode:stream', {
      type: 'session.background_work',
      sessionId: session.hiveSessionId,
      data: work
    })
  }

  /**
   * Decide what a result means for stdin.
   *
   * A result is not the end of the work. Background subagents outlive it and
   * still need the permission channel, and the CLI itself may start a
   * follow-up turn to deliver a background task's notification. So stdin only
   * closes on a result that leaves no live background work and is followed by
   * a moment of quiet.
   */
  private closePromptInputWhenIdle(session: ClaudeSessionState): void {
    if (!session.promptInput) return

    if (session.liveBackgroundTasks.size > 0) {
      log.info('Prompt: result arrived while background work runs, keeping stdin open', {
        hiveSessionId: session.hiveSessionId,
        liveBackgroundTasks: [...session.liveBackgroundTasks]
      })
      this.armBackgroundWorkWatchdog(session)
      return
    }

    this.clearBackgroundWorkWatchdog(session)
    if (session.pendingCloseTimer) clearTimeout(session.pendingCloseTimer)
    session.pendingCloseTimer = setTimeout(() => {
      session.pendingCloseTimer = null
      this.closePromptInput(session, 'result, then the CLI went quiet')
    }, CLOSE_AFTER_RESULT_QUIET_MS)
    session.pendingCloseTimer.unref?.()
  }

  /**
   * Call off a close lined up after a result, because something proved the CLI
   * is still working. Re-arms the silence watchdog so a turn that never ends
   * cannot leave stdin open forever.
   */
  private holdPromptInputOpen(session: ClaudeSessionState, reason: string): void {
    const closeWasPending = session.pendingCloseTimer !== null
    if (closeWasPending) {
      clearTimeout(session.pendingCloseTimer!)
      session.pendingCloseTimer = null
      log.info('Prompt: CLI kept working after the result, keeping stdin open', {
        hiveSessionId: session.hiveSessionId,
        reason
      })
    }
    if (closeWasPending || session.backgroundWorkWatchdog) {
      this.armBackgroundWorkWatchdog(session)
    }
  }

  private closePromptInput(session: ClaudeSessionState, reason: string): void {
    this.clearBackgroundWorkWatchdog(session)
    if (session.pendingCloseTimer) {
      clearTimeout(session.pendingCloseTimer)
      session.pendingCloseTimer = null
    }
    // Closing stdin ends this CLI process, so nothing it reported as running is
    // running any more. Report that before returning: the level signal is
    // per-process and says nothing at startup, so a stale count would otherwise
    // sit in the UI until the next task happens to start.
    this.clearBackgroundWork(session)
    if (!session.promptInput) return

    log.info('Prompt: closing stdin to the CLI', {
      hiveSessionId: session.hiveSessionId,
      reason,
      liveBackgroundTasks: [...session.liveBackgroundTasks]
    })
    session.promptInput.close()
    session.promptInput = null
  }

  /**
   * Drop the session's background work and tell the renderer it is gone. No-op
   * when nothing was running, so sessions whose CLI never reports background
   * work never publish an event at all.
   */
  private clearBackgroundWork(session: ClaudeSessionState): void {
    // Optional read: teardown also runs for sessions that never started a turn.
    if (!session.liveBackgroundTasks?.size) return

    log.info('Prompt: background work ended with the CLI process', {
      hiveSessionId: session.hiveSessionId,
      liveBackgroundTasks: [...session.liveBackgroundTasks]
    })
    session.liveBackgroundTasks = new Set()
    this.sendToRenderer('opencode:stream', {
      type: 'session.background_work',
      sessionId: session.hiveSessionId,
      data: { runningShells: 0, runningMonitors: 0, runningSubagents: 0 }
    })
  }

  /** True while the CLI is blocked on a decision from a person. */
  private hasPendingInteraction(session: ClaudeSessionState): boolean {
    if (session.pendingQuestion || session.pendingPlanApproval) return true
    for (const pending of this.pendingApprovals.values()) {
      if (pending.hiveSessionId === session.hiveSessionId) return true
    }
    return false
  }

  private armBackgroundWorkWatchdog(session: ClaudeSessionState): void {
    this.clearBackgroundWorkWatchdog(session)
    session.backgroundWorkWatchdog = setTimeout(() => {
      session.backgroundWorkWatchdog = null

      // A request waiting on a person explains the silence, and with a window
      // attached that wait is allowed to last hours. Closing stdin here would
      // break the very request being waited on, so give it another window.
      if (this.hasPendingInteraction(session)) {
        log.info('Prompt: background work silent while a request waits on the user', {
          hiveSessionId: session.hiveSessionId
        })
        this.armBackgroundWorkWatchdog(session)
        return
      }

      log.warn('Prompt: background work went silent, closing stdin anyway', {
        hiveSessionId: session.hiveSessionId,
        liveBackgroundTasks: [...session.liveBackgroundTasks],
        silenceMs: BACKGROUND_WORK_SILENCE_TIMEOUT_MS
      })
      this.closePromptInput(session, 'background work silent for too long')
    }, BACKGROUND_WORK_SILENCE_TIMEOUT_MS)
    session.backgroundWorkWatchdog.unref?.()
  }

  private clearBackgroundWorkWatchdog(session: ClaudeSessionState): void {
    if (!session.backgroundWorkWatchdog) return
    clearTimeout(session.backgroundWorkWatchdog)
    session.backgroundWorkWatchdog = null
  }

  /**
   * Time-box a wait for a user decision when Hive runs headless. Returns a
   * canceller, and is a no-op with a window attached: there a request may
   * legitimately sit unanswered for hours.
   */
  private armHeadlessInteractionTimeout(
    session: ClaudeSessionState,
    kind: string,
    requestId: string,
    onTimeout: () => void
  ): () => void {
    if (!this.headless) return () => {}

    const timer = setTimeout(() => {
      log.error(
        `Headless: no client answered the ${kind} request`,
        new Error(`Headless ${kind} request timed out`),
        {
          hiveSessionId: session.hiveSessionId,
          requestId,
          timeoutMs: HEADLESS_INTERACTION_TIMEOUT_MS
        }
      )
      onTimeout()
    }, HEADLESS_INTERACTION_TIMEOUT_MS)
    timer.unref?.()

    return () => clearTimeout(timer)
  }
}

function headlessTimeoutMessage(kind: string): string {
  const minutes = Math.round(HEADLESS_INTERACTION_TIMEOUT_MS / 60_000)
  return `No Hive client answered this ${kind} request within ${minutes} minutes. Hive runs headless, so there may be no user attached. Continue without it or stop and report what you need.`
}
