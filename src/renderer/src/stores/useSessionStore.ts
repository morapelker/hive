import { create } from 'zustand'
import { emitSessionClosed } from '@/lib/session-close-events'
import { persist, createJSONStorage } from 'zustand/middleware'
import type { SelectedModel } from './useSettingsStore'
import { useWorktreeStore } from './useWorktreeStore'
import {
  notifyKanbanSessionSync,
  notifyKanbanNewSession,
  notifyKanbanRenameSync,
  notifyKanbanModelSync
} from './store-coordination'
import { useSettingsStore } from './useSettingsStore'
import { getUnavailableAgentSdkMessage } from '@/lib/agent-sdk-availability'
import { resolveSessionCreationSelection } from '@/lib/handoffSelection'
import { unwrapEnvelope } from '@/lib/ipc-envelope'
import { isWindows } from '@/lib/platform'
import { systemApi } from '@/api/system-api'
import { dbApi } from '@/api/db-api'
import { connectionApi } from '@/api/connection-api'
import { terminalApi } from '@/api/terminal-api'
import { getRendererRpcClient } from '@/api/rpc-client'
import { isPausedSessionEntry } from '@/lib/in-progress-sessions'
import { remoteLaunchApi } from '@/api/remote-launch-api'
import { parseRemoteLaunch } from '@shared/types/remote-launch'
import { opencodeApi } from '@/api/opencode-api'
import { type AgentSdk, isAgentCli, isCodexCli, isTerminalBacked } from '@shared/types/agent-sdk'
import {
  createSessionShellCommandSnapshot,
  parseSessionShellCommand,
  serializeSessionShellCommand,
  type ProjectShellCommand
} from '@shared/lib/shell-commands'
import { useShellCommandRunStore } from './useShellCommandRunStore'
import { CUSTOM_MODEL_PROVIDER_ID } from '@shared/types/custom-provider'
import { isSuperMode, toggleSuper } from '@shared/agent-mode-prefixes'

/**
 * Push the follow-up-message queue state for a session into the backend.
 * Main uses this to suppress session-complete notifications while
 * more queued messages are about to be auto-sent.
 *
 * Fire-and-forget: swallows errors because a failure here must not block queue
 * mutations. The safer fallback is to show the notification.
 */
const pushQueuedState = (sessionId: string, hasQueued: boolean): void => {
  systemApi.setSessionQueuedState(sessionId, hasQueued).catch(() => {})
}

// Per-session promise chain serializing lifecycle transitions (close,
// reopen, reactivate, completed-terminal destroy). These flows all
// read-then-write the session row and the process state; interleaving them
// produces lost updates — e.g. a revival reading the still-active row while
// a close's completed-write is in flight would no-op and then lose its
// process to the close. The lock makes each transition see the previous
// one's final state.
const sessionLifecycleLocks = new Map<string, Promise<void>>()

async function withSessionLifecycleLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
  const prev = sessionLifecycleLocks.get(sessionId) ?? Promise.resolve()
  const run = prev.then(fn)
  const tail = run.then(
    () => undefined,
    () => undefined
  )
  sessionLifecycleLocks.set(sessionId, tail)
  try {
    return await run
  } finally {
    if (sessionLifecycleLocks.get(sessionId) === tail) {
      sessionLifecycleLocks.delete(sessionId)
    }
  }
}

// Refcount of in-flight revivals per session (reactivateSession /
// reopenSession / reopenConnectionSession, which nest). Consulted
// (synchronously) by destroyCompletedSessionTerminal and the kanban
// done-close as a fast pre-check; the lifecycle lock above provides the
// actual serialization.
const reactivatingSessionIds = new Map<string, number>()

export function isSessionReactivating(sessionId: string): boolean {
  return (reactivatingSessionIds.get(sessionId) ?? 0) > 0
}

function markReactivating(sessionId: string): void {
  reactivatingSessionIds.set(sessionId, (reactivatingSessionIds.get(sessionId) ?? 0) + 1)
}

function unmarkReactivating(sessionId: string): void {
  const next = (reactivatingSessionIds.get(sessionId) ?? 0) - 1
  if (next > 0) reactivatingSessionIds.set(sessionId, next)
  else reactivatingSessionIds.delete(sessionId)
}

// ─── Modal-spawned session processes ────────────────────────────────────────
// Opening a ticket modal or a tiled slot mounts the session's terminal view,
// and mounting spawns `claude --resume` whenever no process is alive. While a
// live ticket rides the session the process is that ticket's, and only
// entering done or merged ends it. Without one nothing owns the process — no
// tab ever showed it — so the last release kills it
// (destroyCompletedSessionTerminal). Provenance is decided once, on
// the first mount request: a session with no mounted view and no live PTY
// at that moment gets its process from the mount. The probe asks the backend
// before the view mounts; an answer that arrives after the spawn says "live",
// which errs towards keeping the process.
interface ModalSpawnProbe {
  promise: Promise<void>
  /** The session was taken over (activated, closed) while the probe was in flight. */
  cancelled: boolean
}

const modalSpawnProbes = new Map<string, ModalSpawnProbe>()

/**
 * How long a modal-spawned process outlives the last release. Re-opening the
 * same ticket within the window re-attaches to the running process instead of
 * resuming the session from scratch on every tap.
 */
export const MODAL_SPAWNED_RELEASE_GRACE_MS = 30_000

// Per-session release counter: only the newest pending grace window may act.
const modalReleaseGenerations = new Map<string, number>()

/** The session is shown (or about to be) outside any modal: a tab, the pinned board view, an inline connection tab. */
function isSessionOnScreen(
  state: Pick<
    SessionState,
    'activeSessionId' | 'activePinnedSessionId' | 'inlineConnectionSessionId'
  >,
  sessionId: string
): boolean {
  return (
    state.activeSessionId === sessionId ||
    state.activePinnedSessionId === sessionId ||
    state.inlineConnectionSessionId === sessionId
  )
}

function cancelModalSpawnProbe(sessionId: string): void {
  const probe = modalSpawnProbes.get(sessionId)
  if (probe) probe.cancelled = true
}

function withoutModalSpawned(ids: Set<string>, sessionId: string): Set<string> {
  if (!ids.has(sessionId)) return ids
  const next = new Set(ids)
  next.delete(sessionId)
  return next
}

/**
 * Someone other than the mount is bringing the session's process up: a
 * ticket launch, handoff or follow-up queues its prompt (pendingMessages /
 * follow-ups) and flips the status to working before its createClaudeCli
 * lands, and a revival marks itself reactivating. A modal opened meanwhile
 * sees "not live" but only re-attaches to that spawn.
 */
function isSpawnOwnedElsewhere(state: SessionState, sessionId: string): boolean {
  return (
    isSessionReactivating(sessionId) ||
    state.pendingMessages.has(sessionId) ||
    (state.pendingFollowUpMessages.get(sessionId)?.length ?? 0) > 0
  )
}

/**
 * Record whether this (first) mount request is about to spawn the session's
 * process. Fail-safe: any doubt — an RPC error, an unknown answer, a session
 * that is not an agent CLI, a spawn some launch already owns — leaves the
 * session unmarked, i.e. never killed.
 */
function probeModalSpawn(sessionId: string): void {
  const state = useSessionStore.getState()
  if (modalSpawnProbes.has(sessionId) || state.modalSpawnedSessionIds.has(sessionId)) return
  // A mounted view (or one about to mount for a tab) already owns whatever
  // process the session has: this mount re-attaches, it does not spawn.
  if (state.mountedTerminalMirror.has(sessionId) || isSessionOnScreen(state, sessionId)) return
  if (isSpawnOwnedElsewhere(state, sessionId)) return
  const known = state.getSessionById(sessionId)
  if (known && !isAgentCli(known.agent_sdk)) return

  const probe: ModalSpawnProbe = { cancelled: false, promise: Promise.resolve() }
  probe.promise = (async () => {
    let liveIds: unknown
    try {
      // Through the RPC client rather than terminalApi.getLiveTerminalIds,
      // which answers [] on errors — that would read as "not live" here.
      const result = await getRendererRpcClient().request<{ terminalIds: string[] }>(
        'terminalOps.getLiveTerminalIds',
        {}
      )
      liveIds = result?.terminalIds
    } catch {
      return
    }
    if (!Array.isArray(liveIds) || liveIds.includes(sessionId) || probe.cancelled) return
    // A launch that started while the RPC was in flight owns the spawn too;
    // its working status outlives the queued prompt.
    if (isSpawnOwnedElsewhere(useSessionStore.getState(), sessionId)) return
    try {
      const { useWorktreeStatusStore } = await import('./useWorktreeStatusStore')
      const status = useWorktreeStatusStore.getState().sessionStatuses[sessionId]?.status
      if (
        status === 'working' ||
        status === 'planning' ||
        status === 'answering' ||
        status === 'permission' ||
        status === 'command_approval'
      ) {
        return
      }
    } catch {
      return
    }
    if (probe.cancelled) return
    useSessionStore.setState((s) => ({
      modalSpawnedSessionIds: new Set([...s.modalSpawnedSessionIds, sessionId])
    }))
  })().finally(() => {
    if (modalSpawnProbes.get(sessionId) === probe) modalSpawnProbes.delete(sessionId)
  })
  modalSpawnProbes.set(sessionId, probe)
}

export const BOARD_TAB_ID = '__board__'
export const BOARD_ASSISTANT_SESSION_NAME_PREFIX = '[Board Assistant]'

export function isBoardAssistantSessionName(name: string | null | undefined): boolean {
  return typeof name === 'string' && name.startsWith(BOARD_ASSISTANT_SESSION_NAME_PREFIX)
}

function isVisibleSession(session: { name: string | null; session_type?: string }): boolean {
  if (session.session_type === 'board-assistant') return false
  return !isBoardAssistantSessionName(session.name)
}

function getUnavailableProviderError(sdk: AgentSdk): string | null {
  const { availableAgentSdks } = useSettingsStore.getState()
  return getUnavailableAgentSdkMessage(sdk, availableAgentSdks)
}

// Session mode type
export type SessionMode = 'build' | 'plan' | 'super-plan' | 'super-build'

// Pending plan approval state (from ExitPlanMode blocking tool)
export interface PendingPlan {
  requestId: string
  planContent: string
  toolUseID: string
}

// One tile in the tiled in-progress sessions view. Snapshot data resolved at
// open time (ticket titles, project names, session identity, running state).
export interface TiledSessionTile {
  /** Tickets represented by this tile (several tickets can share one session) */
  ticketIds: string[]
  /** Joined ticket title(s) — always shown on the tile */
  title: string
  projectId: string
  /** Project name — set on multi-project boards (pinned/connection), null otherwise */
  projectName: string | null
  sessionId: string | null
  agentSdk: AgentSdk | null
  /** Whether the session can be tiled live (chat: active; terminal-backed: PTY mounted) */
  isRunning: boolean
}

export interface TiledSessionsTab {
  /** Board scope the snapshot was taken from — shown in the tab title */
  scopeLabel: string
  tiles: TiledSessionTile[]
}

export interface CodexThreadGoal {
  threadId: string
  objective: string
  status: 'active' | 'paused' | 'budgetLimited' | 'complete'
  tokenBudget: number | null
  tokensUsed: number
  timeUsedSeconds: number
  createdAt: number
  updatedAt: number
  observedAtMs?: number
}

// Session type matching the database schema
export interface Session {
  id: string
  worktree_id: string | null
  project_id: string
  connection_id: string | null
  name: string | null
  status: 'active' | 'completed' | 'error'
  opencode_session_id: string | null
  claude_session_id: string | null
  agent_sdk: AgentSdk
  custom_provider_id?: string | null
  /** JSON RemoteLaunchInfo when this session was launched on a remote host. */
  remote_launch?: string | null
  mode: SessionMode
  session_type: 'default' | 'board-assistant' | 'shell-command'
  /** JSON SessionShellCommand: script snapshot + run state of a 'shell-command' session. */
  shell_command?: string | null
  model_provider_id: string | null
  model_id: string | null
  model_variant: string | null
  created_at: string
  updated_at: string
  completed_at: string | null
}

interface SessionState {
  // Data - keyed by worktree ID
  sessionsByWorktree: Map<string, Session[]>
  // Tab order - keyed by worktree ID, array of session IDs
  tabOrderByWorktree: Map<string, string[]>
  // Mode per session - keyed by session ID
  modeBySession: Map<string, SessionMode>
  // Super armed state per session - keyed by session ID (memory only, not persisted)
  superArmedBySession: Map<string, boolean>
  // Pending initial messages - keyed by session ID (e.g., code review prompts)
  pendingMessages: Map<string, string>
  // Pending plan approvals - keyed by session ID (from ExitPlanMode blocking tool)
  pendingPlans: Map<string, PendingPlan>
  // Pending follow-up messages - keyed by session ID, ordered queue of messages to auto-send
  pendingFollowUpMessages: Map<string, string[]>
  // Current Codex thread goals - keyed by Hive session ID
  codexGoalsBySession: Map<string, CodexThreadGoal>
  isLoading: boolean
  error: string | null

  // UI State
  activeSessionId: string | null
  activeWorktreeId: string | null
  // Persisted: last active session per worktree
  activeSessionByWorktree: Record<string, string>

  // Connection session state
  sessionsByConnection: Map<string, Session[]>
  tabOrderByConnection: Map<string, string[]>
  activeSessionByConnection: Record<string, string> // persisted
  activeConnectionId: string | null

  // Inline connection session viewing (in worktree mode)
  // When set, MainPane renders this connection session instead of the active worktree session.
  // Sidebar selection remains on the worktree.
  inlineConnectionSessionId: string | null

  // Transient signal: terminal session IDs that were closed since last acknowledgement.
  // MainPane subscribes to this to prune mountedTerminalSessionIds.
  closedTerminalSessionIds: Set<string>

  // Renderer-only refcount for sessions that need their always-mounted view kept alive.
  sessionMountRequests: Map<string, number>

  // Orphaned sessions (from archived worktrees) - read-only, not attached to any worktree
  orphanedSessions: Map<string, Session>

  // Pinned session state — sessions pinned to the kanban board
  pinnedSessionIds: Set<string>
  activePinnedSessionId: string | null

  // Board assistant state — project-scoped, one per project
  boardAssistantByProject: Map<string, Session>
  activeBoardAssistantProjectId: string | null

  // Tiled in-progress sessions tab — snapshot taken when the user clicks the
  // tile button on a board's In Progress column header. Not persisted.
  tiledSessionsTab: TiledSessionsTab | null
  isTiledSessionsActive: boolean
  // Mirror of MainPane's mountedTerminalSessionIds — terminal-backed sessions
  // whose views (and thus PTYs) were mounted this run and not closed. Used to
  // decide whether a terminal-backed session is "already running" (tiling a
  // non-mounted terminal session would spawn its process).
  mountedTerminalMirror: Set<string>
  // Agent-CLI sessions whose process a ticket-modal / tiled-slot mount
  // started: no live PTY and no mounted view when the first mount request
  // arrived. The last release kills such a process (the row stays active and
  // the next mount resumes it) unless the session was taken over meanwhile —
  // activating it anywhere, or closing it, drops it from this set.
  modalSpawnedSessionIds: Set<string>

  // Actions
  acknowledgeClosedTerminals: (ids: Set<string>) => void
  requestSessionMount: (sessionId: string) => void
  releaseSessionMount: (sessionId: string) => void
  /**
   * Last-release cleanup of a modal / tiled-slot mount: kills the session's
   * PTY when its row is completed, or when the mount itself spawned it
   * (modalSpawnedSessionIds), unless the session was re-engaged meanwhile.
   */
  destroyCompletedSessionTerminal: (sessionId: string) => Promise<void>
  /**
   * The session's process was stopped outside the renderer (e.g. the session
   * profiler's Stop): unmount its hidden terminal view so the next activation
   * remounts it and respawns the agent with --resume. Leaves the DB row and
   * the tabs untouched. A view that is on screen (active / pinned / inline
   * tab, or held by an open modal or tile) is kept mounted: pruning it would
   * blank the pane and let the still-activated session remount — respawning
   * the process right behind the user — so it shows its ended state instead.
   * Returns whether the view was released.
   */
  releaseSessionTerminal: (sessionId: string) => boolean
  openOrphanedSession: (session: Session) => void
  closeOrphanedSessions: () => void
  loadSessions: (worktreeId: string, projectId: string) => Promise<void>
  createSession: (
    worktreeId: string,
    projectId: string,
    agentSdkOverride?: AgentSdk,
    initialMode?: SessionMode,
    options?: {
      autoFocus?: boolean
      modelOverride?: SelectedModel
      pendingMessage?: string | null
      customProviderId?: string | null
      /** The session belongs to no ticket: do not attach it to one pre-assigned to the worktree. */
      skipKanbanAttach?: boolean
    }
  ) => Promise<{ success: boolean; session?: Session; error?: string }>
  closeSession: (
    sessionId: string,
    opts?: { abortIfRevived?: boolean; stopRemote?: boolean }
  ) => Promise<{ success: boolean; error?: string; aborted?: boolean }>
  reopenSession: (
    sessionId: string,
    worktreeId: string,
    opts?: { activate?: boolean; skipLifecycleLock?: boolean }
  ) => Promise<{ success: boolean; error?: string }>
  reopenConnectionSession: (
    sessionId: string,
    connectionId: string,
    opts?: { activate?: boolean; skipLifecycleLock?: boolean }
  ) => Promise<{ success: boolean; error?: string }>
  reactivateSession: (sessionId: string) => Promise<void>
  setActiveSession: (sessionId: string | null) => void
  setActiveWorktree: (worktreeId: string | null) => void
  updateSessionName: (sessionId: string, name: string) => Promise<boolean>
  reorderTabs: (worktreeId: string, fromIndex: number, toIndex: number) => void
  getSessionsForWorktree: (worktreeId: string) => Session[]
  getTabOrderForWorktree: (worktreeId: string) => string[]
  getSessionById: (sessionId: string) => Session | null
  hydrateSession: (session: Session) => void
  getSessionMode: (sessionId: string) => SessionMode
  getSuperArmed: (sessionId: string) => boolean
  toggleSessionMode: (sessionId: string) => Promise<void>
  toggleSuperMode: (sessionId: string) => Promise<void>
  toggleSuperPlanShortcut: (sessionId: string) => Promise<void>
  setSessionMode: (
    sessionId: string,
    mode: SessionMode,
    options?: { syncCliPermissionMode?: boolean; applyModeDefault?: boolean }
  ) => Promise<void>
  setSessionModel: (sessionId: string, model: SelectedModel) => Promise<void>
  applyDetectedSessionModel: (
    sessionId: string,
    model: { modelId: string; modelVariant?: string }
  ) => void
  setOpenCodeSessionId: (sessionId: string, opencodeSessionId: string | null) => void
  setClaudeSessionId: (sessionId: string, claudeSessionId: string | null) => void
  setPendingMessage: (sessionId: string, message: string) => void
  dequeuePendingMessage: (sessionId: string) => string | null
  requeuePendingMessage: (sessionId: string, message: string) => void
  consumePendingMessage: (sessionId: string) => string | null
  setPendingFollowUpMessages: (sessionId: string, messages: string[]) => void
  dequeueFollowUpMessage: (sessionId: string) => string | null
  requeueFollowUpMessageFront: (sessionId: string, message: string) => void
  consumeFollowUpMessage: (sessionId: string) => string | null
  enqueueFollowUpMessage: (sessionId: string, message: string) => void
  removeFollowUpMessageAt: (sessionId: string, index: number, expectedContent?: string) => void
  insertFollowUpMessageAt: (sessionId: string, index: number, message: string) => void
  closeOtherSessions: (worktreeId: string, keepSessionId: string) => Promise<void>
  closeSessionsToRight: (worktreeId: string, fromSessionId: string) => Promise<void>
  // Plan approval
  setPendingPlan: (sessionId: string, plan: PendingPlan) => void
  clearPendingPlan: (sessionId: string) => void
  getPendingPlan: (sessionId: string) => PendingPlan | null
  setCodexGoal: (sessionId: string, goal: CodexThreadGoal) => void
  clearCodexGoal: (sessionId: string) => void
  applyModeDefaultModel: (sessionId: string, newMode: SessionMode) => Promise<void>

  // Pinned session actions
  pinSessionToBoard: (sessionId: string) => Promise<void>
  unpinSessionFromBoard: (sessionId: string) => void
  setActivePinnedSession: (sessionId: string | null) => void
  loadPinnedSessions: (worktreeId: string) => Promise<void>

  // Inline connection session actions
  setInlineConnectionSession: (sessionId: string | null) => void
  clearInlineConnectionSession: () => void
  loadConnectionSessionsBackground: (connectionId: string) => Promise<void>

  // Board assistant actions
  loadBoardAssistantSession: (projectId: string) => Promise<void>
  createBoardAssistantSession: (
    projectId: string
  ) => Promise<{ success: boolean; session?: Session; error?: string }>
  closeBoardAssistantSession: (projectId: string) => Promise<{ success: boolean; error?: string }>
  focusBoardAssistantSession: (projectId: string) => void

  // Shell-command session actions
  createShellCommandSession: (input: {
    worktreeId: string
    projectId: string
    command: ProjectShellCommand
  }) => Promise<{ success: boolean; session?: Session; error?: string }>

  // Tiled sessions tab actions
  openTiledSessions: (tab: TiledSessionsTab) => void
  focusTiledSessions: () => void
  deactivateTiledSessions: () => void
  closeTiledSessions: () => void
  setMountedTerminalMirror: (ids: readonly string[]) => void
  clearBoardAssistantFocus: () => void

  // Connection session actions
  loadConnectionSessions: (connectionId: string) => Promise<void>
  createConnectionSession: (
    connectionId: string,
    agentSdkOverride?: AgentSdk,
    initialMode?: SessionMode,
    opts?: {
      autoFocus?: boolean
      modelOverride?: SelectedModel
      pendingMessage?: string | null
      customProviderId?: string | null
    }
  ) => Promise<{ success: boolean; session?: Session; error?: string }>
  setActiveConnectionSession: (sessionId: string | null) => void
  setActiveConnection: (connectionId: string | null) => void
  getSessionsForConnection: (connectionId: string) => Session[]
  getTabOrderForConnection: (connectionId: string) => string[]
  reorderConnectionTabs: (connectionId: string, fromIndex: number, toIndex: number) => void
  closeOtherConnectionSessions: (connectionId: string, keepSessionId: string) => Promise<void>
  closeConnectionSessionsToRight: (connectionId: string, fromSessionId: string) => Promise<void>
}

// Helper: find a session across both worktree and connection maps
function findSessionScope(
  state: SessionState,
  sessionId: string
): { type: 'worktree'; scopeId: string } | { type: 'connection'; scopeId: string } | null {
  for (const [worktreeId, sessions] of state.sessionsByWorktree.entries()) {
    if (sessions.some((s) => s.id === sessionId)) {
      return { type: 'worktree', scopeId: worktreeId }
    }
  }
  for (const [connectionId, sessions] of state.sessionsByConnection.entries()) {
    if (sessions.some((s) => s.id === sessionId)) {
      return { type: 'connection', scopeId: connectionId }
    }
  }
  return null
}

function findSessionInState(state: SessionState, sessionId: string): Session | null {
  for (const sessions of state.sessionsByWorktree.values()) {
    const found = sessions.find((session) => session.id === sessionId)
    if (found) return found
  }
  for (const sessions of state.sessionsByConnection.values()) {
    const found = sessions.find((session) => session.id === sessionId)
    if (found) return found
  }
  for (const session of state.boardAssistantByProject.values()) {
    if (session.id === sessionId) return session
  }
  return state.orphanedSessions.get(sessionId) ?? null
}

/** Ctrl+U: Claude Code's "delete to line start" in its input box. */
const CLI_CLEAR_INPUT_LINE = '\x15'
/**
 * Claude Code's own command that puts the CLI in plan mode from whatever mode it is in, typed
 * and submitted in one write. It is a local command: no turn starts and no UserPromptSubmit
 * fires, and in plan mode already it only answers "Already in plan mode". The line is cleared
 * first: unlike Shift+Tab, the command goes through the input box, and a draft the person had
 * typed there would otherwise be submitted with `/plan` appended to it (a draft of several
 * lines keeps the lines above the cursor's).
 */
export const CLAUDE_CLI_ENTER_PLAN_MODE = `${CLI_CLEAR_INPUT_LINE}/plan\r`
/** Shift+Tab: one step along the CLI's permission-mode cycle. */
const CLI_MODE_CYCLE_KEY = '\x1b[Z'

// Moves a live CLI agent into or out of plan mode when the session crosses the plan/build line.
//
// Claude Code: Shift+Tab cycles bypass-permissions → auto → default → accept-edits → plan →
// bypass-permissions (verified against claude 2.1.317 launched with either permission flag), so
// the number of presses that reach plan depends on the mode the CLI is in and on whether the
// account has auto mode; a fixed count (two, from when the cycle was default → accept-edits →
// plan) landed on default, and the session ran — and reported its prompts — outside plan mode.
// `/plan` reaches plan from any mode. Leaving takes one press: plan is followed by
// bypass-permissions, which both launch flag sets enable.
// Codex: the TUI has exactly two collaboration modes (Default ↔ Plan), one press either way.
export function syncClaudeCliPermissionModeIfNeeded(
  state: SessionState,
  sessionId: string,
  previousMode: SessionMode,
  nextMode: SessionMode
): void {
  const session = findSessionInState(state, sessionId)
  if (!isAgentCli(session?.agent_sdk)) return
  const wasPlanLike = previousMode === 'plan' || previousMode === 'super-plan'
  const isPlanLike = nextMode === 'plan' || nextMode === 'super-plan'
  if (wasPlanLike === isPlanLike) return

  if (isPlanLike && !isCodexCli(session?.agent_sdk)) {
    terminalApi.write(sessionId, CLAUDE_CLI_ENTER_PLAN_MODE)
    return
  }
  terminalApi.write(sessionId, CLI_MODE_CYCLE_KEY)
}

export const useSessionStore = create<SessionState>()(
  persist(
    (set, get) => ({
      // Initial state
      sessionsByWorktree: new Map(),
      tabOrderByWorktree: new Map(),
      modeBySession: new Map(),
      superArmedBySession: new Map(),
      pendingMessages: new Map(),
      pendingPlans: new Map(),
      pendingFollowUpMessages: new Map(),
      codexGoalsBySession: new Map(),
      isLoading: false,
      error: null,
      activeSessionId: null,
      activeWorktreeId: null,
      activeSessionByWorktree: {},

      // Connection session state
      sessionsByConnection: new Map(),
      tabOrderByConnection: new Map(),
      activeSessionByConnection: {},
      activeConnectionId: null,
      inlineConnectionSessionId: null,
      closedTerminalSessionIds: new Set<string>(),
      sessionMountRequests: new Map(),

      // Orphaned sessions
      orphanedSessions: new Map(),

      // Pinned session state
      pinnedSessionIds: new Set<string>(),
      activePinnedSessionId: null,

      // Board assistant state
      boardAssistantByProject: new Map(),
      activeBoardAssistantProjectId: null,

      tiledSessionsTab: null,
      isTiledSessionsActive: false,
      mountedTerminalMirror: new Set<string>(),
      modalSpawnedSessionIds: new Set<string>(),

      acknowledgeClosedTerminals: (ids: Set<string>) => {
        set((state) => {
          const remaining = new Set(state.closedTerminalSessionIds)
          for (const id of ids) remaining.delete(id)
          return { closedTerminalSessionIds: remaining }
        })
      },

      requestSessionMount: (sessionId: string) => {
        const isFirstRequest = !get().sessionMountRequests.has(sessionId)
        set((state) => {
          const requests = new Map(state.sessionMountRequests)
          requests.set(sessionId, (requests.get(sessionId) ?? 0) + 1)
          return { sessionMountRequests: requests }
        })
        // Decided before MainPane admits the view (and its mount spawns the
        // process): did this mount bring the session's process to life?
        if (isFirstRequest) probeModalSpawn(sessionId)
      },

      releaseSessionMount: (sessionId: string) => {
        set((state) => {
          const requests = new Map(state.sessionMountRequests)
          const nextCount = (requests.get(sessionId) ?? 0) - 1
          if (nextCount > 0) {
            requests.set(sessionId, nextCount)
          } else {
            requests.delete(sessionId)
          }
          return { sessionMountRequests: requests }
        })
      },

      // Kill the PTY of a tab-less session once the last mount request
      // releases it, when either
      // - its row is completed: ticket modals resume completed sessions of
      //   Done tickets on open, and the respawned process would otherwise
      //   outlive the modal with no tab left to close it from; or
      // - the mount itself spawned the process (modalSpawnedSessionIds) and no
      //   live ticket rides the session. A ticket that is not done, merged or
      //   archived keeps its process whoever spawned it: a session only ends
      //   when its ticket enters done or merged (moveTicket), never because a
      //   modal closed on it in Review. Only the process dies: the row stays
      //   active, the tabs are untouched, and the next mount resumes the
      //   session. A short grace window lets a quick re-open re-attach instead.
      // Guards: never kill a session that was re-engaged in the meantime —
      // re-mounted by another modal, navigated to (active / pinned / inline
      // session), or actively working/awaiting input per its hook-driven
      // status (a background follow-up may not have flipped the DB row back
      // to active yet). A modal-spawned process is also kept while it has
      // work the kill would lose: a queued prompt or follow-up, a pending
      // plan, or running background work.
      destroyCompletedSessionTerminal: async (sessionId: string) => {
        // The provenance probe of this mount may still be in flight (a modal
        // closed right after opening) — its answer decides the path below.
        const probe = modalSpawnProbes.get(sessionId)
        if (probe) await probe.promise
        if (get().modalSpawnedSessionIds.has(sessionId)) {
          const generation = (modalReleaseGenerations.get(sessionId) ?? 0) + 1
          modalReleaseGenerations.set(sessionId, generation)
          await new Promise((resolve) => setTimeout(resolve, MODAL_SPAWNED_RELEASE_GRACE_MS))
          // A later release restarted the window — that one does the cleanup.
          if (modalReleaseGenerations.get(sessionId) !== generation) return
          modalReleaseGenerations.delete(sessionId)
        }

        return withSessionLifecycleLock(sessionId, async () => {
          const isReEngaged = async (): Promise<boolean> => {
            if (isSessionReactivating(sessionId)) return true
            if (get().sessionMountRequests.has(sessionId)) return true
            if (isSessionOnScreen(get(), sessionId)) return true
            const { useWorktreeStatusStore } = await import('./useWorktreeStatusStore')
            const status = useWorktreeStatusStore.getState().sessionStatuses[sessionId]?.status
            return (
              status === 'working' ||
              status === 'planning' ||
              status === 'answering' ||
              status === 'permission' ||
              status === 'command_approval'
            )
          }
          const hasPendingWork = async (): Promise<boolean> => {
            const state = get()
            if (state.pendingMessages.has(sessionId)) return true
            if (state.pendingPlans.has(sessionId)) return true
            if ((state.pendingFollowUpMessages.get(sessionId)?.length ?? 0) > 0) return true
            const { useWorktreeStatusStore } = await import('./useWorktreeStatusStore')
            const statusState = useWorktreeStatusStore.getState()
            const entry = statusState.sessionStatuses[sessionId]
            if (entry?.status === 'plan_ready') return true
            // A turn that only paused (a scheduled wakeup, /loop, a cron, a
            // monitor): those live in the CLI process and die with it.
            // So does a wakeup scheduled for later, which did not hold the turn open.
            if (isPausedSessionEntry(entry)) return true
            if ((entry?.pendingWakeups ?? 0) > 0 || (entry?.laterWakeups ?? 0) > 0) return true
            return sessionId in statusState.backgroundWorkBySession
          }
          // Decided here rather than when the modal opened: the ticket can
          // change column during the grace window. Links that cannot be read
          // keep the process.
          const servesLiveTicket = async (): Promise<boolean> => {
            try {
              const { isSessionServingLiveTicket } = await import('./useKanbanStore')
              return await isSessionServingLiveTicket(sessionId)
            } catch {
              return true
            }
          }

          if (await isReEngaged()) return
          let dbSession: Session | null = null
          try {
            dbSession = await dbApi.session.get<Session>(sessionId)
          } catch {
            return
          }
          if (!dbSession || !isTerminalBacked(dbSession.agent_sdk)) return
          const isCompleted = dbSession.status === 'completed'
          // Re-read after the async gap: activating or closing the session
          // meanwhile drops it from the set.
          const isModalSpawned = (): boolean =>
            get().modalSpawnedSessionIds.has(sessionId) && isAgentCli(dbSession?.agent_sdk)
          if (!isCompleted && !isModalSpawned()) return
          if (!isCompleted && (await servesLiveTicket())) return
          // Re-check after the async gap — the session may have been re-engaged
          // while the DB reads were in flight.
          if (await isReEngaged()) return
          if (!isCompleted && (!isModalSpawned() || (await hasPendingWork()))) return
          try {
            unwrapEnvelope(await terminalApi.destroy(sessionId))
          } catch {
            // Best-effort — PTY may already be gone
          }
          set((state) => ({
            closedTerminalSessionIds: new Set([...state.closedTerminalSessionIds, sessionId]),
            modalSpawnedSessionIds: withoutModalSpawned(state.modalSpawnedSessionIds, sessionId)
          }))
        })
      },

      releaseSessionTerminal: (sessionId: string) => {
        cancelModalSpawnProbe(sessionId)
        const state = get()
        const shown =
          isSessionOnScreen(state, sessionId) || state.sessionMountRequests.has(sessionId)
        set((s) => ({
          closedTerminalSessionIds: shown
            ? s.closedTerminalSessionIds
            : new Set([...s.closedTerminalSessionIds, sessionId]),
          modalSpawnedSessionIds: withoutModalSpawned(s.modalSpawnedSessionIds, sessionId)
        }))
        return !shown
      },

      // Load sessions for a worktree from database (only active sessions for tabs)
      loadSessions: async (worktreeId: string, _projectId: string) => {
        // Also load board assistant session for this project (fire-and-forget)
        void get().loadBoardAssistantSession(_projectId)
        // Only show loading indicator when no sessions are cached yet.
        // When sessions already exist (e.g., after createSession populated them),
        // skip the indicator to avoid unmounting active SessionViews mid-init.
        const hasCached = get().sessionsByWorktree.has(worktreeId)
        set({ isLoading: !hasCached, error: null })
        try {
          // Only load active sessions - completed sessions appear in history only
          const sessions = await dbApi.session.getActiveByWorktree<Session>(worktreeId)

          // Also load pinned sessions for this worktree
          const pinnedSessions = await dbApi.session.getPinnedSessions<Session>(worktreeId)
          const pinnedIds = new Set(pinnedSessions.map((s: { id: string }) => s.id))

          // Sort by updated_at descending (most recent first)
          const sortedSessions = sessions
            .filter(isVisibleSession)
            .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime())

          set((state) => {
            const newSessionsMap = new Map(state.sessionsByWorktree)

            // Merge: preserve sessions in the store that the DB read may have missed.
            // This prevents a race where createSession adds a session to the store,
            // but a concurrent loadSessions (triggered by selectedWorktreeId change)
            // reads from the DB before the write commits and overwrites with an empty list.
            const existingInStore = (newSessionsMap.get(worktreeId) || []).filter(isVisibleSession)
            const dbSessionIds = new Set(sortedSessions.map((s) => s.id))
            const missingFromDb = existingInStore.filter((s) => !dbSessionIds.has(s.id))
            const merged =
              missingFromDb.length > 0 ? [...sortedSessions, ...missingFromDb] : sortedSessions
            newSessionsMap.set(worktreeId, merged)

            // Initialize tab order if not exists - use session IDs in sorted order
            const newTabOrderMap = new Map(state.tabOrderByWorktree)
            // Use merged list (not just sortedSessions) for tab-order sync
            // so that recently-created sessions aren't dropped from the order.
            const allSessionIds = new Set(merged.map((s) => s.id))
            if (!newTabOrderMap.has(worktreeId)) {
              newTabOrderMap.set(
                worktreeId,
                merged.map((s) => s.id)
              )
            } else {
              // Sync tab order with actual sessions (remove deleted, add new)
              const existingOrder = newTabOrderMap.get(worktreeId)!
              const validOrder = existingOrder.filter((id) => allSessionIds.has(id))
              const newIds = merged.map((s) => s.id).filter((id) => !validOrder.includes(id))
              newTabOrderMap.set(worktreeId, [...validOrder, ...newIds])
            }

            // Populate mode map from loaded sessions
            const newModeMap = new Map(state.modeBySession)
            for (const session of merged) {
              if (!newModeMap.has(session.id)) {
                newModeMap.set(session.id, session.mode || 'build')
              }
            }

            // Set active session if none selected and sessions exist.
            // Skip while the tiled-sessions tab holds the pane — it nulls
            // activeSessionId on purpose; restoring here would fight it.
            let activeSessionId = state.activeSessionId
            if (
              state.activeWorktreeId === worktreeId &&
              !activeSessionId &&
              !state.isTiledSessionsActive
            ) {
              // Try to restore persisted active session
              const persistedSessionId = state.activeSessionByWorktree[worktreeId]
              const boardMode = useSettingsStore.getState().boardMode

              if (persistedSessionId === BOARD_TAB_ID && boardMode === 'sticky-tab') {
                // Board tab is valid in sticky-tab mode
                activeSessionId = BOARD_TAB_ID
              } else if (persistedSessionId === BOARD_TAB_ID && boardMode === 'toggle') {
                // Mode was switched away from sticky — fall back to first session
                if (sortedSessions.length > 0) {
                  const tabOrder = newTabOrderMap.get(worktreeId)!
                  activeSessionId = tabOrder[0] || sortedSessions[0].id
                }
              } else if (sortedSessions.length > 0) {
                const sessionExists =
                  persistedSessionId && sortedSessions.some((s) => s.id === persistedSessionId)

                if (sessionExists) {
                  activeSessionId = persistedSessionId
                } else if (boardMode === 'sticky-tab') {
                  // No persisted session, sticky-tab mode: default to board
                  activeSessionId = BOARD_TAB_ID
                } else {
                  const tabOrder = newTabOrderMap.get(worktreeId)!
                  activeSessionId = tabOrder[0] || sortedSessions[0].id
                }
              } else if (boardMode === 'sticky-tab') {
                // No sessions at all, sticky-tab mode: default to board
                activeSessionId = BOARD_TAB_ID
              }
            }

            return {
              sessionsByWorktree: newSessionsMap,
              tabOrderByWorktree: newTabOrderMap,
              modeBySession: newModeMap,
              pinnedSessionIds: pinnedIds,
              isLoading: false,
              activeSessionId
            }
          })
        } catch (error) {
          set({
            error: error instanceof Error ? error.message : 'Failed to load sessions',
            isLoading: false
          })
        }
      },

      // Create a new session
      createSession: async (
        worktreeId: string,
        projectId: string,
        agentSdkOverride?: AgentSdk,
        initialMode?: SessionMode,
        options?: {
          autoFocus?: boolean
          modelOverride?: SelectedModel
          pendingMessage?: string | null
          customProviderId?: string | null
          skipKanbanAttach?: boolean
        }
      ) => {
        try {
          const autoFocus = options?.autoFocus !== false
          const { agentSdk: defaultAgentSdk, model: defaultModel } =
            resolveSessionCreationSelection({
              worktreeId,
              agentSdkOverride,
              initialMode,
              modelOverride: options?.modelOverride,
              customProviderId: options?.customProviderId
            })
          // Custom providers run their own command through the login shell —
          // stock-claude detection (`which claude` in the Electron process) is
          // irrelevant to them and can false-negative on GUI launches. Blocked
          // up front on Windows (no POSIX login shell) so no dead session or
          // ticket move happens before the spawn-time rejection.
          const usesCustomProvider =
            !!options?.customProviderId && defaultAgentSdk === 'claude-code-cli'
          if (usesCustomProvider && isWindows()) {
            return { success: false, error: 'Custom providers are not supported on Windows yet' }
          }
          const unavailableProviderError = usesCustomProvider
            ? null
            : getUnavailableProviderError(defaultAgentSdk)
          if (unavailableProviderError) {
            return { success: false, error: unavailableProviderError }
          }

          const isTerminal = defaultAgentSdk === 'terminal'

          const existingSessions = get().sessionsByWorktree.get(worktreeId) || []
          const sessionNumber = existingSessions.length + 1

          const session = await dbApi.session.create<Session>({
            worktree_id: worktreeId,
            project_id: projectId,
            name: isTerminal ? `Terminal ${sessionNumber}` : `Session ${sessionNumber}`,
            agent_sdk: defaultAgentSdk,
            ...(options?.customProviderId && defaultAgentSdk === 'claude-code-cli'
              ? { custom_provider_id: options.customProviderId }
              : {}),
            mode: initialMode || 'build',
            ...(defaultModel
              ? {
                  model_provider_id: defaultModel.providerID,
                  model_id: defaultModel.modelID,
                  model_variant: defaultModel.variant ?? null
                }
              : {})
          })

          // Clear file viewer so the new session takes focus in MainPane
          if (autoFocus) {
            const { useFileViewerStore } = await import('./useFileViewerStore')
            useFileViewerStore.getState().setActiveFile(null)
            useFileViewerStore.getState().clearActiveDiff()
          }

          set((state) => {
            // Session data — always updated
            const newSessionsMap = new Map(state.sessionsByWorktree)
            const existingSessions = newSessionsMap.get(worktreeId) || []
            newSessionsMap.set(worktreeId, [session, ...existingSessions])

            // Add to tab order at the end
            const newTabOrderMap = new Map(state.tabOrderByWorktree)
            const existingOrder = newTabOrderMap.get(worktreeId) || []
            newTabOrderMap.set(worktreeId, [...existingOrder, session.id])

            // Initialize mode for new session
            const newModeMap = new Map(state.modeBySession)
            newModeMap.set(session.id, session.mode || 'build')

            const base = {
              sessionsByWorktree: newSessionsMap,
              tabOrderByWorktree: newTabOrderMap,
              modeBySession: newModeMap,
              ...(options?.pendingMessage
                ? {
                    pendingMessages: new Map(state.pendingMessages).set(
                      session.id,
                      options.pendingMessage
                    )
                  }
                : {})
            }

            // Focus state — only when autoFocus is true
            if (autoFocus) {
              return {
                ...base,
                activeSessionId: session.id,
                activeSessionByWorktree: {
                  ...state.activeSessionByWorktree,
                  [worktreeId]: session.id
                }
              }
            }

            return base
          })

          // Notify kanban store — auto-attaches pre-assigned tickets to this session.
          // Wrapped in its own try-catch so a handler error can never break session creation.
          try {
            if (!options?.skipKanbanAttach) {
              notifyKanbanNewSession(session.id, worktreeId, projectId, session.mode || 'build')
            }
          } catch {
            // Non-critical — session was created successfully regardless
          }

          // Auto-attach non-outdated diff comments so the new session starts with context.
          // Lazy import to avoid circular dependencies (same pattern as kanban above).
          try {
            const { useDiffCommentStore } = await import('./useDiffCommentStore')
            useDiffCommentStore.getState().attachAllToChat(worktreeId)
          } catch {
            // Non-critical — session was created successfully regardless
          }

          return { success: true, session }
        } catch (error) {
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Failed to create session'
          }
        }
      },

      // Close a session tab (removes from tab view, keeps in database for history)
      // Scope-agnostic: works for both worktree and connection sessions
      closeSession: async (
        sessionId: string,
        opts?: { abortIfRevived?: boolean; stopRemote?: boolean }
      ) =>
        withSessionLifecycleLock(sessionId, async () => {
          // Atomic guard for background closes (ticket entered Done): a revival
          // that queued behind this lock marked itself synchronously before
          // waiting, so checking here — inside the lock, before the
          // completed-write — makes guard and transition atomic. Explicit user
          // closes (tab X, archive) do not pass the flag and always proceed.
          if (opts?.abortIfRevived && isSessionReactivating(sessionId)) {
            return { success: false, aborted: true, error: 'Session was revived concurrently' }
          }
          try {
            // Find the session to determine type and gather disconnect info
            let isTerminalSession = false
            let opencodeSessionId: string | null = null
            let sessionWorktreeId: string | null = null
            let remoteLaunchRaw: string | null = null
            let foundInStore = false

            for (const [worktreeId, sessions] of get().sessionsByWorktree.entries()) {
              const found = sessions.find((s) => s.id === sessionId)
              if (found) {
                isTerminalSession = isTerminalBacked(found.agent_sdk)
                opencodeSessionId = found.opencode_session_id
                sessionWorktreeId = worktreeId
                remoteLaunchRaw = found.remote_launch ?? null
                foundInStore = true
                break
              }
            }
            if (!sessionWorktreeId) {
              for (const sessions of get().sessionsByConnection.values()) {
                const found = sessions.find((s) => s.id === sessionId)
                if (found) {
                  isTerminalSession = isTerminalBacked(found.agent_sdk)
                  opencodeSessionId = found.opencode_session_id
                  remoteLaunchRaw = found.remote_launch ?? null
                  foundInStore = true
                  break
                }
              }
            }
            // Board-driven closes (ticket moved to done) can target sessions of
            // worktrees never loaded into this store — fall back to the DB row so
            // terminal-backed sessions still get their PTY destroyed.
            if (!foundInStore) {
              try {
                const dbSession = await dbApi.session.get<Session>(sessionId)
                if (dbSession) {
                  isTerminalSession = isTerminalBacked(dbSession.agent_sdk)
                  opencodeSessionId = dbSession.opencode_session_id
                  sessionWorktreeId = dbSession.worktree_id
                  remoteLaunchRaw = dbSession.remote_launch ?? null
                }
              } catch {
                // Best-effort — proceed with the store-derived (empty) info
              }
            }

            // Ticket-done closes stop remote-launched agents (a tmux on a
            // remote host) before completing: a local-only close would leave
            // that agent running forever. This runs INSIDE the lifecycle lock,
            // after the abortIfRevived check, so a queued revival can never
            // lose its remote process to a stale stop. On failure the session
            // stays linked (and alive) — the caller surfaces the error.
            if (opts?.stopRemote) {
              // The store copy can predate a later remote launch (teleport
              // writes remote_launch to the DB row only) — the DB is the
              // authority on whether a remote agent exists.
              if (foundInStore) {
                try {
                  const freshRow = await dbApi.session.get<Session>(sessionId)
                  if (freshRow) remoteLaunchRaw = freshRow.remote_launch ?? null
                } catch {
                  // Fall back to the store copy
                }
              }
              const remoteInfo = parseRemoteLaunch(remoteLaunchRaw)
              if (remoteInfo?.role === 'client' && !remoteInfo.stoppedAt) {
                try {
                  await remoteLaunchApi.stop({ sessionId })
                } catch (error) {
                  return {
                    success: false,
                    error: `remote stop failed: ${error instanceof Error ? error.message : String(error)}`
                  }
                }
                try {
                  const { useRemoteLaunchStore } = await import('./useRemoteLaunchStore')
                  useRemoteLaunchStore.getState().markStopped(sessionId)
                } catch {
                  // Bookkeeping only — the remote agent is already stopped
                }
              }
            }

            // Mark session as completed instead of deleting
            // This preserves it in session history
            await dbApi.session.update<Session>(sessionId, {
              status: 'completed',
              completed_at: new Date().toISOString()
            })

            // A revival may have started while the completed-write above was in
            // flight — re-check before tearing down the process. The revival
            // flips the row back to active and keeps (or respawns into) the
            // live PTY, so skipping the destroy here is the consistent outcome.
            const revivedMidClose = isSessionReactivating(sessionId)

            // Destroy PTY for terminal sessions
            if (isTerminalSession && !revivedMidClose) {
              try {
                unwrapEnvelope(await terminalApi.destroy(sessionId))
              } catch {
                // Best-effort cleanup — PTY may already be gone
              }
            }

            // A closed session has no live status. The destroy path above
            // removes exit listeners before killing, so no pty_exit status
            // overwrites a pre-close 'working' — left in place, that stale
            // entry would later veto the modal-release cleanup of a
            // modal-resumed PTY (isReEngaged) and strand the process.
            if (!revivedMidClose) {
              try {
                const { useWorktreeStatusStore } = await import('./useWorktreeStatusStore')
                useWorktreeStatusStore.getState().clearSessionStatus(sessionId)
              } catch {
                // Best-effort — a stale badge is preferable to a failed close
              }
            }

            // Disconnect agent SDK session to free main-process resources
            // (session state, abort controllers, cached data).
            // Best-effort — session may already be disconnected.
            if (!isTerminalSession && !revivedMidClose && opencodeSessionId && sessionWorktreeId) {
              try {
                // Resolve worktree filesystem path from worktree ID
                let worktreePath: string | null = null
                for (const worktrees of useWorktreeStore.getState().worktreesByProject.values()) {
                  const wt = worktrees.find((w) => w.id === sessionWorktreeId)
                  if (wt) {
                    worktreePath = wt.path
                    break
                  }
                }
                if (!worktreePath) {
                  // Board-driven closes can target sessions of projects never
                  // loaded into the store — resolve from the DB so the SDK
                  // session still gets disconnected instead of leaking
                  // main-process implementer state.
                  worktreePath =
                    (await dbApi.worktree.get<{ path: string }>(sessionWorktreeId))?.path ?? null
                }
                if (worktreePath) {
                  unwrapEnvelope(await opencodeApi.disconnect(worktreePath, opencodeSessionId))
                }
              } catch {
                // Best-effort cleanup — session may already be disconnected
              }
            }

            // A closed session's process is gone for good: no modal release may
            // act on it any more.
            cancelModalSpawnProbe(sessionId)
            set((state) => {
              const newWorktreeSessionsMap = new Map(state.sessionsByWorktree)
              const newWorktreeTabOrderMap = new Map(state.tabOrderByWorktree)
              const newConnectionSessionsMap = new Map(state.sessionsByConnection)
              const newConnectionTabOrderMap = new Map(state.tabOrderByConnection)
              const newOrphanedSessions = new Map(state.orphanedSessions)
              // Clone up-front so both the orphan early-return and the main path
              // drop any queued follow-up messages for the closed session — keeping
              // the renderer map consistent with the main-process `Set` cleared below.
              const newPendingFollowUps = new Map(state.pendingFollowUpMessages)
              newPendingFollowUps.delete(sessionId)
              let newActiveSessionId = state.activeSessionId

              // Check if this is an orphaned session
              if (newOrphanedSessions.has(sessionId)) {
                newOrphanedSessions.delete(sessionId)
                if (state.activeSessionId === sessionId) {
                  newActiveSessionId = null
                }
                return {
                  orphanedSessions: newOrphanedSessions,
                  activeSessionId: newActiveSessionId,
                  pendingFollowUpMessages: newPendingFollowUps,
                  modalSpawnedSessionIds: withoutModalSpawned(
                    state.modalSpawnedSessionIds,
                    sessionId
                  )
                }
              }

              // Check worktree sessions first
              let foundInWorktree = false
              for (const [worktreeId, sessions] of newWorktreeSessionsMap.entries()) {
                const filtered = sessions.filter((s) => s.id !== sessionId)
                if (filtered.length !== sessions.length) {
                  foundInWorktree = true
                  newWorktreeSessionsMap.set(worktreeId, filtered)

                  // Update tab order
                  const tabOrder = newWorktreeTabOrderMap.get(worktreeId) || []
                  const sessionIndex = tabOrder.indexOf(sessionId)
                  const newOrder = tabOrder.filter((id) => id !== sessionId)
                  newWorktreeTabOrderMap.set(worktreeId, newOrder)

                  // If closing the active session, select another one
                  if (state.activeSessionId === sessionId) {
                    if (newOrder.length > 0) {
                      const newIndex = Math.min(sessionIndex, newOrder.length - 1)
                      newActiveSessionId = newOrder[newIndex]
                    } else {
                      const boardMode = useSettingsStore.getState().boardMode
                      newActiveSessionId = boardMode === 'sticky-tab' ? BOARD_TAB_ID : null
                    }
                  }
                  break
                }
              }

              // Check connection sessions if not found in worktree
              if (!foundInWorktree) {
                for (const [connectionId, sessions] of newConnectionSessionsMap.entries()) {
                  const filtered = sessions.filter((s) => s.id !== sessionId)
                  if (filtered.length !== sessions.length) {
                    newConnectionSessionsMap.set(connectionId, filtered)

                    // Update tab order
                    const tabOrder = newConnectionTabOrderMap.get(connectionId) || []
                    const sessionIndex = tabOrder.indexOf(sessionId)
                    const newOrder = tabOrder.filter((id) => id !== sessionId)
                    newConnectionTabOrderMap.set(connectionId, newOrder)

                    // If closing the active session, select another one
                    if (state.activeSessionId === sessionId) {
                      if (newOrder.length > 0) {
                        const newIndex = Math.min(sessionIndex, newOrder.length - 1)
                        newActiveSessionId = newOrder[newIndex]
                      } else {
                        const boardMode = useSettingsStore.getState().boardMode
                        newActiveSessionId = boardMode === 'sticky-tab' ? BOARD_TAB_ID : null
                      }
                    }
                    break
                  }
                }
              }

              // Update persisted active session mappings
              const newActiveByWorktree = { ...state.activeSessionByWorktree }
              for (const [worktreeId] of newWorktreeSessionsMap.entries()) {
                if (newActiveByWorktree[worktreeId] === sessionId) {
                  if (newActiveSessionId) {
                    newActiveByWorktree[worktreeId] = newActiveSessionId
                  } else {
                    delete newActiveByWorktree[worktreeId]
                  }
                }
              }

              const newActiveByConnection = { ...state.activeSessionByConnection }
              for (const [connectionId] of newConnectionSessionsMap.entries()) {
                if (newActiveByConnection[connectionId] === sessionId) {
                  if (newActiveSessionId) {
                    newActiveByConnection[connectionId] = newActiveSessionId
                  } else {
                    delete newActiveByConnection[connectionId]
                  }
                }
              }

              const newClosedTerminals = isTerminalSession
                ? new Set([...state.closedTerminalSessionIds, sessionId])
                : state.closedTerminalSessionIds

              // Clean up pinned session state if the closed session was pinned
              const newPinnedIds = new Set(state.pinnedSessionIds)
              newPinnedIds.delete(sessionId)

              return {
                sessionsByWorktree: newWorktreeSessionsMap,
                tabOrderByWorktree: newWorktreeTabOrderMap,
                sessionsByConnection: newConnectionSessionsMap,
                tabOrderByConnection: newConnectionTabOrderMap,
                activeSessionId: newActiveSessionId,
                activeSessionByWorktree: newActiveByWorktree,
                activeSessionByConnection: newActiveByConnection,
                closedTerminalSessionIds: newClosedTerminals,
                pinnedSessionIds: newPinnedIds,
                pendingFollowUpMessages: newPendingFollowUps,
                modalSpawnedSessionIds: withoutModalSpawned(
                  state.modalSpawnedSessionIds,
                  sessionId
                ),
                activePinnedSessionId:
                  state.activePinnedSessionId === sessionId ? null : state.activePinnedSessionId
              }
            })

            pushQueuedState(sessionId, false)
            emitSessionClosed(sessionId)
            return { success: true }
          } catch (error) {
            return {
              success: false,
              error: error instanceof Error ? error.message : 'Failed to close session'
            }
          }
        }),

      // Reopen a closed session (from history) - marks as active and adds to tabs.
      // opts.activate=false restores the tab without stealing focus — used by
      // background flows (follow-up sends, plan approvals) where the user
      // should stay where they are.
      reopenSession: async (
        sessionId: string,
        worktreeId: string,
        opts?: { activate?: boolean; skipLifecycleLock?: boolean }
      ) => {
        const run = async (): Promise<{ success: boolean; error?: string }> => {
          const activate = opts?.activate !== false
          // Guard the revival window: a concurrent completed-session cleanup
          // must not kill the PTY while the DB flip is in flight.
          markReactivating(sessionId)
          try {
            // 1. Update database status first - this ensures persistence
            const updatedSession = await dbApi.session.update<Session>(sessionId, {
              status: 'active',
              completed_at: null
            })

            if (!updatedSession) {
              return { success: false, error: 'Session not found' }
            }

            // 2. Clear all prompt stores BEFORE activating session to prevent stale/malformed data
            const [
              { useQuestionStore },
              { usePermissionStore },
              { useCommandApprovalStore },
              { useFileViewerStore }
            ] = await Promise.all([
              import('./useQuestionStore'),
              import('./usePermissionStore'),
              import('./useCommandApprovalStore'),
              import('./useFileViewerStore')
            ])

            // Clear any stale prompts from previous session state
            useQuestionStore.getState().clearSession(sessionId)
            usePermissionStore.getState().clearSession(sessionId)
            useCommandApprovalStore.getState().clearSession(sessionId)
            if (activate) {
              // Clear file viewer so session takes focus
              useFileViewerStore.getState().setActiveFile(null)
              useFileViewerStore.getState().clearActiveDiff()
            }

            // 3. Update state to add the session to tabs (and make it active)
            set((state) => {
              const newSessionsMap = new Map(state.sessionsByWorktree)
              const existingSessions = newSessionsMap.get(worktreeId) || []

              // Add the reopened session if not already present
              let updatedSessions: typeof existingSessions
              const existingIndex = existingSessions.findIndex((s) => s.id === sessionId)
              if (existingIndex >= 0) {
                // Update the existing session with fresh data
                updatedSessions = [...existingSessions]
                updatedSessions[existingIndex] = updatedSession
              } else {
                // Prepend the reopened session to the list
                updatedSessions = [updatedSession, ...existingSessions]
              }

              newSessionsMap.set(worktreeId, updatedSessions)

              // Add to tab order if not already there
              const newTabOrderMap = new Map(state.tabOrderByWorktree)
              const existingOrder = newTabOrderMap.get(worktreeId) || []
              if (!existingOrder.includes(sessionId)) {
                newTabOrderMap.set(worktreeId, [...existingOrder, sessionId])
              }

              return {
                sessionsByWorktree: newSessionsMap,
                tabOrderByWorktree: newTabOrderMap,
                ...(activate ? { activeSessionId: sessionId, activeWorktreeId: worktreeId } : {})
              }
            })

            return { success: true }
          } catch (error) {
            return {
              success: false,
              error: error instanceof Error ? error.message : 'Failed to reopen session'
            }
          } finally {
            unmarkReactivating(sessionId)
          }
        }
        // reactivateSession already holds the lifecycle lock — a nested
        // acquisition would deadlock, so it opts out here.
        return opts?.skipLifecycleLock ? run() : withSessionLifecycleLock(sessionId, run)
      },

      // Reopen a closed connection session (from history).
      // opts.activate=false restores the tab without stealing focus.
      reopenConnectionSession: async (
        sessionId: string,
        connectionId: string,
        opts?: { activate?: boolean; skipLifecycleLock?: boolean }
      ) => {
        const run = async (): Promise<{ success: boolean; error?: string }> => {
          const activate = opts?.activate !== false
          markReactivating(sessionId)
          try {
            // 1. Update database status first - this ensures persistence
            const updatedSession = await dbApi.session.update<Session>(sessionId, {
              status: 'active',
              completed_at: null
            })

            if (!updatedSession) {
              return { success: false, error: 'Session not found' }
            }

            // 2. Clear all prompt stores BEFORE activating session
            const [
              { useQuestionStore },
              { usePermissionStore },
              { useCommandApprovalStore },
              { useFileViewerStore }
            ] = await Promise.all([
              import('./useQuestionStore'),
              import('./usePermissionStore'),
              import('./useCommandApprovalStore'),
              import('./useFileViewerStore')
            ])

            useQuestionStore.getState().clearSession(sessionId)
            usePermissionStore.getState().clearSession(sessionId)
            useCommandApprovalStore.getState().clearSession(sessionId)
            if (activate) {
              useFileViewerStore.getState().setActiveFile(null)
              useFileViewerStore.getState().clearActiveDiff()
            }

            // 3. Update state to add the session to tabs (and make it active)
            set((state) => {
              const newSessionsMap = new Map(state.sessionsByConnection)
              const existingSessions = newSessionsMap.get(connectionId) || []

              // Add the reopened session if not already present
              let updatedSessions: typeof existingSessions
              const existingIndex = existingSessions.findIndex((s) => s.id === sessionId)
              if (existingIndex >= 0) {
                // Update the existing session with fresh data
                updatedSessions = [...existingSessions]
                updatedSessions[existingIndex] = updatedSession
              } else {
                // Prepend the reopened session to the list
                updatedSessions = [updatedSession, ...existingSessions]
              }

              newSessionsMap.set(connectionId, updatedSessions)

              // Add to tab order if not already there
              const newTabOrderMap = new Map(state.tabOrderByConnection)
              const existingOrder = newTabOrderMap.get(connectionId) || []
              if (!existingOrder.includes(sessionId)) {
                newTabOrderMap.set(connectionId, [...existingOrder, sessionId])
              }

              return {
                sessionsByConnection: newSessionsMap,
                tabOrderByConnection: newTabOrderMap,
                ...(activate
                  ? {
                      activeSessionId: sessionId,
                      activeConnectionId: connectionId,
                      activeWorktreeId: null
                    }
                  : {})
              }
            })

            return { success: true }
          } catch (error) {
            return {
              success: false,
              error: error instanceof Error ? error.message : 'Failed to reopen connection session'
            }
          } finally {
            unmarkReactivating(sessionId)
          }
        }
        return opts?.skipLifecycleLock ? run() : withSessionLifecycleLock(sessionId, run)
      },

      // Flip a completed session back to active and restore its tab WITHOUT
      // changing the current selection. Used when background activity (a
      // follow-up send, a plan approval) puts a done-closed session back to
      // work: the session must regain a tab and a restore entry, or its
      // respawned process would outlive every UI affordance to close it.
      reactivateSession: async (sessionId: string) => {
        // Marked synchronously (before any await) so concurrent flows get a
        // fast signal that a revival is queued/running even while it waits
        // for the lifecycle lock.
        markReactivating(sessionId)
        try {
          await withSessionLifecycleLock(sessionId, async () => {
            let dbSession: Session | null = null
            try {
              dbSession = await dbApi.session.get<Session>(sessionId)
            } catch {
              return
            }
            if (!dbSession || dbSession.status !== 'completed') return
            if (dbSession.worktree_id) {
              await get().reopenSession(sessionId, dbSession.worktree_id, {
                activate: false,
                skipLifecycleLock: true
              })
            } else if (dbSession.connection_id) {
              await get().reopenConnectionSession(sessionId, dbSession.connection_id, {
                activate: false,
                skipLifecycleLock: true
              })
            } else {
              try {
                await dbApi.session.update<Session>(sessionId, {
                  status: 'active',
                  completed_at: null
                })
              } catch {
                // Best-effort — the session stays completed
              }
            }
          })
        } finally {
          unmarkReactivating(sessionId)
        }
      },

      // Set active session
      setActiveSession: (sessionId: string | null) => {
        // Clear file viewer so the session takes focus in MainPane
        if (sessionId) {
          import('./useFileViewerStore').then(({ useFileViewerStore }) => {
            useFileViewerStore.getState().setActiveFile(null)
            useFileViewerStore.getState().clearActiveDiff()
          })
        }

        const state = get()
        const worktreeId = state.activeWorktreeId
        const connectionId = state.activeConnectionId

        if (sessionId && worktreeId) {
          set((state) => ({
            activeSessionId: sessionId,
            activeBoardAssistantProjectId: null,
            isTiledSessionsActive: sessionId ? false : state.isTiledSessionsActive,
            activeSessionByWorktree: {
              ...state.activeSessionByWorktree,
              [worktreeId]: sessionId
            }
          }))
        } else if (sessionId && connectionId) {
          set((state) => ({
            activeSessionId: sessionId,
            activeBoardAssistantProjectId: null,
            isTiledSessionsActive: sessionId ? false : state.isTiledSessionsActive,
            activeSessionByConnection: {
              ...state.activeSessionByConnection,
              [connectionId]: sessionId
            }
          }))
        } else {
          set((state) => ({
            activeSessionId: sessionId,
            activeBoardAssistantProjectId: null,
            isTiledSessionsActive: sessionId ? false : state.isTiledSessionsActive
          }))
        }
      },

      // Set active worktree and load its sessions
      setActiveWorktree: (worktreeId: string | null) => {
        const state = get()

        if (worktreeId === state.activeWorktreeId) return

        set({
          activeWorktreeId: worktreeId,
          activeConnectionId: null,
          inlineConnectionSessionId: null,
          activeBoardAssistantProjectId: null,
          isTiledSessionsActive: false
        })

        if (worktreeId) {
          // Check if we already have sessions for this worktree
          const existingSessions = (state.sessionsByWorktree.get(worktreeId) || []).filter(
            isVisibleSession
          )
          if (existingSessions) {
            // Try to restore persisted active session for this worktree
            const persistedSessionId = state.activeSessionByWorktree[worktreeId]
            const boardMode = useSettingsStore.getState().boardMode

            if (persistedSessionId === BOARD_TAB_ID && boardMode === 'sticky-tab') {
              set({ activeSessionId: BOARD_TAB_ID })
            } else if (persistedSessionId === BOARD_TAB_ID && boardMode === 'toggle') {
              // Mode was switched away from sticky — fall back to first session
              const tabOrder = state.tabOrderByWorktree.get(worktreeId) || []
              const activeId =
                tabOrder[0] || (existingSessions.length > 0 ? existingSessions[0].id : null)
              set({ activeSessionId: activeId })
            } else {
              const sessionExists =
                persistedSessionId && existingSessions.some((s) => s.id === persistedSessionId)

              if (sessionExists) {
                set({ activeSessionId: persistedSessionId })
              } else if (boardMode === 'sticky-tab') {
                set({ activeSessionId: BOARD_TAB_ID })
              } else {
                // Fallback to first tab
                const tabOrder = state.tabOrderByWorktree.get(worktreeId) || []
                const activeId =
                  tabOrder[0] || (existingSessions.length > 0 ? existingSessions[0].id : null)
                set({ activeSessionId: activeId })
              }
            }
          } else {
            // Clear active session until sessions are loaded
            set({ activeSessionId: null })
          }
        } else {
          set({ activeSessionId: null })
        }
      },

      // Update session name (scope-agnostic)
      updateSessionName: async (sessionId: string, name: string) => {
        try {
          const updatedSession = await dbApi.session.update<Session>(sessionId, { name })
          if (updatedSession) {
            const scope = findSessionScope(get(), sessionId)

            set((state) => {
              // Update in worktree sessions
              const newWorktreeSessionsMap = new Map(state.sessionsByWorktree)
              for (const [wtId, sessions] of newWorktreeSessionsMap.entries()) {
                const updated = sessions.map((s) => (s.id === sessionId ? { ...s, name } : s))
                if (updated.some((s, i) => s !== sessions[i])) {
                  newWorktreeSessionsMap.set(wtId, updated)
                }
              }

              // Update in connection sessions
              const newConnectionSessionsMap = new Map(state.sessionsByConnection)
              for (const [connId, sessions] of newConnectionSessionsMap.entries()) {
                const updated = sessions.map((s) => (s.id === sessionId ? { ...s, name } : s))
                if (updated.some((s, i) => s !== sessions[i])) {
                  newConnectionSessionsMap.set(connId, updated)
                }
              }

              return {
                sessionsByWorktree: newWorktreeSessionsMap,
                sessionsByConnection: newConnectionSessionsMap
              }
            })

            // Append non-default session titles to the worktree (updates store + DB)
            const isDefault = /^Session \d+$/.test(name)
            if (!isDefault && scope?.type === 'worktree') {
              useWorktreeStore.getState().appendSessionTitle(scope.scopeId, name)
            }

            // Keep an auto-created ticket's title in sync with the session name
            // (covers both manual renames and LLM auto-titles, which also route here).
            notifyKanbanRenameSync(sessionId, name)

            return true
          }
          return false
        } catch {
          return false
        }
      },

      // Reorder tabs
      reorderTabs: (worktreeId: string, fromIndex: number, toIndex: number) => {
        set((state) => {
          const newTabOrderMap = new Map(state.tabOrderByWorktree)
          const order = [...(newTabOrderMap.get(worktreeId) || [])]

          if (
            fromIndex < 0 ||
            fromIndex >= order.length ||
            toIndex < 0 ||
            toIndex >= order.length
          ) {
            return state
          }

          // Remove from old position and insert at new position
          const [removed] = order.splice(fromIndex, 1)
          order.splice(toIndex, 0, removed)

          newTabOrderMap.set(worktreeId, order)
          return { tabOrderByWorktree: newTabOrderMap }
        })
      },

      // Get sessions for a worktree
      getSessionsForWorktree: (worktreeId: string) => {
        return (get().sessionsByWorktree.get(worktreeId) || []).filter(isVisibleSession)
      },

      // Get tab order for a worktree
      getTabOrderForWorktree: (worktreeId: string) => {
        const visibleIds = new Set(
          (get().sessionsByWorktree.get(worktreeId) || [])
            .filter(isVisibleSession)
            .map((session) => session.id)
        )
        return (get().tabOrderByWorktree.get(worktreeId) || []).filter((id) => visibleIds.has(id))
      },

      // Get session mode (defaults to 'build')
      getSessionMode: (sessionId: string): SessionMode => {
        return get().modeBySession.get(sessionId) || 'build'
      },

      // Get super armed state for a session (defaults to false)
      getSuperArmed: (sessionId: string): boolean => {
        return get().superArmedBySession.get(sessionId) ?? false
      },

      // Get session by ID from either worktree or connection sessions
      getSessionById: (sessionId: string): Session | null =>
        // Delegate to the shared lookup so orphaned sessions (worktree archived,
        // reopened via openOrphanedSession) are found too. Otherwise an orphaned
        // claude-code-cli session resolves to null here and the SessionView
        // wrapper routes it to the OpenCode LegacySessionView instead of
        // ClaudeCliSessionView.
        findSessionInState(get(), sessionId),

      // Hydrate a session from the DB into the in-memory store.
      // Called when findSessionById discovers a session via DB fallback so
      // that getWorktreeStatus() and zustand selectors can find it going forward.
      // Does NOT modify tabOrder, activeSessionId, or loading state.
      hydrateSession: (session: Session) => {
        // Already in store? Skip.
        if (get().getSessionById(session.id)) return

        set((state) => {
          if (session.session_type === 'board-assistant') {
            const newMap = new Map(state.boardAssistantByProject)
            newMap.set(session.project_id, session)

            const newModeMap = new Map(state.modeBySession)
            newModeMap.set(session.id, session.mode || 'build')

            return { boardAssistantByProject: newMap, modeBySession: newModeMap }
          }

          if (session.worktree_id) {
            const newMap = new Map(state.sessionsByWorktree)
            const existing = newMap.get(session.worktree_id) || []
            if (existing.some((s) => s.id === session.id)) return state
            newMap.set(session.worktree_id, [...existing, session])

            const newModeMap = new Map(state.modeBySession)
            newModeMap.set(session.id, session.mode || 'build')

            return { sessionsByWorktree: newMap, modeBySession: newModeMap }
          } else if (session.connection_id) {
            const newMap = new Map(state.sessionsByConnection)
            const existing = newMap.get(session.connection_id) || []
            if (existing.some((s) => s.id === session.id)) return state
            newMap.set(session.connection_id, [...existing, session])

            const newModeMap = new Map(state.modeBySession)
            newModeMap.set(session.id, session.mode || 'build')

            return { sessionsByConnection: newMap, modeBySession: newModeMap }
          }
          return state
        })
      },

      // Toggle session mode between build and plan/super-plan (2-way cycle)
      // From 'build': go to 'super-plan' if superArmed, else 'plan'
      // From 'super-build': go to 'super-plan' (super carries over)
      // From 'plan' or 'super-plan': go to 'build'
      toggleSessionMode: async (sessionId: string) => {
        const currentMode = get().modeBySession.get(sessionId) || 'build'

        let newMode: SessionMode
        if (currentMode === 'build') {
          newMode = get().getSuperArmed(sessionId) ? 'super-plan' : 'plan'
        } else if (currentMode === 'super-build') {
          newMode = 'super-plan'
        } else {
          // 'plan' or 'super-plan' → back to 'build'
          newMode = 'build'
        }

        syncClaudeCliPermissionModeIfNeeded(get(), sessionId, currentMode, newMode)

        // Update local state immediately
        set((state) => {
          const newModeMap = new Map(state.modeBySession)
          newModeMap.set(sessionId, newMode)
          return { modeBySession: newModeMap }
        })

        // Persist to database
        try {
          await dbApi.session.update<Session>(sessionId, { mode: newMode })
        } catch (error) {
          console.error('Failed to persist session mode:', error)
        }

        // Auto-apply mode-specific model if configured
        await get().applyModeDefaultModel(sessionId, newMode)

        // Notify Kanban board of mode change
        notifyKanbanSessionSync(sessionId, { type: 'mode_change', sessionMode: newMode })
      },

      // Toggle super mode for a session, preserving the plan/build base mode:
      // 'plan' ↔ 'super-plan', 'build' ↔ 'super-build'
      // superArmed tracks whether the new mode is a super mode.
      toggleSuperMode: async (sessionId: string) => {
        const currentMode = get().modeBySession.get(sessionId) || 'build'

        const newMode: SessionMode = toggleSuper(currentMode)
        const newSuperArmed = isSuperMode(newMode)

        // Update both maps atomically
        set((state) => {
          const newModeMap = new Map(state.modeBySession)
          newModeMap.set(sessionId, newMode)
          const newSuperArmedMap = new Map(state.superArmedBySession)
          newSuperArmedMap.set(sessionId, newSuperArmed)
          return { modeBySession: newModeMap, superArmedBySession: newSuperArmedMap }
        })

        // Persist to database
        try {
          await dbApi.session.update<Session>(sessionId, { mode: newMode })
        } catch (error) {
          console.error('Failed to persist session mode:', error)
        }

        // Auto-apply mode-specific model if configured
        await get().applyModeDefaultModel(sessionId, newMode)

        // Notify Kanban board of mode change
        notifyKanbanSessionSync(sessionId, { type: 'mode_change', sessionMode: newMode })
      },

      // Shift+Tab shortcut: toggle super on/off while preserving the plan/build
      // base mode ('build' ↔ 'super-build', 'plan' ↔ 'super-plan'). Same
      // semantics as the SUPER button, so just delegate.
      toggleSuperPlanShortcut: async (sessionId: string) => {
        await get().toggleSuperMode(sessionId)
      },

      // Set session mode explicitly (also applies mode-specific model default)
      // options.syncCliPermissionMode: false skips the Shift+Tab PTY sync for
      // claude-cli sessions — for callers reacting to a mode change Claude
      // already made itself (e.g. an approved ExitPlanMode dialog).
      setSessionMode: async (
        sessionId: string,
        mode: SessionMode,
        options?: { syncCliPermissionMode?: boolean; applyModeDefault?: boolean }
      ) => {
        const previousMode = get().modeBySession.get(sessionId) || 'build'
        if (options?.syncCliPermissionMode !== false) {
          syncClaudeCliPermissionModeIfNeeded(get(), sessionId, previousMode, mode)
        }

        set((state) => {
          const newModeMap = new Map(state.modeBySession)
          newModeMap.set(sessionId, mode)
          return { modeBySession: newModeMap }
        })

        try {
          await dbApi.session.update<Session>(sessionId, { mode })
        } catch (error) {
          console.error('Failed to persist session mode:', error)
        }

        // Apply mode-specific default model (same as toggleSessionMode).
        // Handoff paths opt out: they just created the session with an
        // explicitly picked model/variant that the default must not clobber.
        if (options?.applyModeDefault !== false) {
          await get().applyModeDefaultModel(sessionId, mode)
        }

        // Notify Kanban board of mode change
        notifyKanbanSessionSync(sessionId, { type: 'mode_change', sessionMode: mode })
      },

      // Set model for a specific session (per-session model selection, scope-agnostic)
      setSessionModel: async (sessionId: string, model: SelectedModel) => {
        // Update local state immediately (search both maps)
        set((state) => {
          const newWorktreeSessionsMap = new Map(state.sessionsByWorktree)
          for (const [worktreeId, sessions] of newWorktreeSessionsMap.entries()) {
            const updated = sessions.map((s) =>
              s.id === sessionId
                ? {
                    ...s,
                    model_provider_id: model.providerID,
                    model_id: model.modelID,
                    model_variant: model.variant ?? null
                  }
                : s
            )
            if (updated.some((s, i) => s !== sessions[i])) {
              newWorktreeSessionsMap.set(worktreeId, updated)
            }
          }

          const newConnectionSessionsMap = new Map(state.sessionsByConnection)
          for (const [connectionId, sessions] of newConnectionSessionsMap.entries()) {
            const updated = sessions.map((s) =>
              s.id === sessionId
                ? {
                    ...s,
                    model_provider_id: model.providerID,
                    model_id: model.modelID,
                    model_variant: model.variant ?? null
                  }
                : s
            )
            if (updated.some((s, i) => s !== sessions[i])) {
              newConnectionSessionsMap.set(connectionId, updated)
            }
          }

          return {
            sessionsByWorktree: newWorktreeSessionsMap,
            sessionsByConnection: newConnectionSessionsMap
          }
        })

        // Persist to database
        try {
          await dbApi.session.update<Session>(sessionId, {
            model_provider_id: model.providerID,
            model_id: model.modelID,
            model_variant: model.variant ?? null
          })
        } catch (error) {
          console.error('Failed to persist session model:', error)
        }

        // Find the session's SDK to route correctly (search both scopes)
        let agentSdk: AgentSdk = 'opencode'
        for (const sessions of get().sessionsByWorktree.values()) {
          const found = sessions.find((s) => s.id === sessionId)
          if (found?.agent_sdk) {
            agentSdk = found.agent_sdk
            break
          }
        }
        if (agentSdk === 'opencode') {
          for (const sessions of get().sessionsByConnection.values()) {
            const found = sessions.find((s) => s.id === sessionId)
            if (found?.agent_sdk) {
              agentSdk = found.agent_sdk
              break
            }
          }
        }
        if (agentSdk === 'opencode') {
          for (const session of get().boardAssistantByProject.values()) {
            if (session.id === sessionId && session.agent_sdk) {
              agentSdk = session.agent_sdk
              break
            }
          }
        }

        // Push to agent backend (SDK-aware) — skip for terminal sessions
        try {
          if (!isTerminalBacked(agentSdk)) {
            unwrapEnvelope(await opencodeApi.setModel({ ...model, agentSdk }))
          }
        } catch (error) {
          console.error('Failed to push model to agent backend:', error)
        }

        // A session's model is scoped to that session (and its worktree below).
        // It never rewrites the global per-SDK default: that default is only
        // changed from the settings page, so sending a ticket or switching a
        // session to another model/effort leaves new sessions and tickets on
        // the configured default.

        // Persist as the worktree's last-used model (only for worktree
        // sessions; custom-provider slugs — 'custom' marker on a cli session —
        // would leak into stock fallback chains)
        const isCustomProviderModel =
          model.providerID === CUSTOM_MODEL_PROVIDER_ID && agentSdk === 'claude-code-cli'
        const scope = findSessionScope(get(), sessionId)
        if (scope?.type === 'worktree' && !isCustomProviderModel) {
          try {
            await dbApi.worktree.updateModel({
              worktreeId: scope.scopeId,
              modelProviderId: model.providerID,
              modelId: model.modelID,
              modelVariant: model.variant ?? null
            })
            useWorktreeStore.getState().updateWorktreeModel(scope.scopeId, model)
          } catch {
            /* non-critical */
          }
        }
      },

      // Apply a model change detected from the running CLI itself (usage-limit
      // or safety degradation, /model in the terminal). Main already persisted
      // the session row, so this only patches in-memory state — unlike
      // setSessionModel it must not write the DB, push to the agent backend,
      // or rewrite the worktree model preference (a CLI-side degrade is not a
      // user preference).
      applyDetectedSessionModel: (sessionId, model) => {
        set((state) => {
          const newWorktreeSessionsMap = new Map(state.sessionsByWorktree)
          for (const [worktreeId, sessions] of newWorktreeSessionsMap.entries()) {
            const updated = sessions.map((s) =>
              s.id === sessionId
                ? {
                    ...s,
                    model_id: model.modelId,
                    model_variant:
                      model.modelVariant !== undefined ? model.modelVariant : s.model_variant
                  }
                : s
            )
            if (updated.some((s, i) => s !== sessions[i])) {
              newWorktreeSessionsMap.set(worktreeId, updated)
            }
          }

          const newConnectionSessionsMap = new Map(state.sessionsByConnection)
          for (const [connectionId, sessions] of newConnectionSessionsMap.entries()) {
            const updated = sessions.map((s) =>
              s.id === sessionId
                ? {
                    ...s,
                    model_id: model.modelId,
                    model_variant:
                      model.modelVariant !== undefined ? model.modelVariant : s.model_variant
                  }
                : s
            )
            if (updated.some((s, i) => s !== sessions[i])) {
              newConnectionSessionsMap.set(connectionId, updated)
            }
          }

          return {
            sessionsByWorktree: newWorktreeSessionsMap,
            sessionsByConnection: newConnectionSessionsMap
          }
        })

        // Keep the linked kanban ticket's model badge in sync.
        notifyKanbanModelSync(sessionId, model)
      },

      // Apply mode-specific default model when toggling modes
      applyModeDefaultModel: async (sessionId: string, newMode: SessionMode) => {
        // Import settings store dynamically to avoid circular deps
        const { useSettingsStore, resolveModelForSdk } = await import('./useSettingsStore')

        const session = get().getSessionById(sessionId)
        const settings = useSettingsStore.getState()
        const sessionSdk = session?.agent_sdk ?? settings.defaultAgentSdk ?? 'opencode'
        if (sessionSdk === 'terminal') return
        // Custom-provider sessions carry a provider-declared model (or none) —
        // mode defaults always resolve to STOCK claude models, which would
        // clobber the declared slug and silently un-pass --model on respawn.
        if (session?.custom_provider_id) return

        const modeDefault = settings.getModelForMode(newMode)
        // Cross-SDK mode default on a live session is impossible to apply because the
        // provider cannot change in an existing session. The mode still flips; model stays.
        if (modeDefault?.agentSdk && modeDefault.agentSdk !== sessionSdk) return
        if (modeDefault && !modeDefault.agentSdk && sessionSdk !== settings.defaultAgentSdk) return

        const newModeDefault = modeDefault ?? resolveModelForSdk(sessionSdk, settings)
        if (!newModeDefault) return
        await get().setSessionModel(sessionId, newModeDefault)
      },

      // Keep opencode_session_id in sync in-memory after connect/reconnect (scope-agnostic)
      setOpenCodeSessionId: (sessionId: string, opencodeSessionId: string | null) => {
        set((state) => {
          let updatedAny = false

          // Check worktree sessions
          const newWorktreeSessionsMap = new Map(state.sessionsByWorktree)
          for (const [worktreeId, sessions] of newWorktreeSessionsMap.entries()) {
            const updatedSessions = sessions.map((s) => {
              if (s.id !== sessionId) return s
              updatedAny = true
              return { ...s, opencode_session_id: opencodeSessionId }
            })
            if (updatedAny) {
              newWorktreeSessionsMap.set(worktreeId, updatedSessions)
              return { sessionsByWorktree: newWorktreeSessionsMap }
            }
          }

          // Check connection sessions
          const newConnectionSessionsMap = new Map(state.sessionsByConnection)
          for (const [connectionId, sessions] of newConnectionSessionsMap.entries()) {
            const updatedSessions = sessions.map((s) => {
              if (s.id !== sessionId) return s
              updatedAny = true
              return { ...s, opencode_session_id: opencodeSessionId }
            })
            if (updatedAny) {
              newConnectionSessionsMap.set(connectionId, updatedSessions)
              return { sessionsByConnection: newConnectionSessionsMap }
            }
          }

          const newBoardAssistantMap = new Map(state.boardAssistantByProject)
          for (const [projectId, session] of newBoardAssistantMap.entries()) {
            if (session.id !== sessionId) continue
            updatedAny = true
            newBoardAssistantMap.set(projectId, {
              ...session,
              opencode_session_id: opencodeSessionId
            })
            return { boardAssistantByProject: newBoardAssistantMap }
          }

          return {}
        })
      },

      setClaudeSessionId: (sessionId: string, claudeSessionId: string | null) => {
        set((state) => {
          const newWorktreeSessionsMap = new Map(state.sessionsByWorktree)
          for (const [worktreeId, sessions] of newWorktreeSessionsMap.entries()) {
            const updatedSessions = sessions.map((s) =>
              s.id === sessionId ? { ...s, claude_session_id: claudeSessionId } : s
            )
            if (updatedSessions.some((s, index) => s !== sessions[index])) {
              newWorktreeSessionsMap.set(worktreeId, updatedSessions)
              return { sessionsByWorktree: newWorktreeSessionsMap }
            }
          }

          const newConnectionSessionsMap = new Map(state.sessionsByConnection)
          for (const [connectionId, sessions] of newConnectionSessionsMap.entries()) {
            const updatedSessions = sessions.map((s) =>
              s.id === sessionId ? { ...s, claude_session_id: claudeSessionId } : s
            )
            if (updatedSessions.some((s, index) => s !== sessions[index])) {
              newConnectionSessionsMap.set(connectionId, updatedSessions)
              return { sessionsByConnection: newConnectionSessionsMap }
            }
          }

          return {}
        })
      },

      // Set a pending initial message for a session (e.g., code review prompt)
      setPendingMessage: (sessionId: string, message: string) => {
        set((state) => {
          const newMap = new Map(state.pendingMessages)
          newMap.set(sessionId, message)
          return { pendingMessages: newMap }
        })
      },

      // Dequeue (get and remove) a pending message for a session
      dequeuePendingMessage: (sessionId: string): string | null => {
        const message = get().pendingMessages.get(sessionId) || null
        if (message) {
          set((state) => {
            const newMap = new Map(state.pendingMessages)
            newMap.delete(sessionId)
            return { pendingMessages: newMap }
          })
        }
        return message
      },

      // Restore a pending message for a session (used when auto-send fails)
      requeuePendingMessage: (sessionId: string, message: string) => {
        set((state) => {
          const newMap = new Map(state.pendingMessages)
          newMap.set(sessionId, message)
          return { pendingMessages: newMap }
        })
      },

      // Consume (get and remove) a pending message for a session
      consumePendingMessage: (sessionId: string): string | null => {
        return get().dequeuePendingMessage(sessionId)
      },

      // Set follow-up messages queue for a session (ordered, auto-sent after each idle)
      setPendingFollowUpMessages: (sessionId: string, messages: string[]) => {
        set((state) => {
          const newMap = new Map(state.pendingFollowUpMessages)
          newMap.set(sessionId, [...messages])
          return { pendingFollowUpMessages: newMap }
        })
        pushQueuedState(sessionId, messages.length > 0)
      },

      // Dequeue (pop first) a follow-up message for a session
      dequeueFollowUpMessage: (sessionId: string): string | null => {
        const messages = get().pendingFollowUpMessages.get(sessionId)
        if (!messages || messages.length === 0) {
          return null
        }
        const [first, ...rest] = messages
        set((state) => {
          const newMap = new Map(state.pendingFollowUpMessages)
          if (rest.length === 0) {
            newMap.delete(sessionId)
          } else {
            newMap.set(sessionId, rest)
          }
          return { pendingFollowUpMessages: newMap }
        })
        pushQueuedState(sessionId, rest.length > 0)
        return first
      },

      // Requeue a follow-up message at the front (used on transient send failure)
      requeueFollowUpMessageFront: (sessionId: string, message: string) => {
        set((state) => {
          const existing = state.pendingFollowUpMessages.get(sessionId) || []
          const newMap = new Map(state.pendingFollowUpMessages)
          newMap.set(sessionId, [message, ...existing])
          return { pendingFollowUpMessages: newMap }
        })
        pushQueuedState(sessionId, true)
      },

      // Consume (pop first) a follow-up message for a session
      consumeFollowUpMessage: (sessionId: string): string | null => {
        return get().dequeueFollowUpMessage(sessionId)
      },

      enqueueFollowUpMessage: (sessionId: string, message: string) => {
        set((state) => {
          const existing = state.pendingFollowUpMessages.get(sessionId) || []
          const newMap = new Map(state.pendingFollowUpMessages)
          newMap.set(sessionId, [...existing, message])
          return { pendingFollowUpMessages: newMap }
        })
        pushQueuedState(sessionId, true)
      },

      // Drop one queued follow-up. Index-based on purpose: two queued messages
      // can hold identical text, and removing by content would hit the wrong one.
      // Pass expectedContent whenever the index came from the rendered list: that
      // list lags the store by a render, so an index captured before an await can
      // point at a different entry by the time this runs. The content check makes a
      // stale index fall back to the first match instead of dropping the wrong one.
      removeFollowUpMessageAt: (sessionId: string, index: number, expectedContent?: string) => {
        const existing = get().pendingFollowUpMessages.get(sessionId)
        if (!existing || existing.length === 0) return

        let target = index
        if (expectedContent !== undefined && existing[target] !== expectedContent) {
          target = existing.indexOf(expectedContent)
        }
        if (target < 0 || target >= existing.length) return

        const rest = existing.filter((_, i) => i !== target)
        set((state) => {
          const newMap = new Map(state.pendingFollowUpMessages)
          if (rest.length === 0) {
            newMap.delete(sessionId)
          } else {
            newMap.set(sessionId, rest)
          }
          return { pendingFollowUpMessages: newMap }
        })
        pushQueuedState(sessionId, rest.length > 0)
      },

      // Put a follow-up back at a known position. Used to undo an optimistic
      // removal, e.g. when steering claimed the entry up front and then failed.
      insertFollowUpMessageAt: (sessionId: string, index: number, message: string) => {
        const existing = get().pendingFollowUpMessages.get(sessionId) ?? []
        const at = Math.max(0, Math.min(index, existing.length))
        const next = [...existing.slice(0, at), message, ...existing.slice(at)]
        set((state) => {
          const newMap = new Map(state.pendingFollowUpMessages)
          newMap.set(sessionId, next)
          return { pendingFollowUpMessages: newMap }
        })
        pushQueuedState(sessionId, true)
      },

      // Close all sessions except the kept one
      closeOtherSessions: async (worktreeId: string, keepSessionId: string) => {
        const tabOrder = [...(get().tabOrderByWorktree.get(worktreeId) || [])]
        for (const sessionId of tabOrder) {
          if (sessionId !== keepSessionId) {
            await get().closeSession(sessionId)
          }
        }
        // Ensure the kept session is active
        set({ activeSessionId: keepSessionId })
      },

      // Close all sessions to the right of the given one in tab order
      closeSessionsToRight: async (worktreeId: string, fromSessionId: string) => {
        const tabOrder = [...(get().tabOrderByWorktree.get(worktreeId) || [])]
        const index = tabOrder.indexOf(fromSessionId)
        if (index === -1) return
        const toClose = tabOrder.slice(index + 1)
        for (const sessionId of toClose) {
          await get().closeSession(sessionId)
        }
      },

      // Plan approval state management
      setPendingPlan: (sessionId: string, plan: PendingPlan) => {
        set((state) => {
          const newMap = new Map(state.pendingPlans)
          newMap.set(sessionId, plan)
          return { pendingPlans: newMap }
        })
      },

      clearPendingPlan: (sessionId: string) => {
        set((state) => {
          const newMap = new Map(state.pendingPlans)
          newMap.delete(sessionId)
          return { pendingPlans: newMap }
        })
      },

      getPendingPlan: (sessionId: string): PendingPlan | null => {
        return get().pendingPlans.get(sessionId) ?? null
      },

      setCodexGoal: (sessionId: string, goal: CodexThreadGoal) => {
        set((state) => {
          const newMap = new Map(state.codexGoalsBySession)
          newMap.set(sessionId, { ...goal, observedAtMs: Date.now() })
          return { codexGoalsBySession: newMap }
        })
      },

      clearCodexGoal: (sessionId: string) => {
        set((state) => {
          const newMap = new Map(state.codexGoalsBySession)
          newMap.delete(sessionId)
          return { codexGoalsBySession: newMap }
        })
      },

      // ─── Board assistant actions ──────────────────────────────────────

      loadBoardAssistantSession: async (projectId: string) => {
        try {
          const session = await dbApi.session.getActiveBoardAssistant<Session>(projectId)
          set((state) => {
            const map = new Map(state.boardAssistantByProject)
            const newModeMap = new Map(state.modeBySession)
            if (session) {
              map.set(projectId, session)
              newModeMap.set(session.id, session.mode || 'build')
            } else {
              map.delete(projectId)
            }
            return { boardAssistantByProject: map, modeBySession: newModeMap }
          })
        } catch {
          // Non-fatal: board assistant tab won't show until next load
        }
      },

      createBoardAssistantSession: async (projectId: string) => {
        try {
          // If one already exists, just focus it
          const existing = get().boardAssistantByProject.get(projectId)
          if (existing) {
            get().focusBoardAssistantSession(projectId)
            return { success: true, session: existing }
          }

          const session = await dbApi.session.create<Session>({
            worktree_id: null,
            project_id: projectId,
            name: 'Board Assistant',
            session_type: 'board-assistant',
            agent_sdk: useSettingsStore.getState().defaultAgentSdk ?? 'opencode'
          })

          set((state) => {
            const map = new Map(state.boardAssistantByProject)
            const newModeMap = new Map(state.modeBySession)
            map.set(projectId, session)
            newModeMap.set(session.id, session.mode || 'build')
            return {
              boardAssistantByProject: map,
              modeBySession: newModeMap,
              activeBoardAssistantProjectId: projectId,
              // Clear other active states so the board assistant view shows
              activeSessionId: null,
              activePinnedSessionId: null,
              inlineConnectionSessionId: null,
              isTiledSessionsActive: false
            }
          })

          return { success: true, session }
        } catch (error) {
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Failed to create board assistant'
          }
        }
      },

      // A shell-command session: a bare terminal session that runs a project's shell
      // command (shared/lib/shell-commands). Unlike createSession it keeps the command's
      // name, never calls notifyKanbanNewSession (which would attach an unrelated
      // pre-assigned ticket of the worktree) or attachAllToChat, and does not change
      // focus: the launcher (lib/shell-command-launch) owns ticket, pin and navigation.
      createShellCommandSession: async ({ worktreeId, projectId, command }) => {
        if (isWindows()) {
          return { success: false, error: 'Shell commands are not supported on Windows' }
        }
        try {
          const snapshot = createSessionShellCommandSnapshot(command)
          const session = await dbApi.session.create<Session>({
            worktree_id: worktreeId,
            project_id: projectId,
            name: command.name.trim(),
            agent_sdk: 'terminal',
            session_type: 'shell-command',
            mode: 'build',
            shell_command: serializeSessionShellCommand(snapshot)
          })

          set((state) => {
            const newSessionsMap = new Map(state.sessionsByWorktree)
            const existingSessions = newSessionsMap.get(worktreeId) || []
            newSessionsMap.set(worktreeId, [session, ...existingSessions])

            const newTabOrderMap = new Map(state.tabOrderByWorktree)
            const existingOrder = newTabOrderMap.get(worktreeId) || []
            newTabOrderMap.set(worktreeId, [...existingOrder, session.id])

            const newModeMap = new Map(state.modeBySession)
            newModeMap.set(session.id, 'build')

            return {
              sessionsByWorktree: newSessionsMap,
              tabOrderByWorktree: newTabOrderMap,
              modeBySession: newModeMap
            }
          })

          // The run index is what ticket cards / the session view key on; seed it now so
          // the new session is a shell command before the first status event arrives.
          useShellCommandRunStore
            .getState()
            .setRun(session.id, parseSessionShellCommand(session.shell_command) ?? snapshot)

          return { success: true, session }
        } catch (error) {
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Failed to create shell command session'
          }
        }
      },

      closeBoardAssistantSession: async (projectId: string) => {
        try {
          const session = get().boardAssistantByProject.get(projectId)
          if (!session) {
            // Clear stale focus/map state so the UI doesn't get stuck
            set((state) => {
              const map = new Map(state.boardAssistantByProject)
              map.delete(projectId)
              return {
                boardAssistantByProject: map,
                activeBoardAssistantProjectId:
                  state.activeBoardAssistantProjectId === projectId
                    ? null
                    : state.activeBoardAssistantProjectId
              }
            })
            return { success: true }
          }

          // Clean up the runtime BEFORE updating store state.
          // We must do this here rather than relying on component unmount,
          // because the BoardAssistantView may not be mounted (e.g. user
          // switched to a file tab and then closed the board assistant tab).
          const { useBoardChatStore } = await import('./useBoardChatStore')
          const chatSession = useBoardChatStore.getState().getSessionSnapshot(session.id)
          if (chatSession) {
            const { useQuestionStore } = await import('./useQuestionStore')
            const { usePermissionStore } = await import('./usePermissionStore')
            const { useCommandApprovalStore } = await import('./useCommandApprovalStore')

            useQuestionStore.getState().clearSession(session.id)
            usePermissionStore.getState().clearSession(session.id)
            useCommandApprovalStore.getState().clearSession(session.id)

            if (chatSession.snapshot.runtimePath && chatSession.snapshot.opencodeSessionId) {
              try {
                unwrapEnvelope(
                  await opencodeApi.abort(
                    chatSession.snapshot.runtimePath,
                    chatSession.snapshot.opencodeSessionId
                  )
                )
              } catch {
                // Best-effort cleanup
              }
              try {
                unwrapEnvelope(
                  await opencodeApi.disconnect(
                    chatSession.snapshot.runtimePath,
                    chatSession.snapshot.opencodeSessionId
                  )
                )
              } catch {
                // Best-effort cleanup
              }
            }
          }
          useBoardChatStore.getState().clearProjectSnapshot(projectId)

          await dbApi.session.update<Session>(session.id, {
            status: 'completed',
            completed_at: new Date().toISOString()
          })

          set((state) => {
            const map = new Map(state.boardAssistantByProject)
            map.delete(projectId)

            // If this was the active board assistant, clear focus and
            // restore the previously active session for this worktree
            const clearFocus = state.activeBoardAssistantProjectId === projectId

            if (clearFocus) {
              const worktreeId = state.activeWorktreeId
              const connectionId = state.activeConnectionId
              const restoredSessionId =
                (worktreeId ? state.activeSessionByWorktree[worktreeId] : null) ??
                (connectionId ? state.activeSessionByConnection[connectionId] : null) ??
                null

              return {
                boardAssistantByProject: map,
                activeBoardAssistantProjectId: null,
                activeSessionId: restoredSessionId
              }
            }

            return { boardAssistantByProject: map }
          })

          return { success: true }
        } catch (error) {
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Failed to close board assistant'
          }
        }
      },

      focusBoardAssistantSession: (projectId: string) => {
        const session = get().boardAssistantByProject.get(projectId)
        if (!session) return

        set({
          activeBoardAssistantProjectId: projectId,
          // Clear other active states so the board assistant view shows
          activeSessionId: null,
          activePinnedSessionId: null,
          inlineConnectionSessionId: null,
          isTiledSessionsActive: false
        })
      },

      clearBoardAssistantFocus: () => {
        set({ activeBoardAssistantProjectId: null })
      },

      // ─── Tiled in-progress sessions tab ─────────────────────────────────
      // Opens (or replaces) the tiled-sessions tab with a fresh snapshot and
      // activates it. Mirrors focusBoardAssistantSession: activating a tab
      // kind means setting its own flag AND clearing every competing flag.
      openTiledSessions: (tab: TiledSessionsTab) => {
        // Clear file/diff/context overlays so the tiled view takes the pane
        import('./useFileViewerStore').then(({ useFileViewerStore }) => {
          useFileViewerStore.getState().clearActiveViews()
        })
        set({
          tiledSessionsTab: tab,
          isTiledSessionsActive: true,
          activeSessionId: null,
          activePinnedSessionId: null,
          inlineConnectionSessionId: null,
          activeBoardAssistantProjectId: null
        })
      },

      // Re-activate an existing tiled tab (tab strip click)
      focusTiledSessions: () => {
        if (!get().tiledSessionsTab) return
        set({
          isTiledSessionsActive: true,
          activeSessionId: null,
          activePinnedSessionId: null,
          inlineConnectionSessionId: null,
          activeBoardAssistantProjectId: null
        })
      },

      // Deactivate without closing — a rival tab/view took the pane.
      deactivateTiledSessions: () => {
        set({ isTiledSessionsActive: false })
      },

      // Close the tiled tab. If it was active, restore the previously active
      // session for the current scope (same restore as closeBoardAssistantSession).
      closeTiledSessions: () => {
        set((state) => {
          if (!state.isTiledSessionsActive) {
            return { tiledSessionsTab: null, isTiledSessionsActive: false }
          }
          const worktreeId = state.activeWorktreeId
          const connectionId = state.activeConnectionId
          const boardMode = useSettingsStore.getState().boardMode
          const scopeSessions = worktreeId
            ? state.sessionsByWorktree.get(worktreeId)
            : connectionId
              ? state.sessionsByConnection.get(connectionId)
              : null
          let restoredSessionId =
            (worktreeId ? state.activeSessionByWorktree[worktreeId] : null) ??
            (connectionId ? state.activeSessionByConnection[connectionId] : null) ??
            null
          // The persisted entry can be stale (session closed while the tiled
          // tab was open) — validate it, then fall back like closeSession does.
          const restoredIsValid =
            restoredSessionId === BOARD_TAB_ID
              ? boardMode === 'sticky-tab'
              : !!restoredSessionId &&
                !!scopeSessions?.some((sess) => sess.id === restoredSessionId)
          if (!restoredIsValid) {
            restoredSessionId =
              boardMode === 'sticky-tab' && (worktreeId || connectionId)
                ? BOARD_TAB_ID
                : (scopeSessions?.[0]?.id ?? null)
          }
          return {
            tiledSessionsTab: null,
            isTiledSessionsActive: false,
            activeSessionId: restoredSessionId
          }
        })
      },

      setMountedTerminalMirror: (ids: readonly string[]) => {
        set({ mountedTerminalMirror: new Set(ids) })
      },

      // ─── Inline connection session actions ─────────────────────────────

      setInlineConnectionSession: (sessionId: string | null) => {
        set((state) => ({
          inlineConnectionSessionId: sessionId,
          isTiledSessionsActive: sessionId ? false : state.isTiledSessionsActive
        }))
      },

      clearInlineConnectionSession: () => {
        set({ inlineConnectionSessionId: null })
      },

      // Load sessions for a connection without entering connection mode.
      // Used by sticky tabs in worktree mode to pre-load connection sessions.
      loadConnectionSessionsBackground: async (connectionId: string) => {
        try {
          const sessions = await dbApi.session.getActiveByConnection<Session>(connectionId)
          const sortedSessions = sessions
            .filter(isVisibleSession)
            .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime())

          set((state) => {
            const newSessionsMap = new Map(state.sessionsByConnection)
            newSessionsMap.set(connectionId, sortedSessions)

            // Initialize or sync tab order
            const newTabOrderMap = new Map(state.tabOrderByConnection)
            if (!newTabOrderMap.has(connectionId)) {
              newTabOrderMap.set(
                connectionId,
                sortedSessions.map((s) => s.id)
              )
            } else {
              const existingOrder = newTabOrderMap.get(connectionId)!
              const sessionIds = new Set(sortedSessions.map((s) => s.id))
              const validOrder = existingOrder.filter((id) => sessionIds.has(id))
              const newIds = sortedSessions
                .map((s) => s.id)
                .filter((id) => !validOrder.includes(id))
              newTabOrderMap.set(connectionId, [...validOrder, ...newIds])
            }

            // Populate mode map
            const newModeMap = new Map(state.modeBySession)
            for (const session of sortedSessions) {
              if (!newModeMap.has(session.id)) {
                newModeMap.set(session.id, session.mode || 'build')
              }
            }

            return {
              sessionsByConnection: newSessionsMap,
              tabOrderByConnection: newTabOrderMap,
              modeBySession: newModeMap
              // NOTE: does NOT touch activeSessionId or activeConnectionId
            }
          })
        } catch {
          // Non-fatal: sticky tabs just won't show sessions until next load
        }
      },

      // ─── Connection session actions ──────────────────────────────────────

      // Load active sessions for a connection
      loadConnectionSessions: async (connectionId: string) => {
        set({ isLoading: true, error: null })
        try {
          const sessions = await dbApi.session.getActiveByConnection<Session>(connectionId)
          const sortedSessions = sessions
            .filter(isVisibleSession)
            .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime())

          set((state) => {
            const newSessionsMap = new Map(state.sessionsByConnection)
            newSessionsMap.set(connectionId, sortedSessions)

            // Initialize or sync tab order
            const newTabOrderMap = new Map(state.tabOrderByConnection)
            if (!newTabOrderMap.has(connectionId)) {
              newTabOrderMap.set(
                connectionId,
                sortedSessions.map((s) => s.id)
              )
            } else {
              const existingOrder = newTabOrderMap.get(connectionId)!
              const sessionIds = new Set(sortedSessions.map((s) => s.id))
              const validOrder = existingOrder.filter((id) => sessionIds.has(id))
              const newIds = sortedSessions
                .map((s) => s.id)
                .filter((id) => !validOrder.includes(id))
              newTabOrderMap.set(connectionId, [...validOrder, ...newIds])
            }

            // Populate mode map
            const newModeMap = new Map(state.modeBySession)
            for (const session of sortedSessions) {
              if (!newModeMap.has(session.id)) {
                newModeMap.set(session.id, session.mode || 'build')
              }
            }

            // Set active session if in connection context
            let activeSessionId = state.activeSessionId
            if (
              state.activeConnectionId === connectionId &&
              !activeSessionId &&
              !state.isTiledSessionsActive
            ) {
              const persistedSessionId = state.activeSessionByConnection[connectionId]
              const boardMode = useSettingsStore.getState().boardMode

              if (persistedSessionId === BOARD_TAB_ID && boardMode === 'sticky-tab') {
                activeSessionId = BOARD_TAB_ID
              } else if (persistedSessionId === BOARD_TAB_ID && boardMode === 'toggle') {
                if (sortedSessions.length > 0) {
                  const tabOrder = newTabOrderMap.get(connectionId)!
                  activeSessionId = tabOrder[0] || sortedSessions[0].id
                }
              } else if (sortedSessions.length > 0) {
                const sessionExists =
                  persistedSessionId && sortedSessions.some((s) => s.id === persistedSessionId)

                if (sessionExists) {
                  activeSessionId = persistedSessionId
                } else if (boardMode === 'sticky-tab') {
                  activeSessionId = BOARD_TAB_ID
                } else {
                  const tabOrder = newTabOrderMap.get(connectionId)!
                  activeSessionId = tabOrder[0] || sortedSessions[0].id
                }
              } else if (boardMode === 'sticky-tab') {
                activeSessionId = BOARD_TAB_ID
              }
            }

            return {
              sessionsByConnection: newSessionsMap,
              tabOrderByConnection: newTabOrderMap,
              modeBySession: newModeMap,
              isLoading: false,
              activeSessionId
            }
          })
        } catch (error) {
          set({
            error: error instanceof Error ? error.message : 'Failed to load connection sessions',
            isLoading: false
          })
        }
      },

      // Create a session scoped to a connection
      createConnectionSession: async (
        connectionId: string,
        agentSdkOverride?: AgentSdk,
        initialMode?: SessionMode,
        opts?: {
          autoFocus?: boolean
          modelOverride?: SelectedModel
          pendingMessage?: string | null
          customProviderId?: string | null
        }
      ) => {
        try {
          const autoFocus = opts?.autoFocus ?? true
          // Look up the connection to get the first member's project_id
          const result = await connectionApi.get(connectionId)
          if (!result.success || !result.connection || result.connection.members.length === 0) {
            return { success: false, error: result.error || 'Connection has no members' }
          }

          // Instances of a saved-connection project attribute their sessions to the
          // saved project (its board/history), falling back to the first member.
          const projectId =
            result.connection.saved_project_id ?? result.connection.members[0].project_id

          const { agentSdk: defaultAgentSdk, model: defaultModel } =
            resolveSessionCreationSelection({
              agentSdkOverride,
              initialMode,
              modelOverride: opts?.modelOverride,
              customProviderId: opts?.customProviderId
            })
          // Same gating as createSession: custom providers don't need
          // stock-claude detection but are blocked up front on Windows.
          const usesCustomProvider =
            !!opts?.customProviderId && defaultAgentSdk === 'claude-code-cli'
          if (usesCustomProvider && isWindows()) {
            return { success: false, error: 'Custom providers are not supported on Windows yet' }
          }
          const unavailableProviderError = usesCustomProvider
            ? null
            : getUnavailableProviderError(defaultAgentSdk)
          if (unavailableProviderError) {
            return { success: false, error: unavailableProviderError }
          }

          const isTerminal = defaultAgentSdk === 'terminal'
          const existingSessions = get().sessionsByConnection.get(connectionId) || []
          const sessionNumber = existingSessions.length + 1

          const session = await dbApi.session.create<Session>({
            worktree_id: null,
            project_id: projectId,
            connection_id: connectionId,
            name: isTerminal ? `Terminal ${sessionNumber}` : `Session ${sessionNumber}`,
            agent_sdk: defaultAgentSdk,
            ...(opts?.customProviderId && defaultAgentSdk === 'claude-code-cli'
              ? { custom_provider_id: opts.customProviderId }
              : {}),
            mode: initialMode || 'build',
            ...(defaultModel
              ? {
                  model_provider_id: defaultModel.providerID,
                  model_id: defaultModel.modelID,
                  model_variant: defaultModel.variant ?? null
                }
              : {})
          })

          set((state) => {
            const newSessionsMap = new Map(state.sessionsByConnection)
            const existing = newSessionsMap.get(connectionId) || []
            newSessionsMap.set(connectionId, [session, ...existing])

            const newTabOrderMap = new Map(state.tabOrderByConnection)
            const existingOrder = newTabOrderMap.get(connectionId) || []
            newTabOrderMap.set(connectionId, [...existingOrder, session.id])

            const newModeMap = new Map(state.modeBySession)
            newModeMap.set(session.id, session.mode || 'build')

            const base = {
              sessionsByConnection: newSessionsMap,
              tabOrderByConnection: newTabOrderMap,
              modeBySession: newModeMap,
              ...(opts?.pendingMessage
                ? {
                    pendingMessages: new Map(state.pendingMessages).set(
                      session.id,
                      opts.pendingMessage
                    )
                  }
                : {})
            }

            // Focus state — only when autoFocus is true
            if (autoFocus) {
              return {
                ...base,
                activeSessionId: session.id,
                activeSessionByConnection: {
                  ...state.activeSessionByConnection,
                  [connectionId]: session.id
                }
              }
            }

            return base
          })

          return { success: true, session }
        } catch (error) {
          return {
            success: false,
            error: error instanceof Error ? error.message : 'Failed to create connection session'
          }
        }
      },

      // Set active session in connection context
      setActiveConnectionSession: (sessionId: string | null) => {
        const connectionId = get().activeConnectionId
        if (sessionId && connectionId) {
          set((state) => ({
            activeSessionId: sessionId,
            isTiledSessionsActive: false,
            activeSessionByConnection: {
              ...state.activeSessionByConnection,
              [connectionId]: sessionId
            }
          }))
        } else {
          set((state) => ({
            activeSessionId: sessionId,
            isTiledSessionsActive: sessionId ? false : state.isTiledSessionsActive
          }))
        }
      },

      // Set active connection and restore its last active session
      setActiveConnection: (connectionId: string | null) => {
        const state = get()

        if (connectionId === state.activeConnectionId) return

        set({
          activeConnectionId: connectionId,
          activeWorktreeId: null,
          isTiledSessionsActive: false
        })

        if (connectionId) {
          const existingSessions = (state.sessionsByConnection.get(connectionId) || []).filter(
            isVisibleSession
          )
          if (existingSessions) {
            const persistedSessionId = state.activeSessionByConnection[connectionId]
            const boardMode = useSettingsStore.getState().boardMode

            if (persistedSessionId === BOARD_TAB_ID && boardMode === 'sticky-tab') {
              set({ activeSessionId: BOARD_TAB_ID })
            } else if (persistedSessionId === BOARD_TAB_ID && boardMode === 'toggle') {
              const tabOrder = state.tabOrderByConnection.get(connectionId) || []
              const activeId =
                tabOrder[0] || (existingSessions.length > 0 ? existingSessions[0].id : null)
              set({ activeSessionId: activeId })
            } else {
              const sessionExists =
                persistedSessionId && existingSessions.some((s) => s.id === persistedSessionId)
              if (sessionExists) {
                set({ activeSessionId: persistedSessionId })
              } else if (boardMode === 'sticky-tab') {
                set({ activeSessionId: BOARD_TAB_ID })
              } else {
                const tabOrder = state.tabOrderByConnection.get(connectionId) || []
                const activeId =
                  tabOrder[0] || (existingSessions.length > 0 ? existingSessions[0].id : null)
                set({ activeSessionId: activeId })
              }
            }
          } else {
            set({ activeSessionId: null })
          }
        } else {
          set({ activeSessionId: null })
        }
      },

      // Get sessions for a connection
      getSessionsForConnection: (connectionId: string) => {
        return (get().sessionsByConnection.get(connectionId) || []).filter(isVisibleSession)
      },

      // Get tab order for a connection
      getTabOrderForConnection: (connectionId: string) => {
        const visibleIds = new Set(
          (get().sessionsByConnection.get(connectionId) || [])
            .filter(isVisibleSession)
            .map((session) => session.id)
        )
        return (get().tabOrderByConnection.get(connectionId) || []).filter((id) =>
          visibleIds.has(id)
        )
      },

      // Reorder connection tabs
      reorderConnectionTabs: (connectionId: string, fromIndex: number, toIndex: number) => {
        set((state) => {
          const newTabOrderMap = new Map(state.tabOrderByConnection)
          const order = [...(newTabOrderMap.get(connectionId) || [])]

          if (
            fromIndex < 0 ||
            fromIndex >= order.length ||
            toIndex < 0 ||
            toIndex >= order.length
          ) {
            return state
          }

          const [removed] = order.splice(fromIndex, 1)
          order.splice(toIndex, 0, removed)

          newTabOrderMap.set(connectionId, order)
          return { tabOrderByConnection: newTabOrderMap }
        })
      },

      // Close all connection sessions except the kept one
      closeOtherConnectionSessions: async (connectionId: string, keepSessionId: string) => {
        const tabOrder = [...(get().tabOrderByConnection.get(connectionId) || [])]
        for (const sessionId of tabOrder) {
          if (sessionId !== keepSessionId) {
            await get().closeSession(sessionId)
          }
        }
        set({ activeSessionId: keepSessionId })
      },

      // Close connection sessions to the right of the given one
      closeConnectionSessionsToRight: async (connectionId: string, fromSessionId: string) => {
        const tabOrder = [...(get().tabOrderByConnection.get(connectionId) || [])]
        const index = tabOrder.indexOf(fromSessionId)
        if (index === -1) return
        const toClose = tabOrder.slice(index + 1)
        for (const sessionId of toClose) {
          await get().closeSession(sessionId)
        }
      },

      // Open an orphaned session (from archived worktree) in read-only mode
      openOrphanedSession: (session: Session) => {
        set((state) => {
          const newOrphanedSessions = new Map(state.orphanedSessions)
          newOrphanedSessions.set(session.id, session)

          return {
            orphanedSessions: newOrphanedSessions,
            activeSessionId: session.id,
            activeWorktreeId: null,
            activeConnectionId: null
          }
        })

        // Clear prompt stores and file viewer
        Promise.all([
          import('./useQuestionStore'),
          import('./usePermissionStore'),
          import('./useCommandApprovalStore'),
          import('./useFileViewerStore')
        ]).then(
          ([
            { useQuestionStore },
            { usePermissionStore },
            { useCommandApprovalStore },
            { useFileViewerStore }
          ]) => {
            useQuestionStore.getState().clearSession(session.id)
            usePermissionStore.getState().clearSession(session.id)
            useCommandApprovalStore.getState().clearSession(session.id)
            useFileViewerStore.getState().setActiveFile(null)
            useFileViewerStore.getState().clearActiveDiff()
          }
        )
      },

      // Pinned session actions
      pinSessionToBoard: async (sessionId: string) => {
        // Optimistic update
        set((state) => {
          const newPinnedIds = new Set(state.pinnedSessionIds)
          newPinnedIds.add(sessionId)
          return { pinnedSessionIds: newPinnedIds }
        })
        try {
          await dbApi.session.setPinnedToBoard<Session>(sessionId, true)
        } catch {
          // Rollback on failure
          set((state) => {
            const newPinnedIds = new Set(state.pinnedSessionIds)
            newPinnedIds.delete(sessionId)
            return {
              pinnedSessionIds: newPinnedIds,
              activePinnedSessionId:
                state.activePinnedSessionId === sessionId ? null : state.activePinnedSessionId
            }
          })
        }
      },

      unpinSessionFromBoard: (sessionId: string) => {
        set((state) => {
          const newPinnedIds = new Set(state.pinnedSessionIds)
          newPinnedIds.delete(sessionId)
          return {
            pinnedSessionIds: newPinnedIds,
            activePinnedSessionId:
              state.activePinnedSessionId === sessionId ? null : state.activePinnedSessionId
          }
        })
        // Fire-and-forget DB update
        dbApi.session.setPinnedToBoard<Session>(sessionId, false).catch(() => {})
      },

      setActivePinnedSession: (sessionId: string | null) => {
        set((state) => ({
          activePinnedSessionId: sessionId,
          isTiledSessionsActive: sessionId ? false : state.isTiledSessionsActive
        }))
      },

      loadPinnedSessions: async (worktreeId: string) => {
        try {
          const pinnedSessions = await dbApi.session.getPinnedSessions<Session>(worktreeId)
          set({
            pinnedSessionIds: new Set(pinnedSessions.map((s) => s.id))
          })
        } catch {
          // Silently fail — pinned sessions are non-critical
        }
      },

      // Close all orphaned sessions (called when navigating away)
      closeOrphanedSessions: () => {
        set((state) => {
          const hasOrphanedActive =
            state.activeSessionId && state.orphanedSessions.has(state.activeSessionId)

          return {
            orphanedSessions: new Map(),
            activeSessionId: hasOrphanedActive ? null : state.activeSessionId
          }
        })
      }
    }),
    {
      name: 'hive-session-tabs',
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        activeSessionByWorktree: state.activeSessionByWorktree,
        activeSessionByConnection: state.activeSessionByConnection
      })
    }
  )
)

declare global {
  interface Window {
    __hive_useSessionStore__?: typeof useSessionStore
  }
}

// ─── Tiled-sessions activation invariant ────────────────────────────────────
// The tiled tab occupies the main pane only while nothing else claims it.
// Individual activators (setActiveSession & co.) clear the flag explicitly,
// but several code paths write activeSessionId directly (reopenSession,
// createSession autoFocus, closeOtherSessions, openOrphanedSession, ...).
// This subscription is the safety net: any transition to a non-null
// activeSessionId while the tiled tab is active deactivates it, so two views
// can never claim the pane at once.
useSessionStore.subscribe((state, prevState) => {
  if (
    state.isTiledSessionsActive &&
    state.activeSessionId !== null &&
    state.activeSessionId !== prevState.activeSessionId
  ) {
    useSessionStore.setState({ isTiledSessionsActive: false })
  }
})

// ─── Modal-spawned ownership hand-over ──────────────────────────────────────
// A modal-spawned process becomes a regular background session once the user
// shows the session anywhere else (a tab, the pinned board view, an inline
// connection tab): from then on the keep-alive pool owns it and no modal
// release may kill it. Several code paths write these ids directly, so the
// hand-over hooks the transitions rather than each activator.
useSessionStore.subscribe((state, prevState) => {
  if (state.modalSpawnedSessionIds.size === 0 && modalSpawnProbes.size === 0) return
  const shown = [
    state.activeSessionId !== prevState.activeSessionId ? state.activeSessionId : null,
    state.activePinnedSessionId !== prevState.activePinnedSessionId
      ? state.activePinnedSessionId
      : null,
    state.inlineConnectionSessionId !== prevState.inlineConnectionSessionId
      ? state.inlineConnectionSessionId
      : null
  ]
  let remaining = state.modalSpawnedSessionIds
  for (const sessionId of shown) {
    if (!sessionId) continue
    cancelModalSpawnProbe(sessionId)
    remaining = withoutModalSpawned(remaining, sessionId)
  }
  if (remaining !== state.modalSpawnedSessionIds) {
    useSessionStore.setState({ modalSpawnedSessionIds: remaining })
  }
})

if (import.meta.env.DEV && typeof window !== 'undefined') {
  window.__hive_useSessionStore__ = useSessionStore
}
