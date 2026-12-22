import { useState, useCallback, useMemo, useEffect, useRef } from 'react'
import { isAgentCli, isShellCommandSession } from '@shared/types/agent-sdk'
import { shellCommandIdOfTicket } from '@shared/lib/shell-commands'
import { startShellCommandTicket } from '@/lib/shell-command-ticket'
import { orchestratorLaunchRefusal } from '@/lib/document-flow/ticket-run-membership'
import { useShallow } from 'zustand/react/shallow'
import {
  Eye,
  EyeOff,
  X,
  Trash2,
  ExternalLink,
  Hammer,
  AlertTriangle,
  ChevronDown,
  Send,
  Zap,
  AlertCircle,
  Bolt,
  FileSearch,
  GitPullRequest,
  GitMerge,
  Archive,
  Loader2,
  Github,
  Gitlab,
  Upload,
  Lock,
  Plus,
  Map as MapIcon,
  Play,
  RadioTower,
  Unplug
} from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogAction,
  AlertDialogCancel
} from '@/components/ui/alert-dialog'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { TicketDescriptionTextarea } from './TicketDescriptionTextarea'
import { MarkdownRenderer } from '../sessions/MarkdownRenderer'
import { HandoffSplitButton } from '../sessions/HandoffSplitButton'
import { IndeterminateProgressBar } from '@/components/sessions/IndeterminateProgressBar'
import { cn } from '@/lib/utils'
import { parseTicketKey, ticketKey, useKanbanStore } from '@/stores/useKanbanStore'
import { BOARD_TAB_ID, useSessionStore } from '@/stores/useSessionStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useClaudeCliSessionPortal } from '@/contexts/ClaudeCliSessionPortalContext'
import { useWorktreeStatusStore } from '@/stores/useWorktreeStatusStore'
import { useShellCommandRunStore } from '@/stores/useShellCommandRunStore'
import { useTicketLaunchStore } from '@/stores/useTicketLaunchStore'
import { useCommandApprovalStore } from '@/stores/useCommandApprovalStore'
import { useProjectStore } from '@/stores/useProjectStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { isBlockerSatisfied } from '@/lib/blocker-utils'
import { leaveBoardViews } from '@/lib/board-navigation'
import {
  buildConnectionMergeQueue,
  queueConnectionRunMerge,
  resolveTicketConnectionId
} from '@/lib/connection-merge'
import { useGitStore } from '@/stores/useGitStore'
import { notifyKanbanSessionSync } from '@/stores/store-coordination'
import { messageSendTimes, lastSendMode, userExplicitSendTimes } from '@/lib/message-send-times'
import { bumpWorktreeLastMessage } from '@/lib/last-message-utils'
import { snapshotTokenBaseline } from '@/lib/token-baselines'
import { markClaudeCliPromptStarted } from '@/lib/claude-cli-send-tracking'
import { isPlanLike, toggleSuper } from '@/lib/constants'
import { buildSdkPlanImplementationPrompt } from '@/lib/proposedPlan'
import { toast } from '@/lib/toast'
import { pullBaseBranches } from '@/lib/base-branch-pull'
import {
  useTicketRunScript,
  useTicketRunScriptHotkey,
  type TicketRunScriptState
} from '@/hooks/useTicketRunScript'
import { TicketRunButton } from './TicketRunButton'
import { TicketModelBadge } from './TicketModelBadge'
import { TicketKeyBadge } from './TicketKeyBadge'
import { useQuestionStore, type QuestionRequest } from '@/stores/useQuestionStore'
import { QuestionPrompt } from '@/components/sessions/QuestionPrompt'
import { isCliQuestionResolutionEntry } from '@/lib/session-status-guards'
import { FollowupInput } from './FollowupInput'
import { FollowupShortcutsBar } from './FollowupShortcutsBar'
import type { FollowupShortcut } from '@/lib/followup-shortcuts'
import { makeTicketShortcutTag, type TicketShortcutTag } from '@shared/lib/ticket-shortcut-tag'
import type { Attachment, AttachmentInput } from '@/components/sessions/AttachmentPreview'
import { isImageMime, MAX_ATTACHMENTS } from '@/lib/file-attachment-utils'
import { useDropZone } from '@/hooks/useDropZone'
import { SessionStreamPanel } from './SessionStreamPanel'
import { ReviewTicketDiffSummary, type ReviewTicketDiffFile } from './ReviewTicketDiffSummary'
import { ProviderIcon, getProviderLabel } from '@/components/ui/provider-icon'
import { useLifecycleActions } from '@/hooks/useLifecycleActions'
import { usePinAndActivateSession } from '@/hooks/usePinAndActivateSession'
import { useConflictFixFlow } from '@/hooks/useConflictFixFlow'
import { TicketAttachmentEditor } from './TicketAttachmentEditor'
import { TicketDiscardChangesDialog } from './TicketDiscardChangesDialog'
import { RemoteTerminalDialog } from './RemoteTerminalDialog'
import { useImagePaste } from '@/hooks/useImagePaste'
import { useTicketRemoteLaunch } from '@/hooks/useTicketRemoteLaunch'
import { buildHandoffPrompt, type HandoffSelectionOverride } from '@/lib/handoffSelection'
import { canonicalizeTicketTitle, extractPlanTitle } from '@shared/types/branch-utils'
import { visibleTicketTitle } from '@/lib/ticket-key-display'
import type { RemoteLaunchClientInfo } from '@shared/types/remote-launch'
import { ShortcutHint } from '@/components/ui/shortcut-hint'
import { submitShortcutLabel } from '@/lib/shortcut-labels'
import { quickLaunchTicket, quickLaunchTicketOnConnection } from './WorktreePickerModal'
import type { KanbanTicket, KanbanTicketUpdate, Session, Worktree } from '../../../../main/db/types'
import { unwrapEnvelope } from '@/lib/ipc-envelope'
import {
  completionSendMode,
  continueTicketSession,
  findSessionById,
  findWorktreePathById,
  resolveSessionModel,
  sendFollowupToSession,
  type FollowUpMode
} from '@/lib/session-followup'
import {
  registerHivePromptHandoff,
  startHivePromptTelemetry
} from '@/lib/hive-enterprise-telemetry'
import { dbApi } from '@/api/db-api'
import { fileApi } from '@/api/file-api'
import { gitApi } from '@/api/git-api'
import { opencodeApi } from '@/api/opencode-api'
import { remoteLaunchApi } from '@/api/remote-launch-api'
import { useRemoteLaunchStore } from '@/stores/useRemoteLaunchStore'
import { systemApi } from '@/api/system-api'
import { documentRunIdOf, isDocumentRunTicket } from '@shared/document-flow/run-ticket'
import type { DocumentRun } from '@shared/types/document-flow'
import { useDocumentFlowStore } from '@/stores/useDocumentFlowStore'
import { documentFlowApi } from '@/api/document-flow-api'
import { terminalApi } from '@/api/terminal-api'
import {
  TICKET_SESSION_DIALOG_CLASS,
  readTicketModalTerminalGeometry
} from './ticket-modal-session-layout'

// ── Types ───────────────────────────────────────────────────────────
type ModalMode = 'edit' | 'plan_review' | 'review' | 'error' | 'question'
type ResolvedModalWorktree = Pick<Worktree, 'id' | 'path' | 'branch_name' | 'project_id'> &
  Partial<Pick<Worktree, 'base_branch'>>

/** Standard (non-dual-pane) DialogContent className per modal mode */
const MODE_DIALOG_CLASS: Record<ModalMode, string> = {
  // Wide enough for the footer of a To Do ticket (delete, Cancel, Run on cloud…, Save & Send,
  // Save) to stay on one line
  edit: 'sm:max-w-2xl',
  plan_review: 'sm:max-w-2xl max-h-[80vh] flex flex-col overflow-hidden',
  review: 'sm:max-w-2xl max-h-[80vh] flex flex-col overflow-hidden',
  error: 'sm:max-w-lg',
  question: 'sm:max-w-lg'
}

// TicketAttachment is now imported from TicketAttachmentEditor
type TicketAttachment = import('./TicketAttachmentEditor').TicketAttachment

/**
 * Shown in place of ClaudeCliPortalSlot for remote-launched sessions: the
 * claude process runs inside a tmux session on the remote host, and mounting
 * the local portal would queue a local claude-cli terminal whose creation
 * fails (remote client sessions intentionally have no worktree/connection).
 */
function RemoteSessionPanel({
  stopped,
  onOpenTerminal
}: {
  stopped?: boolean
  onOpenTerminal: () => void
}): React.JSX.Element {
  return (
    <div
      data-testid="ticket-modal-remote-placeholder"
      data-stopped={stopped ? 'true' : undefined}
      className="flex flex-1 items-center justify-center"
    >
      <div className="flex flex-col items-center gap-3 px-6 text-center">
        <RadioTower className="h-6 w-6 text-muted-foreground" />
        <p className="text-sm text-muted-foreground">
          {stopped
            ? 'This remote session was stopped.'
            : 'This session is running on a remote machine.'}
        </p>
        {!stopped && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="ticket-modal-remote-placeholder-open"
            onClick={onOpenTerminal}
          >
            <RadioTower className="h-3.5 w-3.5 mr-1" />
            Open remote terminal
          </Button>
        )}
      </div>
    </div>
  )
}

function ClaudeCliPortalSlot({ sessionId }: { sessionId: string }): React.JSX.Element {
  const { registerTarget } = useClaudeCliSessionPortal()
  const requestSessionMount = useSessionStore((s) => s.requestSessionMount)
  const releaseSessionMount = useSessionStore((s) => s.releaseSessionMount)
  const targetRef = useRef<HTMLDivElement | null>(null)

  const setTargetRef = useCallback(
    (el: HTMLDivElement | null) => {
      targetRef.current = el
      registerTarget(sessionId, el)
    },
    [registerTarget, sessionId]
  )

  useEffect(() => {
    requestSessionMount(sessionId)
    if (targetRef.current) {
      registerTarget(sessionId, targetRef.current)
    }

    return () => {
      registerTarget(sessionId, null)
      releaseSessionMount(sessionId)
      // Kill the PTY when the last mount request goes away if this modal
      // brought it to life (a resumed Done-ticket session, or any session
      // with no live process when the modal opened) — the row and tabs stay;
      // no-op for processes that a tab, the background or a live ticket owns.
      void useSessionStore.getState().destroyCompletedSessionTerminal(sessionId)
    }
  }, [registerTarget, releaseSessionMount, requestSessionMount, sessionId])

  // One-shot support diagnostic, once per modal open: records the screen scale
  // and how the dialog is positioned, so a "blurry terminal in the ticket
  // modal" report can be checked from the log (see ticket-modal-session-layout).
  // Delayed so the session view has been portalled in and xterm has mounted.
  // Never from a resize path, and never allowed to affect the modal.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const slot = targetRef.current
        if (!slot) return
        terminalApi.logClientDiagnostics('ticket-modal-terminal-geometry', {
          sessionId,
          ...readTicketModalTerminalGeometry(slot)
        })
      } catch {
        // Diagnostics only
      }
    }, 2000)
    return () => window.clearTimeout(timer)
  }, [sessionId])

  return (
    <div
      ref={setTargetRef}
      className="flex-1 flex flex-col min-h-0"
      data-testid="claude-cli-modal-slot"
    />
  )
}

function normalizeDraftText(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? ''
  return trimmed.length > 0 ? trimmed : null
}

function normalizeTicketAttachments(attachments: unknown[]): string {
  return JSON.stringify(
    attachments.map((attachment) => {
      const candidate = attachment as { type?: string; url?: string; label?: string }
      return {
        type: candidate.type ?? '',
        url: candidate.url ?? '',
        label: candidate.label ?? ''
      }
    })
  )
}

// ── Helpers ─────────────────────────────────────────────────────────

/** Find a worktree by its ID across all projects */
function findWorktreeById(worktreeId: string): ResolvedModalWorktree | null {
  for (const worktrees of useWorktreeStore.getState().worktreesByProject.values()) {
    const wt = worktrees.find((w) => w.id === worktreeId)
    if (wt) return wt
  }
  return null
}

/** Determine what mode the modal should operate in */
function resolveModalMode(ticket: KanbanTicket, sessionStatus: string | null): ModalMode {
  // Error mode: linked session has error (can appear in any column)
  if (sessionStatus === 'error') {
    return 'error'
  }
  // Plan review mode: plan_ready flag set (ticket is now in review column)
  if (ticket.plan_ready) {
    return 'plan_review'
  }
  // Review mode: review column
  if (ticket.column === 'review') {
    return 'review'
  }
  // Default: edit mode (todo, done, or simple in_progress tickets)
  return 'edit'
}

type MoveTicketFn = (
  ticketId: string,
  projectId: string,
  column: 'todo' | 'in_progress' | 'review' | 'merged' | 'done',
  sortOrder: number,
  opts?: { interactive?: boolean }
) => Promise<void>

/**
 * Takes back the tag of a follow-up shortcut whose prompt did not go out: the card must not
 * say the ticket was told something it was not. Left alone when the ticket's tag is no longer
 * that one (a newer send replaced it).
 */
function dropUnsentShortcutTag(ticketId: string, projectId: string, tag: TicketShortcutTag): void {
  const store = useKanbanStore.getState()
  const current = store.tickets.get(projectId)?.find((t) => t.id === ticketId)?.shortcut_tag
  if (!current || current.title !== tag.title || current.color !== tag.color) return
  store.updateTicket(ticketId, projectId, { shortcut_tag: null }).catch(() => {})
}

/**
 * Sends a follow-up to the session of a ticket that rests in Review or Merged, the way the
 * review dialog does: the ticket goes back to In Progress and the dialog closes at once, and
 * the prompt is delivered behind them. Used by the follow-up box and the follow-up shortcuts.
 * Throws when the ticket cannot be moved; a failed delivery is reported by a toast.
 */
async function sendTicketFollowupAndClose(opts: {
  ticket: KanbanTicket
  prompt: string
  mode: FollowUpMode
  attachments: Attachment[]
  moveTicket: MoveTicketFn
  updateTicket: (ticketId: string, projectId: string, data: KanbanTicketUpdate) => Promise<void>
  onClose: () => void
  /** The toast shown once the ticket is on its way. */
  sentMessage?: string
  /**
   * The send is a follow-up shortcut's: its title and colour go on the ticket's card, and stay
   * there until another prompt goes to the session.
   */
  shortcutTag?: TicketShortcutTag | null
}): Promise<void> {
  const { ticket, prompt, mode, moveTicket, updateTicket, onClose } = opts
  const sessionId = ticket.current_session_id
  if (!sessionId) return

  // Move ticket back to in_progress FIRST for immediate UI feedback.
  const kanbanStore = useKanbanStore.getState()
  const inProgressTickets = kanbanStore.getTicketsByColumn(ticket.project_id, 'in_progress')
  const sortOrder = kanbanStore.computeSortOrder(inProgressTickets, 0)
  await moveTicket(ticket.id, ticket.project_id, 'in_progress', sortOrder)

  // Capture values before closing modal
  const ticketId = ticket.id
  const projectId = ticket.project_id
  const currentAttachments = [...opts.attachments]

  // A shortcut's tag goes on the card after the move (a column change ends a tag's flight)
  // and before the send is reported below: the board then reads that report, and the ones
  // the delivery adds, as the shortcut's own prompt and not as the next one, which is what
  // takes the tag away. Any other follow-up is that next prompt: the board drops the tag of
  // an earlier shortcut when the send is reported.
  // The tag is for show: a failure to write it never holds the prompt back.
  let shortcutTag = opts.shortcutTag ?? null
  if (shortcutTag) {
    try {
      await updateTicket(ticketId, projectId, { shortcut_tag: shortcutTag })
    } catch (err) {
      console.warn('[KanbanTicketModal] shortcut tag not saved:', err)
      shortcutTag = null
    }
  }

  // Mark the session as busy NOW so the kanban card shows the progress bar
  // the moment the modal closes (sendFollowupToSession would set this too,
  // but only after async DB calls — the card would look idle in between).
  messageSendTimes.set(sessionId, Date.now())
  userExplicitSendTimes.set(sessionId, Date.now())
  snapshotTokenBaseline(sessionId)
  lastSendMode.set(sessionId, completionSendMode(mode))
  useWorktreeStatusStore
    .getState()
    .setSessionStatus(sessionId, isPlanLike(mode) ? 'planning' : 'working')

  try {
    await updateTicket(ticketId, projectId, { mode, plan_ready: false })
  } catch (err) {
    // Nothing is sent after this
    if (shortcutTag) dropUnsentShortcutTag(ticketId, projectId, shortcutTag)
    throw err
  }
  toast.success(opts.sentMessage ?? 'Followup sent')
  onClose()

  // Send followup in background. sendFollowupToSession awaits the full
  // Claude session, but the UI is already updated (ticket moved, modal
  // closed). Errors surface via the session error pipeline.
  sendFollowupToSession({
    sessionId,
    prompt,
    followUpMode: mode,
    ticketId,
    attachments: currentAttachments
  }).catch((err) => {
    console.error('[KanbanTicketModal] sendFollowupToSession failed:', err)
    const reason = err instanceof Error ? err.message : String(err)
    toast.error(`Failed to send followup: ${reason}`)
    useWorktreeStatusStore.getState().clearSessionStatus(sessionId)
    if (shortcutTag) dropUnsentShortcutTag(ticketId, projectId, shortcutTag)
  })
}

function TicketGoalSection({
  ticket,
  isEditMode = false
}: {
  ticket: KanbanTicket
  isEditMode?: boolean
}) {
  if (!ticket.goal_mode || !ticket.goal_success_criteria) return null

  return (
    <div className="space-y-1.5" data-testid="ticket-goal-section">
      <label className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
        Goal
        {isEditMode && (
          <span className="ml-2 normal-case text-[10px] text-muted-foreground/70">
            set when launched — read only
          </span>
        )}
      </label>
      <div className="rounded-md border border-border/40 bg-muted/20 px-3 py-2 text-sm whitespace-pre-wrap">
        {ticket.goal_success_criteria}
      </div>
    </div>
  )
}

// ── Component ───────────────────────────────────────────────────────
export function KanbanTicketModal() {
  const selectedTicketRef = useKanbanStore((s) => s.selectedTicketRef)
  const setSelectedTicketId = useKanbanStore((s) => s.setSelectedTicketId)
  const tickets = useKanbanStore((s) => s.tickets)

  // Ticket IDs are project-local in markdown mode, so modal selection must be project-scoped.
  const ticket = useMemo<KanbanTicket | null>(() => {
    if (!selectedTicketRef) return null
    return (
      tickets.get(selectedTicketRef.projectId)?.find((t) => t.id === selectedTicketRef.ticketId) ??
      null
    )
  }, [selectedTicketRef, tickets])

  if (!ticket) return null

  return <KanbanTicketModalContent ticket={ticket} onForceClose={() => setSelectedTicketId(null)} />
}

function MergeConflictBanner({ ticket }: { ticket: KanbanTicket }) {
  const conflictTargetWorktreeId = useWorktreeStatusStore(
    useCallback(
      // Check the per-ticket map first — connection tickets have no
      // worktree_id but still record a conflict target on failed merges
      (state) =>
        state.mergeConflictWorktreeByTicket[ticketKey(ticket.project_id, ticket.id)] ??
        ticket.worktree_id ??
        null,
      [ticket.id, ticket.project_id, ticket.worktree_id]
    )
  )
  const worktreePath = useWorktreeStore(
    useCallback(
      (state) => {
        if (!conflictTargetWorktreeId) return null
        for (const worktrees of state.worktreesByProject.values()) {
          const found = worktrees.find((w) => w.id === conflictTargetWorktreeId)
          if (found) return found.path
        }
        return null
      },
      [conflictTargetWorktreeId]
    )
  )
  const hasConflicts = useGitStore(
    useCallback(
      (state) => (worktreePath ? (state.conflictsByWorktree[worktreePath] ?? false) : false),
      [worktreePath]
    )
  )
  const conflictFlow = useWorktreeStatusStore(
    useCallback(
      (state) =>
        conflictTargetWorktreeId
          ? state.mergeConflictFlowByWorktree[conflictTargetWorktreeId]
          : undefined,
      [conflictTargetWorktreeId]
    )
  )
  const mergeConflictMode = useSettingsStore((s) => s.mergeConflictMode)
  const { startFixFlow, openAttachedSession } = useConflictFixFlow(conflictTargetWorktreeId)

  if (!conflictTargetWorktreeId || ticket.archived_at || !hasConflicts) return null

  const isConflictFlowActive =
    conflictFlow?.phase === 'starting' ||
    conflictFlow?.phase === 'running' ||
    conflictFlow?.phase === 'refreshing'

  return (
    <div
      data-testid="ticket-modal-fix-conflicts-banner"
      className="flex items-center justify-between gap-3 border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center gap-2 font-medium text-destructive">
        <AlertTriangle className="h-4 w-4" />
        Merge conflicts detected
      </div>
      {isConflictFlowActive ? (
        <button
          type="button"
          className="flex items-center"
          onClick={(e) => {
            e.stopPropagation()
            if (conflictFlow?.phase !== 'starting') openAttachedSession()
          }}
        >
          <IndeterminateProgressBar
            mode={ticket.mode || 'build'}
            isFixingConflicts
            className="w-24"
          />
        </button>
      ) : mergeConflictMode === 'always-ask' ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="destructive" className="h-7 text-xs font-semibold">
              <AlertTriangle className="h-3.5 w-3.5 mr-1" />
              Fix conflicts
              <ChevronDown className="h-3 w-3 ml-1" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              onClick={(e) => {
                e.stopPropagation()
                void startFixFlow('build')
              }}
            >
              <Hammer className="h-4 w-4 mr-2" />
              Fix in Build mode
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={(e) => {
                e.stopPropagation()
                void startFixFlow('plan')
              }}
            >
              <MapIcon className="h-4 w-4 mr-2" />
              Fix in Plan mode
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <Button
          size="sm"
          variant="destructive"
          className="h-7 text-xs font-semibold"
          onClick={(e) => {
            e.stopPropagation()
            void startFixFlow()
          }}
        >
          <AlertTriangle className="h-3.5 w-3.5 mr-1" />
          Fix conflicts
        </Button>
      )}
    </div>
  )
}

// ── Inner content (only rendered when ticket is non-null) ───────────
function KanbanTicketModalContent({
  ticket,
  onForceClose
}: {
  ticket: KanbanTicket
  onForceClose: () => void
}) {
  const updateTicket = useKanbanStore((s) => s.updateTicket)
  const deleteTicket = useKanbanStore((s) => s.deleteTicket)
  const moveTicket = useKanbanStore((s) => s.moveTicket)
  const [editDraftDirty, setEditDraftDirty] = useState(false)
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false)

  // ── Remote launch actions (shared across every mode/layout the modal can
  // render, since the "in_progress" state right after a remote launch shows
  // the full-width claude-cli session header below, not EditModeContent) ──
  const remoteLaunchInfo = useTicketRemoteLaunch(ticket)
  // Remote actions (attach/stop) only apply to ACTIVE launches; a stopped
  // remote session still must NOT fall back to the local terminal portal.
  const activeRemoteLaunch =
    remoteLaunchInfo && !remoteLaunchInfo.stoppedAt ? remoteLaunchInfo : null
  const [remoteTerminalOpen, setRemoteTerminalOpen] = useState(false)
  const [showStopRemoteConfirm, setShowStopRemoteConfirm] = useState(false)
  const handleStopRemoteSession = useCallback(async () => {
    const sessionId = ticket.current_session_id
    if (!sessionId) return
    try {
      const result = await remoteLaunchApi.stop({ sessionId })
      if (result.killed || result.alreadyDead) {
        useRemoteLaunchStore.getState().markStopped(sessionId)
        toast.success(
          result.killed ? 'Remote session stopped' : 'Remote session was already stopped'
        )
      }
    } catch (err) {
      toast.error(
        `Failed to stop remote session: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }, [ticket.current_session_id])

  // ── Run script state (shared across all modal modes) ─────────────
  // Hoisted here so the Cmd+R hotkey registers exactly once, and so each
  // mode receives the same state object via props.
  const runScriptState = useTicketRunScript(ticket)
  useTicketRunScriptHotkey(runScriptState)

  // ── Session lookup ────────────────────────────────────────────────
  const sessionStatus = useSessionStore(
    useCallback(
      (state) => {
        if (!ticket.current_session_id) return null
        for (const sessions of state.sessionsByWorktree.values()) {
          const found = sessions.find((s) => s.id === ticket.current_session_id)
          if (found) return found.status
        }
        for (const sessions of state.sessionsByConnection.values()) {
          const found = sessions.find((s) => s.id === ticket.current_session_id)
          if (found) return found.status
        }
        return null
      },
      [ticket.current_session_id]
    )
  )

  const sessionRecord = useSessionStore(
    useCallback(
      (state) => {
        if (!ticket.current_session_id) return null
        for (const sessions of state.sessionsByWorktree.values()) {
          const found = sessions.find((s) => s.id === ticket.current_session_id)
          if (found) return found
        }
        for (const sessions of state.sessionsByConnection.values()) {
          const found = sessions.find((s) => s.id === ticket.current_session_id)
          if (found) return found
        }
        return null
      },
      [ticket.current_session_id]
    )
  )

  // ── DB session fallback ──────────────────────────────────────────
  // When zustand selectors return null (session not in sessionsByWorktree
  // or sessionsByConnection), fall back to the DB via findSessionById —
  // the same 3-tier lookup that sendFollowupToSession already uses.
  const [dbSessionInfo, setDbSessionInfo] = useState<{
    session: {
      id: string
      worktree_id: string | null
      connection_id: string | null
      opencode_session_id: string | null
      agent_sdk: string
      mode: FollowUpMode
      model_provider_id: string | null
      model_id: string | null
      model_variant: string | null
    }
    worktreePath: string | null
  } | null>(null)

  // Tracks when findSessionById definitively returns null (session not
  // in store or DB).  Used to fall back to the standard (no-session)
  // layout instead of showing a perpetual spinner.
  const [sessionLoadFailed, setSessionLoadFailed] = useState(false)

  // Guards against a race where loadSessions (which replaces
  // sessionsByWorktree entirely with active-only sessions) would wipe
  // out a session that hydrateSession just added from the DB fallback.
  const isLoadingDbSession = useRef(false)

  useEffect(() => {
    if (!ticket.current_session_id) {
      setDbSessionInfo(null)
      setSessionLoadFailed(false)
      isLoadingDbSession.current = false
      return
    }
    if (sessionRecord) {
      // Session found in zustand — don't clear dbSessionInfo because its
      // worktreePath is still needed as a fallback until dbWorktreePath
      // loads from its own async effect.
      // Only clear if it belongs to a different session (ticket switched).
      if (dbSessionInfo && dbSessionInfo.session.id !== ticket.current_session_id) {
        setDbSessionInfo(null)
      }
      setSessionLoadFailed(false)
      isLoadingDbSession.current = false
      return
    }
    let cancelled = false
    // Set synchronously so the hasAttemptedSessionLoad effect (which
    // fires in the same micro-task batch) sees it before calling loadSessions.
    isLoadingDbSession.current = true
    setSessionLoadFailed(false)
    findSessionById(ticket.current_session_id)
      .then((result) => {
        if (cancelled) return
        if (!result) {
          setSessionLoadFailed(true)
          return
        }
        setDbSessionInfo({ session: result.session, worktreePath: result.workingPath })
      })
      .finally(() => {
        if (!cancelled) isLoadingDbSession.current = false
      })
    return () => {
      cancelled = true
      isLoadingDbSession.current = false
    }
  }, [ticket.current_session_id, sessionRecord])

  // Eagerly load sessions when a ticket has a session but it's not in the
  // in-memory store (e.g. the worktree isn't currently selected).  Guard
  // with a ref so we only attempt once per ticket to avoid infinite loops
  // when the session genuinely doesn't exist in the loaded worktree.
  const hasAttemptedSessionLoad = useRef(false)
  useEffect(() => {
    if (!ticket.current_session_id || sessionRecord || dbSessionInfo) {
      hasAttemptedSessionLoad.current = false
      return
    }
    if (!ticket.worktree_id || !ticket.project_id) return
    if (hasAttemptedSessionLoad.current) return
    // Don't call loadSessions while the DB fallback lookup is in-flight —
    // loadSessions replaces sessionsByWorktree entirely with active-only
    // sessions, which would wipe out the session hydrateSession adds.
    if (isLoadingDbSession.current) return
    hasAttemptedSessionLoad.current = true
    useSessionStore.getState().loadSessions(ticket.worktree_id, ticket.project_id)
  }, [
    ticket.current_session_id,
    ticket.worktree_id,
    ticket.project_id,
    sessionRecord,
    dbSessionInfo
  ])

  const pendingPlan = useSessionStore(
    useCallback(
      (state) => {
        if (!ticket.current_session_id) return null
        return state.pendingPlans.get(ticket.current_session_id) ?? null
      },
      [ticket.current_session_id]
    )
  )

  const activeQuestion = useQuestionStore(
    useCallback(
      (state) => {
        if (!ticket.current_session_id) return null
        const questions = state.pendingBySession.get(ticket.current_session_id)
        return questions?.[0] ?? null
      },
      [ticket.current_session_id]
    )
  )

  const [dbWorktreePath, setDbWorktreePath] = useState<string | null>(null)

  useEffect(() => {
    if (!sessionRecord?.worktree_id) {
      setDbWorktreePath(null)
      return
    }

    const inMemory = findWorktreePathById(sessionRecord.worktree_id)
    if (inMemory) {
      setDbWorktreePath(null)
      return
    }

    // Worktree not in store — load from DB
    dbApi.worktree.get<Worktree>(sessionRecord.worktree_id).then((wt) => {
      setDbWorktreePath(wt?.path ?? null)
    })
  }, [sessionRecord?.worktree_id])

  const effectiveSession = sessionRecord ?? dbSessionInfo?.session ?? null
  const isClaudeCli = isAgentCli(effectiveSession?.agent_sdk)
  // The run index knows shell-command sessions on the first render, also for sessions
  // that are not loaded into the session store.
  const isShellCommandRunKnown = useShellCommandRunStore(
    useCallback(
      (s) => !!ticket.current_session_id && ticket.current_session_id in s.runsBySession,
      [ticket.current_session_id]
    )
  )
  const isShellCommandTicket = isShellCommandRunKnown || isShellCommandSession(effectiveSession)
  // Shell commands render in the same portalled terminal pane as the agent CLIs
  const usesTerminalPane = isClaudeCli || isShellCommandTicket
  // The whole entry, not just the status: the auto-close below needs the hook
  // evidence (hookEventName/toolName/reason) that rides on each write.
  const currentWorktreeSessionEntry = useWorktreeStatusStore(
    useCallback(
      (state) =>
        ticket.current_session_id
          ? (state.sessionStatuses[ticket.current_session_id] ?? null)
          : null,
      [ticket.current_session_id]
    )
  )

  const baseModalMode = resolveModalMode(ticket, sessionStatus)
  // Question mode takes highest priority — an unanswered question blocks
  // the agent regardless of other ticket state (error, plan_ready, etc.)
  const modalMode = activeQuestion ? 'question' : baseModalMode

  useEffect(() => {
    setEditDraftDirty(false)
    setShowDiscardConfirm(false)
  }, [ticket.id, modalMode])

  const forceClose = useCallback(() => {
    setShowDiscardConfirm(false)
    onForceClose()
  }, [onForceClose])

  // Auto-close the modal once the CLI question the user was looking at has
  // been answered. The only evidence that *this* question got its answer is
  // the status write that resolves its tool call — PostToolUse(AskUserQuestion)
  // for claude, the title-derived resolution for codex (see
  // isCliQuestionResolutionEntry). Any other answering → working flip — a
  // background subagent's tool hook, a stray optimistic write, a held question
  // falling back to the terminal — leaves the modal open: the question is
  // still waiting in the terminal pane.
  //
  // `isClaudeCli` derives from the DB-loaded session and can resolve a render
  // or two after the modal opens, so the pending-question tracking must NOT be
  // gated on it — otherwise a resolution that lands before it resolves slides
  // the baseline forward under the early-return branch and is lost forever.
  // Only the close *action* is gated; the effect re-runs when `isClaudeCli`
  // resolves (it's a dep), so a resolution seen while it was still false is
  // honored as soon as it becomes true.
  const autoCloseLatchRef = useRef<{ sessionId: string | null; questionPending: boolean }>({
    sessionId: null,
    questionPending: false
  })
  useEffect(() => {
    const sessionId = ticket.current_session_id
    const latch = autoCloseLatchRef.current
    const entry = currentWorktreeSessionEntry

    if (!sessionId) {
      autoCloseLatchRef.current = { sessionId: null, questionPending: false }
      return
    }

    // First observation of this session — seed the latch from the current status
    // so a modal opened on a session already in `answering` still arms.
    if (latch.sessionId !== sessionId) {
      autoCloseLatchRef.current = { sessionId, questionPending: entry?.status === 'answering' }
      return
    }

    if (entry?.status === 'answering') {
      latch.questionPending = true
      return
    }

    // The turn ended under the question (Escape, interrupt, process exit):
    // nothing is pending any more. A later question re-arms on its own
    // `answering` write.
    if (entry?.status === 'completed' || entry?.status === 'unread') {
      latch.questionPending = false
      return
    }

    if (!latch.questionPending || !isCliQuestionResolutionEntry(entry)) return
    if (!isClaudeCli) return
    latch.questionPending = false
    forceClose()
  }, [currentWorktreeSessionEntry, forceClose, isClaudeCli, ticket.current_session_id])

  const requestClose = useCallback(() => {
    if (modalMode === 'edit' && editDraftDirty) {
      setShowDiscardConfirm(true)
      return
    }
    forceClose()
  }, [editDraftDirty, forceClose, modalMode])

  const handleDialogOpenChange = useCallback(
    (isOpen: boolean) => {
      if (!isOpen) {
        requestClose()
      }
    },
    [requestClose]
  )

  // ── Session stream resolution ────────────────────────────────────
  let worktreePath: string | null = null
  if (effectiveSession?.worktree_id) {
    worktreePath =
      findWorktreePathById(effectiveSession.worktree_id) ??
      dbWorktreePath ??
      dbSessionInfo?.worktreePath ??
      null
  } else if (effectiveSession?.connection_id) {
    worktreePath =
      useConnectionStore.getState().connections.find((c) => c.id === effectiveSession.connection_id)
        ?.path ??
      dbSessionInfo?.worktreePath ??
      null
  } else if (dbSessionInfo?.worktreePath) {
    worktreePath = dbSessionInfo.worktreePath
  }
  const storeOpcSessionId: string | null = effectiveSession?.opencode_session_id ?? null

  // If the Zustand store still has a placeholder `pending::` ID, the real
  // materialized ID may already be in the DB (the backend updates it during
  // the first prompt).  Re-read from the DB to resolve it.
  const [resolvedOpcSessionId, setResolvedOpcSessionId] = useState<string | null>(null)
  useEffect(() => {
    if (
      !storeOpcSessionId ||
      !storeOpcSessionId.startsWith('pending::') ||
      !ticket.current_session_id
    ) {
      setResolvedOpcSessionId(null)
      return
    }
    let cancelled = false
    dbApi.session
      .get<Pick<Session, 'opencode_session_id'>>(ticket.current_session_id)
      .then((dbSess: { opencode_session_id?: string | null } | null) => {
        if (cancelled) return
        const dbId = dbSess?.opencode_session_id ?? null
        if (dbId && !dbId.startsWith('pending::')) {
          console.info(
            '[KanbanModal] resolved pending:: ID from DB — store=%s, db=%s',
            storeOpcSessionId,
            dbId
          )
          // Also update the Zustand store so other components pick it up
          useSessionStore.getState().setOpenCodeSessionId(ticket.current_session_id!, dbId)
          setResolvedOpcSessionId(dbId)
        }
      })
    return () => {
      cancelled = true
    }
  }, [storeOpcSessionId, ticket.current_session_id])

  const opcSessionId = resolvedOpcSessionId ?? storeOpcSessionId
  const hasSession = !!(
    ticket.current_session_id &&
    worktreePath &&
    opcSessionId &&
    !opcSessionId.startsWith('pending::')
  )
  const conflictBanner = <MergeConflictBanner ticket={ticket} />

  // Commit to dual-pane layout as soon as we know the ticket has a session,
  // even before the async DB lookups resolve.  This prevents the user from
  // seeing a narrow "empty" modal while session data loads.
  // Falls back to standard layout only when the DB lookup definitively fails.
  const wantsDualPane = !!ticket.current_session_id && !sessionLoadFailed

  const [sessionReady, setSessionReady] = useState(false)

  console.info(
    '[KanbanModal] session resolution — ticket.current_session_id=%s, worktreePath=%s, opcSessionId=%s (store=%s), hasSession=%s, sessionReady=%s, agent_sdk=%s, sessionLoadFailed=%s',
    ticket.current_session_id,
    worktreePath,
    opcSessionId,
    storeOpcSessionId,
    hasSession,
    sessionReady,
    effectiveSession?.agent_sdk,
    sessionLoadFailed
  )

  useEffect(() => {
    if (isClaudeCli || !worktreePath || !opcSessionId || !ticket.current_session_id) {
      setSessionReady(false)
      return
    }

    let cancelled = false
    setSessionReady(false)

    // Mirror SessionView's init flow: reconnect → getMessages in one async
    // sequence.  The getMessages() call pre-warms the backend's in-memory
    // message cache (for Claude Code sessions this triggers readClaudeTranscript
    // from disk; for OpenCode sessions it pokes the server).  Without this,
    // SessionStreamPanel's useSessionStream hook may call getMessages() before
    // the cache is warm and receive an empty result.
    console.info(
      '[KanbanModal:sessionReady] starting — worktreePath=%s, opcSessionId=%s, hiveSessionId=%s',
      worktreePath,
      opcSessionId,
      ticket.current_session_id
    )
    ;(async () => {
      try {
        const sessionId = ticket.current_session_id
        if (!sessionId) return
        const reconnResult = unwrapEnvelope(
          await opencodeApi.reconnect(worktreePath, opcSessionId, sessionId)
        )
        console.info('[KanbanModal:sessionReady] reconnect result:', reconnResult)
      } catch (err) {
        console.warn('[KanbanModal:sessionReady] reconnect failed:', err)
        // reconnect failure is non-fatal — still try to show messages
      }

      // Pre-warm: load messages into the backend cache so the next
      // getMessages() call from useSessionStream finds them immediately.
      try {
        const warmResult = unwrapEnvelope(await opencodeApi.getMessages(worktreePath, opcSessionId))
        console.info(
          '[KanbanModal:sessionReady] pre-warm getMessages — success=%s, messageCount=%d',
          warmResult.success,
          Array.isArray(warmResult.messages) ? warmResult.messages.length : 0
        )
      } catch (err) {
        console.warn('[KanbanModal:sessionReady] pre-warm getMessages failed:', err)
        // Pre-warm failure is non-fatal
      }

      if (!cancelled) {
        console.info('[KanbanModal:sessionReady] setting sessionReady=true')
        setSessionReady(true)
      } else {
        console.info('[KanbanModal:sessionReady] cancelled, not setting sessionReady')
      }
    })()

    return () => {
      cancelled = true
    }
  }, [isClaudeCli, worktreePath, opcSessionId, ticket.current_session_id])

  // ── Follow-up shortcuts ──────────────────────────────────────────
  // Saved prompts as one-click buttons, pinned under the left pane for a ticket whose agent
  // has stopped and waits there: Review (the follow-up pane) and Merged (the edit pane). A
  // pending plan, a question and an error each have their own answer to give first.
  const showFollowupShortcuts =
    wantsDualPane &&
    !isShellCommandTicket &&
    (ticket.column === 'review' || ticket.column === 'merged') &&
    (modalMode === 'review' || modalMode === 'edit')
  const [isSendingShortcut, setIsSendingShortcut] = useState(false)
  const handleSendShortcut = useCallback(
    async (shortcut: FollowupShortcut) => {
      if (!ticket.current_session_id || isSendingShortcut) return
      // The send closes the dialog: an unsaved edit of the ticket would go with it
      if (modalMode === 'edit' && editDraftDirty) {
        toast.warning('Save or discard your changes to the ticket first')
        return
      }
      setIsSendingShortcut(true)
      try {
        await sendTicketFollowupAndClose({
          ticket,
          prompt: shortcut.prompt,
          mode: 'build',
          attachments: [],
          moveTicket,
          updateTicket,
          onClose: forceClose,
          sentMessage: `Sent “${shortcut.title}”`,
          shortcutTag: makeTicketShortcutTag(shortcut)
        })
      } catch (err) {
        console.error('[KanbanTicketModal] handleSendShortcut failed:', err)
        const reason = err instanceof Error ? err.message : String(err)
        toast.error(`Failed to move ticket: ${reason}`)
      } finally {
        setIsSendingShortcut(false)
      }
    },
    [
      ticket,
      isSendingShortcut,
      modalMode,
      editDraftDirty,
      moveTicket,
      updateTicket,
      forceClose
    ]
  )

  // Render the mode-specific inner content (without DialogContent wrapper)
  let modeContent: React.ReactNode
  switch (modalMode) {
    case 'edit':
      modeContent = (
        <EditModeContent
          ticket={ticket}
          onClose={forceClose}
          onRequestClose={requestClose}
          onDirtyChange={setEditDraftDirty}
          updateTicket={updateTicket}
          deleteTicket={deleteTicket}
          runScriptState={runScriptState}
          remoteLaunchInfo={activeRemoteLaunch}
          onOpenRemoteTerminal={() => setRemoteTerminalOpen(true)}
          onStopRemoteSession={() => void handleStopRemoteSession()}
        />
      )
      break
    case 'plan_review':
      modeContent = (
        <PlanReviewModeContent
          ticket={ticket}
          onClose={forceClose}
          pendingPlan={pendingPlan}
          sessionRecord={effectiveSession}
          updateTicket={updateTicket}
          dualPane={wantsDualPane}
          worktreePath={worktreePath}
          opcSessionId={opcSessionId}
          runScriptState={runScriptState}
        />
      )
      break
    case 'review':
      modeContent = (
        <ReviewModeContent
          ticket={ticket}
          onClose={forceClose}
          moveTicket={moveTicket}
          updateTicket={updateTicket}
          dualPane={wantsDualPane}
          sessionRecord={effectiveSession}
          runScriptState={runScriptState}
        />
      )
      break
    case 'error':
      modeContent = (
        <ErrorModeContent
          ticket={ticket}
          onClose={forceClose}
          dualPane={wantsDualPane}
          runScriptState={runScriptState}
        />
      )
      break
    case 'question':
      modeContent = (
        <QuestionModeContent
          ticket={ticket}
          onClose={forceClose}
          activeQuestion={activeQuestion!}
          dualPane={wantsDualPane}
          runScriptState={runScriptState}
        />
      )
      break
  }

  // ── Full-width session layout (only in-progress edit mode — left pane has no actionable content) ──
  // Shell-command tickets get it in every column: the follow-up / review panes are for agents.
  let dialogBody: React.ReactNode

  if (
    wantsDualPane &&
    (isShellCommandTicket || (modalMode === 'edit' && ticket.column === 'in_progress'))
  ) {
    dialogBody = (
      <DialogContent data-testid="kanban-ticket-modal" className={TICKET_SESSION_DIALOG_CLASS}>
        <DialogHeader className="sr-only">
          <DialogTitle>{ticket.title}</DialogTitle>
        </DialogHeader>
        {conflictBanner}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {usesTerminalPane && ticket.current_session_id ? (
            <div className="flex flex-col h-full bg-background flex-1 min-w-0">
              <div className="shrink-0 px-4 py-3 border-b border-border/60 flex items-center gap-2">
                <TicketKeyBadge ticket={ticket} variant="modal" />
                <span className="text-sm font-medium text-foreground truncate">{ticket.title}</span>
                <div className="ml-auto shrink-0 flex items-center gap-2">
                  <TicketRunButton
                    state={runScriptState}
                    testId="full-width-run-btn"
                    className="h-7 px-2 text-xs"
                  />
                  {activeRemoteLaunch && (
                    <>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        data-testid="ticket-modal-remote-terminal-btn"
                        className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                        onClick={() => setRemoteTerminalOpen(true)}
                      >
                        <RadioTower className="h-3.5 w-3.5" />
                        Remote terminal
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        data-testid="ticket-modal-stop-remote-btn"
                        className="h-7 gap-1 px-2 text-xs text-red-500 hover:text-red-500"
                        onClick={() => setShowStopRemoteConfirm(true)}
                      >
                        <Unplug className="h-3.5 w-3.5" />
                        Stop remote
                      </Button>
                    </>
                  )}
                  <JumpToSessionButton
                    ticket={ticket}
                    onClose={forceClose}
                    label="Go to session"
                    testId="go-to-session-btn"
                  />
                </div>
              </div>
              {remoteLaunchInfo === undefined ? (
                /* Remote-launch status still resolving — mounting the local
                   portal now would start a terminal that remote client
                   sessions (no local worktree) can never use. */
                <div className="flex-1" data-testid="ticket-modal-session-resolving" />
              ) : remoteLaunchInfo ? (
                <RemoteSessionPanel
                  stopped={!!remoteLaunchInfo.stoppedAt}
                  onOpenTerminal={() => setRemoteTerminalOpen(true)}
                />
              ) : (
                <ClaudeCliPortalSlot sessionId={ticket.current_session_id} />
              )}
            </div>
          ) : hasSession && sessionReady ? (
            <SessionStreamPanel
              sessionId={ticket.current_session_id!}
              worktreePath={worktreePath!}
              opencodeSessionId={opcSessionId!}
              title={visibleTicketTitle(ticket)}
              headerAction={
                <div className="flex items-center gap-2">
                  <TicketRunButton
                    state={runScriptState}
                    testId="full-width-run-btn"
                    className="h-7 px-2 text-xs"
                  />
                  <JumpToSessionButton
                    ticket={ticket}
                    onClose={forceClose}
                    label="Go to session"
                    testId="go-to-session-btn"
                  />
                </div>
              }
              fullWidth
            />
          ) : (
            <div className="flex-1 flex items-center justify-center text-muted-foreground">
              <div className="animate-spin rounded-full h-6 w-6 border-2 border-current border-t-transparent" />
            </div>
          )}
        </div>
      </DialogContent>
    )
  } else if (wantsDualPane) {
    // ── Dual-pane layout (ticket + session stream) ──────────────────
    dialogBody = (
      <DialogContent data-testid="kanban-ticket-modal" className={TICKET_SESSION_DIALOG_CLASS}>
        {conflictBanner}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Left: ticket content, scrolling on its own above the pinned shortcuts bar */}
          <div className="w-[480px] shrink-0 h-full min-h-0 flex flex-col">
            <div
              data-testid="ticket-modal-left-scroll"
              className="flex-1 min-h-0 flex flex-col overflow-y-auto p-6 gap-4"
            >
              {/* Shared ticket context header for non-edit modes */}
              {modalMode !== 'edit' && (
                <div className="space-y-2 pb-3 border-b border-border/40">
                  <div className="flex items-start gap-2">
                    {/* Aligned with the title's first line, which may wrap */}
                    <TicketKeyBadge ticket={ticket} variant="modal" className="mt-[2px]" />
                    <h2 className="text-base font-semibold text-foreground leading-tight min-w-0 flex-1">
                      {ticket.title}
                    </h2>
                    <TicketModelBadge ticket={ticket} className="shrink-0" />
                  </div>
                  {ticket.description && (
                    <div className="prose prose-sm dark:prose-invert max-w-none text-sm text-muted-foreground max-h-[120px] overflow-y-auto">
                      <MarkdownRenderer content={ticket.description} />
                    </div>
                  )}
                  <TicketGoalSection ticket={ticket} />
                </div>
              )}
              {modeContent}
            </div>
            {/* Outside the scrolling content, so it shows whatever height that has */}
            {showFollowupShortcuts && (
              <FollowupShortcutsBar onSend={handleSendShortcut} sending={isSendingShortcut} />
            )}
          </div>
          {/* Right: session stream (or loading spinner while DB lookup resolves) */}
          {usesTerminalPane && ticket.current_session_id ? (
            <div className="flex flex-col h-full bg-background flex-1 min-w-0 border-l border-border/60">
              {remoteLaunchInfo === undefined ? (
                /* Remote-launch status still resolving — mounting the local
                   portal now would start a terminal that remote client
                   sessions (no local worktree) can never use. */
                <div className="flex-1" data-testid="ticket-modal-session-resolving" />
              ) : remoteLaunchInfo ? (
                <RemoteSessionPanel
                  stopped={!!remoteLaunchInfo.stoppedAt}
                  onOpenTerminal={() => setRemoteTerminalOpen(true)}
                />
              ) : (
                <ClaudeCliPortalSlot sessionId={ticket.current_session_id} />
              )}
            </div>
          ) : hasSession && sessionReady ? (
            <SessionStreamPanel
              sessionId={ticket.current_session_id!}
              worktreePath={worktreePath!}
              opencodeSessionId={opcSessionId!}
            />
          ) : (
            <div className="flex-1 flex items-center justify-center text-muted-foreground">
              <div className="animate-spin rounded-full h-6 w-6 border-2 border-current border-t-transparent" />
            </div>
          )}
        </div>
      </DialogContent>
    )
  } else {
    // ── Standard layout (no session) ────────────────────────────────
    dialogBody = (
      <DialogContent data-testid="kanban-ticket-modal" className={MODE_DIALOG_CLASS[modalMode]}>
        {conflictBanner}
        {modeContent}
      </DialogContent>
    )
  }

  return (
    <Dialog open onOpenChange={handleDialogOpenChange}>
      {dialogBody}
      <TicketDiscardChangesDialog
        open={showDiscardConfirm}
        onKeepEditing={() => setShowDiscardConfirm(false)}
        onDiscard={forceClose}
      />
      {activeRemoteLaunch && (
        <>
          <RemoteTerminalDialog
            open={remoteTerminalOpen}
            onOpenChange={setRemoteTerminalOpen}
            remoteLaunch={activeRemoteLaunch}
          />
          <AlertDialog open={showStopRemoteConfirm} onOpenChange={setShowStopRemoteConfirm}>
            <AlertDialogContent data-testid="ticket-modal-stop-remote-confirm-dialog">
              <AlertDialogHeader>
                <AlertDialogTitle>Stop remote session</AlertDialogTitle>
                <AlertDialogDescription>
                  Are you sure you want to stop the remote session for &ldquo;{ticket.title}
                  &rdquo;? This kills the remote tmux session and can&rsquo;t be undone.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel data-testid="ticket-modal-stop-remote-cancel-btn">
                  Cancel
                </AlertDialogCancel>
                <AlertDialogAction
                  data-testid="ticket-modal-stop-remote-confirm-btn"
                  variant="destructive"
                  onClick={() => {
                    setShowStopRemoteConfirm(false)
                    void handleStopRemoteSession()
                  }}
                >
                  Stop
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </>
      )}
    </Dialog>
  )
}

// ════════════════════════════════════════════════════════════════════
// EDIT MODE
// ════════════════════════════════════════════════════════════════════

function EditModeContent({
  ticket,
  onClose,
  onRequestClose,
  onDirtyChange,
  updateTicket,
  deleteTicket,
  runScriptState,
  remoteLaunchInfo,
  onOpenRemoteTerminal,
  onStopRemoteSession
}: {
  ticket: KanbanTicket
  onClose: () => void
  onRequestClose: () => void
  onDirtyChange: (isDirty: boolean) => void
  updateTicket: (ticketId: string, projectId: string, data: KanbanTicketUpdate) => Promise<void>
  deleteTicket: (ticketId: string, projectId: string) => Promise<void>
  runScriptState: TicketRunScriptState
  /** Client-role remote-launch info for the ticket's session, or null for local tickets. */
  remoteLaunchInfo: RemoteLaunchClientInfo | null
  /** Opens the (parent-owned) RemoteTerminalDialog. */
  onOpenRemoteTerminal: () => void
  /** Invokes the (parent-owned) remoteLaunchApi.stop call — called after this component's own inline confirm. */
  onStopRemoteSession: () => void
}) {
  const [title, setTitle] = useState(ticket.title)
  const [description, setDescription] = useState(ticket.description ?? '')
  const [showPreview, setShowPreview] = useState(false)
  const [attachments, setAttachments] = useState<TicketAttachment[]>(
    () =>
      (ticket.attachments as Array<{ type: string; url: string; label: string }>).map((a) => ({
        type: a.type as 'jira' | 'figma' | 'file' | 'image',
        url: a.url,
        label: a.label
      })) ?? []
  )
  const [isSaving, setIsSaving] = useState(false)
  const lifecycle = useLifecycleActions(ticket.worktree_id)
  const { pinAndActivate: pinAndActivateSession, lifecycleLoading } =
    usePinAndActivateSession(onClose)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  // Inline confirm toggle only — the actual stop call is owned by the parent
  // (KanbanTicketModalContent), shared with the full-width claude-cli header.
  const [showStopRemoteConfirm, setShowStopRemoteConfirm] = useState(false)
  const isDirty =
    normalizeDraftText(title) !== normalizeDraftText(ticket.title) ||
    normalizeDraftText(description) !== normalizeDraftText(ticket.description) ||
    normalizeTicketAttachments(attachments) !== normalizeTicketAttachments(ticket.attachments)

  useEffect(() => {
    onDirtyChange(isDirty)
  }, [isDirty, onDirtyChange])

  const followUpTriggerColumn = useSettingsStore((s) => s.followUpTriggerColumn)

  // ── Dependency selectors ──────────────────────────────────────────
  // useShallow prevents infinite re-render loops by doing shallow equality
  // comparison on the returned array instead of Object.is reference check.
  const blockerTickets = useKanbanStore(
    useShallow((state) => {
      const blockerKeys = state.dependencyMap.get(ticketKey(ticket.project_id, ticket.id))
      if (!blockerKeys?.size) return [] as KanbanTicket[]
      const result: KanbanTicket[] = []
      for (const blockerKey of blockerKeys) {
        const blockerRef = parseTicketKey(blockerKey)
        const blocker = state.tickets
          .get(blockerRef.projectId)
          ?.find((t) => t.id === blockerRef.ticketId)
        if (blocker) result.push(blocker)
      }
      return result
    })
  )

  const dependentTickets = useKanbanStore(
    useShallow((state) => {
      const currentTicketKey = ticketKey(ticket.project_id, ticket.id)
      const result: KanbanTicket[] = []
      for (const [depKey, blockerKeys] of state.dependencyMap) {
        if (!blockerKeys.has(currentTicketKey)) continue
        const depRef = parseTicketKey(depKey)
        const dependent = state.tickets.get(depRef.projectId)?.find((t) => t.id === depRef.ticketId)
        if (dependent) result.push(dependent)
      }
      return result
    })
  )

  // Load live PR state so merge-button guard works (hide if already merged/closed)
  useEffect(() => {
    if (lifecycle.hasAttachedPR) lifecycle.loadPRState()
  }, [lifecycle.hasAttachedPR])

  // ── Image paste/drop ───────────────────────────────────────────────
  const { isDragOver, handlePaste, handleDragOver, handleDragEnter, handleDragLeave, handleDrop } =
    useImagePaste({
      maxAttachments: MAX_ATTACHMENTS,
      currentCount: attachments.length,
      onAttach: (attachment) => setAttachments((prev) => [...prev, attachment])
    })

  // ── Save & Send ───────────────────────────────────────────────────
  // Only To Do tickets can be sent straight to In Progress from here; the
  // launch mirrors a right-button drag (new worktree / connection session,
  // build mode, default SDK + model). Blocked tickets can't be sent.
  const isBlockedForSend = useKanbanStore(
    useCallback(
      (state) => {
        if (state.simpleModeByProject[ticket.project_id]) return false
        const blockers = state.dependencyMap.get(ticketKey(ticket.project_id, ticket.id))
        if (!blockers?.size) return false
        for (const blockerKey of blockers) {
          const ref = parseTicketKey(blockerKey)
          const blocker = state.tickets.get(ref.projectId)?.find((t) => t.id === ref.ticketId)
          if (blocker && !isBlockerSatisfied(blocker.column, blocker.mode, followUpTriggerColumn))
            return true
        }
        return false
      },
      [ticket.project_id, ticket.id, followUpTriggerColumn]
    )
  )
  // Connection board currently showing (pinned board / project boards launch
  // a worktree instead) — same routing KanbanTicketCard uses for right-drags.
  const boardConnectionId = useConnectionStore((s) => s.selectedConnectionId)
  const isPinnedBoardActive = useKanbanStore((s) => s.isPinnedBoardActive)
  const sendConnectionId = !isPinnedBoardActive && boardConnectionId ? boardConnectionId : null
  const canSend = ticket.column === 'todo' && !remoteLaunchInfo
  // A launch of this ticket is already on its way (its card says so): no second Send
  const isLaunching = useTicketLaunchStore((s) => ticket.id in s.phaseByTicket)
  // A shell command's ticket: Save & Send runs the command instead of launching an agent
  const isMarkedShellCommandTicket = shellCommandIdOfTicket(ticket) !== null
  const runsShellCommand = useShellCommandRunStore(
    useCallback(
      (s) =>
        isMarkedShellCommandTicket ||
        (!!ticket.current_session_id && ticket.current_session_id in s.runsBySession),
      [isMarkedShellCommandTicket, ticket.current_session_id]
    )
  )
  const [pendingAction, setPendingAction] = useState<'save' | 'send' | null>(null)

  const submit = useCallback(
    async (action: 'save' | 'send') => {
      if (!title.trim() || isSaving) return
      // A ticket its run will launch is launched by the run alone (blocked or not: the run
      // waits for its dependencies itself); refused before saving, as a blocked one is, so the
      // edit stays in the form (Save keeps it)
      const orchestrated = action === 'send' ? orchestratorLaunchRefusal(ticket.id) : null
      if (orchestrated) {
        toast.error(orchestrated)
        return
      }
      if (action === 'send' && isBlockedForSend) {
        toast.warning('Ticket is blocked — resolve its dependencies first')
        return
      }
      setIsSaving(true)
      setPendingAction(action)
      const data: KanbanTicketUpdate = {
        title: title.trim(),
        description: description.trim() || null,
        attachments: attachments.map((a) => ({ type: a.type, url: a.url, label: a.label }))
      }
      try {
        await updateTicket(ticket.id, ticket.project_id, data)
        toast.success('Ticket updated')
        onClose()
      } catch {
        toast.error('Failed to update ticket')
        return
      } finally {
        setIsSaving(false)
        setPendingAction(null)
      }
      if (action === 'send') {
        // Launch with the just-saved content so the prompt never lags the edit
        const launchTicket: KanbanTicket = { ...ticket, ...data }
        // A shell command's ticket runs its command, never an agent
        if (runsShellCommand) {
          void startShellCommandTicket(launchTicket)
          return
        }
        // Connection-project tickets always launch through the connection-project
        // pipeline (new worktree per member project) — quickLaunchTicket delegates.
        const ticketProjectKind = useProjectStore
          .getState()
          .projects.find((p) => p.id === ticket.project_id)?.kind
        if (ticketProjectKind === 'connection') void quickLaunchTicket(launchTicket)
        else if (sendConnectionId) void quickLaunchTicketOnConnection(launchTicket, sendConnectionId)
        else void quickLaunchTicket(launchTicket)
      }
    },
    [
      title,
      description,
      attachments,
      isSaving,
      isBlockedForSend,
      runsShellCommand,
      sendConnectionId,
      updateTicket,
      ticket,
      onClose
    ]
  )

  const handleSave = useCallback(() => submit('save'), [submit])
  const handleSaveAndSend = useCallback(() => submit('send'), [submit])

  const handleDelete = useCallback(async () => {
    try {
      await deleteTicket(ticket.id, ticket.project_id)
      toast.success('Ticket deleted')
      onClose()
    } catch {
      toast.error('Failed to delete ticket')
    }
  }, [deleteTicket, ticket.id, ticket.project_id, onClose])

  const handleStopRemoteConfirmed = useCallback(() => {
    setShowStopRemoteConfirm(false)
    onStopRemoteSession()
  }, [onStopRemoteSession])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && title.trim()) {
        e.preventDefault()
        // Cmd/Ctrl+Shift+Enter saves and sends with the default launch
        // arguments (To Do tickets only); Cmd/Ctrl+Enter just saves.
        if (e.shiftKey && canSend && !isLaunching) handleSaveAndSend()
        else handleSave()
      }
    },
    [handleSave, handleSaveAndSend, canSend, isLaunching, title]
  )

  return (
    <div
      onKeyDown={handleKeyDown}
      onPaste={handlePaste}
      onDragOver={handleDragOver}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={cn(isDragOver && 'ring-[3px] ring-ring/50 rounded-lg')}
    >
      <DialogHeader>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <DialogTitle>Edit Ticket</DialogTitle>
            <TicketKeyBadge ticket={ticket} variant="modal" />
            {/* A run's ticket keeps its document's file path in external_url; it is opened from
                the run dashboard and the card menu, never as a web link. */}
            {ticket.external_provider && ticket.external_url && !isDocumentRunTicket(ticket) && (
              <button
                onClick={() => systemApi.openInChrome(ticket.external_url!)}
                className="transition-opacity hover:opacity-80"
                title={`Open ${getProviderLabel(ticket.external_provider)} #${ticket.external_id}`}
              >
                <ProviderIcon provider={ticket.external_provider} />
              </button>
            )}
            <TicketModelBadge ticket={ticket} />
          </div>
          <div className="flex items-center gap-1">
            {remoteLaunchInfo && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="ticket-edit-remote-terminal-btn"
                className="gap-1 text-xs text-muted-foreground hover:text-foreground"
                onClick={onOpenRemoteTerminal}
              >
                <RadioTower className="h-3.5 w-3.5" />
                Remote terminal
              </Button>
            )}
            <JumpToSessionButton ticket={ticket} onClose={onClose} />
          </div>
        </div>
        <DialogDescription>Update ticket details.</DialogDescription>
      </DialogHeader>

      <div className="space-y-4">
        {/* Title */}
        <div className="space-y-1.5">
          <label htmlFor="ticket-edit-title" className="text-sm font-medium text-foreground">
            Title <span className="text-destructive">*</span>
          </label>
          <Input
            id="ticket-edit-title"
            data-testid="ticket-edit-title-input"
            placeholder="What needs to be done?"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>

        {/* Description */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label
              htmlFor="ticket-edit-description"
              className="text-sm font-medium text-foreground"
            >
              Description
            </label>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="ticket-edit-preview-toggle"
              className="h-7 gap-1 text-xs text-muted-foreground"
              onClick={() => setShowPreview((prev) => !prev)}
            >
              {showPreview ? (
                <>
                  <EyeOff className="h-3.5 w-3.5" /> Edit
                </>
              ) : (
                <>
                  <Eye className="h-3.5 w-3.5" /> Preview
                </>
              )}
            </Button>
          </div>

          {showPreview ? (
            <div
              data-testid="ticket-edit-description-preview"
              className="min-h-[120px] rounded-md border border-input bg-muted/30 px-3 py-2 text-sm prose prose-sm dark:prose-invert max-w-none"
            >
              {description.trim() ? (
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{description}</ReactMarkdown>
              ) : (
                <p className="text-muted-foreground/60 italic">No description</p>
              )}
            </div>
          ) : (
            <TicketDescriptionTextarea
              id="ticket-edit-description"
              data-testid="ticket-edit-description-input"
              placeholder="Describe the ticket (supports markdown)..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={5}
              className="resize-y"
            />
          )}
        </div>

        <TicketGoalSection ticket={ticket} isEditMode />

        {/* Attachments */}
        <TicketAttachmentEditor
          attachments={attachments}
          onChange={setAttachments}
          testIdPrefix="ticket-edit"
        />

        {/* Dependencies section */}
        <div className="space-y-1.5">
          <label className="text-sm font-medium text-foreground">Dependencies</label>
          <div className="space-y-2">
            {/* Blockers */}
            {blockerTickets.length > 0 && (
              <div className="space-y-1">
                <span className="text-xs text-muted-foreground">Blocked by:</span>
                {blockerTickets.map((blocker) => (
                  <div
                    key={`${blocker.project_id}:${blocker.id}`}
                    className="flex items-center justify-between gap-2 px-2 py-1 rounded-md bg-muted/30"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {isBlockerSatisfied(blocker.column, blocker.mode, followUpTriggerColumn) ? (
                        <span className="text-emerald-500 text-xs">&#10003;</span>
                      ) : (
                        <Lock className="h-3 w-3 text-amber-500" />
                      )}
                      <TicketKeyBadge ticket={blocker} showParent={false} />
                      <span className="text-sm truncate">{blocker.title}</span>
                    </div>
                    <button
                      onClick={() =>
                        useKanbanStore
                          .getState()
                          .removeDependency(
                            { projectId: ticket.project_id, ticketId: ticket.id },
                            { projectId: blocker.project_id, ticketId: blocker.id }
                          )
                      }
                      className="text-muted-foreground hover:text-foreground shrink-0"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Dependents */}
            {dependentTickets.length > 0 && (
              <div className="space-y-1">
                <span className="text-xs text-muted-foreground">Depended on by:</span>
                {dependentTickets.map((dep) => (
                  <div
                    key={`${dep.project_id}:${dep.id}`}
                    className="flex items-center gap-2 px-2 py-1 rounded-md bg-muted/30"
                  >
                    <TicketKeyBadge ticket={dep} showParent={false} />
                    <span className="text-sm truncate">{dep.title}</span>
                  </div>
                ))}
              </div>
            )}

            {/* Add dependency button */}
            <button
              type="button"
              onClick={() => {
                useKanbanStore.getState().enterDependencyMode(ticket.id, ticket.project_id)
                onClose() // Close modal
              }}
              className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors"
            >
              <Plus className="h-3 w-3" />
              Add dependency...
            </button>

            {/* Auto-launch indicator */}
            {ticket.pending_launch_config && (
              <div className="flex items-center gap-1.5 text-xs text-amber-500">
                <Zap className="h-3 w-3" />
                Auto-launch queued:{' '}
                {(() => {
                  try {
                    return JSON.parse(ticket.pending_launch_config).mode
                  } catch {
                    return 'unknown'
                  }
                })()}{' '}
                mode
              </div>
            )}
          </div>
        </div>
      </div>

      <DialogFooter className="flex items-center justify-between sm:justify-between flex-wrap gap-y-2">
        <div>
          {showDeleteConfirm ? (
            <div className="flex items-center gap-2">
              <span className="text-sm text-destructive">Delete this ticket?</span>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                data-testid="ticket-edit-delete-confirm-btn"
                onClick={handleDelete}
              >
                Yes, delete
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setShowDeleteConfirm(false)}
              >
                Cancel
              </Button>
            </div>
          ) : showStopRemoteConfirm ? (
            <div className="flex items-center gap-2">
              <span className="text-sm text-destructive">Stop the remote session?</span>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                data-testid="ticket-edit-stop-remote-confirm-btn"
                onClick={handleStopRemoteConfirmed}
              >
                Yes, stop
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setShowStopRemoteConfirm(false)}
              >
                Cancel
              </Button>
            </div>
          ) : (
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="ticket-edit-delete-btn"
                className="text-destructive hover:text-destructive"
                onClick={() => setShowDeleteConfirm(true)}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
              {remoteLaunchInfo && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  title="Stop remote session"
                  data-testid="ticket-edit-stop-remote-btn"
                  className="text-destructive hover:text-destructive"
                  onClick={() => setShowStopRemoteConfirm(true)}
                >
                  <Unplug className="h-4 w-4" />
                </Button>
              )}
            </div>
          )}
        </div>
        <div className="flex gap-2 flex-wrap">
          {ticket.column === 'done' && ticket.worktree_id && (
            <Button
              type="button"
              variant="outline"
              className="gap-1.5"
              disabled={lifecycleLoading}
              onClick={() => pinAndActivateSession(() => lifecycle.createCodeReview())}
            >
              <FileSearch className="h-3.5 w-3.5" />
              Review
            </Button>
          )}
          {ticket.column === 'done' &&
            ticket.worktree_id &&
            lifecycle.supportsPR &&
            lifecycle.hasAttachedPR &&
            lifecycle.prLiveState?.state !== 'MERGED' &&
            lifecycle.prLiveState?.state !== 'CLOSED' && (
              <Button
                type="button"
                variant="outline"
                className="gap-1.5 bg-emerald-600/10 border-emerald-500/30 text-emerald-500 hover:bg-emerald-600/20"
                onClick={() => lifecycle.mergePR()}
                disabled={lifecycle.isMergingPR}
              >
                {lifecycle.isMergingPR ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <GitMerge className="h-3.5 w-3.5" />
                )}
                {lifecycle.isMergingPR ? 'Merging...' : 'Merge PR'}
              </Button>
            )}
          {ticket.column === 'done' && ticket.worktree_id && (
            <Button
              type="button"
              variant="outline"
              className="gap-1.5 border-red-500/30 text-red-500 hover:bg-red-500/10"
              onClick={() => {
                onClose()
                lifecycle.archiveWorktree()
              }}
            >
              <Archive className="h-3.5 w-3.5" />
              Archive
            </Button>
          )}
          <TicketRunButton state={runScriptState} testId="edit-run-btn" />
          <Button
            type="button"
            variant="outline"
            data-testid="ticket-edit-cancel-btn"
            onClick={onRequestClose}
          >
            Cancel
          </Button>
          {canSend && (
            <Button
              type="button"
              variant="secondary"
              data-testid="ticket-edit-save-send-btn"
              title={
                runsShellCommand
                  ? "Save the ticket and run its command now in the project's base worktree"
                  : 'Save the ticket and start it now with the default launch settings'
              }
              disabled={!title.trim() || isSaving || isLaunching}
              onClick={handleSaveAndSend}
            >
              <Send className="h-3.5 w-3.5" />
              {pendingAction === 'send'
                ? runsShellCommand
                  ? 'Starting...'
                  : 'Sending...'
                : isLaunching
                  ? 'Starting...'
                  : runsShellCommand
                    ? 'Save & Run'
                    : 'Save & Send'}
              <ShortcutHint label={submitShortcutLabel({ shift: true })} />
            </Button>
          )}
          <Button
            type="button"
            data-testid="ticket-edit-save-btn"
            disabled={!title.trim() || isSaving}
            onClick={handleSave}
          >
            {pendingAction === 'save' ? 'Saving...' : 'Save'}
            <ShortcutHint label={submitShortcutLabel()} />
          </Button>
        </div>
      </DialogFooter>
    </div>
  )
}

// ════════════════════════════════════════════════════════════════════
// PLAN REVIEW MODE
// ════════════════════════════════════════════════════════════════════

function PlanReviewModeContent({
  ticket,
  onClose,
  pendingPlan,
  sessionRecord,
  updateTicket,
  dualPane = false,
  worktreePath,
  opcSessionId,
  runScriptState
}: {
  ticket: KanbanTicket
  onClose: () => void
  pendingPlan: { requestId: string; planContent: string; toolUseID: string } | null
  sessionRecord: {
    worktree_id: string | null
    connection_id: string | null
    agent_sdk: string
    mode: FollowUpMode
  } | null
  updateTicket: (ticketId: string, projectId: string, data: KanbanTicketUpdate) => Promise<void>
  dualPane?: boolean
  worktreePath: string | null
  opcSessionId: string | null
  runScriptState: TicketRunScriptState
}) {
  const [isActioning, setIsActioning] = useState(false)
  const [followUpText, setFollowUpText] = useState('')
  const [followUpMode, setFollowUpMode] = useState<FollowUpMode>('plan')
  const [isSending, setIsSending] = useState(false)
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const dropZoneRef = useRef<HTMLDivElement>(null)

  const isConnectionSession = !!sessionRecord?.connection_id
  const isClaudeCliPlanSession = isAgentCli(sessionRecord?.agent_sdk)
  const hasWorkingContext = !!(sessionRecord?.worktree_id || sessionRecord?.connection_id)

  const [slashCommands, setSlashCommands] = useState<{ name: string }[]>([])
  const hasSuperpowers = useMemo(
    () => slashCommands.some((c) => c.name === 'using-superpowers'),
    [slashCommands]
  )

  useEffect(() => {
    if (isClaudeCliPlanSession || !worktreePath || !opcSessionId) return
    let cancelled = false
    opencodeApi
      .commands(worktreePath, opcSessionId)
      .then(unwrapEnvelope)
      .then((result) => {
        if (!cancelled && result.success && result.commands) {
          setSlashCommands(result.commands)
        }
      })
      .catch((err) => {
        console.warn('[KanbanTicketModal] Failed to fetch slash commands:', err)
      })
    return () => {
      cancelled = true
    }
  }, [isClaudeCliPlanSession, worktreePath, opcSessionId])

  const planContent = pendingPlan?.planContent ?? ticket.description ?? ''

  const handleAttach = useCallback((file: AttachmentInput) => {
    setAttachments((prev) => {
      if (prev.length >= MAX_ATTACHMENTS) {
        toast.warning(`Maximum ${MAX_ATTACHMENTS} attachments reached`)
        return prev
      }
      return [...prev, { id: crypto.randomUUID(), ...file }]
    })
  }, [])

  const handleRemoveAttachment = useCallback((id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id))
  }, [])

  const handleDropFiles = useCallback(
    (files: FileList) => {
      if (isClaudeCliPlanSession) return
      for (const file of Array.from(files)) {
        if (attachments.length >= MAX_ATTACHMENTS) {
          toast.warning(`Maximum ${MAX_ATTACHMENTS} attachments reached`)
          break
        }
        if (isImageMime(file.type)) {
          const reader = new FileReader()
          reader.onload = () => {
            handleAttach({
              kind: 'data',
              name: file.name,
              mime: file.type,
              dataUrl: reader.result as string
            })
          }
          reader.readAsDataURL(file)
        } else {
          handleAttach({
            kind: 'path',
            name: file.name,
            mime: file.type || 'application/octet-stream',
            filePath: fileApi.getPathForFile(file)
          })
        }
      }
    },
    [handleAttach, attachments.length, isClaudeCliPlanSession]
  )

  const { isDragging } = useDropZone({ onDrop: handleDropFiles, containerRef: dropZoneRef })

  const toggleMode = useCallback(() => {
    setFollowUpMode((prev) =>
      prev === 'build' ? 'plan' : prev === 'super-build' ? 'super-plan' : 'build'
    )
  }, [])

  const toggleSuperMode = useCallback(() => {
    setFollowUpMode((prev) => toggleSuper(prev) as FollowUpMode)
  }, [])

  // Tab key toggles mode, Shift+Tab toggles super
  useEffect(() => {
    if (isClaudeCliPlanSession) return
    const handler = (e: KeyboardEvent): void => {
      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const modal = document.querySelector('[data-testid="kanban-ticket-modal"]')
        if (modal?.contains(document.activeElement)) {
          e.preventDefault()
          e.stopImmediatePropagation()
          if (e.shiftKey) {
            toggleSuperMode()
          } else {
            toggleMode()
          }
        }
      }
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [isClaudeCliPlanSession, toggleMode, toggleSuperMode])

  // ── Send followup (reject pending plan + iterate) ────────────────
  const handleSendFollowup = useCallback(async () => {
    if (
      (!followUpText.trim() && attachments.length === 0) ||
      !ticket.current_session_id ||
      isSending
    )
      return
    setIsSending(true)

    try {
      const sessionId = ticket.current_session_id
      const feedback = followUpText.trim()
      const isClaudeCode = sessionRecord?.agent_sdk === 'claude-code'

      // Reject the pending plan before sending the followup (mirrors SessionView)
      if (pendingPlan) {
        useSessionStore.getState().clearPendingPlan(sessionId)
        useWorktreeStatusStore.getState().clearSessionStatus(sessionId)

        if (isClaudeCode && (sessionRecord?.worktree_id || sessionRecord?.connection_id)) {
          let rejectPath: string | null = null
          if (sessionRecord.worktree_id) {
            rejectPath = findWorktreePathById(sessionRecord.worktree_id)
          } else if (sessionRecord.connection_id) {
            rejectPath =
              useConnectionStore
                .getState()
                .connections.find((c) => c.id === sessionRecord.connection_id)?.path ?? null
          }
          if (!rejectPath) {
            console.error(
              `[KanbanTicketModal] planReject: working path not found — worktree_id=${sessionRecord.worktree_id}, connection_id=${sessionRecord.connection_id}`
            )
            toast.error('Failed to reject plan: working path not found')
            return
          }
          await updateTicket(ticket.id, ticket.project_id, { plan_ready: false, mode: 'plan' })
          // The clearSessionStatus above wiped the busy state. Set it back to
          // 'planning' so the kanban card shows the progress bar while the
          // agent processes the rejection feedback.
          messageSendTimes.set(sessionId, Date.now())
          userExplicitSendTimes.set(sessionId, Date.now())
          snapshotTokenBaseline(sessionId)
          lastSendMode.set(sessionId, 'plan')
          useWorktreeStatusStore.getState().setSessionStatus(sessionId, 'planning')
          toast.success('Plan rejected with feedback')
          onClose()

          // Send the rejection feedback to the session in background.
          // UI is already updated (plan cleared, status set, modal closed).
          sendFollowupToSession({
            sessionId,
            prompt: feedback,
            followUpMode,
            ticketId: ticket.id,
            attachments
          }).catch((err) => {
            console.error('[KanbanTicketModal] sendFollowupToSession failed:', err)
            const reason = err instanceof Error ? err.message : String(err)
            toast.error(`Failed to send followup: ${reason}`)
            useWorktreeStatusStore.getState().clearSessionStatus(sessionId)
          })
          return
        }
      }

      // For non-Claude Code (or no pending plan): send as a regular followup.
      // Close modal immediately for instant UI feedback; run session in background.
      // Mark the session as busy NOW so the kanban card shows the progress bar
      // the moment the modal closes (sendFollowupToSession would set this too,
      // but only after async DB calls — the card would look idle in between).
      messageSendTimes.set(sessionId, Date.now())
      userExplicitSendTimes.set(sessionId, Date.now())
      snapshotTokenBaseline(sessionId)
      lastSendMode.set(sessionId, completionSendMode(followUpMode))
      useWorktreeStatusStore
        .getState()
        .setSessionStatus(sessionId, isPlanLike(followUpMode) ? 'planning' : 'working')

      await updateTicket(ticket.id, ticket.project_id, { mode: followUpMode, plan_ready: false })
      toast.success('Followup sent')
      onClose()

      sendFollowupToSession({
        sessionId,
        prompt: feedback,
        followUpMode,
        ticketId: ticket.id,
        attachments
      }).catch((err) => {
        console.error('[KanbanTicketModal] sendFollowupToSession failed:', err)
        const reason = err instanceof Error ? err.message : String(err)
        toast.error(`Failed to send followup: ${reason}`)
        useWorktreeStatusStore.getState().clearSessionStatus(sessionId)
      })
    } catch (err) {
      console.error('[KanbanTicketModal] handleSendFollowup failed:', err)
      const reason = err instanceof Error ? err.message : String(err)
      toast.error(`Failed to send followup: ${reason}`)
    } finally {
      setIsSending(false)
      setAttachments([])
    }
  }, [
    followUpText,
    followUpMode,
    ticket,
    isSending,
    pendingPlan,
    sessionRecord,
    updateTicket,
    onClose,
    attachments
  ])

  // ── Implement handler ─────────────────────────────────────────────
  const handleImplement = useCallback(async () => {
    if (!ticket.current_session_id || isActioning) return
    setIsActioning(true)

    // The working status + implement event below reopen a done/merged ticket
    // before the approval/dispatch actually succeeds. If starting the
    // implementation fails, put the ticket back in its terminal column — an
    // in_progress ticket with no running session is a lie on the board.
    const columnBeforeImplement = ticket.column
    // Generation of this attempt. Every send path bumps messageSendTimes, and
    // every send, hook event, or auto-resume rewrites the session-status
    // entry with a fresh object — so if either differs at failure time,
    // something newer owns the session and the late failure must not clear
    // its status or roll the ticket back under it. The entry is compared by
    // identity (not timestamp) so even a same-millisecond newer transition is
    // detected.
    let sendStampAtImplement: number | undefined
    let statusEntryAtImplement: unknown
    const implementAttemptSuperseded = (): boolean => {
      const sessionId = ticket.current_session_id
      if (sessionId == null) return false
      if (messageSendTimes.get(sessionId) !== sendStampAtImplement) return true
      return useWorktreeStatusStore.getState().sessionStatuses[sessionId] !== statusEntryAtImplement
    }
    const restoreTerminalColumn = (): void => {
      if (columnBeforeImplement !== 'done' && columnBeforeImplement !== 'merged') return
      // Only undo our own optimistic reopen. The failure can land seconds
      // later — if the user or a session event moved the ticket again in the
      // meantime, that newer transition wins.
      const current = useKanbanStore
        .getState()
        .tickets.get(ticket.project_id)
        ?.find((t) => t.id === ticket.id)
      if (current?.column !== 'in_progress') return
      // A restore, not a move into the column: the session stays as it is.
      useKanbanStore
        .getState()
        .moveTicket(ticket.id, ticket.project_id, columnBeforeImplement, ticket.sort_order, {
          skipCompletionEffects: true,
          keepSession: true
        })
        .catch(() => {})
    }

    try {
      const sessionId = ticket.current_session_id
      const pendingBeforeAction = pendingPlan
      const isClaudeCode = sessionRecord?.agent_sdk === 'claude-code'
      useSessionStore.getState().clearPendingPlan(sessionId)
      useWorktreeStatusStore.getState().clearSessionStatus(sessionId)
      await useSessionStore.getState().setSessionMode(sessionId, 'build')
      lastSendMode.set(sessionId, 'build')
      // Send bookkeeping must precede setSessionStatus so the working
      // transition it causes consumes the explicit-send stamp — a stamp left
      // unconsumed would mark a later status replay as an explicit send.
      messageSendTimes.set(sessionId, Date.now())
      userExplicitSendTimes.set(sessionId, Date.now())
      snapshotTokenBaseline(sessionId)
      sendStampAtImplement = messageSendTimes.get(sessionId)
      useWorktreeStatusStore.getState().setSessionStatus(sessionId, 'working')
      statusEntryAtImplement = useWorktreeStatusStore.getState().sessionStatuses[sessionId]

      // Clear plan_ready badge — ticket is back to working
      await useKanbanStore
        .getState()
        .updateTicket(ticket.id, ticket.project_id, { plan_ready: false, mode: 'build' })
      notifyKanbanSessionSync(sessionId, { type: 'implement' })

      if (!isClaudeCode && pendingBeforeAction) {
        toast.success('Implementation started')
        onClose()

        sendFollowupToSession({
          sessionId,
          prompt: buildSdkPlanImplementationPrompt(
            sessionRecord?.agent_sdk,
            pendingBeforeAction.planContent
          ),
          followUpMode: 'build',
          ticketId: ticket.id,
          skipSendBookkeeping: true
        }).catch((err) => {
          const reason = err instanceof Error ? err.message : String(err)
          console.error('[KanbanTicketModal] background implement send failed:', err)
          toast.error(`Failed to start implementation: ${reason}`)
          if (implementAttemptSuperseded()) return
          useWorktreeStatusStore.getState().clearSessionStatus(sessionId)
          restoreTerminalColumn()
        })
        return
      }

      // Claude Code sessions approve the real pending plan request.
      if (pendingBeforeAction && (sessionRecord?.worktree_id || sessionRecord?.connection_id)) {
        let approvePath: string | null = null
        if (sessionRecord.worktree_id) {
          approvePath = findWorktreePathById(sessionRecord.worktree_id)
        } else if (sessionRecord.connection_id) {
          approvePath =
            useConnectionStore
              .getState()
              .connections.find((c) => c.id === sessionRecord.connection_id)?.path ?? null
        }
        if (!approvePath) {
          console.error(
            `[KanbanTicketModal] handleImplement: working path not found — worktree_id=${sessionRecord.worktree_id}, connection_id=${sessionRecord.connection_id}`
          )
          toast.error('Failed to approve plan: working path not found')
          if (!implementAttemptSuperseded()) {
            useWorktreeStatusStore.getState().clearSessionStatus(sessionId)
            restoreTerminalColumn()
          }
          return
        }
        unwrapEnvelope(
          await opencodeApi.planApprove(approvePath, sessionId, pendingBeforeAction.requestId)
        )
      }

      toast.success('Implementation started')
      onClose()
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      console.error('[KanbanTicketModal] handleImplement failed:', err)
      toast.error(`Failed to start implementation: ${reason}`)
      if (!implementAttemptSuperseded()) {
        useWorktreeStatusStore.getState().clearSessionStatus(ticket.current_session_id)
        restoreTerminalColumn()
      }
    } finally {
      setIsActioning(false)
    }
  }, [
    ticket.current_session_id,
    ticket.id,
    ticket.project_id,
    ticket.column,
    ticket.sort_order,
    isActioning,
    pendingPlan,
    sessionRecord,
    onClose
  ])

  // ── Handoff handler ───────────────────────────────────────────────
  const handleHandoff = useCallback(
    async (override?: HandoffSelectionOverride) => {
      if (!ticket.current_session_id || !hasWorkingContext || isActioning) return
      setIsActioning(true)

      try {
        const sessionId = ticket.current_session_id
        const handoffGoalMode = override?.goalMode === true && override?.agentSdk === 'codex'
        useSessionStore.getState().clearPendingPlan(sessionId)
        useWorktreeStatusStore.getState().clearSessionStatus(sessionId)
        lastSendMode.delete(sessionId)

        // Connection-session branch: eagerly start work even if the user stays on the board.
        if (sessionRecord?.connection_id) {
          if (worktreePath && opcSessionId) {
            useCommandApprovalStore.getState().clearSession(sessionId)
            unwrapEnvelope(await opencodeApi.abort(worktreePath, opcSessionId))
          }

          if (!worktreePath) {
            toast.error('Connection path unavailable')
            return
          }

          const connectionPath = worktreePath
          const sessionStore = useSessionStore.getState()
          const result = await sessionStore.createConnectionSession(
            sessionRecord.connection_id,
            override?.agentSdk,
            undefined,
            {
              autoFocus: false,
              modelOverride: override?.model,
              customProviderId: override?.customProviderId ?? null
            }
          )
          if (!result.success || !result.session) {
            toast.error(result.error ?? 'Failed to create handoff session')
            return
          }

          const handoffPrompt = buildHandoffPrompt(planContent, override)
          const newSession = result.session
          const newSessionId = newSession.id
          const setModePromise = sessionStore.setSessionMode(newSessionId, 'build', {
            applyModeDefault: false
          })

          prepareTicketBuildSession(newSessionId, handoffGoalMode)
          if (isAgentCli(newSession.agent_sdk)) {
            registerHivePromptHandoff(sessionId, newSessionId)
            sessionStore.setPendingMessage(newSessionId, handoffPrompt)
          }

          const boardMode = useSettingsStore.getState().boardMode
          if (boardMode === 'sticky-tab') {
            sessionStore.setActiveSession(BOARD_TAB_ID)
          } else if (!isAgentCli(newSession.agent_sdk)) {
            leaveBoardViews()
            sessionStore.setActiveConnection(sessionRecord.connection_id)
            sessionStore.setActiveConnectionSession(newSessionId)
          }

          onClose()
          void (async () => {
            await setModePromise
            if (isAgentCli(newSession.agent_sdk)) {
              bumpWorktreeLastMessage({ connectionId: sessionRecord.connection_id })
              const cliResult = unwrapEnvelope(
                await terminalApi.createClaudeCli(newSessionId, {
                  pendingPrompt: handoffPrompt
                })
              )
              if (!cliResult.success) {
                throw new Error(cliResult.error ?? 'Failed to start CLI handoff')
              }
              if (handoffPrompt) {
                sessionStore.dequeuePendingMessage(newSessionId)
              }
              markClaudeCliPromptStarted(newSessionId)
              startHivePromptTelemetry({
                sessionId: newSessionId,
                prompt: handoffPrompt,
                worktreeId: null,
                mode: 'build'
              })
            } else {
              registerHivePromptHandoff(sessionId, newSessionId)
              await eagerHandoffStart(connectionPath, newSessionId, handoffPrompt, {
                connectionId: sessionRecord.connection_id
              })
            }
            toast.success('Handoff session started')
          })().catch((error) => {
            console.error(
              '[KanbanTicketModal] handoff (connection) background start failed:',
              error
            )
            toast.error('Failed to start handoff')
          })
          return
        }

        // Worktree-session branch. After the connection branch returns, TS can't
        // narrow worktree_id from hasWorkingContext alone — use a local const
        // rather than a non-null assertion so refactors of the branch above don't
        // silently break this one.
        const worktreeId = sessionRecord?.worktree_id
        if (!worktreeId) return

        const sessionStore = useSessionStore.getState()
        const result = await sessionStore.createSession(
          worktreeId,
          ticket.project_id,
          override?.agentSdk,
          undefined,
          {
            autoFocus: false,
            modelOverride: override?.model,
            customProviderId: override?.customProviderId ?? null
          }
        )
        if (!result.success || !result.session) {
          toast.error(result.error ?? 'Failed to create handoff session')
          return
        }

        const handoffPrompt = buildHandoffPrompt(planContent, override)
        const newSession = result.session
        const newSessionId = newSession.id
        const setModePromise = sessionStore.setSessionMode(newSessionId, 'build', {
          applyModeDefault: false
        })
        const localWorktreePath = findWorktreePathById(worktreeId)
        if (!localWorktreePath) {
          toast.error('Could not find worktree path')
          return
        }

        prepareTicketBuildSession(newSessionId, handoffGoalMode)
        if (isAgentCli(newSession.agent_sdk)) {
          registerHivePromptHandoff(sessionId, newSessionId)
          sessionStore.setPendingMessage(newSessionId, handoffPrompt)
        }

        const boardMode = useSettingsStore.getState().boardMode
        if (boardMode === 'sticky-tab') {
          sessionStore.setActiveSession(BOARD_TAB_ID)
        } else if (!isAgentCli(newSession.agent_sdk)) {
          leaveBoardViews()
          sessionStore.setActiveWorktree(worktreeId)
          sessionStore.setActiveSession(newSessionId)
        }

        onClose()
        void (async () => {
          await setModePromise
          if (isAgentCli(newSession.agent_sdk)) {
            bumpWorktreeLastMessage({ worktreeId })
            const cliResult = unwrapEnvelope(
              await terminalApi.createClaudeCli(newSessionId, {
                pendingPrompt: handoffPrompt
              })
            )
            if (!cliResult.success) {
              throw new Error(cliResult.error ?? 'Failed to start CLI handoff')
            }
            if (handoffPrompt) {
              sessionStore.dequeuePendingMessage(newSessionId)
            }
            markClaudeCliPromptStarted(newSessionId)
            startHivePromptTelemetry({
              sessionId: newSessionId,
              prompt: handoffPrompt,
              worktreeId,
              mode: 'build'
            })
          } else {
            registerHivePromptHandoff(sessionId, newSessionId)
            await eagerHandoffStart(localWorktreePath, newSessionId, handoffPrompt, { worktreeId })
          }
          toast.success('Handoff session started')
        })().catch((error) => {
          console.error('[KanbanTicketModal] handoff background start failed:', error)
          toast.error('Failed to start handoff')
        })
      } catch {
        toast.error('Failed to create handoff session')
      } finally {
        setIsActioning(false)
      }
    },
    [
      ticket,
      isActioning,
      planContent,
      onClose,
      hasWorkingContext,
      sessionRecord,
      worktreePath,
      opcSessionId
    ]
  )

  // Synchronously re-link the ticket to a new build session and (if needed) move it to
  // in_progress so the kanban board reflects the new work before the modal closes.
  const prepareTicketBuildSession = useCallback(
    (newSessionId: string, goalMode: boolean): void => {
      useKanbanStore
        .getState()
        .updateTicket(ticket.id, ticket.project_id, {
          current_session_id: newSessionId,
          plan_ready: false,
          mode: 'build',
          goal_mode: goalMode,
          goal_success_criteria: goalMode ? (ticket.goal_success_criteria ?? null) : null
        })
        .catch((err) => {
          console.error('[KanbanTicketModal] failed to relink supercharge session:', err)
          toast.error('Failed to attach the new session to the ticket')
        })

      if (ticket.column === 'todo' || ticket.column === 'review') {
        useKanbanStore
          .getState()
          .moveTicket(ticket.id, ticket.project_id, 'in_progress', ticket.sort_order)
          .catch((err) => {
            console.error(
              '[KanbanTicketModal] failed to move supercharged ticket to in_progress:',
              err
            )
            toast.error('Failed to move the ticket to in progress')
          })
      }
    },
    [ticket.id, ticket.project_id, ticket.column, ticket.sort_order, ticket.goal_success_criteria]
  )

  // ── Shared: eagerly connect, send /using-superpowers, queue follow-up for global listener ──
  const eagerSuperchargeStart = useCallback(
    async (
      worktreePath: string,
      newSessionId: string,
      bumpTarget: { worktreeId?: string | null; connectionId?: string | null }
    ) => {
      // Connect to OpenCode. Surface failure so the caller can alert the user — staying silent
      // here would leave optimistic UI state with no work running and no error feedback.
      const connectResult = unwrapEnvelope(await opencodeApi.connect(worktreePath, newSessionId))
      if (!connectResult.success || !connectResult.sessionId) {
        throw new Error('Failed to connect to supercharge session')
      }

      // Persist the opencode session ID to Zustand + DB
      useSessionStore.getState().setOpenCodeSessionId(newSessionId, connectResult.sessionId)
      await dbApi.session.update(newSessionId, {
        opencode_session_id: connectResult.sessionId
      })

      // Status / timing tracking — only after connect succeeds, so a failed connect does not
      // leave the session permanently marked 'working' on the worktree status store.
      messageSendTimes.set(newSessionId, Date.now())
      userExplicitSendTimes.set(newSessionId, Date.now())
      snapshotTokenBaseline(newSessionId)
      lastSendMode.set(newSessionId, 'build')
      useWorktreeStatusStore.getState().setSessionStatus(newSessionId, 'working')
      bumpWorktreeLastMessage(bumpTarget)

      // Queue the follow-up for the global idle listener to dispatch after /using-superpowers completes
      useSessionStore
        .getState()
        .setPendingFollowUpMessages(newSessionId, [
          'use the subagent development skill to implement the following plan:\n' + planContent
        ])

      // Send /using-superpowers — global listener handles follow-up on idle
      const model = resolveSessionModel(newSessionId)
      unwrapEnvelope(
        await opencodeApi.prompt(
          worktreePath,
          connectResult.sessionId,
          [{ type: 'text', text: '/using-superpowers' }],
          model
        )
      )
    },
    [planContent]
  )

  const eagerHandoffStart = useCallback(
    async (
      workingPath: string,
      newSessionId: string,
      handoffPrompt: string,
      bumpTarget: { worktreeId?: string | null; connectionId?: string | null }
    ) => {
      const connectResult = unwrapEnvelope(await opencodeApi.connect(workingPath, newSessionId))
      if (!connectResult.success || !connectResult.sessionId) {
        throw new Error('Failed to connect to handoff session')
      }

      useSessionStore.getState().setOpenCodeSessionId(newSessionId, connectResult.sessionId)
      await dbApi.session.update(newSessionId, {
        opencode_session_id: connectResult.sessionId
      })

      messageSendTimes.set(newSessionId, Date.now())
      userExplicitSendTimes.set(newSessionId, Date.now())
      snapshotTokenBaseline(newSessionId)
      lastSendMode.set(newSessionId, 'build')
      useWorktreeStatusStore.getState().setSessionStatus(newSessionId, 'working')
      bumpWorktreeLastMessage(bumpTarget)

      const model = resolveSessionModel(newSessionId)
      unwrapEnvelope(
        await opencodeApi.prompt(
          workingPath,
          connectResult.sessionId,
          [{ type: 'text', text: handoffPrompt }],
          model
        )
      )
      startHivePromptTelemetry({
        sessionId: newSessionId,
        prompt: handoffPrompt,
        worktreeId: bumpTarget.worktreeId,
        modelId: model?.modelID,
        providerId: model?.providerID,
        modelVariant: model?.variant,
        mode: 'build'
      })
    },
    []
  )

  // ── Supercharge handler (new branch) ────────────────────────────
  const handleSupercharge = useCallback(async () => {
    if (!ticket.current_session_id || !hasWorkingContext || isActioning) return
    setIsActioning(true)

    try {
      const sessionId = ticket.current_session_id
      useSessionStore.getState().clearPendingPlan(sessionId)
      useWorktreeStatusStore.getState().clearSessionStatus(sessionId)
      lastSendMode.delete(sessionId)

      // Abort the original backend session so it stops spinning
      if (worktreePath && opcSessionId) {
        useCommandApprovalStore.getState().clearSession(sessionId)
        unwrapEnvelope(await opencodeApi.abort(worktreePath, opcSessionId))
      }

      // Connection-session branch: use eager start since modal closes to the board.
      if (sessionRecord?.connection_id) {
        if (!worktreePath) {
          toast.error('Connection path unavailable')
          return
        }
        // worktreePath is the connection path for connection sessions (parent resolves it).
        // Narrow to const so TS narrowing survives across the background IIFE closure.
        const connectionPath = worktreePath
        const sessionStore = useSessionStore.getState()
        const sessionResult = await sessionStore.createConnectionSession(
          sessionRecord.connection_id,
          undefined,
          undefined,
          { autoFocus: false }
        )
        if (!sessionResult.success || !sessionResult.session) {
          toast.error(sessionResult.error ?? 'Failed to create supercharge session')
          return
        }
        const newSessionId = sessionResult.session.id
        const setModePromise = sessionStore.setSessionMode(newSessionId, 'build')

        prepareTicketBuildSession(newSessionId, ticket.goal_mode === true)
        onClose()

        // NOTE: On IIFE failure, the ticket is left re-linked to the new session (via
        // prepareTicketBuildSession above) — same failure mode as the worktree
        // branch below. We don't roll back because the error toast tells the user what
        // happened and retrying (via a new supercharge click) creates a fresh session.
        void (async () => {
          await setModePromise
          await eagerSuperchargeStart(connectionPath, newSessionId, {
            connectionId: sessionRecord.connection_id
          })
          toast.success('Supercharge session started')
        })().catch((error) => {
          console.error(
            '[KanbanTicketModal] supercharge (connection) background start failed:',
            error
          )
          toast.error('Failed to supercharge')
        })
        return
      }

      // Worktree-session branch. After the connection branch returns, TS can't
      // narrow worktree_id from hasWorkingContext alone — use a local const
      // rather than a non-null assertion so refactors of the branch above don't
      // silently break this one.
      const worktreeId = sessionRecord?.worktree_id
      if (!worktreeId) return

      // Look up worktree and project for duplication
      const worktree = findWorktreeById(worktreeId)
      if (!worktree) {
        toast.error('Could not find worktree')
        return
      }

      const project = useProjectStore.getState().projects.find((p) => p.id === worktree.project_id)
      if (!project) {
        toast.error('Could not find project')
        return
      }

      const extractedTitle = extractPlanTitle(planContent)
      const slug = extractedTitle ? canonicalizeTicketTitle(extractedTitle) : ''
      const nameHint = slug.length > 0 ? slug : undefined

      // Duplicate worktree
      const dupResult = await useWorktreeStore
        .getState()
        .duplicateWorktree(
          project.id,
          project.path,
          project.name,
          worktree.branch_name,
          worktree.path,
          nameHint
        )
      if (!dupResult.success || !dupResult.worktree) {
        toast.error(dupResult.error ?? 'Failed to duplicate worktree')
        return
      }

      // Create session in the new worktree
      const sessionStore = useSessionStore.getState()
      const sessionResult = await sessionStore.createSession(
        dupResult.worktree.id,
        project.id,
        undefined,
        undefined,
        { autoFocus: false }
      )
      if (!sessionResult.success || !sessionResult.session) {
        toast.error(sessionResult.error ?? 'Failed to create supercharge session')
        return
      }

      const newSessionId = sessionResult.session.id
      const setModePromise = sessionStore.setSessionMode(newSessionId, 'build')
      // Hoist into a const so TS narrowing survives across the background IIFE closure.
      const newWorktreeId = dupResult.worktree.id
      const newWorktreePath = dupResult.worktree.path

      prepareTicketBuildSession(newSessionId, ticket.goal_mode === true)
      onClose()

      // Finish session configuration and startup in the background so the modal can close
      // immediately. The success toast is deferred until the background work succeeds —
      // otherwise we'd announce success and then have to follow it with a failure toast.
      void (async () => {
        await setModePromise
        await eagerSuperchargeStart(newWorktreePath, newSessionId, { worktreeId: newWorktreeId })
        toast.success('Supercharge session started')
      })().catch((error) => {
        console.error('[KanbanTicketModal] supercharge background start failed:', error)
        toast.error('Failed to supercharge')
      })
    } catch {
      toast.error('Failed to supercharge')
    } finally {
      setIsActioning(false)
    }
  }, [
    ticket,
    isActioning,
    onClose,
    eagerSuperchargeStart,
    prepareTicketBuildSession,
    worktreePath,
    opcSessionId,
    hasWorkingContext,
    sessionRecord
  ])

  // ── Supercharge Local handler (same worktree, no duplication) ───
  const handleSuperchargeLocal = useCallback(async () => {
    if (!ticket.current_session_id || !ticket.worktree_id || isActioning) return
    setIsActioning(true)

    try {
      const sessionId = ticket.current_session_id
      useSessionStore.getState().clearPendingPlan(sessionId)
      useWorktreeStatusStore.getState().clearSessionStatus(sessionId)
      lastSendMode.delete(sessionId)

      // Abort the original backend session so it stops spinning
      if (worktreePath && opcSessionId) {
        useCommandApprovalStore.getState().clearSession(sessionId)
        unwrapEnvelope(await opencodeApi.abort(worktreePath, opcSessionId))
      }

      const localWorktreePath = findWorktreePathById(ticket.worktree_id)
      if (!localWorktreePath) {
        toast.error('Could not find worktree path')
        return
      }

      // Create a new session in the SAME worktree
      const sessionStore = useSessionStore.getState()
      const sessionResult = await sessionStore.createSession(
        ticket.worktree_id,
        ticket.project_id,
        undefined,
        undefined,
        { autoFocus: false }
      )
      if (!sessionResult.success || !sessionResult.session) {
        toast.error(sessionResult.error ?? 'Failed to create local supercharge session')
        return
      }

      const newSessionId = sessionResult.session.id
      const setModePromise = sessionStore.setSessionMode(newSessionId, 'build')

      prepareTicketBuildSession(newSessionId, ticket.goal_mode === true)
      onClose()

      // Finish session configuration and startup in the background so the modal can close
      // immediately. The success toast is deferred until the background work succeeds —
      // otherwise we'd announce success and then have to follow it with a failure toast.
      void (async () => {
        await setModePromise
        await eagerSuperchargeStart(localWorktreePath, newSessionId, {
          worktreeId: ticket.worktree_id
        })
        toast.success('Local supercharge session started')
      })().catch((error) => {
        console.error('[KanbanTicketModal] local supercharge background start failed:', error)
        toast.error('Failed to supercharge locally')
      })
    } catch {
      toast.error('Failed to supercharge locally')
    } finally {
      setIsActioning(false)
    }
  }, [
    ticket,
    isActioning,
    onClose,
    eagerSuperchargeStart,
    prepareTicketBuildSession,
    worktreePath,
    opcSessionId
  ])

  return (
    <div ref={dropZoneRef} className="relative contents">
      <DialogHeader>
        <div className="flex items-center justify-between">
          <DialogTitle className="flex items-center gap-2">
            <TicketKeyBadge ticket={ticket} variant="modal" />
            {!dualPane && ticket.title}
            <span className="inline-flex items-center rounded-full bg-violet-500/10 border border-violet-500/30 px-2 py-0.5 text-[11px] font-medium text-violet-500">
              Plan ready
            </span>
          </DialogTitle>
          <JumpToSessionButton ticket={ticket} onClose={onClose} />
        </div>
        <DialogDescription>Review the plan and choose an action.</DialogDescription>
      </DialogHeader>

      <div
        data-testid="plan-review-content"
        className="flex-1 min-h-0 overflow-y-auto rounded-md border border-border/60 bg-muted/20 p-4 prose prose-sm dark:prose-invert max-w-none"
      >
        <MarkdownRenderer content={planContent} />
      </div>

      <TicketGoalSection ticket={ticket} />

      {/* Followup input — iterate on the plan */}
      <FollowupInput
        text={followUpText}
        onTextChange={setFollowUpText}
        attachments={attachments}
        onAttach={handleAttach}
        onRemoveAttachment={handleRemoveAttachment}
        followUpMode={followUpMode}
        onToggleMode={toggleMode}
        onSend={handleSendFollowup}
        isSending={isSending}
        placeholder="Iterate on the plan... (Enter to send)"
        testIdPrefix="plan-review"
        showInlineSendButton
        hideModeToggle={isClaudeCliPlanSession}
        textareaRef={textareaRef}
      />

      {/* Drag-and-drop overlay */}
      {!isClaudeCliPlanSession && isDragging && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm rounded-lg border-2 border-dashed border-ring">
          <div className="flex flex-col items-center gap-2 text-muted-foreground">
            <Upload className="h-8 w-8" />
            <span className="text-sm font-medium">Drop files here</span>
          </div>
        </div>
      )}

      {/* Run/Stop footer — always visible when the ticket has a worktree and
          the project has a run_script, regardless of whether the plan has arrived. */}
      {runScriptState.hasRunScript && (
        <DialogFooter className="flex-shrink-0 gap-1.5 flex-wrap">
          <TicketRunButton state={runScriptState} testId="plan-review-run-btn" />
        </DialogFooter>
      )}

      {/* Action buttons only visible when ExitPlanMode is awaiting approval
          (matches SessionView's showPlanReadyImplementFab gating on !!pendingPlan) */}
      {!!pendingPlan && (
        <DialogFooter className="flex-shrink-0 gap-1.5 flex-wrap">
          <HandoffSplitButton
            worktreeId={sessionRecord?.worktree_id ?? undefined}
            sessionId={ticket.current_session_id ?? undefined}
            onHandoff={handleHandoff}
            testIdPrefix="plan-review"
            disabled={isActioning || !hasWorkingContext}
          />
          {!isClaudeCliPlanSession && !isConnectionSession && hasSuperpowers && (
            <Button
              type="button"
              data-testid="plan-review-supercharge-local-btn"
              disabled={isActioning || !hasWorkingContext}
              onClick={handleSuperchargeLocal}
              className="gap-1.5"
              variant="outline"
            >
              <Bolt className="h-3.5 w-3.5" />
              Supercharge locally
            </Button>
          )}
          {!isClaudeCliPlanSession && hasSuperpowers && (
            <Button
              type="button"
              data-testid="plan-review-supercharge-btn"
              disabled={isActioning || !hasWorkingContext}
              onClick={handleSupercharge}
              className="gap-1.5"
            >
              <Zap className="h-3.5 w-3.5" />
              Supercharge
            </Button>
          )}
          <Button
            type="button"
            data-testid="plan-review-implement-btn"
            disabled={isActioning}
            onClick={handleImplement}
            className="gap-1.5 bg-blue-600 hover:bg-blue-700 text-white"
          >
            <Hammer className="h-3.5 w-3.5" />
            Implement
          </Button>
        </DialogFooter>
      )}
    </div>
  )
}

// ════════════════════════════════════════════════════════════════════
// REVIEW MODE
// ════════════════════════════════════════════════════════════════════

function ReviewModeContent({
  ticket,
  onClose,
  moveTicket,
  updateTicket,
  dualPane = false,
  sessionRecord,
  runScriptState
}: {
  ticket: KanbanTicket
  onClose: () => void
  moveTicket: MoveTicketFn
  updateTicket: (ticketId: string, projectId: string, data: KanbanTicketUpdate) => Promise<void>
  dualPane?: boolean
  sessionRecord?: { agent_sdk: string } | null
  runScriptState: TicketRunScriptState
}) {
  const worktree = useMemo(
    () => (ticket.worktree_id ? findWorktreeById(ticket.worktree_id) : null),
    [ticket.worktree_id]
  )
  const isClaudeCliSession = isAgentCli(sessionRecord?.agent_sdk)
  const [followUpText, setFollowUpText] = useState('')
  const [followUpMode, setFollowUpMode] = useState<FollowUpMode>('build')
  const [isSending, setIsSending] = useState(false)
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [resolvedWorktree, setResolvedWorktree] = useState<ResolvedModalWorktree | null>(worktree)
  const [resolvedBaseBranch, setResolvedBaseBranch] = useState<string | null>(null)
  const [diffSummary, setDiffSummary] = useState<ReviewTicketDiffFile[]>([])
  const [diffSummaryLoading, setDiffSummaryLoading] = useState(false)
  const [diffSummaryError, setDiffSummaryError] = useState<string | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const dropZoneRef = useRef<HTMLDivElement>(null)

  const handleAttach = useCallback((file: AttachmentInput) => {
    setAttachments((prev) => {
      if (prev.length >= MAX_ATTACHMENTS) {
        toast.warning(`Maximum ${MAX_ATTACHMENTS} attachments reached`)
        return prev
      }
      return [...prev, { id: crypto.randomUUID(), ...file }]
    })
  }, [])

  const handleRemoveAttachment = useCallback((id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id))
  }, [])

  const handleDropFiles = useCallback(
    (files: FileList) => {
      for (const file of Array.from(files)) {
        if (attachments.length >= MAX_ATTACHMENTS) {
          toast.warning(`Maximum ${MAX_ATTACHMENTS} attachments reached`)
          break
        }
        if (isImageMime(file.type)) {
          const reader = new FileReader()
          reader.onload = () => {
            handleAttach({
              kind: 'data',
              name: file.name,
              mime: file.type,
              dataUrl: reader.result as string
            })
          }
          reader.readAsDataURL(file)
        } else {
          handleAttach({
            kind: 'path',
            name: file.name,
            mime: file.type || 'application/octet-stream',
            filePath: fileApi.getPathForFile(file)
          })
        }
      }
    },
    [handleAttach, attachments.length]
  )

  const { isDragging } = useDropZone({ onDrop: handleDropFiles, containerRef: dropZoneRef })
  const lifecycle = useLifecycleActions(ticket.worktree_id)
  const isCreatingPR = useGitStore((s) =>
    ticket.worktree_id ? s.creatingPRByWorktreeId.get(ticket.worktree_id) === true : false
  )
  const { pinAndActivate: pinAndActivateSession, lifecycleLoading } =
    usePinAndActivateSession(onClose)

  // Load live PR state so merge-button guard works (hide if already merged/closed)
  useEffect(() => {
    if (lifecycle.hasAttachedPR) lifecycle.loadPRState()
  }, [lifecycle.hasAttachedPR])

  // Display ticket description as context, with notice to view session for full conversation
  const reviewDescription = ticket.description ?? null

  // ── Resolve worktree for diff summary (base_branch lookup) ────────
  // NOTE: Run-script state lives on `runScriptState` (hoisted at the parent).
  // This effect is kept here because the diff summary below still needs the
  // resolved worktree to read `base_branch`.
  useEffect(() => {
    let cancelled = false

    if (!ticket.worktree_id) {
      setResolvedWorktree(null)
      return
    }

    if (worktree) {
      setResolvedWorktree(worktree)
      return
    }

    dbApi.worktree
      .get<Worktree>(ticket.worktree_id)
      .then((dbWorktree) => {
        if (!cancelled) {
          setResolvedWorktree(dbWorktree ?? null)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setResolvedWorktree(null)
        }
      })

    return () => {
      cancelled = true
    }
  }, [ticket.worktree_id, worktree])

  useEffect(() => {
    let cancelled = false

    if (!ticket.worktree_id || !resolvedWorktree) {
      setResolvedBaseBranch(null)
      return
    }

    ;(async () => {
      try {
        const defaultWorktrees = await dbApi.worktree.getActiveByProject<Worktree>(
          ticket.project_id
        )
        const defaultWt = defaultWorktrees.find((w) => w.is_default)
        if (!cancelled) {
          setResolvedBaseBranch(resolvedWorktree.base_branch ?? defaultWt?.branch_name ?? null)
        }
      } catch {
        if (!cancelled) {
          setResolvedBaseBranch(resolvedWorktree.base_branch ?? null)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [ticket.project_id, ticket.worktree_id, resolvedWorktree])

  useEffect(() => {
    let cancelled = false

    if (!dualPane || !resolvedWorktree?.path || !resolvedBaseBranch) {
      setDiffSummary([])
      setDiffSummaryError(null)
      setDiffSummaryLoading(false)
      return
    }

    const loadDiffSummary = async (): Promise<void> => {
      setDiffSummaryLoading(true)
      try {
        const result = await gitApi.getBranchDiffFiles(resolvedWorktree.path, resolvedBaseBranch)
        if (cancelled) return

        if (result.success) {
          setDiffSummary(result.files ?? [])
          setDiffSummaryError(null)
        } else {
          setDiffSummary([])
          setDiffSummaryError(result.error ?? 'Failed to load changed files')
        }
      } catch (error) {
        if (!cancelled) {
          setDiffSummary([])
          setDiffSummaryError(
            error instanceof Error ? error.message : 'Failed to load changed files'
          )
        }
      } finally {
        if (!cancelled) {
          setDiffSummaryLoading(false)
        }
      }
    }

    loadDiffSummary()

    const cleanup = gitApi.onStatusChanged((event) => {
      if (event.worktreePath === resolvedWorktree.path) {
        void loadDiffSummary()
      }
    })

    return () => {
      cancelled = true
      cleanup()
    }
  }, [dualPane, resolvedWorktree?.path, resolvedBaseBranch])

  const toggleMode = useCallback(() => {
    setFollowUpMode((prev) =>
      prev === 'build' ? 'plan' : prev === 'super-build' ? 'super-plan' : 'build'
    )
  }, [])

  const toggleSuperMode = useCallback(() => {
    setFollowUpMode((prev) => toggleSuper(prev) as FollowUpMode)
  }, [])

  // Tab key toggles mode, Shift+Tab toggles super.
  // Claude CLI sessions manage plan/build inside the terminal — leave
  // Tab/Shift+Tab alone so the embedded terminal receives them.
  useEffect(() => {
    if (isClaudeCliSession) return
    const handler = (e: KeyboardEvent): void => {
      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        // Only intercept when the modal is focused
        const modal = document.querySelector('[data-testid="kanban-ticket-modal"]')
        if (modal?.contains(document.activeElement)) {
          e.preventDefault()
          e.stopImmediatePropagation()
          if (e.shiftKey) {
            toggleSuperMode()
          } else {
            toggleMode()
          }
        }
      }
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [isClaudeCliSession, toggleMode, toggleSuperMode])

  // ── Send followup ─────────────────────────────────────────────────
  const handleSendFollowup = useCallback(async () => {
    if (
      (!followUpText.trim() && attachments.length === 0) ||
      !ticket.current_session_id ||
      isSending
    )
      return
    setIsSending(true)

    try {
      await sendTicketFollowupAndClose({
        ticket,
        prompt: followUpText.trim(),
        mode: followUpMode,
        attachments,
        moveTicket,
        updateTicket,
        onClose
      })
    } catch (err) {
      console.error('[KanbanTicketModal] handleSendFollowup failed:', err)
      const reason = err instanceof Error ? err.message : String(err)
      toast.error(`Failed to move ticket: ${reason}`)
    } finally {
      setIsSending(false)
      setAttachments([])
    }
  }, [
    followUpText,
    followUpMode,
    ticket,
    isSending,
    moveTicket,
    updateTicket,
    onClose,
    attachments
  ])

  // ── Move to Done ──────────────────────────────────────────────────
  const handleMoveToDone = useCallback(async () => {
    // The wait for origin leaves the rest of the modal live: a newer move of the ticket wins
    const movedSinceClick = (): boolean => {
      const current = useKanbanStore
        .getState()
        .tickets.get(ticket.project_id)
        ?.find((t) => t.id === ticket.id)
      return !!current && current.column !== ticket.column
    }
    // Merge-on-done: intercept for feature-branch worktrees
    if (ticket.worktree_id) {
      try {
        const worktree = await dbApi.worktree.get<Worktree>(ticket.worktree_id)
        // Archived/deleted worktrees skip the merge flow — plain move below
        if (worktree && worktree.status === 'active') {
          const defaultWorktrees = await dbApi.worktree.getActiveByProject<Worktree>(
            ticket.project_id
          )
          const defaultWt = defaultWorktrees.find((w) => w.is_default)
          const resolvedBaseBranch = worktree.base_branch ?? defaultWt?.branch_name

          if (resolvedBaseBranch && worktree.branch_name !== resolvedBaseBranch) {
            // The merge dialog's checks are the first ones on this path. Without a worktree on
            // the base branch it skips them and the merge: nothing there reads the base branch.
            if (defaultWorktrees.some((w) => w.branch_name === resolvedBaseBranch)) {
              await pullBaseBranches([
                {
                  projectId: ticket.project_id,
                  worktreePath: worktree.path,
                  branch: resolvedBaseBranch
                }
              ])
              if (movedSinceClick()) return
            }
            const kanbanStore = useKanbanStore.getState()
            const doneTickets = kanbanStore.getTicketsByColumn(ticket.project_id, 'done')
            const sortOrder = kanbanStore.computeSortOrder(doneTickets, doneTickets.length)
            kanbanStore.setPendingDoneMove({
              ticketId: ticket.id,
              projectId: ticket.project_id,
              sortOrder,
              targetColumn: 'done'
            })
            return
          }
        }
      } catch {
        // Fall through to normal move on error
      }
    } else if (ticket.current_session_id) {
      // Connection tickets have no worktree_id — queue the merge flow once
      // per member worktree, mirroring the board drop path. Every member gets
      // the archive/keep step (already-merged members are queued too, so the
      // prompt still shows and "Archive all" can take the clean ones at once).
      try {
        const connectionId = await resolveTicketConnectionId(ticket.current_session_id)
        if (connectionId) {
          const mergeQueue = await buildConnectionMergeQueue(connectionId, {
            includeAlreadyMerged: true
          })
          if (movedSinceClick()) return
          if (mergeQueue.length > 0) {
            const [firstTarget, ...restTargets] = mergeQueue
            const kanbanStore = useKanbanStore.getState()
            const doneTickets = kanbanStore.getTicketsByColumn(ticket.project_id, 'done')
            const sortOrder = kanbanStore.computeSortOrder(doneTickets, doneTickets.length)
            kanbanStore.setPendingDoneMove({
              ticketId: ticket.id,
              projectId: ticket.project_id,
              sortOrder,
              targetColumn: 'done',
              worktreeId: firstTarget.worktreeId,
              worktreeProjectId: firstTarget.projectId,
              remainingWorktrees: restTargets,
              offerArchive: true
            })
            return
          }
        }
      } catch {
        // Fall through to normal move on error
      }
    } else if (documentRunIdOf(ticket)) {
      // The ticket of a connection document run has neither worktree nor session: its
      // integration branches live in the run's instance, one worktree per member. Queue
      // the per-member merge flow like the board drop does (archive/keep step for each,
      // already-merged members included so the prompt still shows when coming from
      // Review/Merged). Done means merged for it, so an unverifiable queue stops the move.
      const runId = documentRunIdOf(ticket) as string
      try {
        let run: Pick<DocumentRun, 'integration_connection_id'> | undefined =
          useDocumentFlowStore.getState().runsById[runId]?.run
        if (!run) run = (await documentFlowApi.get(runId))?.run
        if (run?.integration_connection_id) {
          const kanbanStore = useKanbanStore.getState()
          const doneTickets = kanbanStore.getTicketsByColumn(ticket.project_id, 'done')
          const queued = await queueConnectionRunMerge({
            connectionId: run.integration_connection_id,
            ticketId: ticket.id,
            projectId: ticket.project_id,
            targetColumn: 'done',
            sortOrder: kanbanStore.computeSortOrder(doneTickets, doneTickets.length),
            archivePromptOnly: ticket.column === 'review' || ticket.column === 'merged'
          })
          if (queued) return
        }
        // No instance (a git run, or a deleted one) or nothing left to merge — plain move
      } catch (err) {
        toast.warning(
          `Could not verify merge status: ${err instanceof Error ? err.message : String(err)}`
        )
        return
      }
    }

    // Original logic
    if (movedSinceClick()) return
    try {
      const kanbanStore = useKanbanStore.getState()
      const doneTickets = kanbanStore.getTicketsByColumn(ticket.project_id, 'done')
      const sortOrder = kanbanStore.computeSortOrder(doneTickets, doneTickets.length)
      await moveTicket(ticket.id, ticket.project_id, 'done', sortOrder, { interactive: true })
      toast.success('Ticket moved to Done')
    } catch {
      toast.error('Failed to move ticket')
    }
  }, [ticket, moveTicket])

  return (
    <div ref={dropZoneRef} className="relative contents">
      <DialogHeader>
        <div className="flex items-center justify-between">
          <DialogTitle className="flex items-center gap-2">
            <TicketKeyBadge ticket={ticket} variant="modal" />
            {dualPane ? 'Review' : ticket.title}
          </DialogTitle>
          <div className="flex items-center gap-2">
            {lifecycle.hasAttachedPR && lifecycle.attachedPR && (
              <button
                onClick={() => lifecycle.openPRInBrowser()}
                className="inline-flex items-center gap-1 rounded-full bg-muted/40 px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-muted/60 transition-colors"
              >
                {lifecycle.forge === 'gitlab' ? (
                  <Gitlab className="h-3 w-3" />
                ) : (
                  <Github className="h-3 w-3" />
                )}
                #{lifecycle.attachedPR.number}
              </button>
            )}
            <JumpToSessionButton ticket={ticket} onClose={onClose} />
          </div>
        </div>
        <DialogDescription>Review the session output and provide followup.</DialogDescription>
      </DialogHeader>

      {!dualPane && (
        <div
          data-testid="review-content"
          className="flex-1 min-h-0 overflow-y-auto rounded-md border border-border/60 bg-muted/20 p-4 space-y-3"
        >
          {reviewDescription ? (
            <div className="prose prose-sm dark:prose-invert max-w-none">
              <MarkdownRenderer content={reviewDescription} />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">Session completed.</p>
          )}
          <TicketGoalSection ticket={ticket} />
          <p data-testid="review-session-notice" className="text-xs text-muted-foreground/80">
            View the full session conversation by clicking &quot;Jump to session&quot; above.
          </p>
        </div>
      )}

      {dualPane && (
        <ReviewTicketDiffSummary
          baseBranch={resolvedBaseBranch}
          files={diffSummary}
          loading={diffSummaryLoading}
          error={diffSummaryError}
        />
      )}

      {/* Followup input area */}
      <FollowupInput
        text={followUpText}
        onTextChange={setFollowUpText}
        attachments={attachments}
        onAttach={handleAttach}
        onRemoveAttachment={handleRemoveAttachment}
        followUpMode={followUpMode}
        onToggleMode={toggleMode}
        onSend={handleSendFollowup}
        isSending={isSending}
        placeholder="Provide followup instructions... (Enter to send)"
        testIdPrefix="review"
        hideModeToggle={isClaudeCliSession}
        textareaRef={textareaRef}
      />

      {/* Drag-and-drop overlay */}
      {isDragging && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm rounded-lg border-2 border-dashed border-ring">
          <div className="flex flex-col items-center gap-2 text-muted-foreground">
            <Upload className="h-8 w-8" />
            <span className="text-sm font-medium">Drop files here</span>
          </div>
        </div>
      )}

      <DialogFooter className="flex-shrink-0 flex-wrap gap-y-2">
        <Button type="button" variant="outline" data-testid="review-cancel-btn" onClick={onClose}>
          Cancel
        </Button>
        <TicketRunButton state={runScriptState} testId="review-run-btn" />
        {ticket.worktree_id && (
          <Button
            type="button"
            variant="outline"
            className="gap-1.5"
            disabled={lifecycleLoading}
            onClick={() => pinAndActivateSession(() => lifecycle.createCodeReview())}
          >
            <FileSearch className="h-3.5 w-3.5" />
            Review
          </Button>
        )}
        {ticket.worktree_id &&
          lifecycle.supportsPR &&
          !lifecycle.hasAttachedPR &&
          (isCreatingPR ? (
            <Button type="button" variant="outline" className="gap-1.5" disabled>
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Creating PR...
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              className="gap-1.5"
              disabled={lifecycleLoading}
              onClick={() => {
                const worktreePath = findWorktreePathById(ticket.worktree_id!)
                if (worktreePath) {
                  useGitStore.getState().setCreatePRModalOpen(true, {
                    worktreeId: ticket.worktree_id!,
                    worktreePath
                  })
                } else {
                  toast.error('Could not find worktree path')
                }
              }}
            >
              <GitPullRequest className="h-3.5 w-3.5" />
              Create PR
            </Button>
          ))}
        {ticket.worktree_id &&
          lifecycle.supportsPR &&
          lifecycle.hasAttachedPR &&
          lifecycle.prLiveState?.state !== 'MERGED' &&
          lifecycle.prLiveState?.state !== 'CLOSED' && (
            <Button
              type="button"
              variant="outline"
              className="gap-1.5 bg-emerald-600/10 border-emerald-500/30 text-emerald-500 hover:bg-emerald-600/20"
              onClick={() => lifecycle.mergePR()}
              disabled={lifecycle.isMergingPR}
            >
              {lifecycle.isMergingPR ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <GitMerge className="h-3.5 w-3.5" />
              )}
              {lifecycle.isMergingPR ? 'Merging...' : 'Merge PR'}
            </Button>
          )}
        <Button
          type="button"
          data-testid="review-move-done-btn"
          variant="outline"
          onClick={handleMoveToDone}
        >
          Move to Done
        </Button>
        <Button
          type="button"
          data-testid="review-send-followup-btn"
          disabled={(!followUpText.trim() && attachments.length === 0) || isSending}
          onClick={handleSendFollowup}
          className={cn(
            'gap-1.5',
            followUpMode === 'build'
              ? 'bg-blue-600 hover:bg-blue-700 text-white'
              : 'bg-violet-600 hover:bg-violet-700 text-white'
          )}
        >
          <Send className="h-3.5 w-3.5" />
          {isSending ? 'Sending...' : 'Send'}
        </Button>
      </DialogFooter>
    </div>
  )
}

// ════════════════════════════════════════════════════════════════════
// ERROR MODE
// ════════════════════════════════════════════════════════════════════

function ErrorModeContent({
  ticket,
  onClose,
  dualPane = false,
  runScriptState
}: {
  ticket: KanbanTicket
  onClose: () => void
  dualPane?: boolean
  runScriptState: TicketRunScriptState
}) {
  const [followUpText, setFollowUpText] = useState('')
  const [followUpMode, setFollowUpMode] = useState<FollowUpMode>('build')
  const [isSending, setIsSending] = useState(false)
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const updateTicket = useKanbanStore((s) => s.updateTicket)
  const dropZoneRef = useRef<HTMLDivElement>(null)

  // Look up session status entry for error details
  const sessionStatusEntry = useWorktreeStatusStore(
    useCallback(
      (state) => {
        if (!ticket.current_session_id) return null
        return state.sessionStatuses[ticket.current_session_id] ?? null
      },
      [ticket.current_session_id]
    )
  )

  const handleAttach = useCallback((file: AttachmentInput) => {
    setAttachments((prev) => {
      if (prev.length >= MAX_ATTACHMENTS) {
        toast.warning(`Maximum ${MAX_ATTACHMENTS} attachments reached`)
        return prev
      }
      return [...prev, { id: crypto.randomUUID(), ...file }]
    })
  }, [])

  const handleRemoveAttachment = useCallback((id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id))
  }, [])

  const handleDropFiles = useCallback(
    (files: FileList) => {
      for (const file of Array.from(files)) {
        if (attachments.length >= MAX_ATTACHMENTS) {
          toast.warning(`Maximum ${MAX_ATTACHMENTS} attachments reached`)
          break
        }
        if (isImageMime(file.type)) {
          const reader = new FileReader()
          reader.onload = () => {
            handleAttach({
              kind: 'data',
              name: file.name,
              mime: file.type,
              dataUrl: reader.result as string
            })
          }
          reader.readAsDataURL(file)
        } else {
          handleAttach({
            kind: 'path',
            name: file.name,
            mime: file.type || 'application/octet-stream',
            filePath: fileApi.getPathForFile(file)
          })
        }
      }
    },
    [handleAttach, attachments.length]
  )

  const { isDragging } = useDropZone({ onDrop: handleDropFiles, containerRef: dropZoneRef })

  const toggleMode = useCallback(() => {
    setFollowUpMode((prev) =>
      prev === 'build' ? 'plan' : prev === 'super-build' ? 'super-plan' : 'build'
    )
  }, [])

  const toggleSuperMode = useCallback(() => {
    setFollowUpMode((prev) => toggleSuper(prev) as FollowUpMode)
  }, [])

  // Tab key toggles mode, Shift+Tab toggles super
  useEffect(() => {
    const handler = (e: KeyboardEvent): void => {
      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const modal = document.querySelector('[data-testid="kanban-ticket-modal"]')
        if (modal?.contains(document.activeElement)) {
          e.preventDefault()
          e.stopImmediatePropagation()
          if (e.shiftKey) {
            toggleSuperMode()
          } else {
            toggleMode()
          }
        }
      }
    }
    window.addEventListener('keydown', handler, true)
    return () => window.removeEventListener('keydown', handler, true)
  }, [toggleMode, toggleSuperMode])

  // ── Send followup for error retry ─────────────────────────────────
  const handleSendFollowup = useCallback(async () => {
    if (
      (!followUpText.trim() && attachments.length === 0) ||
      !ticket.current_session_id ||
      isSending
    )
      return
    setIsSending(true)

    try {
      await sendFollowupToSession({
        sessionId: ticket.current_session_id,
        prompt: followUpText.trim(),
        followUpMode,
        ticketId: ticket.id,
        attachments
      })

      await updateTicket(ticket.id, ticket.project_id, { mode: followUpMode, plan_ready: false })
      toast.success('Retry sent')
      onClose()
    } catch {
      toast.error('Failed to send retry')
      // Reset session status so the kanban card stops showing a progress bar
      if (ticket.current_session_id) {
        useWorktreeStatusStore.getState().clearSessionStatus(ticket.current_session_id)
      }
    } finally {
      setIsSending(false)
      setAttachments([])
    }
  }, [followUpText, followUpMode, ticket, isSending, updateTicket, onClose, attachments])

  // ── Bare "continue" nudge (same path as the card's Continue button) ──
  const handleContinue = useCallback(async () => {
    if (!ticket.current_session_id || isSending) return
    setIsSending(true)
    try {
      const sent = await continueTicketSession(ticket)
      if (sent) onClose()
    } finally {
      setIsSending(false)
    }
  }, [ticket, isSending, onClose])

  return (
    <div ref={dropZoneRef} className="relative contents">
      <DialogHeader>
        <div className="flex items-center justify-between">
          <DialogTitle className="flex items-center gap-2">
            <TicketKeyBadge ticket={ticket} variant="modal" />
            {!dualPane && ticket.title}
            <span className="inline-flex items-center gap-1 rounded-full bg-red-500/10 border border-red-500/30 px-2 py-0.5 text-[11px] font-medium text-red-500">
              <AlertCircle className="h-3 w-3" />
              Error
            </span>
          </DialogTitle>
          <JumpToSessionButton ticket={ticket} onClose={onClose} />
        </div>
        <DialogDescription>
          The session encountered an error. Send a followup to retry or correct.
        </DialogDescription>
      </DialogHeader>

      <div
        data-testid="error-info"
        className="rounded-md border border-red-500/30 bg-red-500/5 p-4 text-sm text-red-400 space-y-1"
      >
        <p>
          The linked session reported an error. You can send a followup message to retry or provide
          corrections.
        </p>
        {sessionStatusEntry && (
          <p className="text-xs text-red-400/70" data-testid="error-status-detail">
            Status: {sessionStatusEntry.status}
            {sessionStatusEntry.word ? ` - ${sessionStatusEntry.word}` : ''}
            {sessionStatusEntry.durationMs
              ? ` (${Math.round(sessionStatusEntry.durationMs / 1000)}s ago)`
              : ''}
          </p>
        )}
        <p className="text-xs text-red-400/70">
          Session: {ticket.current_session_id}
          {' \u2014 use "Jump to session" for full details.'}
        </p>
      </div>

      {/* Followup input */}
      <FollowupInput
        text={followUpText}
        onTextChange={setFollowUpText}
        attachments={attachments}
        onAttach={handleAttach}
        onRemoveAttachment={handleRemoveAttachment}
        followUpMode={followUpMode}
        onToggleMode={toggleMode}
        onSend={handleSendFollowup}
        isSending={isSending}
        placeholder="Describe the fix or retry instructions... (Enter to send)"
        testIdPrefix="error"
      />

      {/* Drag-and-drop overlay */}
      {isDragging && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm rounded-lg border-2 border-dashed border-ring">
          <div className="flex flex-col items-center gap-2 text-muted-foreground">
            <Upload className="h-8 w-8" />
            <span className="text-sm font-medium">Drop files here</span>
          </div>
        </div>
      )}

      <DialogFooter>
        <TicketRunButton state={runScriptState} testId="error-run-btn" />
        <Button type="button" variant="outline" data-testid="error-cancel-btn" onClick={onClose}>
          Cancel
        </Button>
        <Button
          type="button"
          variant="outline"
          data-testid="error-continue-btn"
          disabled={!ticket.current_session_id || isSending}
          onClick={handleContinue}
          className="gap-1.5"
        >
          <Play className="h-3.5 w-3.5" />
          Continue
        </Button>
        <Button
          type="button"
          data-testid="error-send-followup-btn"
          disabled={(!followUpText.trim() && attachments.length === 0) || isSending}
          onClick={handleSendFollowup}
          className={cn(
            'gap-1.5',
            followUpMode === 'build'
              ? 'bg-blue-600 hover:bg-blue-700 text-white'
              : 'bg-violet-600 hover:bg-violet-700 text-white'
          )}
        >
          <Send className="h-3.5 w-3.5" />
          {isSending ? 'Sending...' : 'Send'}
        </Button>
      </DialogFooter>
    </div>
  )
}

// ════════════════════════════════════════════════════════════════════
// QUESTION MODE
// ════════════════════════════════════════════════════════════════════

function QuestionModeContent({
  ticket,
  onClose,
  activeQuestion,
  dualPane = false,
  runScriptState
}: {
  ticket: KanbanTicket
  onClose: () => void
  activeQuestion: QuestionRequest
  dualPane?: boolean
  runScriptState: TicketRunScriptState
}) {
  const handleReply = useCallback(
    async (requestId: string, answers: string[][]) => {
      try {
        let questionPath: string | null = null
        if (ticket.worktree_id) {
          questionPath = findWorktreePathById(ticket.worktree_id)
        } else if (ticket.current_session_id) {
          questionPath = (await findSessionById(ticket.current_session_id))?.workingPath ?? null
        }
        unwrapEnvelope(
          await opencodeApi.questionReply(requestId, answers, questionPath || undefined)
        )
        // Optimistically set session back to working so the progress bar resumes immediately
        if (ticket.current_session_id) {
          useWorktreeStatusStore
            .getState()
            .setSessionStatus(
              ticket.current_session_id,
              isPlanLike(ticket.mode) ? 'planning' : 'working'
            )
        }
        onClose()
      } catch (err) {
        console.error('Failed to send answer:', err)
        toast.error('Failed to send answer')
      }
    },
    [ticket.worktree_id, ticket.current_session_id, ticket.mode, onClose]
  )

  const handleReject = useCallback(
    async (requestId: string) => {
      try {
        let questionPath: string | null = null
        if (ticket.worktree_id) {
          questionPath = findWorktreePathById(ticket.worktree_id)
        } else if (ticket.current_session_id) {
          questionPath = (await findSessionById(ticket.current_session_id))?.workingPath ?? null
        }
        unwrapEnvelope(await opencodeApi.questionReject(requestId, questionPath || undefined))
        // Optimistically set session back to working so the progress bar resumes immediately
        if (ticket.current_session_id) {
          useWorktreeStatusStore
            .getState()
            .setSessionStatus(
              ticket.current_session_id,
              isPlanLike(ticket.mode) ? 'planning' : 'working'
            )
        }
        onClose()
      } catch (err) {
        console.error('Failed to dismiss question:', err)
        toast.error('Failed to dismiss question')
      }
    },
    [ticket.worktree_id, ticket.current_session_id, ticket.mode, onClose]
  )

  return (
    <>
      <DialogHeader>
        <div className="flex items-center justify-between">
          <DialogTitle className="flex items-center gap-2">Question from Agent</DialogTitle>
          <div className="flex items-center gap-2">
            <TicketRunButton
              state={runScriptState}
              testId="question-run-btn"
              className="h-7 px-2 text-xs"
            />
            <JumpToSessionButton ticket={ticket} onClose={onClose} />
          </div>
        </div>
        <DialogDescription className="flex items-center gap-2">
          <TicketKeyBadge ticket={ticket} variant="modal" />
          {dualPane ? 'An agent question needs your attention.' : ticket.title}
        </DialogDescription>
      </DialogHeader>
      <QuestionPrompt
        key={activeQuestion.id}
        request={activeQuestion}
        onReply={handleReply}
        onReject={handleReject}
      />
    </>
  )
}

// ════════════════════════════════════════════════════════════════════
// JUMP TO SESSION BUTTON
// ════════════════════════════════════════════════════════════════════

function JumpToSessionButton({
  ticket,
  onClose,
  label = 'Jump to session',
  testId = 'jump-to-session-btn'
}: {
  ticket: KanbanTicket
  onClose: () => void
  label?: string
  testId?: string
}) {
  const handleJump = useCallback(async () => {
    const sessionId = ticket.current_session_id
    if (!sessionId) return

    // Leave the board and the pinned board — going to a session always means
    // the session takes the main pane, regardless of which board was showing.
    leaveBoardViews()

    // Select the ticket's worktree and sync session store
    if (ticket.worktree_id) {
      useWorktreeStore.getState().selectWorktree(ticket.worktree_id)
      useSessionStore.getState().setActiveWorktree(ticket.worktree_id)
    }

    // Claim the session synchronously BEFORE any await: if the modal unmounts
    // while the reopen below is in flight (user dismisses it), the release
    // cleanup must already see this session as active and skip its PTY destroy.
    const sessionStore = useSessionStore.getState()
    sessionStore.setActiveSession(sessionId)

    // Jumping to a done-closed session reopens it: restore its tab and flip
    // it back to active so the modal-release cleanup doesn't kill the very
    // terminal being navigated to. closeSession drops the session from the
    // store maps, so the in-memory lookup can miss — fall back to the DB row.
    // Connection-backed sessions (ticket.worktree_id null) live under their
    // connection: MainPane only scopes connection sessions under the selected
    // connection, so select it (as the card's "go to session" does) or the jump
    // would target an id MainPane cannot resolve.
    try {
      const record =
        sessionStore.getSessionById(sessionId) ?? (await dbApi.session.get<Session>(sessionId))
      const connectionId = ticket.worktree_id ? null : (record?.connection_id ?? null)
      if (connectionId) {
        useConnectionStore.getState().selectConnection(connectionId)
        sessionStore.setActiveConnection(connectionId)
        // setActiveConnection restores that connection's last active tab —
        // re-claim the session we are jumping to.
        sessionStore.setActiveSession(sessionId)
      }
      if (record?.status === 'completed') {
        if (ticket.worktree_id) {
          await sessionStore.reopenSession(sessionId, ticket.worktree_id)
        } else if (connectionId) {
          await sessionStore.reopenConnectionSession(sessionId, connectionId)
        }
      }
    } catch {
      // Best-effort — worst case the jump lands on a tab-less session
    }

    onClose()
  }, [ticket.current_session_id, ticket.worktree_id, onClose])

  if (!ticket.current_session_id) return null

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      data-testid={testId}
      className="gap-1 text-xs text-muted-foreground hover:text-foreground"
      onClick={handleJump}
    >
      <ExternalLink className="h-3.5 w-3.5" />
      {label}
    </Button>
  )
}
