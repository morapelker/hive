import { create } from 'zustand'
import { useSessionStore } from './useSessionStore'
import { useConnectionStore } from './useConnectionStore'
import { lastSendMode, userExplicitSendTimes } from '@/lib/message-send-times'
import { notifyKanbanSessionSync } from './store-coordination'
import { dbApi } from '@/api/db-api'
import { higherPriority, type SessionStatusType } from '@shared/types/session-status'
import type { ClaudeCliCompletion } from '@shared/types/claude-cli-stop-completion'
import type { ClaudeCliLaunchState } from '@shared/types/claude-cli-launch'

// Re-exported from the shared definition so existing importers keep working.
export type { SessionStatusType }

/** A launch that has not produced a running session (the 'clear' state removes the entry). */
export type ClaudeCliLaunchStallState = Exclude<ClaudeCliLaunchState, 'clear'>

// Last userExplicitSendTimes value already attributed to a session_working
// notification, per session. Each send stamp may mark at most one working
// transition as explicit (the elapsed timer still owns the stamp itself, so
// it is never deleted) — later streaming re-emits and status replays within
// the freshness window must not reopen a done/merged ticket.
const consumedExplicitSendTimes = new Map<string, number>()

// One-shot explicit markers for working transitions whose send bookkeeping
// cannot use userExplicitSendTimes: a queued user follow-up drains long after
// the user typed it, and stamping the shared map at dispatch would restart
// the elapsed timer that map exists to drive. The next working/planning
// status emitted for the session consumes the marker.
const pendingExplicitWorking = new Set<string>()

/**
 * Mark the next working/planning status for this session as caused by an
 * explicit user send. Call right before setSessionStatus when dispatching a
 * user-authored message that has no fresh userExplicitSendTimes stamp (e.g.
 * draining the follow-up queue).
 */
export function markNextWorkingStatusExplicit(sessionId: string): void {
  pendingExplicitWorking.add(sessionId)
}

const userPromptListeners = new Set<(sessionId: string) => void>()

/**
 * Called each time the user sends a session a new prompt: a working/planning status counted as
 * an explicit send (see setSessionStatus). Returns the unsubscribe function.
 */
export function onUserPromptSent(listener: (sessionId: string) => void): () => void {
  userPromptListeners.add(listener)
  return () => {
    userPromptListeners.delete(listener)
  }
}

export interface SessionStatusEntry {
  status: SessionStatusType
  timestamp: number
  word?: string
  durationMs?: number
  tokenDelta?: number
  reason?: string
  hookEventName?: string
  hookPath?: string
  toolName?: string
  plan?: string
  /** The turn ended with this Claude API error classification (StopFailure). */
  apiError?: string
  /** Claude CLI: how a 'completed' status came about (detected completion, pause, or no Stop). */
  completion?: ClaudeCliCompletion
  /** Claude CLI Stop: the background tasks (non-shell, or Monitor) that hold the session open. */
  pendingTasks?: number
  /** Claude CLI Stop: of `pendingTasks`, the Monitor watches. */
  pendingMonitors?: number
  /** Claude CLI Stop: the scheduled wakeups that hold the session open (due within the hour). */
  pendingWakeups?: number
  /** Claude CLI Stop: scheduled wakeups due later than that; they did not hold the turn open. */
  laterWakeups?: number
  /** Claude CLI Stop: when the first of `pendingWakeups` is scheduled to fire (epoch ms). */
  nextWakeupAt?: number
  /** Claude CLI Stop with monitors pending: what each one watches. */
  monitors?: string[]
}

export type MergeConflictFlow =
  | { phase: 'starting' }
  | { phase: 'running'; sessionId: string; seenBusy: boolean }
  | { phase: 'refreshing' }

export interface SessionBackgroundWork {
  runningShells: number
  runningMonitors: number
  runningSubagents: number
  /** What each running monitor watches, when the publisher says. */
  monitors?: string[]
}

interface WorktreeStatusState {
  // sessionId → status info. A cleared session is removed from the record
  // (never written as null): every status event copies this record and every
  // subscriber sees the copy, so stale keys cost on each event for the app's
  // whole lifetime. `| null` remains only so legacy readers/tests type-check.
  sessionStatuses: Record<string, SessionStatusEntry | null>
  // sessionId → API-error classification from the session's last turn
  // (claude-cli StopFailure). Kept separate from sessionStatuses so the
  // error mark on the linked kanban ticket survives unread-clearing, status
  // dedup, and failed-relaunch rollbacks. Nothing in this store drops it on
  // a status write: an optimistic pre-send 'working' is no proof that the
  // session runs. Whoever hears the agent itself say it is at work again
  // calls clearSessionApiError (CLI sessions: a working/planning publish, in
  // useClaudeCliStatusListener; SDK sessions: a busy status event, in
  // useOpenCodeGlobalListener), and a fresh launch re-keys
  // current_session_id so stale entries are never rendered.
  sessionApiErrors: Record<string, string>
  // sessionId → launch stall of a freshly spawned claude-cli session: the CLI
  // is sitting on its folder-trust dialog, or no SessionStart hook arrived in
  // the launch window — either way nothing has run yet and the linked ticket
  // must say so. Dropped when a hook arrives or the PTY goes away.
  launchStateBySession: Record<string, ClaudeCliLaunchStallState>
  // sessionId → live background subagent/shell/monitor counts, reported by both
  // the claude-cli hook path and the Claude SDK path (entries are dropped when
  // all counts reach zero)
  backgroundWorkBySession: Record<string, SessionBackgroundWork>
  // worktreeId → epoch ms of last message activity
  lastMessageTimeByWorktree: Record<string, number>
  // worktreeId → sessionId for active review sessions
  reviewSessionByWorktree: Record<string, string>
  // worktreeId → sessionId for completed review sessions (in-memory only)
  completedReviewSessionByWorktree: Record<string, string>
  // worktreeId → sessionId for active conflict-fix sessions
  mergeConflictSessionByWorktree: Record<string, string>
  // worktreeId → current conflict-fix flow phase
  mergeConflictFlowByWorktree: Record<string, MergeConflictFlow>
  // ticketId → worktreeId whose conflicts should be surfaced on that ticket
  mergeConflictWorktreeByTicket: Record<string, string>

  // Actions
  setSessionStatus: (
    sessionId: string,
    status: SessionStatusType | null,
    metadata?: {
      word?: string
      durationMs?: number
      tokenDelta?: number
      reason?: string
      hookEventName?: string
      hookPath?: string
      toolName?: string
      plan?: string
      taskNotification?: boolean
      apiError?: string
      completion?: ClaudeCliCompletion
      pendingTasks?: number
      pendingMonitors?: number
      pendingWakeups?: number
      laterWakeups?: number
      nextWakeupAt?: number
      monitors?: string[]
    }
  ) => void
  setSessionApiError: (sessionId: string, error: string) => void
  clearSessionApiError: (sessionId: string) => void
  setSessionLaunchState: (sessionId: string, state: ClaudeCliLaunchStallState | null) => void
  setSessionBackgroundWork: (sessionId: string, work: SessionBackgroundWork) => void
  clearSessionStatus: (sessionId: string) => void
  clearWorktreeUnread: (worktreeId: string) => void
  getWorktreeStatus: (worktreeId: string) => SessionStatusType | null
  getConnectionStatus: (connectionId: string) => SessionStatusType | null
  getWorktreeCompletedEntry: (worktreeId: string) => SessionStatusEntry | null
  setLastMessageTime: (worktreeId: string, timestamp: number) => void
  getLastMessageTime: (worktreeId: string) => number | null
  setReviewSession: (worktreeId: string, sessionId: string) => void
  clearReviewSession: (worktreeId: string) => void
  clearCompletedReviewSession: (worktreeId: string) => void
  setMergeConflictSession: (worktreeId: string, sessionId: string) => void
  clearMergeConflictSession: (worktreeId: string) => void
  setMergeConflictFlow: (worktreeId: string, flow: MergeConflictFlow | null) => void
  setMergeConflictWorktreeForTicket: (ticketId: string, worktreeId: string | null) => void
  isWorktreeBeingReviewed: (worktreeId: string) => boolean
}

function withoutSessions(
  statuses: Record<string, SessionStatusEntry | null>,
  sessionIds: string[]
): Record<string, SessionStatusEntry | null> {
  const next = { ...statuses }
  for (const id of sessionIds) delete next[id]
  return next
}

export const useWorktreeStatusStore = create<WorktreeStatusState>((set, get) => ({
  sessionStatuses: {},
  sessionApiErrors: {},
  launchStateBySession: {},
  backgroundWorkBySession: {},
  lastMessageTimeByWorktree: {},
  reviewSessionByWorktree: {},
  completedReviewSessionByWorktree: {},
  mergeConflictSessionByWorktree: {},
  mergeConflictFlowByWorktree: {},
  mergeConflictWorktreeByTicket: {},

  setSessionStatus: (
    sessionId: string,
    status: SessionStatusType | null,
    metadata?: {
      word?: string
      durationMs?: number
      tokenDelta?: number
      reason?: string
      hookEventName?: string
      hookPath?: string
      toolName?: string
      plan?: string
      taskNotification?: boolean
      apiError?: string
      completion?: ClaudeCliCompletion
      pendingTasks?: number
      pendingMonitors?: number
      pendingWakeups?: number
      laterWakeups?: number
      nextWakeupAt?: number
      monitors?: string[]
    }
  ) => {
    set((state) => {
      const next: Partial<WorktreeStatusState> = {}
      if (status) {
        next.sessionStatuses = {
          ...state.sessionStatuses,
          [sessionId]: { status, timestamp: Date.now(), ...metadata }
        }
      } else if (sessionId in state.sessionStatuses) {
        next.sessionStatuses = withoutSessions(state.sessionStatuses, [sessionId])
      }

      // sessionApiErrors is deliberately left alone here: the modal's
      // optimistic pre-send 'working' writes and their failure rollbacks
      // (clearSessionStatus) go through this store too, and a relaunch that
      // never reached the agent must not strip the mark. The listeners that
      // hear the agent itself report work call clearSessionApiError.

      // Auto-clear review session when its session completes or is cleared
      if (status === 'completed' || status === null) {
        for (const [wtId, sId] of Object.entries(state.reviewSessionByWorktree)) {
          if (sId === sessionId) {
            const { [wtId]: _, ...rest } = state.reviewSessionByWorktree
            next.reviewSessionByWorktree = rest
            // When a review completes, save its session ID so the card can show "Go to review"
            if (status === 'completed') {
              next.completedReviewSessionByWorktree = {
                ...state.completedReviewSessionByWorktree,
                [wtId]: sessionId
              }
            }
            break
          }
        }
      }

      // Nothing to publish (clearing an unknown session): hand back the same
      // state so zustand skips the update and no subscriber re-renders.
      return Object.keys(next).length === 0 ? state : next
    })

    // ── Kanban coordination: notify kanban store of relevant status changes ──
    if (status === 'completed') {
      if (metadata?.apiError) {
        // The turn ended with a Claude API error (StopFailure), not a real
        // completion: session_error moves an in_progress ticket to review
        // without flagging plan_ready — no plan was produced.
        notifyKanbanSessionSync(sessionId, { type: 'session_error' })
      } else {
        const mode = lastSendMode.get(sessionId) as 'build' | 'plan' | undefined
        notifyKanbanSessionSync(sessionId, {
          type: 'session_completed',
          sessionMode: mode,
          tokenDelta: metadata?.tokenDelta,
          completion: metadata?.completion
        })
      }
    } else if (status === 'plan_ready') {
      notifyKanbanSessionSync(sessionId, { type: 'plan_ready' })
    } else if (status === 'working' || status === 'planning') {
      // A working status counts as an explicit user follow-up when it either
      // immediately follows a user-initiated send (every send path writes
      // userExplicitSendTimes right before flipping the status) or carries a
      // UserPromptSubmit hook event (prompts typed straight into a CLI
      // terminal). Background task-notification auto-resumes are never
      // explicit, and each send stamp is consumed by the first working
      // transition it explains, so streaming re-emits and status replays can
      // never pull a ticket out of done/merged.
      let explicitSend = false
      if (metadata?.taskNotification !== true) {
        const oneShotMarker = pendingExplicitWorking.delete(sessionId)
        const explicitSendAt = userExplicitSendTimes.get(sessionId)
        const hasUnconsumedSend =
          explicitSendAt !== undefined &&
          Date.now() - explicitSendAt < 15_000 &&
          consumedExplicitSendTimes.get(sessionId) !== explicitSendAt
        if (hasUnconsumedSend) {
          consumedExplicitSendTimes.set(sessionId, explicitSendAt)
        }
        // reason === 'claude_cli_plan_followup': plan feedback typed into the
        // CLI terminal, detected by the transcript watcher when the
        // UserPromptSubmit hook is delayed or unavailable — a genuine user
        // send with neither stamp nor hook event.
        explicitSend =
          oneShotMarker ||
          hasUnconsumedSend ||
          metadata?.hookEventName === 'UserPromptSubmit' ||
          metadata?.reason === 'claude_cli_plan_followup'
      }
      notifyKanbanSessionSync(sessionId, { type: 'session_working', explicitSend })
      if (explicitSend) {
        for (const listener of userPromptListeners) {
          try {
            listener(sessionId)
          } catch {
            // A listener must never break a status update.
          }
        }
      }
    } else if (status === null) {
      // A cleared status means the run is gone (canceled dispatch, teardown,
      // interrupt) — pending unloaded-project reopen recoveries die with it.
      notifyKanbanSessionSync(sessionId, { type: 'status_cleared' })
    }
  },

  setSessionBackgroundWork: (sessionId: string, work: SessionBackgroundWork) => {
    set((state) => {
      if (work.runningShells === 0 && work.runningMonitors === 0 && work.runningSubagents === 0) {
        if (!(sessionId in state.backgroundWorkBySession)) return {}
        const { [sessionId]: _, ...rest } = state.backgroundWorkBySession
        return { backgroundWorkBySession: rest }
      }
      return {
        backgroundWorkBySession: {
          ...state.backgroundWorkBySession,
          [sessionId]: work
        }
      }
    })
  },

  setSessionApiError: (sessionId: string, error: string) => {
    set((state) => ({
      sessionApiErrors: { ...state.sessionApiErrors, [sessionId]: error }
    }))
  },

  clearSessionApiError: (sessionId: string) => {
    if (!(sessionId in get().sessionApiErrors)) return
    set((state) => {
      const { [sessionId]: _dropped, ...rest } = state.sessionApiErrors
      return { sessionApiErrors: rest }
    })
  },

  setSessionLaunchState: (sessionId: string, launchState: ClaudeCliLaunchStallState | null) => {
    set((state) => {
      if (launchState === null) {
        if (!(sessionId in state.launchStateBySession)) return {}
        const { [sessionId]: _dropped, ...rest } = state.launchStateBySession
        return { launchStateBySession: rest }
      }
      if (state.launchStateBySession[sessionId] === launchState) return {}
      return { launchStateBySession: { ...state.launchStateBySession, [sessionId]: launchState } }
    })
  },

  clearSessionStatus: (sessionId: string) => {
    // Deliberately keeps sessionApiErrors: this is also the failure-rollback
    // path of modal relaunches, and a relaunch that never started a turn must
    // not strip the error mark.
    set((state) =>
      sessionId in state.sessionStatuses
        ? { sessionStatuses: withoutSessions(state.sessionStatuses, [sessionId]) }
        : state
    )
    // Mirror setSessionStatus(sessionId, null): the run is gone, so pending
    // unloaded-project reopen recoveries must not outlive it.
    notifyKanbanSessionSync(sessionId, { type: 'status_cleared' })
  },

  clearWorktreeUnread: (worktreeId: string) => {
    const { sessionStatuses } = get()
    const sessionStore = useSessionStore.getState()
    const sessions = sessionStore.sessionsByWorktree.get(worktreeId) || []

    const toClear: string[] = []
    for (const s of sessions) {
      const st = sessionStatuses[s.id]?.status
      if (st === 'unread' || st === 'completed') {
        toClear.push(s.id)
      }
    }

    if (toClear.length > 0) {
      set((state) => ({
        sessionStatuses: withoutSessions(state.sessionStatuses, toClear)
      }))
    }
  },

  getWorktreeStatus: (worktreeId: string): SessionStatusType | null => {
    const { sessionStatuses } = get()

    // ── Connection status (takes priority over worktree's own sessions) ──
    const connections = useConnectionStore.getState().connections
    const parentConnectionIds = connections
      .filter((c) => c.members.some((m) => m.worktree_id === worktreeId))
      .map((c) => c.id)

    if (parentConnectionIds.length > 0) {
      let bestConnectionStatus: SessionStatusType | null = null
      for (const connId of parentConnectionIds) {
        const connStatus = get().getConnectionStatus(connId)
        if (connStatus) {
          bestConnectionStatus = higherPriority(bestConnectionStatus, connStatus)
        }
      }
      if (bestConnectionStatus !== null) return bestConnectionStatus
    }

    // ── Worktree's own session status (fallback) ──
    const sessionStore = useSessionStore.getState()
    const sessions = sessionStore.sessionsByWorktree.get(worktreeId) || []
    const sessionIds = sessions.map((s) => s.id)

    let hasPlanning = false
    let hasWorking = false
    let hasPlanReady = false
    let hasCompleted = false
    let latestUnread: SessionStatusEntry | null = null

    for (const id of sessionIds) {
      const entry = sessionStatuses[id]
      if (!entry) continue

      // answering/command_approval/permission have the highest priority — return immediately
      if (
        entry.status === 'answering' ||
        entry.status === 'command_approval' ||
        entry.status === 'permission'
      )
        return entry.status
      if (entry.status === 'planning') hasPlanning = true
      if (entry.status === 'working') hasWorking = true
      if (entry.status === 'plan_ready') hasPlanReady = true
      if (entry.status === 'completed') hasCompleted = true

      // Track the latest unread
      if (entry.status === 'unread') {
        if (!latestUnread || entry.timestamp > latestUnread.timestamp) {
          latestUnread = entry
        }
      }
    }

    // Priority: answering > planning > working > plan_ready > completed > unread > null
    if (hasPlanning) return 'planning'
    if (hasWorking) return 'working'
    if (hasPlanReady) return 'plan_ready'

    // Derive plan_ready from the mode the user last sent a message in.
    // If the last message was sent in plan mode and the session completed,
    // show "Plan ready". Otherwise show normal "Ready".
    if (hasCompleted) {
      const completedInPlan = sessions.some((s) => {
        const entry = sessionStatuses[s.id]
        // An API-errored turn end (apiError set) produced no plan — never
        // derive "Plan ready" from it.
        return entry?.status === 'completed' && !entry.apiError && lastSendMode.get(s.id) === 'plan'
      })
      return completedInPlan ? 'plan_ready' : 'completed'
    }

    return latestUnread ? 'unread' : null
  },

  getConnectionStatus: (connectionId: string): SessionStatusType | null => {
    const { sessionStatuses } = get()
    const sessionStore = useSessionStore.getState()
    const sessions = sessionStore.sessionsByConnection.get(connectionId) || []
    const sessionIds = sessions.map((s) => s.id)

    let hasPlanning = false
    let hasWorking = false
    let hasPlanReady = false
    let hasCompleted = false
    let latestUnread: SessionStatusEntry | null = null

    for (const id of sessionIds) {
      const entry = sessionStatuses[id]
      if (!entry) continue

      if (
        entry.status === 'answering' ||
        entry.status === 'command_approval' ||
        entry.status === 'permission'
      )
        return entry.status
      if (entry.status === 'planning') hasPlanning = true
      if (entry.status === 'working') hasWorking = true
      if (entry.status === 'plan_ready') hasPlanReady = true
      if (entry.status === 'completed') hasCompleted = true

      if (entry.status === 'unread') {
        if (!latestUnread || entry.timestamp > latestUnread.timestamp) {
          latestUnread = entry
        }
      }
    }

    if (hasPlanning) return 'planning'
    if (hasWorking) return 'working'
    if (hasPlanReady) return 'plan_ready'

    if (hasCompleted) {
      const completedInPlan = sessions.some((s) => {
        const entry = sessionStatuses[s.id]
        // An API-errored turn end (apiError set) produced no plan — never
        // derive "Plan ready" from it.
        return entry?.status === 'completed' && !entry.apiError && lastSendMode.get(s.id) === 'plan'
      })
      return completedInPlan ? 'plan_ready' : 'completed'
    }

    return latestUnread ? 'unread' : null
  },

  getWorktreeCompletedEntry: (worktreeId: string): SessionStatusEntry | null => {
    const { sessionStatuses } = get()
    const sessionStore = useSessionStore.getState()
    const sessions = sessionStore.sessionsByWorktree.get(worktreeId) || []

    for (const s of sessions) {
      const entry = sessionStatuses[s.id]
      if (entry?.status === 'completed') return entry
    }
    return null
  },

  setLastMessageTime: (worktreeId: string, timestamp: number) => {
    const prev = get().lastMessageTimeByWorktree[worktreeId] ?? 0
    const next = Math.max(prev, timestamp)
    if (next === prev && prev !== 0) return // no change

    set((state) => ({
      lastMessageTimeByWorktree: {
        ...state.lastMessageTimeByWorktree,
        [worktreeId]: next
      }
    }))

    // Persist to SQLite (fire-and-forget)
    dbApi.worktree.update(worktreeId, { last_message_at: next }).catch(() => {})
  },

  getLastMessageTime: (worktreeId: string) => {
    return get().lastMessageTimeByWorktree[worktreeId] ?? null
  },

  setReviewSession: (worktreeId: string, sessionId: string) => {
    set((state) => {
      // Clear any completed review for this worktree when a new review starts
      const { [worktreeId]: _, ...restCompleted } = state.completedReviewSessionByWorktree
      return {
        reviewSessionByWorktree: {
          ...state.reviewSessionByWorktree,
          [worktreeId]: sessionId
        },
        completedReviewSessionByWorktree: restCompleted
      }
    })
  },

  clearReviewSession: (worktreeId: string) => {
    set((state) => {
      const { [worktreeId]: _, ...rest } = state.reviewSessionByWorktree
      return { reviewSessionByWorktree: rest }
    })
  },

  clearCompletedReviewSession: (worktreeId: string) => {
    set((state) => {
      const { [worktreeId]: _, ...rest } = state.completedReviewSessionByWorktree
      return { completedReviewSessionByWorktree: rest }
    })
  },

  setMergeConflictSession: (worktreeId: string, sessionId: string) => {
    set((state) => ({
      mergeConflictSessionByWorktree: {
        ...state.mergeConflictSessionByWorktree,
        [worktreeId]: sessionId
      }
    }))
  },

  clearMergeConflictSession: (worktreeId: string) => {
    set((state) => {
      const { [worktreeId]: _, ...rest } = state.mergeConflictSessionByWorktree
      return { mergeConflictSessionByWorktree: rest }
    })
  },

  setMergeConflictFlow: (worktreeId: string, flow: MergeConflictFlow | null) => {
    set((state) => {
      if (!flow) {
        const { [worktreeId]: _, ...rest } = state.mergeConflictFlowByWorktree
        return { mergeConflictFlowByWorktree: rest }
      }
      return {
        mergeConflictFlowByWorktree: {
          ...state.mergeConflictFlowByWorktree,
          [worktreeId]: flow
        }
      }
    })
  },

  setMergeConflictWorktreeForTicket: (ticketId: string, worktreeId: string | null) => {
    set((state) => {
      if (!worktreeId) {
        const { [ticketId]: _, ...rest } = state.mergeConflictWorktreeByTicket
        return { mergeConflictWorktreeByTicket: rest }
      }
      return {
        mergeConflictWorktreeByTicket: {
          ...state.mergeConflictWorktreeByTicket,
          [ticketId]: worktreeId
        }
      }
    })
  },

  isWorktreeBeingReviewed: (worktreeId: string): boolean => {
    return worktreeId in get().reviewSessionByWorktree
  }
}))

/**
 * Total live background work (subagents, shells, monitors). Activity indicators
 * that must outlive a turn's result read this, since background work keeps
 * going after it.
 */
export function countBackgroundWork(work: SessionBackgroundWork | undefined): number {
  if (!work) return 0
  return work.runningSubagents + work.runningShells + work.runningMonitors
}

declare global {
  interface Window {
    __hive_useWorktreeStatusStore__?: typeof useWorktreeStatusStore
  }
}

const importMeta = import.meta as ImportMeta & { env?: { DEV?: boolean } }

if (importMeta.env?.DEV && typeof window !== 'undefined') {
  window.__hive_useWorktreeStatusStore__ = useWorktreeStatusStore
}
