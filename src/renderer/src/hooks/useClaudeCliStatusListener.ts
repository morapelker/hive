import { useEffect } from 'react'
import { terminalApi } from '@/api/terminal-api'
import { useWorktreeStatusStore } from '@/stores/useWorktreeStatusStore'
import { useSessionStore } from '@/stores/useSessionStore'
import { useKanbanStore } from '@/stores/useKanbanStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useUsageStore, resolveUsageProvider } from '@/stores/useUsageStore'
import { lastSendMode } from '@/lib/message-send-times'
import { notifyKanbanSessionSync } from '@/stores/store-coordination'
import { isPlanLike } from '@/lib/constants'
import { isHandoffPickerOpenForSession } from '@/lib/handoff-ui-state'
import { toast } from '@/lib/toast'
import { isClaudeCli } from '@shared/types/agent-sdk'
import type { ClaudeCliCompletion } from '@shared/types/claude-cli-stop-completion'

type ClaudeCliStatusMetadata = {
  reason?: string
  hookEventName?: string
  hookPath?: string
  toolName?: string
  plan?: string
  taskNotification?: boolean
  apiError?: string
  completion?: ClaudeCliCompletion
}

// A claude-cli 'completed' publish that did not come from a main-agent Stop
// hook (user interrupt, PTY exit, SessionEnd, a fresh spawn's idle prompt)
// produced no completion message at all. Stamp it so the kanban board can
// tell "the agent said it is done" apart from "the turn merely ended". Codex
// sessions ride the same channel but have no such signal — leave them alone.
function withClaudeCliCompletion(
  sessionId: string,
  status: string,
  metadata: ClaudeCliStatusMetadata | undefined
): ClaudeCliStatusMetadata | undefined {
  if (status !== 'completed' || metadata?.completion !== undefined) return metadata
  const session = useSessionStore.getState().getSessionById(sessionId)
  if (!session || !isClaudeCli(session.agent_sdk)) return metadata
  return { ...metadata, completion: 'none' }
}

// StopFailure `error` classifications → user-facing labels. Unlisted values
// (including 'unknown') fall back to the bare "Claude API error" title.
const CLAUDE_API_ERROR_LABELS: Record<string, string> = {
  rate_limit: 'rate limited',
  overloaded: 'servers overloaded',
  authentication_failed: 'authentication failed',
  oauth_org_not_allowed: 'organization not allowed',
  billing_error: 'billing error',
  invalid_request: 'invalid request',
  model_not_found: 'model not found',
  server_error: 'internal server error',
  max_output_tokens: 'max output tokens exceeded'
}

function closeLinkedTicketModal(sessionId: string): void {
  const kanbanState = useKanbanStore.getState()
  const selectedTicketId = kanbanState.selectedTicketId
  if (!selectedTicketId) return

  for (const projectTickets of kanbanState.tickets.values()) {
    const selectedTicket = projectTickets.find((ticket) => ticket.id === selectedTicketId)
    if (!selectedTicket) continue
    if (selectedTicket.current_session_id === sessionId) {
      kanbanState.setSelectedTicketId(null)
    }
    return
  }
}

// The hook server's armed registry is in-memory (desktop process), while the
// durable auto_approve_plan flag lives on the ticket. Re-asserting on every
// 'planning' publish keeps the two in sync across all spawn paths, --resume,
// and app restarts, and is a no-op for non-armed tickets.
function reassertPlanAutoApprove(sessionId: string): void {
  for (const projectTickets of useKanbanStore.getState().tickets.values()) {
    for (const ticket of projectTickets) {
      if (ticket.current_session_id !== sessionId) continue
      if (ticket.auto_approve_plan && isPlanLike(ticket.mode) && !ticket.goal_mode) {
        void terminalApi.setClaudeCliPlanAutoApprove(sessionId, true).catch(() => undefined)
      }
      return
    }
  }
}

// claude-cli PTY sessions never ride the opencode event stream, so the
// idle-triggered usage refresh in useOpenCodeGlobalListener never fires for
// them. Refresh here when a turn finishes (Stop hook or synthetic completion),
// resolving the provider per session so custom providers attribute to their
// configured usage account ('none' skips). fetchUsageForProvider is
// debounce-safe, matching the other SDKs' idle refresh semantics.
function triggerClaudeCliUsageRefresh(sessionId: string): void {
  const { usageIndicatorMode, usageIndicatorProviders } = useSettingsStore.getState()
  const usageEnabled =
    usageIndicatorMode === 'current-agent' ||
    (usageIndicatorMode === 'specific-providers' && usageIndicatorProviders.length > 0)
  if (!usageEnabled) return
  const session = useSessionStore.getState().getSessionById(sessionId)
  if (!session) return
  const provider = resolveUsageProvider(session)
  if (provider) {
    useUsageStore.getState().fetchUsageForProvider(provider)
  }
}

export function useClaudeCliStatusListener(): void {
  useEffect(() => {
    const handlePlanFollowup = (
      sessionId: string,
      metadata: ClaudeCliStatusMetadata = {
        reason: 'claude_cli_plan_followup'
      }
    ): void => {
      // While the user has a handoff picker open for this session, keep the
      // plan card, ticket state, and modal alive — tearing them down strands
      // the picker popover (its anchor collapses). Status still updates; the
      // handoff confirm path unregisters the picker before dispatching, so a
      // real handoff's teardown is unaffected.
      if (!isHandoffPickerOpenForSession(sessionId)) {
        useSessionStore.getState().clearPendingPlan(sessionId)
        notifyKanbanSessionSync(sessionId, { type: 'plan_followup' })
        closeLinkedTicketModal(sessionId)
      }
      lastSendMode.set(sessionId, 'plan')
      useWorktreeStatusStore.getState().setSessionStatus(sessionId, 'planning', metadata)
    }

    const unsubscribe = terminalApi.onClaudeCliStatus(({ sessionId, status, ...payload }) => {
      const metadata = withClaudeCliCompletion(sessionId, status, payload.metadata)
      const worktreeStatus = useWorktreeStatusStore.getState()
      const sessionStore = useSessionStore.getState()
      const currentStatus = worktreeStatus.sessionStatuses[sessionId]?.status
      const currentMode = sessionStore.modeBySession.get(sessionId)

      // The CLI itself reports the session at work again, so the error its last
      // turn died of is behind it: drop the mark the linked ticket renders.
      // Any such publish counts, not only a UserPromptSubmit one — a turn also
      // resumes from a prompt queued before the failure, a background task's
      // wake-up or a subagent that kept running (their first publish is a tool
      // hook, and main's status dedup swallows the same-status prompt hook that
      // follows), and codex's title-derived 'working' carries no hook at all.
      // Done before every branch below, so none of their early returns skips it.
      if (status === 'working' || status === 'planning') {
        worktreeStatus.clearSessionApiError(sessionId)
      }

      // Background subagents auto-resume the main agent via a UserPromptSubmit
      // whose prompt is a <task-notification>; the hook server stamps those
      // publishes with taskNotification: true. To the state machine below this
      // looks exactly like a human sending a prompt, but it isn't one — it must
      // not clear a pending plan or flip the send mode away from plan. If the
      // session was sitting at plan_ready, leave it there (the eventual Stop
      // re-derives plan_ready from lastSendMode === 'plan'); otherwise fall
      // through to the default status write below so the UI still reflects the
      // session genuinely working again.
      if (metadata?.taskNotification === true) {
        if (currentStatus === 'plan_ready') return
        worktreeStatus.setSessionStatus(sessionId, status, metadata)
        return
      }

      if (status === 'planning') {
        reassertPlanAutoApprove(sessionId)
      }

      if (metadata?.hookEventName === 'PostToolUse' && metadata.toolName === 'ExitPlanMode') {
        // User approved ExitPlanMode from the terminal, matching the in-app implement action.
        // Any approval consumes the one-shot auto-approve arm (no-op if the hook
        // server already consumed it when auto-approving).
        void terminalApi.setClaudeCliPlanAutoApprove(sessionId, false).catch(() => undefined)
        if (isPlanLike(currentMode)) {
          // Persist the session itself to build mode so a later --resume respawn
          // doesn't pass --permission-mode plan. Claude already left plan mode
          // when the dialog was approved, so skip the Shift+Tab PTY sync.
          void sessionStore.setSessionMode(sessionId, 'build', { syncCliPermissionMode: false })
        }
        // Same handoff-picker guard as handlePlanFollowup: don't rip the plan
        // card / ticket modal out from under an open picker.
        if (!isHandoffPickerOpenForSession(sessionId)) {
          sessionStore.clearPendingPlan(sessionId)
          notifyKanbanSessionSync(sessionId, { type: 'implement' })
          closeLinkedTicketModal(sessionId)
        }
        lastSendMode.set(sessionId, 'build')
        worktreeStatus.setSessionStatus(sessionId, 'working', metadata)
        return
      }

      if (
        status === 'plan_ready' &&
        metadata?.toolName === 'ExitPlanMode' &&
        typeof metadata.plan === 'string'
      ) {
        const syntheticId = `claude-cli:${sessionId}`
        sessionStore.setPendingPlan(sessionId, {
          requestId: syntheticId,
          planContent: metadata.plan,
          toolUseID: syntheticId
        })
      }

      if (
        status === 'planning' &&
        ((metadata?.hookEventName === 'UserPromptSubmit' && currentStatus === 'plan_ready') ||
          (metadata?.hookEventName === 'PostToolUseFailure' &&
            metadata.toolName === 'ExitPlanMode') ||
          metadata?.reason === 'claude_cli_plan_followup')
      ) {
        handlePlanFollowup(sessionId, metadata)
        return
      }

      if (
        status === 'working' &&
        metadata?.hookEventName === 'UserPromptSubmit' &&
        currentStatus === 'plan_ready'
      ) {
        lastSendMode.set(sessionId, 'build')
        worktreeStatus.setSessionStatus(sessionId, 'working', metadata)
        return
      }

      if (
        status === 'working' &&
        metadata?.hookEventName === 'UserPromptSubmit' &&
        isPlanLike(currentMode)
      ) {
        reassertPlanAutoApprove(sessionId)
        lastSendMode.set(sessionId, 'plan')
        worktreeStatus.setSessionStatus(sessionId, 'planning', metadata)
        return
      }

      if (status === 'completed') {
        triggerClaudeCliUsageRefresh(sessionId)
      }

      if (
        status === 'completed' &&
        metadata?.hookEventName === 'Stop' &&
        lastSendMode.get(sessionId) === 'plan'
      ) {
        worktreeStatus.setSessionStatus(sessionId, 'plan_ready', metadata)
        return
      }

      worktreeStatus.setSessionStatus(sessionId, status, metadata)
    })

    // Live background shell/monitor/subagent counts for the kanban ticket
    // badges — pure store writes, deliberately outside the status state
    // machine above.
    const unsubscribeBackgroundWork = terminalApi.onClaudeCliBackgroundWork(
      ({ sessionId, runningShells, runningMonitors, runningSubagents, monitors }) => {
        useWorktreeStatusStore.getState().setSessionBackgroundWork(sessionId, {
          runningShells,
          runningMonitors,
          runningSubagents,
          ...(monitors ? { monitors } : {})
        })
      }
    )

    // A claude-cli turn that ended with an API error (StopFailure hook). The
    // status pipeline above already flips the session to 'completed'; this is
    // the user-facing alert with the structured classification, plus the
    // per-session error mark the linked kanban ticket renders (red border +
    // Error badge) until the session is at work again (see the status
    // subscription above).
    const unsubscribeApiError = terminalApi.onClaudeCliApiError(
      ({ sessionId, error, errorDetails, lastAssistantMessage }) => {
        useWorktreeStatusStore.getState().setSessionApiError(sessionId, error)
        const sessionName = useSessionStore.getState().getSessionById(sessionId)?.name
        const label = CLAUDE_API_ERROR_LABELS[error]
        toast.error(
          `Claude API error${label ? ` (${label})` : ''}${sessionName ? ` in "${sessionName}"` : ''}`,
          {
            description: lastAssistantMessage ?? errorDetails,
            duration: 8000
          }
        )
      }
    )

    // Main re-prompted a session whose turn died of a transient API error once
    // the API answered again: say so, so a ticket that moves on its own is not
    // a mystery.
    const unsubscribeAutoResume = terminalApi.onClaudeCliAutoResume(
      ({ sessionId, summary, waitedMs }) => {
        const sessionName = useSessionStore.getState().getSessionById(sessionId)?.name
        toast.info(`Resumed${sessionName ? ` "${sessionName}"` : ' session'} after an API error`, {
          description: `${summary} — the API answered again after ${Math.max(1, Math.round(waitedMs / 60000))} min.`,
          duration: 8000
        })
      }
    )

    // A fresh claude-cli spawn that never got going: the CLI is sitting on its
    // folder-trust dialog, or no SessionStart hook arrived in the launch
    // window. The ticket shows a "Not started" badge until a hook proves the
    // session running (or the PTY goes away), and the user is told once.
    const unsubscribeLaunch = terminalApi.onClaudeCliLaunch(({ sessionId, state }) => {
      const store = useWorktreeStatusStore.getState()
      if (state === 'clear') {
        store.setSessionLaunchState(sessionId, null)
        return
      }
      if (store.launchStateBySession[sessionId] === state) return
      store.setSessionLaunchState(sessionId, state)
      const sessionName = useSessionStore.getState().getSessionById(sessionId)?.name
      const where = sessionName ? ` in "${sessionName}"` : ''
      if (state === 'awaiting_trust') {
        toast.warning(`Claude has not started${where}: it is waiting on its folder-trust prompt`, {
          description:
            'Open the session and answer "Yes, I trust this folder" — the ticket\'s prompt is sent only after that.',
          duration: 10000
        })
      } else {
        toast.warning(`Claude has not started${where}`, {
          description: 'No session start was reported. Open the session to see what it is waiting on.',
          duration: 10000
        })
      }
    })

    return () => {
      unsubscribe()
      unsubscribeBackgroundWork()
      unsubscribeApiError()
      unsubscribeAutoResume()
      unsubscribeLaunch()
    }
  }, [])
}
