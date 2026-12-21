import { memo, useCallback, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import {
  Paperclip,
  AlertCircle,
  AlertTriangle,
  Trash2,
  Archive,
  Copy,
  ArchiveRestore,
  GitBranch,
  GitMerge,
  ExternalLink,
  X,
  FileClock,
  FileText,
  Eraser,
  Pin,
  PinOff,
  RefreshCw,
  GitPullRequest,
  Loader2,
  Sparkles,
  Lock,
  Link2,
  Plus,
  StickyNote,
  Send,
  Check,
  Pause,
  Play,
  ChevronDown,
  Hammer,
  Map as MapIcon,
  MessageCircleQuestion,
  FolderInput,
  FastForward,
  RadioTower,
  Unplug,
  SquareTerminal,
  Terminal as TerminalIcon,
  Radar,
  Bot,
  Star,
  Hourglass,
  CheckCheck,
  Pencil,
  RotateCw,
  ScrollText
} from 'lucide-react'
import { CheckeredFlagIcon } from './CheckeredFlagIcon'
import { EliteDragonIcon, type EliteDragonLook } from './EliteDragonIcon'
import { HighlightedText } from './HighlightedText'
import { ticketPillBaseClass, ticketPillClass } from './pill'
import { TicketModelBadge } from './TicketModelBadge'
import { TicketKeyBadge } from './TicketKeyBadge'
import { TicketPermissionGutter } from './TicketPermissionGutter'
import { TicketBasePullLedger } from './TicketBasePullLedger'
import { PROJECT_TAG_COLORS } from './project-tag-colors'
import { ticketPermissionKindOf, type TicketPermissionKind } from './ticket-permission'
import { UpdateStatusModal } from './UpdateStatusModal'
import { RemoteTerminalDialog } from './RemoteTerminalDialog'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { NoteEditorModal } from './NoteEditorModal'
import { TicketLabelRow } from './TicketLabelChip'
import { TicketLabelsSubmenu } from './TicketLabelsMenuItems'
import { useTicketLabelSession } from './useTicketLabelSession'
import { MoveToProjectModal } from './MoveToProjectModal'
import { cn } from '@/lib/utils'
import { describeAwaitingCompletion } from '@/lib/awaiting-completion'
import { visibleTicketTitle } from '@/lib/ticket-key-display'
import { isTicketLinkedToSidebarTarget } from '@/lib/sidebar-hover-highlight'
import { useSidebarHoverStore } from '@/stores/useSidebarHoverStore'
import { extractSnippet, normalizeSearchText, stripMarkdown } from '@/lib/board-search'
import { unwrapEnvelope } from '@/lib/ipc-envelope'
import { opencodeApi } from '@/api/opencode-api'
import { remoteLaunchApi } from '@/api/remote-launch-api'
import { useRemoteLaunchStore } from '@/stores/useRemoteLaunchStore'
import { systemApi } from '@/api/system-api'
import { ProviderIcon, getProviderLabel } from '@/components/ui/provider-icon'
import { toast } from '@/lib/toast'
import { holdTicketBasePull, pullTicketBase, ticketBasePullKey } from '@/lib/ticket-base-pull'
import { continueTicketSession } from '@/lib/session-followup'
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuLabel,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuSubContent,
  ContextMenuRadioGroup,
  ContextMenuRadioItem
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem
} from '@/components/ui/dropdown-menu'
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
  WorktreePickerModal,
  quickLaunchTicket,
  quickLaunchTicketOnConnection
} from '@/components/kanban/WorktreePickerModal'
import { useRightButtonDrag } from '@/components/kanban/useRightButtonDrag'
import { buildQuickLaunchGhostChip } from '@/components/kanban/quickLaunchGhostChip'
import {
  buildArchiveOverrideGhostChip,
  useArchiveOverrideDrag
} from '@/components/kanban/useArchiveOverrideDrag'
import {
  dropRunTicketArchiveOverride,
  isRunArchiveOverrideColumn,
  runArchiveOverrideTargets
} from '@/lib/document-flow/run-archive-override'
import { Popover, PopoverAnchor } from '@/components/ui/popover'
import { AttachPRPopover } from '@/components/kanban/AttachPRPopover'
import { useGitStore } from '@/stores/useGitStore'
import { IndeterminateProgressBar } from '@/components/sessions/IndeterminateProgressBar'
import { PulseAnimation } from '@/components/worktrees/PulseAnimation'
import { useSessionStore } from '@/stores/useSessionStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'
import { parseTicketKey, setKanbanDragData, ticketKey, ticketTransitionTime, useKanbanStore } from '@/stores/useKanbanStore'
import type { TicketKey } from '@/stores/useKanbanStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { isBlockerSatisfied } from '@/lib/blocker-utils'
import { findBaseInstanceConnection, isBaseInstance } from '@/lib/connection-project'
import { setProjectBasePinned } from '@/lib/auto-pin'
import { leaveBoardViews } from '@/lib/board-navigation'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useProjectStore } from '@/stores/useProjectStore'
import { useProjectIconUrl } from '@/components/projects/LanguageIcon'
import { ConnectionProjectTicketTag } from './ConnectionProjectTicketTag'
import { TicketConnectionTag } from './TicketConnectionTag'
import { useScriptStore } from '@/stores/useScriptStore'
import { useWorktreeStatusStore } from '@/stores/useWorktreeStatusStore'
import { useShellCommandRunStore } from '@/stores/useShellCommandRunStore'
import { ticketLaunchLabel, useTicketLaunchStore } from '@/stores/useTicketLaunchStore'
import { useQuestionStore } from '@/stores/useQuestionStore'
import { usePermissionStore } from '@/stores/usePermissionStore'
import { useCommandApprovalStore } from '@/stores/useCommandApprovalStore'
import { usePinnedStore } from '@/stores/usePinnedStore'
import { useFavoriteTicketsStore } from '@/stores/useFavoriteTicketsStore'
import { useFileViewerStore } from '@/stores/useFileViewerStore'
import { useTelegramStore } from '@/stores/useTelegramStore'
import { useSessionTimer } from '@/hooks/useSessionTimer'
import { useSessionTokenDelta } from '@/hooks/useSessionTokenDelta'
import { useConflictFixFlow } from '@/hooks/useConflictFixFlow'
import { useTicketRemoteLaunch } from '@/hooks/useTicketRemoteLaunch'
import { useTicketConnectionId } from '@/hooks/useTicketConnectionId'
import { formatTokenCount, formatTransitionAge } from '@/lib/format-utils'
import { useTimerTickStore } from '@/stores/useTimerTickStore'
import { canToggleAutoApprovePlan } from '@/lib/plan-auto-approve'
import { isAgentCli } from '@shared/types/agent-sdk'
import { documentRunIdOf } from '@shared/document-flow/run-ticket'
import {
  addingTicketsResumesRun,
  canAddTicketsToRun,
  runKindLabel
} from '@shared/document-flow/ticket-runs'
import {
  integrationCheckoutGone,
  orchestratorLaunchRefusal
} from '@/lib/document-flow/ticket-run-membership'
import { TicketOrchestratorSubmenu } from './TicketOrchestratorMenu'
import { hasMergedRunItems } from '@/lib/document-flow/run-merged-children'
// Deleting the ticket of a run that has tickets on the board asks whether those go with it
import {
  deleteRunWithTickets,
  describeRunTicketsDeletion,
  runTicketsDeleteLabels,
  runTicketsOnBoard
} from '@/lib/document-flow/delete-run-tickets'
import { useRunMergedChildrenStore } from '@/stores/useRunMergedChildrenStore'
// "New PRD → orchestrator ticket…" (lib/prd-flow): the card of the ticket whose session writes
// the PRD and then the tasks document wears the flow's pill, with "Retry" beside it once the
// flow stopped, and offers "Retry PRD flow" and "Cancel PRD flow" in its menu.
import { TicketPrdFlowMenuItems } from './TicketPrdFlowMenu'
import { prdFlowPill } from '@/components/prd-flow/prd-flow-pill'
import { retryPrdFlow } from '@/lib/prd-flow/actions'
import { launchSavedPrdFlowDraft, useLivePrdFlowDraft } from '@/lib/prd-flow/draft'
import { usePrdFlowStore, useTicketPrdFlow } from '@/stores/usePrdFlowStore'
import { useRunCheckouts } from './useRunCheckouts'
import { copyTicketLabelsForNewTicket, ticketLabelsOf } from '@shared/lib/ticket-labels'
import { ticketShortcutTagOf } from '@shared/lib/ticket-shortcut-tag'
import { DocumentRunTicketBody } from '@/components/document-flow/DocumentRunTicketBody'
import { DocumentRunPRLinks } from '@/components/document-flow/DocumentRunPRActions'
import { DocumentRunChildren } from '@/components/document-flow/DocumentRunChildren'
import { DocumentRunSpawnedSessions } from '@/components/document-flow/DocumentRunSpawnedSessions'
import { useDocumentRunPRs } from '@/components/document-flow/useDocumentRunPRs'
import {
  documentRunTicketToneClass,
  useDocumentRunTicket
} from '@/components/document-flow/useDocumentRunTicket'
import { isUnlaunchedCardPhase, tonePillClass } from '@/components/document-flow/document-flow-ui'
import { isActiveRunStatus } from '@/components/document-flow/document-flow-ui'
import { useDocumentFlowStore } from '@/stores/useDocumentFlowStore'
import {
  EDITING_DOCUMENT_LABEL,
  DOCUMENT_EDIT_QUEUED_LABEL,
  WORKTREE_CLEANING_LABEL,
  WORKTREE_CLEAN_QUEUED_LABEL,
  describeDocumentEditQueue,
  describeWorktreeClean,
  isQueuedForDocumentUpdate,
  isQueuedForRunMerge,
  isResolvingRunConflicts,
  runDocumentEditStatus,
  ticketWorktreeCleanState
} from '@/components/document-flow/document-flow-ui'
import { projectApi } from '@/api/project-api'
import { terminalApi } from '@/api/terminal-api'
import {
  SHELL_COMMAND_TICKET_PROVIDER,
  shellCommandIdOfTicket,
  type ProjectShellCommand
} from '@shared/lib/shell-commands'
import { resolveTicketShellCommandId, startShellCommandTicket } from '@/lib/shell-command-ticket'
import {
  getRunnableShellCommands,
  renderShellCommandMenuItems,
  runShellCommandFromMenu
} from '@/components/shell-commands/ShellCommandMenuItems'
import { dbApi } from '@/api/db-api'
import type { KanbanTicket, TicketMark } from '../../../../main/db/types'

/** Deterministic color for a project within a connection's project list. */
function getProjectColor(projectId: string, connectionProjectIds: string[]): string {
  const idx = connectionProjectIds.indexOf(projectId)
  if (idx === -1) return PROJECT_TAG_COLORS[0]
  return PROJECT_TAG_COLORS[idx % PROJECT_TAG_COLORS.length]
}

const EMPTY_ARRAY: readonly never[] = []

interface KanbanTicketCardProps {
  ticket: KanbanTicket
  /** Position index within the column (used for drag transfer data) */
  index?: number
  /** Whether this ticket is archived (shown in archived section) */
  isArchived?: boolean
  /** When viewing a connection board, the connection ID for project tag + jump-to-session */
  connectionId?: string
  /** When viewing the pinned board (multi-project), show project tags */
  isPinnedMode?: boolean
  /** Renderer-only identity for duplicate markdown card occurrences. */
  cardIdentityKey?: TicketKey
}

function decorateArchiveOverrideGhost(ghost: HTMLElement): void {
  ghost.appendChild(buildArchiveOverrideGhostChip())
}

function decorateRightDragGhost(ghost: HTMLElement): void {
  ghost.appendChild(buildQuickLaunchGhostChip())
}

export const KanbanTicketCard = memo(function KanbanTicketCard({
  ticket,
  index = 0,
  isArchived = false,
  connectionId,
  isPinnedMode,
  cardIdentityKey
}: KanbanTicketCardProps) {
  const isMultiProjectMode = !!connectionId || !!isPinnedMode

  const [isDragging, setIsDragging] = useState(false)
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  // Deleting the ticket of a run: how many tickets of the run were on the board when the
  // confirmation opened. With any, it asks whether they are deleted too, and that answer is
  // the one in focus
  const [runTicketCount, setRunTicketCount] = useState(0)
  const deleteRunTicketsButtonRef = useRef<HTMLButtonElement>(null)
  const [showWorktreePicker, setShowWorktreePicker] = useState(false)
  const [showPreAssignPicker, setShowPreAssignPicker] = useState(false)
  const [showStatusUpdate, setShowStatusUpdate] = useState(false)
  const [showPRPicker, setShowPRPicker] = useState(false)
  const [showNoteEditor, setShowNoteEditor] = useState(false)
  const [showMoveToProject, setShowMoveToProject] = useState(false)
  const [remoteTerminalOpen, setRemoteTerminalOpen] = useState(false)
  const [showStopRemoteConfirm, setShowStopRemoteConfirm] = useState(false)
  const remoteLaunchInfo = useTicketRemoteLaunch(ticket)
  // The card only surfaces ACTIVE remote launches (badge, attach, stop) —
  // a stopped one renders like a plain ticket here.
  const activeRemoteLaunch =
    remoteLaunchInfo && !remoteLaunchInfo.stoppedAt ? remoteLaunchInfo : null
  const hasNote = !!ticket.note && ticket.note.trim().length > 0
  // Labels: display-only chips under the title (another Mac's older build sends none). The
  // Labels submenu remembers the one-offs unticked while the menu is open — that memory belongs
  // to the root context menu (see useTicketLabelSession) and is dropped when it closes.
  const ticketLabels = ticketLabelsOf(ticket)
  const {
    session: labelSession,
    menuOpen: isContextMenuOpen,
    onMenuOpenChange: handleLabelMenuOpenChange,
    closeMenu: closeContextMenu
  } = useTicketLabelSession({
    projectId: ticket.project_id,
    ticketId: ticket.id,
    labels: ticket.labels,
    enabled: true
  })
  // The ticket of a document run: a ticket like any other on the board (drag, merge on Done),
  // but it shows the run and opens the run dashboard; it has no session to launch or continue.
  const documentRunId = documentRunIdOf(ticket)
  // The pull of the project's base branch this card shows (⌘ + middle-click, or a right-click
  // with ⌥, ⌘ or Ctrl), if any
  const basePullKey = ticketBasePullKey(ticket)
  const isDocumentRunTicket = documentRunId !== null
  // The ticket's PRD flow: this app keeps it on this Mac, by the ticket's id.
  const prdFlow = useTicketPrdFlow(ticket.id)
  const prdPill = prdFlowPill(prdFlow)
  // The ticket's PRD flow that was saved for later: a draft that waits in To Do until the person
  // launches it.
  const ownPrdDraft = useLivePrdFlowDraft(ticket)
  const prdDraft = isArchived ? null : ownPrdDraft
  // Both wear the PRD look, so that the ticket reads as one from draft to orchestrator
  const isPrdTicket = prdFlow !== null || prdDraft !== null
  const documentRunView = useDocumentRunTicket(documentRunId, ticket.column)
  const documentRunToneClass = documentRunView ? documentRunTicketToneClass(documentRunView) : null
  // The PRs from the run's integration branch(es) into their base; nothing for a remote ticket
  const documentRunPRs = useDocumentRunPRs(documentRunId ?? '', ticket)
  // The document the run was made from: on the ticket row itself (so it is known even once the
  // run record is gone), else from the run for tickets created before it was stored there.
  const runSourcePath = useDocumentFlowStore((s) =>
    documentRunId ? (s.runsById[documentRunId]?.run.source_path ?? null) : null
  )
  // What the run is: an orchestrator made from board tickets, or a document run (also while its
  // record is not known: a record that is gone). The copy of its ticket says which; an
  // orchestrator has no document to open.
  const runSourceKind = useDocumentFlowStore((s) =>
    documentRunId ? (s.runsById[documentRunId]?.run.source_kind ?? null) : null
  )
  const isTicketRunTicket = runSourceKind === 'tickets'
  const runKind = runKindLabel(runSourceKind ? { source_kind: runSourceKind } : null)
  const runKindLower = runKind.toLowerCase()
  // An orchestrator takes more tickets from its ticket's menu ("Add tickets…"), unless it
  // finished with no checkout left to resume on: its dashboard offers none then
  const runCheckouts = useRunCheckouts(isTicketRunTicket ? ticket.project_id : null)
  const canAddRunTickets = useDocumentFlowStore((s) => {
    const run = documentRunId ? s.runsById[documentRunId]?.run : null
    if (!run || !canAddTicketsToRun(run)) return false
    return !(
      addingTicketsResumesRun(run) &&
      integrationCheckoutGone(run, runCheckouts.worktrees, runCheckouts.connectionIds)
    )
  })
  // A run can be duplicated once its tickets are known: a fresh copy in To Do with
  // the models and settings chosen here, to launch again (a cancelled or finished run has no
  // other way back). Not while they are still being extracted, nor for a record that is gone.
  const canDuplicateRun = useDocumentFlowStore((s) => {
    const run = documentRunId ? s.runsById[documentRunId]?.run : null
    return !!run && run.status !== 'extracting'
  })
  // A run that merged some of its tickets offers to move those to Done and archive
  // their worktrees, mid-run too: its own ticket and its branch stay (RunMergedChildrenDialog)
  const canMoveMergedChildren = useDocumentFlowStore((s) =>
    documentRunId && !isArchived
      ? hasMergedRunItems(s.runsById[documentRunId])
      : false
  )
  const documentPath =
    documentRunId && !isTicketRunTicket ? ticket.external_url || runSourcePath : null
  const documentRunPhase = documentRunView?.state?.phase ?? null
  // The dragon frame is gold only while the run's ticket is at work; silver otherwise
  const isEliteActive =
    isDocumentRunTicket &&
    ticket.column === 'in_progress' &&
    (documentRunPhase === 'running' || documentRunPhase === 'migrating')
  // A run that finished with issues, or whose tickets could not be extracted, wears the red
  // perimeter of an errored session
  const isEliteError =
    isDocumentRunTicket && (documentRunPhase === 'issues' || documentRunPhase === 'extract_failed')
  // Before launch the run's ticket waits in To Do. It is not draggable while its tickets are
  // being extracted (or failed to be), nor before its run is known: only a run in preview may
  // be dropped on In Progress, which opens the preview to launch it.
  const isUnlaunchedRunTicket =
    isDocumentRunTicket &&
    (isUnlaunchedCardPhase(documentRunPhase) || (ticket.column === 'todo' && !documentRunPhase))
  const isRunTicketHeld = isUnlaunchedRunTicket && documentRunPhase !== 'ready'
  // Marked as a shell command's ticket: it stays one without a session (duplicated, or
  // dragged back to To Do), and entering In Progress runs the command.
  const isMarkedShellCommandTicket = shellCommandIdOfTicket(ticket) !== null
  const isExternalTicket =
    !!ticket.external_provider && !isDocumentRunTicket && !isMarkedShellCommandTicket

  // Board search (Cmd+F): highlight title matches; when only the description
  // matched (toggle on), surface a one-line snippet under the title
  const searchOpen = useKanbanStore((s) => s.boardSearch.open)
  const searchQuery = useKanbanStore((s) => s.boardSearch.query)
  const searchDescriptions = useKanbanStore((s) => s.boardSearch.searchDescriptions)
  const normQuery = searchOpen ? normalizeSearchText(searchQuery.trim()) : ''
  const titleMatched = normQuery.length > 0 && normalizeSearchText(ticket.title).includes(normQuery)
  const descriptionSnippet =
    normQuery.length > 0 && searchDescriptions && !titleMatched && ticket.description
      ? extractSnippet(stripMarkdown(ticket.description), normQuery)
      : null
  const dragCloneRef = useRef<HTMLElement | null>(null)
  const dragActiveRef = useRef(false)
  const currentTicketKey = ticketKey(ticket.project_id, ticket.id)
  const domTicketKey = cardIdentityKey ?? currentTicketKey

  // ── Dependency selectors ────────────────────────────────────────
  // useShallow prevents infinite re-render loops by doing shallow equality
  // comparison on the returned array instead of Object.is reference check.
  const blockerTickets = useKanbanStore(
    useShallow((state) => {
      const blockerKeys = state.dependencyMap.get(currentTicketKey)
      if (!blockerKeys?.size) return EMPTY_ARRAY as unknown as KanbanTicket[]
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

  const followUpTriggerColumn = useSettingsStore(s => s.followUpTriggerColumn)

  const unresolvedBlockerCount = useKanbanStore(
    useCallback((state) => {
      const blockers = state.dependencyMap.get(currentTicketKey)
      if (!blockers?.size) return 0
      let count = 0
      for (const blockerKey of blockers) {
        const blockerRef = parseTicketKey(blockerKey)
        const blocker = state.tickets
          .get(blockerRef.projectId)
          ?.find((t) => t.id === blockerRef.ticketId)
        if (blocker && !isBlockerSatisfied(blocker.column, blocker.mode, followUpTriggerColumn)) count++
      }
      return count
    }, [currentTicketKey, followUpTriggerColumn])
  )

  const isSimpleMode = useKanbanStore(
    useCallback((state) => state.simpleModeByProject[ticket.project_id] ?? false, [ticket.project_id])
  )
  const blockingDiagnostic = useKanbanStore(
    useCallback(
      (state) =>
        (state.markdownDiagnostics.get(ticket.project_id) ?? []).find(
          (diagnostic) => diagnostic.ticketId === ticket.id && diagnostic.blocking
        ) ?? null,
      [ticket.project_id, ticket.id]
    )
  )

  // True when another blocked ticket is hovered and THIS ticket is one of its blockers
  const isHighlightedAsBlocker = useKanbanStore(
    useCallback((state) => {
      const hoveredKey = state.hoveredBlockedTicketKey
      if (!hoveredKey) return false
      const blockers = state.dependencyMap.get(hoveredKey)
      return blockers?.has(currentTicketKey) ?? false
    }, [currentTicketKey])
  )

  // ── Sidebar hover → board highlight ─────────────────────────────
  // True while a sidebar project/worktree/connection card is hovered and this
  // ticket belongs to that project / the worktree's project / the connection
  // project the connection is an instance of (or, when the project could not be
  // resolved, runs or is queued to run on that worktree).
  const isLinkedToHoveredSidebarProjectOrWorktree = useSidebarHoverStore(
    useCallback(
      (state) =>
        isTicketLinkedToSidebarTarget(
          {
            project_id: ticket.project_id,
            worktree_id: ticket.worktree_id,
            pending_launch_config: ticket.pending_launch_config
          },
          state.hoveredSidebarTarget
        ),
      [ticket.project_id, ticket.worktree_id, ticket.pending_launch_config]
    )
  )
  const hoveredSidebarConnectionId = useSidebarHoverStore((state) =>
    state.hoveredSidebarTarget?.kind === 'connection' ? state.hoveredSidebarTarget.id : null
  )
  // A hovered connection also links tickets whose session runs inside it …
  const isLinkedToHoveredSidebarConnectionSession = useSessionStore(
    useCallback(
      (state) => {
        if (!hoveredSidebarConnectionId || !ticket.current_session_id) return false
        return (
          state.sessionsByConnection
            .get(hoveredSidebarConnectionId)
            ?.some((s) => s.id === ticket.current_session_id) ?? false
        )
      },
      [hoveredSidebarConnectionId, ticket.current_session_id]
    )
  )
  // … and tickets running on one of its member worktrees
  const isLinkedToHoveredSidebarConnectionMember = useConnectionStore(
    useCallback(
      (state) => {
        if (!hoveredSidebarConnectionId || !ticket.worktree_id) return false
        const connection = state.connections.find((c) => c.id === hoveredSidebarConnectionId)
        return connection?.members.some((m) => m.worktree_id === ticket.worktree_id) ?? false
      },
      [hoveredSidebarConnectionId, ticket.worktree_id]
    )
  )
  const isSidebarHoverHighlighted =
    isLinkedToHoveredSidebarProjectOrWorktree ||
    isLinkedToHoveredSidebarConnectionSession ||
    isLinkedToHoveredSidebarConnectionMember
  // Either hover highlight owns the perimeter; other border cues yield to it
  const hasHoverHighlight = isHighlightedAsBlocker || isSidebarHoverHighlighted

  const isBlocked = !isSimpleMode && unresolvedBlockerCount > 0

  // ── Queued launch target (branch it will run on, or new worktree) ──
  const queuedWorktree = useMemo(() => {
    if (!ticket.pending_launch_config) return null
    try {
      const config = JSON.parse(ticket.pending_launch_config) as {
        worktree?: { type: 'new'; sourceBranch: string } | { type: 'existing'; worktreeId: string }
      }
      return config.worktree ?? null
    } catch {
      return null
    }
  }, [ticket.pending_launch_config])

  const queuedBranchLabel = useWorktreeStore(
    useCallback(
      (state) => {
        if (!queuedWorktree) return null
        if (queuedWorktree.type === 'new') return '(new-worktree)'
        for (const worktrees of state.worktreesByProject.values()) {
          const found = worktrees.find((w) => w.id === queuedWorktree.worktreeId)
          if (found) return found.branch_name || found.name
        }
        return null
      },
      [queuedWorktree]
    )
  )

  // ── Lookup worktree name ────────────────────────────────────────
  const worktreeName = useWorktreeStore(
    useCallback(
      (state) => {
        if (!ticket.worktree_id) return null
        for (const worktrees of state.worktreesByProject.values()) {
          const found = worktrees.find((w) => w.id === ticket.worktree_id)
          if (found) return found.name
        }
        return null
      },
      [ticket.worktree_id]
    )
  )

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

  // ── Lookup project name + color for connection board ─────────────
  // Selector returns a primitive (string | null) to avoid Zustand infinite
  // re-render loops caused by new object references on every evaluation.
  const projectName = useProjectStore(
    useCallback(
      (state) => {
        if (!isMultiProjectMode) return null
        return state.projects.find((p) => p.id === ticket.project_id)?.name ?? null
      },
      [isMultiProjectMode, ticket.project_id]
    )
  )

  // Pinned board only (not connection boards): when the project's icon was
  // customized, the tag shows that icon instead of the generated color dot.
  const projectCustomIcon = useProjectStore(
    useCallback(
      (state) => {
        if (!isPinnedMode || connectionId) return null
        return state.projects.find((p) => p.id === ticket.project_id)?.custom_icon ?? null
      },
      [isPinnedMode, connectionId, ticket.project_id]
    )
  )
  const projectCustomIconUrl = useProjectIconUrl(projectCustomIcon)

  const projectTag = useMemo(() => {
    if (!projectName) return null
    if (connectionId) {
      const connectionProjectIds = useKanbanStore.getState().getConnectionProjectIds(connectionId)
      return {
        name: projectName,
        color: getProjectColor(ticket.project_id, connectionProjectIds),
        iconUrl: null as string | null
      }
    }
    if (isPinnedMode) {
      const pinnedProjectIds = useKanbanStore.getState().getPinnedProjectIdsArray()
      return {
        name: projectName,
        color: getProjectColor(ticket.project_id, pinnedProjectIds),
        iconUrl: projectCustomIconUrl
      }
    }
    return null
  }, [connectionId, isPinnedMode, projectName, projectCustomIconUrl, ticket.project_id])

  // ── The connection the ticket's session runs in ─────────────────
  // The session store knows it only once that connection was opened, so the session's own row
  // is read when it does not: the card says where the ticket runs on every board. A ticket on
  // a worktree runs there (no row to read).
  const ticketConnectionId = useTicketConnectionId(
    ticket.current_session_id,
    !ticket.worktree_id
  )
  // The connection tag is drawn only for a connection the store knows (not a deleted one)
  const hasConnectionTag = useConnectionStore(
    useCallback(
      (state) =>
        !!ticketConnectionId && state.connections.some((c) => c.id === ticketConnectionId),
      [ticketConnectionId]
    )
  )

  // ── Connection session on a project board ───────────────────────
  // On a connection board the board's own connection is where the card's gestures go.
  const connectionSessionId = connectionId ? null : ticketConnectionId

  const connectionSession = useMemo(
    () => connectionSessionId ? { connectionId: connectionSessionId } : null,
    [connectionSessionId]
  )

  // ── Lookup connection name: is the session's connection one that can be opened ──
  const connectionName = useConnectionStore(
    useCallback(
      (state) => {
        if (!connectionSession) return null
        const conn = state.connections.find((c) => c.id === connectionSession.connectionId)
        return conn?.custom_name || conn?.name || null
      },
      [connectionSession]
    )
  )

  // ── Lookup linked session status ────────────────────────────────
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

  const goalStatus = useSessionStore(
    useCallback(
      (state) => {
        if (!ticket.current_session_id) return null
        return state.codexGoalsBySession.get(ticket.current_session_id)?.status ?? null
      },
      [ticket.current_session_id]
    )
  )

  const linkedSessionAgentSdk = useSessionStore(
    useCallback(
      (state) => {
        if (!ticket.current_session_id) return null
        for (const sessions of state.sessionsByWorktree.values()) {
          const found = sessions.find((s) => s.id === ticket.current_session_id)
          if (found) return found.agent_sdk
        }
        for (const sessions of state.sessionsByConnection.values()) {
          const found = sessions.find((s) => s.id === ticket.current_session_id)
          if (found) return found.agent_sdk
        }
        return null
      },
      [ticket.current_session_id]
    )
  )

  // ── Real-time "agent is busy" from worktree status store ────────
  const isBusy = useWorktreeStatusStore(
    useCallback(
      (state) => {
        if (!ticket.current_session_id) return false
        const entry = state.sessionStatuses[ticket.current_session_id]
        return entry?.status === 'working' || entry?.status === 'planning'
      },
      [ticket.current_session_id]
    )
  )

  // ── API-error classification from the linked session's last turn ──
  // Cleared once the session itself reports work again (the status listeners
  // call clearSessionApiError); a fresh launch rewrites current_session_id,
  // which re-keys this selector.
  const sessionApiError = useWorktreeStatusStore(
    useCallback(
      (state) => {
        if (!ticket.current_session_id) return null
        return state.sessionApiErrors[ticket.current_session_id] ?? null
      },
      [ticket.current_session_id]
    )
  )

  // ── Launch on its way ──
  // Between the gesture that starts the ticket (Create & Send, a right-drag, the picker) and
  // the session that puts it in In Progress, its worktree is being made: the card stays where
  // it was, dimmed, and says what the launch is doing. It cannot be dragged meanwhile, so it
  // is not started a second time.
  const launchPhase = useTicketLaunchStore(
    useCallback((state) => state.phaseByTicket[ticket.id] ?? null, [ticket.id])
  )

  // ── Launch that never got going (claude-cli) ──
  // The CLI is sitting on its folder-trust dialog, or never reported a
  // SessionStart: nothing has run, whatever the column says. Dropped by the
  // store once a hook arrives or the PTY goes away.
  const launchStall = useWorktreeStatusStore(
    useCallback(
      (state) => {
        if (!ticket.current_session_id) return null
        return state.launchStateBySession[ticket.current_session_id] ?? null
      },
      [ticket.current_session_id]
    )
  )

  // The run index knows shell-command sessions even when they are not loaded into the
  // session store (closed tab, other worktree).
  const isShellCommandRunKnown = useShellCommandRunStore(
    useCallback(
      (s) => !!ticket.current_session_id && ticket.current_session_id in s.runsBySession,
      [ticket.current_session_id]
    )
  )
  const isShellCommandTicket = isMarkedShellCommandTicket || isShellCommandRunKnown

  // ── Live background shells/monitors in the linked claude-cli session ──
  const backgroundWork = useWorktreeStatusStore(
    useCallback(
      (state) => {
        if (!ticket.current_session_id) return null
        return state.backgroundWorkBySession[ticket.current_session_id] ?? null
      },
      [ticket.current_session_id]
    )
  )

  // ── Review session active on this ticket's worktree ────────────
  const isBeingReviewed = useWorktreeStatusStore(
    useCallback(
      (state) => {
        if (!ticket.worktree_id || ticket.column !== 'review') return false
        return ticket.worktree_id in state.reviewSessionByWorktree
      },
      [ticket.worktree_id, ticket.column]
    )
  )

  const completedReviewSessionId = useWorktreeStatusStore(
    useCallback(
      (state) => {
        if (!ticket.worktree_id) return null
        return state.completedReviewSessionByWorktree[ticket.worktree_id] ?? null
      },
      [ticket.worktree_id]
    )
  )

  // ── Detect pending questions for this ticket's session ─────────
  const isAskingFromQuestionStore = useQuestionStore(
    useCallback(
      (state) => {
        if (!ticket.current_session_id) return false
        const questions = state.pendingBySession.get(ticket.current_session_id)
        return (questions?.length ?? 0) > 0
      },
      [ticket.current_session_id]
    )
  )
  const isAskingFromStatus = useWorktreeStatusStore(
    useCallback(
      (state) => {
        if (!ticket.current_session_id) return false
        return state.sessionStatuses[ticket.current_session_id]?.status === 'answering'
      },
      [ticket.current_session_id]
    )
  )
  const isAsking = isAskingFromQuestionStore || isAskingFromStatus
  // ── The session stopped for the user to allow something ────────
  // A permission or a command to approve: the card wears the amber gutter on its right edge.
  // The status says so; a request held for the session says so too (and what is asked), as a
  // pending question does above.
  const permissionStatus = useWorktreeStatusStore(
    useCallback(
      (state) =>
        ticket.current_session_id
          ? ticketPermissionKindOf(state.sessionStatuses[ticket.current_session_id]?.status)
          : null,
      [ticket.current_session_id]
    )
  )
  const pendingPermission = usePermissionStore(
    useCallback(
      (state) =>
        ticket.current_session_id
          ? (state.pendingBySession.get(ticket.current_session_id)?.[0] ?? null)
          : null,
      [ticket.current_session_id]
    )
  )
  const pendingCommandApproval = useCommandApprovalStore(
    useCallback(
      (state) =>
        ticket.current_session_id
          ? (state.pendingBySession.get(ticket.current_session_id)?.[0] ?? null)
          : null,
      [ticket.current_session_id]
    )
  )
  const permissionKind: TicketPermissionKind | null = isArchived
    ? null
    : (permissionStatus ??
      (pendingCommandApproval ? 'command_approval' : pendingPermission ? 'permission' : null))
  const permissionDetail =
    permissionKind === 'command_approval'
      ? pendingCommandApproval
        ? [pendingCommandApproval.toolName, pendingCommandApproval.commandStr]
            .filter(Boolean)
            .join(' · ')
        : null
      : permissionKind === 'permission' && pendingPermission
        ? [pendingPermission.permission, pendingPermission.patterns?.[0]].filter(Boolean).join(' · ')
        : null
  // A document run's ticket whose session was told to resolve merge conflicts: its progress
  // bar wears the conflict red while it does, as a manual conflict fix does.
  const isResolvingConflicts = useDocumentFlowStore((s) =>
    isResolvingRunConflicts(s.runsById, {
      ticketId: ticket.id,
      sessionId: ticket.current_session_id
    })
  )

  // A document run's task ticket judged done, in Review, whose merge waits its turn: another
  // item of the run is being merged in (or resolves its conflicts) first.
  const isInMergeQueue = useDocumentFlowStore((s) =>
    ticket.column === 'review' && !isDocumentRunTicket
      ? isQueuedForRunMerge(s.runsById, ticket.id)
      : false
  )

  // A document run's task ticket, merged (or found already implemented), whose session waits
  // its turn to update the run's document: another ticket edits it first. In any column, since
  // a merged ticket sits in Merged. The selector returns the pill's tooltip, a plain string.
  const docEditQueueTooltip = useDocumentFlowStore((s) => {
    if (isDocumentRunTicket) return null
    const queued = isQueuedForDocumentUpdate(s.runsById, ticket.id)
    return queued ? describeDocumentEditQueue(queued) : null
  })

  // The same ticket while its session holds the document edit lane: the card wears the pink
  // bar and says "Editing document", from the run's state, so it shows as soon as the prompt
  // is sent rather than once the session reports it is working. Once the session stopped for
  // the user mid edit (a permission, their interrupt) nothing runs: the card says it waits.
  const documentEdit = useDocumentFlowStore((s) =>
    isDocumentRunTicket
      ? null
      : runDocumentEditStatus(s.runsById, {
          ticketId: ticket.id,
          sessionId: ticket.current_session_id
        })
  )
  const isEditingDocument = documentEdit === 'editing'

  // The same ticket once its run is finished with it: its worktree is cleaned of what git does
  // not track (dependencies, build output), one worktree at a time. The card says so while git
  // is at it, and while it waits for its turn.
  const cleansFinishedWorktrees = useSettingsStore((s) => s.cleanFinishedTicketWorktrees)
  const worktreeClean = useDocumentFlowStore((s) =>
    isDocumentRunTicket
      ? null
      : ticketWorktreeCleanState(s.runsById, ticket.id, {
          ticketColumn: ticket.column,
          cleansFinishedWorktrees
        })
  )

  // The Claude CLI session stopped without a completion message (background
  // work or a scheduled wake-up still pending): the ticket stays in progress
  // and the hourglass takes the progress bar's slot until the run resumes or
  // the real completion lands. A live run (busy/asking) always wins.
  const isAwaitingCompletion = ticket.column === 'in_progress' && ticket.awaiting_completion
  // What it waits for, or why nothing says it finished: a scheduled wake-up has no badge on
  // the card, so the hourglass says it.
  const awaitingEntry = useWorktreeStatusStore(
    useCallback(
      (state) =>
        isAwaitingCompletion && ticket.current_session_id
          ? (state.sessionStatuses[ticket.current_session_id] ?? null)
          : null,
      [isAwaitingCompletion, ticket.current_session_id]
    )
  )
  const awaitingNote = useMemo(
    () => describeAwaitingCompletion(awaitingEntry),
    [awaitingEntry]
  )

  const rightAlignedSlot:
    | 'conflicts'
    | 'editing-document'
    | 'busy'
    | 'awaiting'
    | 'reviewing'
    | 'completed-review'
    | null = useMemo(() => {
    if (!isArchived && hasConflicts && conflictTargetWorktreeId) return 'conflicts'
    // A session that stopped to ask mid edit falls through to 'busy' and its orange Question
    if (documentEdit && !isAsking) return 'editing-document'
    if ((isBusy || isAsking) && ticket.mode && !isBlocked) return 'busy'
    if (isAwaitingCompletion) return 'awaiting'
    if (isBeingReviewed) return 'reviewing'
    if (completedReviewSessionId) return 'completed-review'
    return null
  }, [
    completedReviewSessionId,
    conflictTargetWorktreeId,
    hasConflicts,
    isArchived,
    isAsking,
    isAwaitingCompletion,
    isBeingReviewed,
    isBlocked,
    isBusy,
    documentEdit,
    ticket.mode
  ])
  const hasRightAlignedStatus = rightAlignedSlot !== null

  const timerText = useSessionTimer(
    ticket.current_session_id,
    (isBusy || isAsking) && ticket.column === 'in_progress'
  )

  // Accumulated total for done/merged columns
  const doneTokenText =
    (ticket.column === 'done' || ticket.column === 'merged') && ticket.total_tokens > 0
      ? formatTokenCount(ticket.total_tokens)
      : null

  // Per-turn delta for active columns (unchanged)
  const turnTokenText = useSessionTokenDelta(
    ticket.current_session_id,
    (isBusy || isAsking) && ticket.column === 'in_progress'
  )

  // Done column shows accumulated total; everything else shows per-turn delta
  const tokenText = doneTokenText ?? turnTokenText

  // Time since the last column transition (created_at counts as the first one).
  // Selector derives the label from the global 1s tick — re-renders only when
  // the label itself changes (Now → 1m → 2m …).
  const transitionAgeText = useTimerTickStore(
    useCallback(() => formatTransitionAge(Date.parse(ticketTransitionTime(ticket))), [ticket])
  )

  // ── Detect if the linked worktree has a live run process ──────
  const isRunProcessAlive = useScriptStore(
    useCallback(
      (s) => {
        if (!ticket.worktree_id) return false
        return s.scriptStates[ticket.worktree_id]?.runRunning ?? false
      },
      [ticket.worktree_id]
    )
  )

  // Reads worktree list snapshot — reactive only to remoteInfo changes, not worktree additions.
  const hasGitRemote = useGitStore(
    useCallback(
      (state) => {
        const worktrees = useWorktreeStore.getState().worktreesByProject.get(ticket.project_id)
        if (!worktrees) return false
        return worktrees.some((wt) => {
          const info = state.remoteInfo.get(wt.id)
          return info?.hasRemote === true && info.supportsPR === true
        })
      },
      [ticket.project_id]
    )
  )

  const isCreatingPR = useGitStore(
    useCallback(
      // A run's ticket shows its PR progress in its own PR row
      (s) =>
        ticket.worktree_id && !isDocumentRunTicket
          ? s.creatingPRByWorktreeId.get(ticket.worktree_id) === true
          : false,
      [ticket.worktree_id, isDocumentRunTicket]
    )
  )

  const isError = sessionStatus === 'error' || sessionApiError !== null
  // claude-cli marks are snake_case classification codes; SDK marks are the
  // provider's prose message (first line only — the rest is a stack trace)
  // and must not have their underscores rewritten.
  const errorTitle = sessionApiError
    ? /\s/.test(sessionApiError)
      ? `Session error: ${sessionApiError.split('\n')[0]}`
      : `Claude API error: ${sessionApiError.replace(/_/g, ' ')}`
    : undefined
  const hasAttachments = ticket.attachments.length > 0
  // Surface the model on cards that are part of a multi-model duplicate
  // group — for single-model launches the name is noise, unless the user
  // opted in via the "show model icons" setting.
  const showModelIcons = useSettingsStore((s) => s.showModelIcons)
  const showModelBadge = !!ticket.model_id && (showModelIcons || !!ticket.variant_group_id)
  const isForwardedToTelegram = useTelegramStore(
    useCallback(
      (state) => !!ticket.current_session_id && state.activeForwardingSessionId === ticket.current_session_id,
      [ticket.current_session_id]
    )
  )

  // ── Border state computation ────────────────────────────────────
  const borderState = useMemo(() => {
    if (ticket.column !== 'in_progress') return 'default'
    if (ticket.plan_ready) return 'violet'
    if (ticket.current_session_id && ticket.mode === 'build') return 'blue'
    if (ticket.current_session_id && ticket.mode === 'plan') return 'violet'
    if (ticket.current_session_id && ticket.mode === 'super-plan') return 'violet'
    if (ticket.current_session_id && ticket.mode === 'super-build') return 'blue'
    return 'default'
  }, [ticket.column, ticket.mode, ticket.plan_ready, ticket.current_session_id])

  // ── ⌘⇧-drag of a run's ticket to Done/Merged — the override of its shift-drop: the run's
  // ticket and its children move and every branch of the run goes to the archive step as it
  // is, with no branch checked or merged first (lib/document-flow/run-archive-override.ts).
  // Its own mouse-driven gesture: a native drag cannot be dropped while ⌘ is held.
  const handleArchiveOverrideDrop = useCallback(
    (column: string) => {
      if (isRunArchiveOverrideColumn(column)) void dropRunTicketArchiveOverride(ticket, column)
    },
    [ticket]
  )
  const archiveOverrideTargets = useCallback(
    () => runArchiveOverrideTargets(ticket.column),
    [ticket.column]
  )
  const { onMouseDown: archiveDragMouseDown, onDragStart: archiveDragStart } =
    useArchiveOverrideDrag({
      // Wherever the card itself can be dragged
      enabled:
        isDocumentRunTicket &&
        !isArchived &&
        !blockingDiagnostic &&
        !isRunTicketHeld &&
        !launchPhase,
      targets: archiveOverrideTargets,
      onDrop: handleArchiveOverrideDrop,
      // Says what the release will do, riding along under the ghost
      decorateGhost: decorateArchiveOverrideGhost
    })

  // ── Drag handlers ──────────────────────────────────────────────
  const handleDragStart = useCallback(
    (e: React.DragEvent) => {
      // ⌘⇧ on a run's ticket: the override gesture takes the drag over (see above)
      if (archiveDragStart(e)) return
      // Store drag data
      // Shift held on the ticket of a document run: dropping it on Done/Merged merges
      // and archives the run's branches as one batch; on any other ticket, Merged → Done
      // skips the merge checks for the archive step (KanbanColumn.handleDrop). Shift
      // only — see KanbanDragData.modifiers for why ⌘/⌥/⌃ cannot work here (⌘⇧ on a
      // run's ticket never gets this far: its gesture cancelled the drag above).
      setKanbanDragData({
        projectId: ticket.project_id,
        ticketId: ticket.id,
        sourceColumn: ticket.column,
        sourceIndex: index,
        modifiers: { shift: e.shiftKey }
      })
      e.dataTransfer.setData('text/plain', ticket.id)
      e.dataTransfer.effectAllowed = 'move'

      // Create rotated clone for drag image
      const el = e.currentTarget as HTMLElement
      const clone = el.cloneNode(true) as HTMLElement
      clone.style.width = `${el.offsetWidth}px`
      clone.style.transform = 'rotate(3deg)'
      clone.style.position = 'fixed'
      clone.style.top = '-9999px'
      clone.style.left = '-9999px'
      clone.style.pointerEvents = 'none'
      clone.style.zIndex = '9999'
      document.body.appendChild(clone)
      e.dataTransfer.setDragImage(clone, el.offsetWidth / 2, el.offsetHeight / 2)
      dragCloneRef.current = clone

      // Clean up clone after browser captures it — double-rAF ensures
      // Chromium/Electron has finished reading the drag image before removal
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (dragCloneRef.current) {
            dragCloneRef.current.remove()
            dragCloneRef.current = null
          }
        })
      })

      // Hide the source only after Chromium has begun the OS drag session:
      // making it visibility:hidden synchronously inside dragstart aborts the
      // drag (dragstart→dragend, no drop). Deferring by a macrotask lets the
      // browser capture the drag image and start the session first.
      dragActiveRef.current = true
      setTimeout(() => {
        if (dragActiveRef.current) setIsDragging(true)
      }, 0)
    },
    [ticket.project_id, ticket.id, ticket.column, index, archiveDragStart]
  )

  const handleDragEnd = useCallback(() => {
    // Safety cleanup
    dragActiveRef.current = false
    if (dragCloneRef.current) {
      dragCloneRef.current.remove()
      dragCloneRef.current = null
    }
    setKanbanDragData(null)
    setIsDragging(false)
  }, [])

  const recordBoardTelegramTarget = useCallback(() => {
    if (!ticket.current_session_id || !ticket.worktree_id) return
    useKanbanStore.getState().setBoardTelegramTarget({
      ticketId: ticket.id,
      projectId: ticket.project_id,
      worktreeId: ticket.worktree_id,
      sessionId: ticket.current_session_id
    })
  }, [ticket.current_session_id, ticket.id, ticket.project_id, ticket.worktree_id])

  // ── Click handler — open ticket detail modal ───────────────────
  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      // In dependency mode, don't open the modal — let click bubble
      // to the board's handleBoardClick which toggles the dependency
      if (useKanbanStore.getState().dependencyMode?.active) return

      if (blockingDiagnostic) {
        e.preventDefault()
        e.stopPropagation()
        return
      }

      // Any tap on the card marks it read (cmd+click paths open the session,
      // the plain path opens the detail modal)
      useKanbanStore.getState().markTicketRead(ticket.id, ticket.project_id)

      // Cmd+click (Mac) / Ctrl+click (Win/Linux) — select where the ticket
      // runs; cmd+shift+click — its base branch(es) instead:
      //
      //   worktree ticket    cmd+click       → the attached worktree
      //                      cmd+shift+click → the project's default worktree
      //   connection ticket  cmd+click       → the connection it runs on
      //                      cmd+shift+click → the same connection, with the
      //                        git side (Changes / push / pull) on every member
      //                        project's base branch — pull there, then re-tap
      //                        the connection in the sidebar for its own
      //                        branches again
      //
      // The ticket of a document run (an orchestrator) runs on the run's
      // integration checkout — its integration worktree on a git project, its
      // integration instance on a connection project — and is treated as a
      // worktree / connection ticket on that target.
      //
      // Tickets whose worktree/connection is gone (never launched, archived)
      // fall back to the base target either way: the project's default
      // worktree, or a connection project's base instance.
      if (e.metaKey || e.ctrlKey) {
        const withBase = e.shiftKey
        const project = useProjectStore.getState().projects.find((p) => p.id === ticket.project_id)
        if (project) {
          e.preventDefault()
          const isConnectionProjectTicket = project.kind === 'connection'
          const selectionOptions = isPinnedMode ? { preservePinnedBoard: true } : undefined

          // The run's integration checkout, once the run is in the flow store.
          // The ticket row carries the integration worktree id itself, but
          // never the integration instance, so the run is the source of both.
          const runIntegration = (): {
            worktreeId: string | null
            connectionId: string | null
          } | null => {
            const run = documentRunId
              ? useDocumentFlowStore.getState().runsById[documentRunId]?.run
              : null
            if (!run) return null
            return {
              worktreeId: run.integration_worktree_id,
              connectionId: run.integration_connection_id
            }
          }
          const attachedWorktreeId = (): string | null =>
            ticket.worktree_id ?? runIntegration()?.worktreeId ?? null
          const knownConnectionId = (): string | null =>
            connectionId ?? connectionSession?.connectionId ?? runIntegration()?.connectionId ?? null

          const findAttachedWorktree = () => {
            const worktreeId = attachedWorktreeId()
            return worktreeId
              ? (useWorktreeStore
                  .getState()
                  .worktreesByProject.get(ticket.project_id)
                  ?.find((w) => w.id === worktreeId) ?? null)
              : null
          }

          // Worktree ticket: the attached worktree, or the project's default one
          const selectTicketWorktree = (): boolean => {
            const state = useWorktreeStore.getState()
            const attached = withBase ? null : findAttachedWorktree()
            const target = attached ?? state.getDefaultWorktree(ticket.project_id)
            if (!target) return false
            if (attached) recordBoardTelegramTarget()
            state.selectWorktree(target.id, selectionOptions)
            useProjectStore.getState().selectProject(ticket.project_id, selectionOptions)
            useWorktreeStatusStore.getState().clearWorktreeUnread(target.id)
            return true
          }

          // Connection ticket: the connection itself (same as
          // ConnectionItem.handleClick), with the git side on the members'
          // base branches when shift is held. Only a connection the store
          // knows about can be selected.
          const selectTicketConnection = (id: string): boolean => {
            const store = useConnectionStore.getState()
            if (!store.connections.some((c) => c.id === id)) return false
            store.selectConnection(id, { gitView: withBase ? 'base' : 'connection' })
            return true
          }

          // A connection project's base instance already IS every member's
          // base branch, so it is the target with or without shift
          const selectBaseInstance = (): boolean => {
            const base = findBaseInstanceConnection(ticket.project_id)
            if (!base) return false
            useConnectionStore.getState().selectConnection(base.id)
            return true
          }

          // The connection the ticket's session runs on, when the session is
          // not loaded into the session store (connection sessions only load
          // once their connection is opened)
          const resolveSessionConnectionId = async (): Promise<string | null> => {
            if (!ticket.current_session_id) return null
            const session = await dbApi.session
              .get<{ connection_id: string | null }>(ticket.current_session_id)
              .catch(() => null)
            return session?.connection_id ?? null
          }

          // Fast path — everything needed is already in the stores
          const worktreesLoaded = useWorktreeStore
            .getState()
            .worktreesByProject.has(ticket.project_id)
          const runLoaded = !documentRunId || runIntegration() !== null
          if (runLoaded && (!attachedWorktreeId() || worktreesLoaded)) {
            // A live attached worktree makes this a worktree ticket, even on
            // a connection board — that is where it runs
            if (findAttachedWorktree()) {
              selectTicketWorktree()
              return
            }
            const liveConnectionId = knownConnectionId()
            if (liveConnectionId && selectTicketConnection(liveConnectionId)) return
          }

          // Slow path — load what is missing (a pinned board for a project
          // that was never selected, a run the flow store has not fetched, a
          // connection whose sessions were never opened, connections not
          // loaded yet) and decide again
          void (async () => {
            if (documentRunId && !runLoaded) {
              await useDocumentFlowStore.getState().refreshRun(documentRunId)
            }
            if (attachedWorktreeId() && !worktreesLoaded) {
              await useWorktreeStore.getState().loadWorktrees(ticket.project_id)
              if (findAttachedWorktree()) {
                selectTicketWorktree()
                return
              }
            }
            if (!useConnectionStore.getState().loaded) {
              await useConnectionStore.getState().loadConnections()
            }
            const liveConnectionId = knownConnectionId() ?? (await resolveSessionConnectionId())
            if (liveConnectionId && selectTicketConnection(liveConnectionId)) return
            if (isConnectionProjectTicket) {
              selectBaseInstance()
              return
            }
            if (!useWorktreeStore.getState().worktreesByProject.has(ticket.project_id)) {
              await useWorktreeStore.getState().loadWorktrees(ticket.project_id)
            }
            selectTicketWorktree()
          })()
          return
        }
        // Unknown project — nothing to select; fall through to the modal
      }

      // A run's ticket opens the run, never the ticket modal and its session launcher: the
      // preview to launch it before launch, the dashboard after
      if (documentRunId) {
        if (documentRunView?.missing) {
          toast.info(`The record of this ${runKindLower} was deleted. Only its ticket is left.`)
          return
        }
        useDocumentFlowStore.getState().openRun(ticket.project_id, documentRunId)
        return
      }

      // A PRD flow saved for later opens the form it was saved from, where it is edited and
      // started: the ticket modal would launch it as an ordinary ticket
      if (prdDraft) {
        usePrdFlowStore.getState().openDialog(ticket.project_id, ticket.id)
        return
      }

      useKanbanStore.getState().setSelectedTicketRef({
        projectId: ticket.project_id,
        ticketId: ticket.id
      })
    },
    [ticket.id, ticket.worktree_id, ticket.project_id, ticket.current_session_id, isPinnedMode, connectionId, connectionSession, recordBoardTelegramTarget, blockingDiagnostic, documentRunId, documentRunView?.missing, runKindLower, prdDraft]
  )

  // ── Right-button drag into In Progress — start immediately with the
  // picker's defaults (new worktree, build mode, default SDK/model), no modal
  const handleRightDrop = useCallback(
    (column: string | null) => {
      if (column !== 'in_progress' || ticket.column === 'in_progress') return
      // The run's ticket has no session of its own to launch
      if (isDocumentRunTicket) return
      // A ticket its run will launch is launched by the run alone (blocked or not: the run
      // waits for its dependencies itself)
      const orchestrated = orchestratorLaunchRefusal(ticket.id)
      if (orchestrated) {
        toast.error(orchestrated)
        return
      }
      if (isBlocked) {
        toast.warning('Ticket is blocked — resolve its dependencies first')
        return
      }
      // A shell command's ticket runs its command, never an agent
      if (isShellCommandTicket) {
        void startShellCommandTicket(ticket)
        return
      }
      // A PRD flow saved for later starts as that flow, never as an ordinary session
      if (prdDraft) {
        void launchSavedPrdFlowDraft(ticket.id)
        return
      }
      // Connection boards have no worktree to create — start a connection
      // session instead (same defaults, mirrors the picker's connection path)
      if (connectionId) void quickLaunchTicketOnConnection(ticket, connectionId)
      else void quickLaunchTicket(ticket)
    },
    [ticket, isBlocked, connectionId, isDocumentRunTicket, isShellCommandTicket, prdDraft]
  )
  const decorateGhostForProject = useCallback(
    (ghost: HTMLElement) => {
      // The model + effort chip describes an agent launch
      if (!isShellCommandTicket) decorateRightDragGhost(ghost)
    },
    [isShellCommandTicket]
  )
  // What the right button now down has to do with the pull of the base branch, for the
  // contextmenu of that press (handleContextMenuCapture). 'pulled': it went down with ⌥ held
  // and pulled at once, so its contextmenu opens no menu. 'on-menu': it went down with ⌘ or
  // Ctrl held, and may still become the right-drag that launches the ticket
  // (handleRightDrop); if it does not, its contextmenu pulls in place of the menu.
  const basePullPressRef = useRef<'pulled' | 'on-menu' | null>(null)
  const forgetBasePullPress = useCallback(() => {
    basePullPressRef.current = null
  }, [])

  // ⌘ + middle-click, and a right-click with ⌥, ⌘ or Ctrl: pull the base branch of the ticket's
  // project (on a connection, of every member project), and say how it goes in the band at the
  // card's foot (TicketBasePullLedger). The pointer is on the card, so the result waits for it to leave.
  const pullBaseFromPointer = useCallback(() => {
    void pullTicketBase({
      ticketKey: basePullKey,
      projectId: ticket.project_id,
      connectionId: connectionId ?? ticketConnectionId ?? null,
      onWorktree: !!ticket.worktree_id,
      held: true
    })
  }, [basePullKey, ticket.project_id, ticket.worktree_id, connectionId, ticketConnectionId])

  const { onMouseDown: rightDragMouseDown, onContextMenuCapture: rightDragContextMenuCapture } =
    useRightButtonDrag({
      enabled: !isArchived && !blockingDiagnostic && !isDocumentRunTicket && !launchPhase,
      onDrop: handleRightDrop,
      // Show the default model + effort the drop will launch with, riding
      // along under the ghost so it's clear before release
      decorateGhost: decorateGhostForProject,
      // The press became a drag: it is no right-click, and pulls nothing
      onDragStart: forgetBasePullPress
    })

  const handleContextMenuCapture = useCallback(
    (e: React.MouseEvent) => {
      // The right-click that came with ⌥ pulled the base branch (handleMouseDown): it opens
      // no menu. Its contextmenu comes on the press on macOS and after the release elsewhere.
      const basePullPress = basePullPressRef.current
      if (basePullPress === 'pulled') {
        basePullPressRef.current = null
        e.preventDefault()
        e.stopPropagation()
        return
      }
      // The right-click that came with ⌘ or Ctrl pulls here, once it is known to be no drag.
      // While the button is down the right-drag holds the contextmenu back (macOS, where it
      // comes with the press) and replays it on a release with no drag: the replay, or
      // elsewhere the contextmenu after the release, is the one that pulls.
      if (basePullPress === 'on-menu') {
        rightDragContextMenuCapture(e)
        if (e.isDefaultPrevented()) return
        basePullPressRef.current = null
        e.preventDefault()
        e.stopPropagation()
        pullBaseFromPointer()
        return
      }
      rightDragContextMenuCapture(e)
    },
    [rightDragContextMenuCapture, pullBaseFromPointer]
  )

  // ── Middle-click — select attached worktree (same as sidebar); with ⌘ (Ctrl
  // elsewhere), or a right-click with ⌥, ⌘ or Ctrl (for a mouse or trackpad with no middle
  // button) — pull the base branch of the ticket's project ─
  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      // ⌥ + right-click is ⌘ + middle-click: the press is neither the start of a right-drag
      // nor a request for the menu (handleContextMenuCapture swallows the contextmenu of this
      // press). Any press sets the note afresh, so one whose contextmenu never came cannot
      // swallow a later right-click's. An archived ticket has no such gesture: its menu opens.
      if (e.button === 2 && e.altKey && !isArchived) {
        basePullPressRef.current = 'pulled'
        pullBaseFromPointer()
        return
      }
      // ⌘ / Ctrl + right-click is the same pull, but the press may still become a
      // right-drag: the pull waits for the contextmenu of a press that did not
      // (handleContextMenuCapture). Not for an archived ticket either.
      basePullPressRef.current =
        e.button === 2 && (e.metaKey || e.ctrlKey) && !isArchived ? 'on-menu' : null
      rightDragMouseDown(e)
      archiveDragMouseDown(e)
      if (e.button !== 1) return            // only middle-click
      if (isArchived) return                 // no-op for archived tickets
      if (e.metaKey || e.ctrlKey) {
        e.preventDefault()                   // suppress browser auto-scroll
        pullBaseFromPointer()
        return
      }
      if (!ticket.worktree_id) return        // no-op for unassigned tickets
      e.preventDefault()                     // suppress browser auto-scroll

      // Select worktree — same as sidebar's WorktreeItem.handleClick
      recordBoardTelegramTarget()
      const selectionOptions = isPinnedMode ? { preservePinnedBoard: true } : undefined
      useWorktreeStore.getState().selectWorktree(ticket.worktree_id, selectionOptions)
      useProjectStore.getState().selectProject(ticket.project_id, selectionOptions)
      useWorktreeStatusStore.getState().clearWorktreeUnread(ticket.worktree_id)
      useKanbanStore.getState().markTicketRead(ticket.id, ticket.project_id)
    },
    [
      ticket.id,
      ticket.worktree_id,
      ticket.project_id,
      isArchived,
      isPinnedMode,
      recordBoardTelegramTarget,
      rightDragMouseDown,
      archiveDragMouseDown,
      pullBaseFromPointer
    ]
  )

  const handleMouseEnter = useCallback(() => {
    // The result of a base-branch pull stays on the card while the pointer is on it
    holdTicketBasePull(basePullKey, true)
    if (isBlocked) {
      useKanbanStore.getState().setHoveredBlockedTicketRef({
        projectId: ticket.project_id,
        ticketId: ticket.id
      })
    }
  }, [isBlocked, ticket.id, ticket.project_id, basePullKey])

  const handleMouseLeave = useCallback(() => {
    holdTicketBasePull(basePullKey, false)
    useKanbanStore.getState().setHoveredBlockedTicketRef(null)
  }, [basePullKey])

  // Merged behaves like Done for archive/delete affordances — merged tickets
  // are archivable and surface in Done's archived section
  const isDone = ticket.column === 'done' || ticket.column === 'merged'

  // ── Context menu handlers ─────────────────────────────────────
  const handleDelete = useCallback(async () => {
    try {
      await useKanbanStore.getState().deleteTicket(ticket.id, ticket.project_id)
      // A PRD flow saved for later goes with its ticket
      usePrdFlowStore.getState().removeDraft(ticket.id)
      toast.success(isDocumentRunTicket ? `${runKind} deleted` : 'Ticket deleted')
    } catch (err) {
      // The server refuses to delete the ticket of a run that is still running, and says so
      toast.error(
        isDocumentRunTicket && err instanceof Error && err.message
          ? err.message
          : 'Failed to delete ticket'
      )
    }
    setShowDeleteConfirm(false)
  }, [ticket.id, ticket.project_id, isDocumentRunTicket, runKind])

  // "Delete <run> and N tickets": the run's ticket (and with it the run) first, so that a
  // refusal leaves everything where it is, then the run's tickets that are on the board
  const handleDeleteRunAndTickets = useCallback(async () => {
    setShowDeleteConfirm(false)
    try {
      const outcome = await deleteRunWithTickets(
        { runId: documentRunId, ticketId: ticket.id, projectId: ticket.project_id },
        () => useKanbanStore.getState().deleteTicket(ticket.id, ticket.project_id)
      )
      usePrdFlowStore.getState().removeDraft(ticket.id)
      const report = describeRunTicketsDeletion(runKind, outcome)
      toast[report.level](report.message)
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : 'Failed to delete ticket')
    }
  }, [documentRunId, ticket.id, ticket.project_id, runKind])

  // Deleting the ticket of a run that is still on is refused before asking to confirm
  const requestDelete = useCallback(() => {
    const run = documentRunId ? useDocumentFlowStore.getState().runsById[documentRunId]?.run : null
    if (run && isActiveRunStatus(run.status)) {
      toast.warning(`Cancel the ${runKindLower} before deleting its ticket.`)
      return
    }
    if (run?.migration_session_id) {
      toast.warning(`Stop the migrations of the ${runKindLower} before deleting its ticket.`)
      return
    }
    setRunTicketCount(
      documentRunId
        ? runTicketsOnBoard({
            runId: documentRunId,
            ticketId: ticket.id,
            projectId: ticket.project_id
          }).length
        : 0
    )
    setShowDeleteConfirm(true)
  }, [documentRunId, runKindLower, ticket.id, ticket.project_id])
  // A run with tickets on the board: the confirmation offers to delete them too
  const deleteAsksAboutRunTickets = isDocumentRunTicket && runTicketCount > 0
  const runTicketsDelete = runTicketsDeleteLabels(runKindLower, runTicketCount)

  const handleStopRemoteSession = useCallback(async () => {
    const sessionId = ticket.current_session_id
    setShowStopRemoteConfirm(false)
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

  const handleArchive = useCallback(async () => {
    try {
      await useKanbanStore.getState().archiveTicket(ticket.id, ticket.project_id)
      toast.success('Ticket archived')
    } catch {
      toast.error('Failed to archive ticket')
    }
  }, [ticket.id, ticket.project_id])

  const handleDuplicate = useCallback(async () => {
    try {
      const store = useKanbanStore.getState()
      // A shell command's ticket duplicates into one: dropped into In Progress, the copy
      // runs the command in the project's base worktree
      const shellCommandId = resolveTicketShellCommandId(ticket)
      const created = await store.createTicket(ticket.project_id, {
        project_id: ticket.project_id,
        title: ticket.title,
        description: ticket.description,
        column: 'todo',
        // Every label comes along; each one-off is re-issued so the two tickets' are independent
        labels: copyTicketLabelsForNewTicket(ticketLabelsOf(ticket), () => crypto.randomUUID()),
        ...(shellCommandId
          ? { external_provider: SHELL_COMMAND_TICKET_PROVIDER, external_id: shellCommandId }
          : {})
      })
      // Goal fields aren't part of the create payload — mirror them after creation
      if (ticket.goal_mode || ticket.goal_success_criteria) {
        await store.updateTicket(created.id, ticket.project_id, {
          goal_mode: ticket.goal_mode,
          goal_success_criteria: ticket.goal_success_criteria
        })
      }
      toast.success('Ticket duplicated')
    } catch {
      toast.error('Failed to duplicate ticket')
    }
  }, [ticket])

  // The run's own Duplicate: the server copies the run (and, for an orchestrator, its tickets);
  // the copy's ticket lands at the top of To Do. One at a time: an orchestrator of many tickets
  // takes a moment, and a second click would make a second copy.
  const duplicatingRunRef = useRef(false)
  const handleDuplicateRun = useCallback(async () => {
    if (!documentRunId || duplicatingRunRef.current) return
    duplicatingRunRef.current = true
    const progress = toast.loading(`Duplicating the ${runKindLower}…`)
    try {
      await useDocumentFlowStore.getState().duplicateRun(documentRunId)
      toast.success(`${runKind} duplicated: its copy is in To Do`, { id: progress })
    } catch (err) {
      // The server says why (still extracting, a board that refused a ticket)
      toast.error(
        err instanceof Error && err.message ? err.message : `Failed to duplicate the ${runKindLower}`,
        { id: progress }
      )
    } finally {
      duplicatingRunRef.current = false
    }
  }, [documentRunId, runKind, runKindLower])

  const handleAddToFavorites = useCallback(async () => {
    try {
      await useFavoriteTicketsStore.getState().createFavorite({
        title: ticket.title,
        description: ticket.description,
        goal_mode: ticket.goal_mode,
        goal_success_criteria: ticket.goal_success_criteria
      })
      toast.success('Added to favorites')
    } catch {
      toast.error('Failed to add to favorites')
    }
  }, [ticket.title, ticket.description, ticket.goal_mode, ticket.goal_success_criteria])

  const handleMoveToProject = useCallback(
    async (project: { id: string; name: string }) => {
      setShowMoveToProject(false)
      const sourceProjectId = ticket.project_id
      try {
        await useKanbanStore
          .getState()
          .moveTicketToProject(ticket.id, sourceProjectId, project.id)
        toast.success(`Moved to ${project.name}`, {
          action: {
            label: 'Undo',
            onClick: () => {
              useKanbanStore
                .getState()
                .moveTicketToProject(ticket.id, project.id, sourceProjectId)
                .catch(() => toast.error('Failed to undo move'))
            }
          }
        })
      } catch {
        toast.error('Failed to move ticket')
      }
    },
    [ticket.id, ticket.project_id]
  )

  const handleUnarchive = useCallback(async () => {
    try {
      await useKanbanStore.getState().unarchiveTicket(ticket.id, ticket.project_id)
      toast.success('Ticket unarchived')
    } catch {
      toast.error('Failed to unarchive ticket')
    }
  }, [ticket.id, ticket.project_id])

  const handleJumpToSession = useCallback(() => {
    if (!ticket.current_session_id) return
    const kanbanStore = useKanbanStore.getState()
    kanbanStore.markTicketRead(ticket.id, ticket.project_id)
    leaveBoardViews()
    if (connectionId) {
      // Connection mode: navigate to the connection and set session
      useConnectionStore.getState().selectConnection(connectionId)
      useSessionStore.getState().setActiveConnection(connectionId)
      useSessionStore.getState().setActiveSession(ticket.current_session_id)
    } else {
      // Project mode: navigate to the worktree/connection and set session
      if (connectionSession) {
        // Ticket has a connection session — navigate to connection context
        useConnectionStore.getState().selectConnection(connectionSession.connectionId)
        useSessionStore.getState().setActiveConnection(connectionSession.connectionId)
        useSessionStore.getState().setActiveSession(ticket.current_session_id)
      } else if (ticket.worktree_id) {
        useWorktreeStore.getState().selectWorktree(ticket.worktree_id)
        useSessionStore.getState().setActiveWorktree(ticket.worktree_id)
        useSessionStore.getState().setActiveSession(ticket.current_session_id)
      } else {
        // In pinned mode the current project context may not match the ticket's project;
        // navigate to it so the user lands in the right project.
        if (isPinnedMode && ticket.project_id) {
          useProjectStore.getState().selectProject(ticket.project_id)
        }
        useSessionStore.getState().setActiveSession(ticket.current_session_id)
      }
    }
  }, [ticket.current_session_id, ticket.id, ticket.worktree_id, ticket.project_id, connectionId, connectionSession, isPinnedMode])

  const handleGoToReview = useCallback(() => {
    if (!completedReviewSessionId) return
    const kanbanStore = useKanbanStore.getState()
    kanbanStore.markTicketRead(ticket.id, ticket.project_id)
    leaveBoardViews()
    if (ticket.worktree_id) {
      useWorktreeStore.getState().selectWorktree(ticket.worktree_id)
      useSessionStore.getState().setActiveWorktree(ticket.worktree_id)
    }
    useSessionStore.getState().setActiveSession(completedReviewSessionId)
  }, [completedReviewSessionId, ticket.worktree_id, ticket.id, ticket.project_id])

  const isSimpleTicket = ticket.current_session_id === null
  const isFlowTicket = ticket.current_session_id !== null
  const isTodo = ticket.column === 'todo'
  // Connection-project tickets have no single worktree — the assign/pre-assign
  // worktree flows don't apply to them.
  const isConnectionProjectTicket = useProjectStore(
    useCallback(
      (state) => state.projects.find((p) => p.id === ticket.project_id)?.kind === 'connection',
      [ticket.project_id]
    )
  )
  // Pinned board: a connection project's tag shows its member projects' icons, unless the
  // connection project was given a custom icon of its own (that one keeps winning).
  const connectionProjectTag =
    !!isPinnedMode && !connectionId && isConnectionProjectTicket && !projectTag?.iconUrl

  // ── Pin state for the project's BASE (default worktree / base instance) ──
  // Pinning any worktree of a project puts the whole project on the pinned
  // board, so the ticket's pin action targets the project's base rather than
  // the worktree the ticket happens to run on — it shows/hides every ticket of
  // the project there.
  const baseWorktreeId = useWorktreeStore(
    useCallback(
      (s) =>
        isConnectionProjectTicket
          ? null
          : (s.worktreesByProject.get(ticket.project_id)?.find((w) => w.is_default)?.id ?? null),
      [isConnectionProjectTicket, ticket.project_id]
    )
  )
  // ── Project shell commands in the context menu ──────────────────
  const shellCommandProject = useProjectStore(
    useCallback(
      (state) => state.projects.find((p) => p.id === ticket.project_id) ?? null,
      [ticket.project_id]
    )
  )
  const shellCommands = useMemo(
    () => getRunnableShellCommands(shellCommandProject),
    [shellCommandProject]
  )
  // Set only when the ticket runs on a non-base worktree of its project: the menu then
  // lists the commands twice, once for that worktree and once for the base branch.
  const shellCommandWorktreeLabel = useWorktreeStore(
    useCallback(
      (s) => {
        if (!ticket.worktree_id) return null
        const found = s.worktreesByProject
          .get(ticket.project_id)
          ?.find((w) => w.id === ticket.worktree_id)
        if (!found || found.is_default) return null
        return found.name || found.branch_name || 'Worktree'
      },
      [ticket.project_id, ticket.worktree_id]
    )
  )
  const shellCommandBaseLabel = useWorktreeStore(
    useCallback(
      (s) => {
        const base = s.worktreesByProject.get(ticket.project_id)?.find((w) => w.is_default)
        return base?.branch_name || base?.name || 'Base branch'
      },
      [ticket.project_id]
    )
  )
  // worktreeId null => the project's base worktree, like a launch from the project menu
  const handleRunShellCommand = useCallback(
    (command: ProjectShellCommand, worktreeId: string | null) => {
      void runShellCommandFromMenu({
        projectId: ticket.project_id,
        commandId: command.id,
        commandName: command.name,
        worktreeId
      })
    },
    [ticket.project_id]
  )

  const baseConnectionId = useConnectionStore(
    useCallback(
      (s) =>
        isConnectionProjectTicket
          ? (s.connections.find((c) => c.saved_project_id === ticket.project_id && isBaseInstance(c))
              ?.id ?? null)
          : null,
      [isConnectionProjectTicket, ticket.project_id]
    )
  )
  const isBasePinned = usePinnedStore(
    useCallback(
      (s) => {
        if (baseWorktreeId) return s.pinnedWorktreeIds.has(baseWorktreeId)
        if (baseConnectionId) return s.pinnedConnectionIds.has(baseConnectionId)
        return false
      },
      [baseWorktreeId, baseConnectionId]
    )
  )
  const baseLabel = isConnectionProjectTicket ? 'base instance' : 'base worktree'

  const handleUnassignWorktree = useCallback(async () => {
    try {
      await useKanbanStore.getState().updateTicket(ticket.id, ticket.project_id, {
        worktree_id: null
      })
      toast.success('Worktree unassigned')
    } catch {
      toast.error('Failed to unassign worktree')
    }
  }, [ticket.id, ticket.project_id])

  // The pre-assign picker links the ticket to the session a worktree already has, and a later
  // session there picks it up: one its orchestrator will launch stays the run's to start
  const openPreAssignPicker = useCallback(() => {
    const orchestrated = orchestratorLaunchRefusal(ticket.id)
    if (orchestrated) {
      toast.error(orchestrated)
      return
    }
    setShowPreAssignPicker(true)
  }, [ticket.id])

  const handleToggleBasePin = useCallback(async () => {
    const found = await setProjectBasePinned(ticket.project_id, !isBasePinned)
    if (!found) toast.error(`No ${baseLabel} found for this project`)
  }, [isBasePinned, ticket.project_id, baseLabel])

  const handleEditContext = useCallback(() => {
    if (!ticket.worktree_id) return
    useFileViewerStore.getState().openContextEditor(ticket.worktree_id)
  }, [ticket.worktree_id])

  const handleResumeGoal = useCallback(async () => {
    if (!ticket.current_session_id) return
    if (!ticket.worktree_id) {
      toast.error('No worktree assigned to this ticket')
      return
    }

    const worktrees = Array.from(useWorktreeStore.getState().worktreesByProject.values()).flat()
    const worktree = worktrees.find((w) => w.id === ticket.worktree_id)
    if (!worktree) {
      toast.error('Worktree not found')
      return
    }

    try {
      const result = unwrapEnvelope(
        await opencodeApi.command(
          worktree.path,
          ticket.current_session_id,
          'goal',
          'resume'
        )
      )
      if (!result.success) {
        toast.error(result.error ?? 'Failed to resume goal')
      }
    } catch (err) {
      console.error('Failed to resume goal:', err)
      toast.error('Failed to resume goal')
    }
  }, [ticket.current_session_id, ticket.worktree_id])

  // ── Continue an errored session ──────────────────────────────────
  // Sends a bare "continue" follow-up through the shared ticket send path
  // (CLI sessions via their PTY, SDK sessions via the prompt API).
  const [isContinuing, setIsContinuing] = useState(false)
  const handleContinue = useCallback(async () => {
    if (isContinuing) return
    setIsContinuing(true)
    try {
      await continueTicketSession({
        id: ticket.id,
        project_id: ticket.project_id,
        current_session_id: ticket.current_session_id,
        mode: ticket.mode
      })
    } finally {
      setIsContinuing(false)
    }
  }, [isContinuing, ticket.id, ticket.project_id, ticket.current_session_id, ticket.mode])

  const handleMarkChange = useCallback(async (value: string) => {
    try {
      await useKanbanStore.getState().updateTicket(ticket.id, ticket.project_id, {
        mark: value === 'none' ? null : value as TicketMark
      })
    } catch {
      toast.error('Failed to update ticket mark')
    }
  }, [ticket.id, ticket.project_id])

  const canToggleAutoApprove =
    !isArchived && !blockingDiagnostic && canToggleAutoApprovePlan(ticket, linkedSessionAgentSdk)

  const handleToggleAutoApprove = useCallback(async () => {
    const next = !ticket.auto_approve_plan
    try {
      await useKanbanStore.getState().updateTicket(ticket.id, ticket.project_id, {
        auto_approve_plan: next
      })
      // Mirror the durable flag into the hook server's in-memory armed registry
      // when a claude-cli session is already live; sessions armed before they
      // exist are registered by the status listener on their first planning turn.
      if (ticket.current_session_id && isAgentCli(linkedSessionAgentSdk)) {
        await terminalApi.setClaudeCliPlanAutoApprove(ticket.current_session_id, next)
      }
    } catch {
      toast.error('Failed to toggle auto approve')
    }
  }, [
    ticket.id,
    ticket.project_id,
    ticket.auto_approve_plan,
    ticket.current_session_id,
    linkedSessionAgentSdk
  ])

  const handleSaveNote = useCallback(async (note: string | null) => {
    try {
      await useKanbanStore.getState().updateTicket(ticket.id, ticket.project_id, { note })
    } catch (err) {
      toast.error(`Failed to save note: ${err instanceof Error ? err.message : String(err)}`)
    }
  }, [ticket.id, ticket.project_id])

  // Before launch the dragon is blue while the tickets are extracted and green once ready
  const eliteLook: EliteDragonLook =
    isError || isEliteError
      ? 'error'
      : documentRunPhase === 'extracting'
        ? 'blue'
        : documentRunPhase === 'ready'
          ? 'green'
          : isEliteActive
            ? 'gold'
            : documentRunPhase === 'completed'
              ? 'silver-complete'
              : 'silver'

  return (
    <>
      <Popover open={showPRPicker} onOpenChange={setShowPRPicker}>
        <ContextMenu open={isContextMenuOpen} onOpenChange={handleLabelMenuOpenChange}>
          <ContextMenuTrigger asChild>
            <PopoverAnchor asChild>
              <div
                data-testid={`kanban-ticket-${ticket.id}`}
                data-ticket-id={ticket.id}
                data-project-id={ticket.project_id}
                data-ticket-key={domTicketKey}
                data-sidebar-hover-highlight={isSidebarHoverHighlighted ? '' : undefined}
                data-launching={launchPhase ? '' : undefined}
                aria-busy={launchPhase ? true : undefined}
                draggable={!isArchived && !blockingDiagnostic && !isRunTicketHeld && !launchPhase}
                onDragStart={handleDragStart}
                onDragEnd={handleDragEnd}
                onClick={handleClick}
                onMouseDown={handleMouseDown}
                onContextMenuCapture={handleContextMenuCapture}
                onMouseEnter={handleMouseEnter}
                onMouseLeave={handleMouseLeave}
                className={cn(
                  'group cursor-pointer rounded-md border bg-card px-2.5 pt-2.5 pb-2 transition-[border-color,background-color] duration-150',
                  'hover:border-muted-foreground/35',
                  // Shift-dragging the card (a document run's ticket: finish the whole run on
                  // Done/Merged, or with ⌘ as well archive it unchecked; any other: Merged →
                  // Done without the merge checks) needs the
                  // element under the mouse itself to be draggable —
                  // see .ticket-draggable in globals.css
                  'ticket-draggable',
                  // Type cues: a shell command has a torn-receipt bottom edge, the ticket of
                  // a document run (an orchestrator) wears the elite dragon
                  isShellCommandTicket &&
                    'ticket-jagged relative mb-1.5 rounded-b-none !border-b-transparent',
                  isShellCommandTicket &&
                    !hasHoverHighlight &&
                    isError &&
                    '[--ticket-jag-color:#ef4444b3]',
                  // An orchestrator ticket wears the elite dragon frame: the card makes room
                  // for the dragon on its top-left corner (it rises above the card and reaches
                  // past its left edge), and the trim is gold while the run is at work, silver
                  // otherwise. A red perimeter (an errored run or session) replaces the trim.
                  isDocumentRunTicket && 'relative mt-5 min-h-[118px] pt-3 pr-3 pb-2.5 pl-[34px]',
                  isDocumentRunTicket && !hasHoverHighlight && 'ticket-elite',
                  isDocumentRunTicket &&
                    !hasHoverHighlight &&
                    !isError &&
                    !isEliteError &&
                    (isEliteActive ? 'ticket-elite-gold' : 'ticket-elite-silver'),
                  isDragging && 'invisible',
                  isArchived && 'opacity-50 cursor-default',
                  (isBlocked || blockingDiagnostic) && 'opacity-60',
                  // A launch on its way: everything but the line that says so is dimmed
                  launchPhase && 'cursor-progress [&>*:not([data-launch-status])]:opacity-45',
                  // Highlighted as a blocker of the currently hovered ticket
                  isHighlightedAsBlocker && 'border-dashed !border-amber-500/70 ring-1 ring-amber-500/30',
                  // Linked to the sidebar project/worktree/connection under the pointer
                  !isHighlightedAsBlocker &&
                    isSidebarHoverHighlighted &&
                    '!border-sky-400 ring-2 ring-sky-400/70 bg-sky-400/10',
                  // API-errored session: full red perimeter, overriding mode
                  // rails and mark stripes until the session is relaunched
                  !hasHoverHighlight &&
                    (isError || isEliteError) &&
                    '!border-red-500/70 ring-1 ring-red-500/25',
                  !hasHoverHighlight && !isError && borderState === 'default' && 'border-border',
                  // A document run's ticket carries the run's state in its left stripe
                  !hasHoverHighlight && documentRunToneClass,
                  // Mode cue lives in a 2px left rail; the perimeter stays neutral
                  !hasHoverHighlight && !isError && borderState === 'blue' && 'border-border border-l-2 !border-l-blue-500/60',
                  !hasHoverHighlight && !isError && borderState === 'violet' && 'border-border border-l-2 !border-l-violet-500/60',
                  // A PRD ticket ("New PRD → orchestrator ticket…") is teal from draft to
                  // orchestrator: a dashed outline while it is a draft that waits to be
                  // launched, a solid one once its flow is on. After the mode rails, whose neutral
                  // perimeter it replaces (the rail itself stays)
                  !hasHoverHighlight &&
                    !isError &&
                    isPrdTicket &&
                    'border-teal-500/45 bg-teal-500/[0.06]',
                  !hasHoverHighlight && !isError && prdDraft && 'border-dashed',
                  // Left accent stripe for marks
                  !isError && !isSidebarHoverHighlighted && ticket.mark === 'common' && 'border-l-2 !border-l-green-500',
                  !isError && !isSidebarHoverHighlighted && ticket.mark === 'rare' && 'border-l-2 !border-l-blue-500',
                  !isError && !isSidebarHoverHighlighted && ticket.mark === 'epic' && 'border-l-2 !border-l-pink-500',
                  !isError && !isSidebarHoverHighlighted && ticket.mark === 'legendary' && 'border-l-2 !border-l-orange-500',
                  // The session waits for a permission: room for the gutter on the right edge
                  permissionKind && 'relative',
                  permissionKind && (isDocumentRunTicket ? 'pr-[34px]' : 'pr-8')
                )}
              >
            {isDocumentRunTicket && <EliteDragonIcon look={eliteLook} />}
            {/* The session waits for a permission or a command approval: the gutter on the
                right edge. A click on it opens the ticket, as anywhere else on the card. */}
            {permissionKind && (
              <TicketPermissionGutter
                kind={permissionKind}
                detail={permissionDetail}
                // The torn bottom edge of a shell-command ticket is square
                className={isShellCommandTicket ? 'rounded-br-none' : undefined}
              />
            )}
            {/* Title + top-right indicators */}
            <div
              className={cn(
                'flex items-start justify-between gap-2',
                // Above the dragon, whose head may reach the title's first line
                isDocumentRunTicket && 'relative z-[3]'
              )}
            >
              {ticket.unread && (
                <span
                  data-testid="ticket-unread-dot"
                  title="Unread — just moved to review"
                  className="mt-[6px] h-1.5 w-1.5 shrink-0 rounded-full bg-foreground/70"
                />
              )}
              {/* Shell-command ticket: a terminal prompt tile in front of the title */}
              {isShellCommandTicket && (
                <span
                  data-testid="ticket-shell-command-icon"
                  title={
                    ticket.current_session_id
                      ? 'Shell command'
                      : 'Shell command — drag to In Progress to run it'
                  }
                  className="mt-px inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border border-border bg-muted text-muted-foreground"
                >
                  <TerminalIcon className="h-2.5 w-2.5" strokeWidth={2.5} />
                </span>
              )}
              {/* PRD ticket: a document tile in front of the title, for the draft and the flow */}
              {isPrdTicket && (
                <span
                  data-testid="ticket-prd-icon"
                  data-prd-state={prdDraft ? 'draft' : 'flow'}
                  title={
                    prdDraft
                      ? 'PRD draft — saved for later. Drag to In Progress to launch it'
                      : 'PRD → orchestrator ticket'
                  }
                  className={cn(
                    'mt-px inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border border-teal-500/40 bg-teal-500/10 text-teal-600 dark:text-teal-400',
                    prdDraft && 'border-dashed'
                  )}
                >
                  <ScrollText className="h-2.5 w-2.5" strokeWidth={2.5} />
                </span>
              )}
              <div className="min-w-0 flex-1">
                {/* The key gets its own line above the title: inline, a child's "parent › own"
                    chip would squeeze the title into a narrow column. A peer's ticket carries
                    the peer's key as-is. */}
                <TicketKeyBadge ticket={ticket} className="mb-0.5" />
                <p
                  className={cn(
                    'text-[13px] leading-[1.4] text-foreground break-words',
                    // Unread (just landed in review): bold until opened
                    ticket.unread ? 'font-bold' : 'font-medium'
                  )}
                >
                  <HighlightedText text={ticket.title} normQuery={normQuery} />
                </p>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span
                  data-testid="ticket-transition-age"
                  title="Time since last column change"
                  className="text-[10px] tabular-nums text-muted-foreground/60"
                >
                  {transitionAgeText}
                </span>
                {tokenText && (
                  <span className="text-[10px] tabular-nums text-muted-foreground">
                    {tokenText}
                  </span>
                )}
                {blockingDiagnostic && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="inline-flex text-destructive">
                        <AlertTriangle className="h-3.5 w-3.5" />
                      </span>
                    </TooltipTrigger>
                    <TooltipContent side="top" sideOffset={8}>
                      {blockingDiagnostic.message}
                    </TooltipContent>
                  </Tooltip>
                )}
                {isExternalTicket && ticket.external_provider && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation()
                      if (ticket.external_url) {
                        systemApi.openInChrome(ticket.external_url)
                      }
                    }}
                    className="transition-opacity hover:opacity-80"
                    title={`${getProviderLabel(ticket.external_provider)} #${ticket.external_id}`}
                  >
                    <ProviderIcon provider={ticket.external_provider} />
                  </button>
                )}
              </div>
            </div>

            {/* Labels: their own full-width row right under the title, every one shown (they
                wrap), apart from the system pills below.
                The tag of the follow-up shortcut last sent to the ticket leads the row. */}
            <TicketLabelRow
              labels={ticketLabels}
              // The follow-up shortcut last sent to the session, until its next prompt
              shortcutTag={ticketShortcutTagOf(ticket)}
              // Above the dragon too, which reaches past the title on a run's ticket
              className={isDocumentRunTicket ? 'relative z-[3]' : undefined}
            />

            {/* Document run: marker, progress and state of the run this ticket stands for */}
            {documentRunId && documentRunView && (
              <DocumentRunTicketBody
                runId={documentRunId}
                view={documentRunView}
                documentPath={documentPath}
                error={isError || isEliteError}
              >
                {/* The sessions started from the run's dashboard (migrations, manual steps, a
                    new session), named while they run. */}
                <DocumentRunSpawnedSessions runId={documentRunId} runTicket={ticket} />
              </DocumentRunTicketBody>
            )}
            {/* Document run: its PRs (one per repository); the dashboard has the button that makes them */}
            {documentRunId && documentRunView && (
              <DocumentRunPRLinks runId={documentRunId} prs={documentRunPRs} />
            )}
            {/* Document run: its tickets, folded into this card as rows (a setting; the board
                hides their own cards then). A peer's run has no local rows to fold. */}
            {documentRunId && <DocumentRunChildren runTicket={ticket} />}

            {/* Description match snippet (board search) */}
            {descriptionSnippet && (
              <p
                data-testid="board-search-snippet"
                className="mt-1.5 truncate border-l-2 border-border pl-2 text-[11px] leading-snug text-muted-foreground"
              >
                {descriptionSnippet.prefixEllipsis && '…'}
                {descriptionSnippet.before}
                <mark className="bg-foreground/12 text-foreground rounded-[3px] px-px">
                  {descriptionSnippet.match}
                </mark>
                {descriptionSnippet.after}
                {descriptionSnippet.suffixEllipsis && '…'}
              </p>
            )}

            {/* Badges + progress row */}
            {(hasAttachments || hasNote || worktreeName || queuedBranchLabel || projectTag || hasConnectionTag || ticket.plan_ready || isError || launchStall || isInMergeQueue || rightAlignedSlot || isArchived || isBlocked || blockingDiagnostic || isRunProcessAlive || ticket.github_pr_number || isCreatingPR || isForwardedToTelegram || ticket.goal_mode || ticket.auto_approve_plan || activeRemoteLaunch || showModelBadge || backgroundWork || docEditQueueTooltip || worktreeClean || prdPill || prdDraft) && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1">
                {/* Archived badge */}
                {isArchived && (
                  <span className={cn(ticketPillClass, 'italic')}>
                    <Archive className="h-2.5 w-2.5" />
                    Archived
                  </span>
                )}
                {/* Remote launch badge */}
                {activeRemoteLaunch && (
                  <span
                    data-testid="ticket-remote-badge"
                    className={cn(ticketPillBaseClass, 'border-sky-500/30 bg-sky-500/10 text-sky-500')}
                  >
                    <RadioTower className="h-2.5 w-2.5" />
                    Remote
                  </span>
                )}
                {/* PRD flow pill: the step the ticket's flow is at, and "Retry" once it stopped */}
                {prdFlow && prdPill && (
                  <>
                    <span
                      data-testid="ticket-prd-flow-pill"
                      data-stage={prdFlow.stage}
                      data-status={prdFlow.status}
                      title={prdPill.hint}
                      className={tonePillClass(prdPill.tone)}
                    >
                      <ScrollText className="h-2.5 w-2.5" />
                      {prdPill.label}
                    </span>
                    {prdPill.canRetry && (
                      <button
                        type="button"
                        data-testid="ticket-prd-flow-retry"
                        title="Continue the PRD flow where it stopped"
                        className={cn(
                          ticketPillClass,
                          'hover:bg-accent hover:text-foreground transition-colors'
                        )}
                        onClick={(e) => {
                          e.stopPropagation()
                          void retryPrdFlow(ticket.id)
                        }}
                      >
                        <RotateCw className="h-2.5 w-2.5" />
                        Retry
                      </button>
                    )}
                  </>
                )}
                {/* PRD draft pill: saved for later, with "Launch" beside it */}
                {prdDraft && (
                  <>
                    <span
                      data-testid="ticket-prd-draft-pill"
                      title={
                        prdDraft.prompt
                          ? 'A PRD flow saved for later. Click the card to edit it; nothing runs until you launch it.'
                          : 'A PRD flow saved for later. It has no prompt yet: click the card to write it.'
                      }
                      className={cn(
                        ticketPillBaseClass,
                        'border-dashed border-teal-500/40 bg-teal-500/10 text-teal-600 dark:text-teal-400'
                      )}
                    >
                      <ScrollText className="h-2.5 w-2.5" />
                      PRD draft
                    </span>
                    {!launchPhase && (
                      <button
                        type="button"
                        data-testid="ticket-prd-draft-launch"
                        title="Start the PRD flow of this draft"
                        className={cn(
                          ticketPillClass,
                          'hover:bg-accent hover:text-foreground transition-colors'
                        )}
                        onClick={(e) => {
                          e.stopPropagation()
                          void launchSavedPrdFlowDraft(ticket.id)
                        }}
                      >
                        <Play className="h-2.5 w-2.5" />
                        Launch
                      </button>
                    )}
                  </>
                )}
                {isForwardedToTelegram && (
                  <span
                    title="Forwarding to Telegram"
                    className={cn(ticketPillBaseClass, 'border-[#229ED9]/30 bg-[#229ED9]/10 text-[#229ED9]')}
                  >
                    <Send className="h-2.5 w-2.5" />
                  </span>
                )}
                {blockingDiagnostic && (
                  <span className={cn(ticketPillBaseClass, 'border-destructive/30 bg-destructive/10 text-destructive')}>
                    <AlertTriangle className="h-2.5 w-2.5" />
                    Markdown
                  </span>
                )}
                {/* Blocked badge */}
                {isBlocked && (
                  <span className={cn(ticketPillBaseClass, 'border-amber-500/30 bg-amber-500/10 text-amber-500')}>
                    <Lock className="h-2.5 w-2.5" />
                    {unresolvedBlockerCount}
                  </span>
                )}
                {/* Queued launch target badge — branch the queued ticket will run on */}
                {queuedBranchLabel && (
                  <span
                    data-testid="ticket-queued-branch"
                    className={ticketPillClass}
                  >
                    <GitBranch className="h-2.5 w-2.5" />
                    {queuedBranchLabel}
                  </span>
                )}
                {/* Document run task judged done, waiting for the run's serial merge lane */}
                {isInMergeQueue && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        data-testid="kanban-ticket-merge-queue"
                        className={cn(ticketPillBaseClass, 'border-blue-500/30 bg-blue-500/10 text-blue-500 cursor-help')}
                      >
                        <GitMerge className="h-2.5 w-2.5" />
                        In merge queue
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>
                      Ready to merge. The orchestrator is merging another ticket of the run first.
                    </TooltipContent>
                  </Tooltip>
                )}
                {/* Document run task merged, waiting for the run's serial document edit lane */}
                {docEditQueueTooltip && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        data-testid="kanban-ticket-doc-edit-queue"
                        className={cn(ticketPillBaseClass, 'border-pink-500/30 bg-pink-500/10 text-pink-500 cursor-help')}
                      >
                        <FileClock className="h-2.5 w-2.5" />
                        {DOCUMENT_EDIT_QUEUED_LABEL}
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>{docEditQueueTooltip}</TooltipContent>
                  </Tooltip>
                )}
                {/* Run task the orchestrator is finished with: its worktree is cleaned, or waits its turn */}
                {worktreeClean && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        data-testid="kanban-ticket-worktree-clean"
                        data-state={worktreeClean}
                        className={cn(ticketPillBaseClass, 'border-cyan-500/30 bg-cyan-500/10 text-cyan-500 cursor-help')}
                      >
                        {worktreeClean === 'cleaning' ? (
                          <Loader2 className="h-2.5 w-2.5 animate-spin" />
                        ) : (
                          <Eraser className="h-2.5 w-2.5" />
                        )}
                        {worktreeClean === 'cleaning'
                          ? WORKTREE_CLEANING_LABEL
                          : WORKTREE_CLEAN_QUEUED_LABEL}
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>{describeWorktreeClean(worktreeClean)}</TooltipContent>
                  </Tooltip>
                )}
                {/* Running subagents in the linked claude-cli session */}
                {backgroundWork && backgroundWork.runningSubagents > 0 && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        data-testid="kanban-ticket-running-subagents"
                        className={cn(ticketPillBaseClass, 'border-violet-500/30 bg-violet-500/10 text-violet-500 cursor-help')}
                      >
                        <Bot className="h-2.5 w-2.5" />
                        {backgroundWork.runningSubagents}
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>
                      {backgroundWork.runningSubagents === 1
                        ? '1 subagent running'
                        : `${backgroundWork.runningSubagents} subagents running`}
                    </TooltipContent>
                  </Tooltip>
                )}
                {/* Running background shells in the linked claude-cli session */}
                {backgroundWork && backgroundWork.runningShells > 0 && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        data-testid="kanban-ticket-running-shells"
                        className={cn(ticketPillBaseClass, 'border-emerald-500/30 bg-emerald-500/10 text-emerald-500 cursor-help')}
                      >
                        <SquareTerminal className="h-2.5 w-2.5" />
                        {backgroundWork.runningShells}
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>
                      {backgroundWork.runningShells === 1
                        ? '1 background shell running'
                        : `${backgroundWork.runningShells} background shells running`}
                    </TooltipContent>
                  </Tooltip>
                )}
                {/* Running monitors in the linked claude-cli session */}
                {backgroundWork && backgroundWork.runningMonitors > 0 && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        data-testid="kanban-ticket-running-monitors"
                        className={cn(ticketPillBaseClass, 'border-cyan-500/30 bg-cyan-500/10 text-cyan-500 cursor-help')}
                      >
                        <Radar className="h-2.5 w-2.5" />
                        {backgroundWork.runningMonitors}
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>
                      {backgroundWork.runningMonitors === 1
                        ? '1 monitor running'
                        : `${backgroundWork.runningMonitors} monitors running`}
                      {backgroundWork.monitors?.some(Boolean) && (
                        <span className="block max-w-xs text-muted-foreground">
                          {backgroundWork.monitors.filter(Boolean).join(' · ')}
                        </span>
                      )}
                    </TooltipContent>
                  </Tooltip>
                )}
                {/* Attachment badge */}
                {hasAttachments && (
                  <span
                    data-testid="kanban-ticket-attachments"
                    className={ticketPillClass}
                  >
                    <Paperclip className="h-2.5 w-2.5" />
                    {ticket.attachments.length}
                  </span>
                )}
                {/* Note badge */}
                {hasNote && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        data-testid="kanban-ticket-note"
                        className={cn(ticketPillClass, 'cursor-help')}
                      >
                        <StickyNote className="h-2.5 w-2.5" />
                      </span>
                    </TooltipTrigger>
                    <TooltipContent className="max-w-xs whitespace-pre-wrap break-words">
                      {ticket.note}
                    </TooltipContent>
                  </Tooltip>
                )}

                {/* Model badge — only for multi-model duplicate groups */}
                {showModelBadge && <TicketModelBadge ticket={ticket} />}

                {/* Project tag (connection mode) or worktree name badge */}
                {projectTag && connectionProjectTag ? (
                  // A connection project's default icon: its member projects' icons
                  <ConnectionProjectTicketTag
                    projectId={ticket.project_id}
                    name={projectTag.name}
                    color={projectTag.color}
                  />
                ) : projectTag ? (
                  <span className={ticketPillClass}>
                    {projectTag.iconUrl ? (
                      <img
                        src={projectTag.iconUrl}
                        alt=""
                        aria-hidden="true"
                        data-testid="kanban-ticket-project-icon"
                        className="h-3 w-3 shrink-0 object-contain rounded-sm"
                      />
                    ) : (
                      <span
                        className="h-2 w-2 rounded-full shrink-0"
                        style={{ backgroundColor: projectTag.color }}
                      />
                    )}
                    {projectTag.name}
                  </span>
                ) : worktreeName ? (
                  <span className={ticketPillClass}>
                    {worktreeName}
                  </span>
                ) : null}

                {/* Connection tag: the ticket's session runs in a connection (every board) */}
                {hasConnectionTag && ticketConnectionId && (
                  <TicketConnectionTag connectionId={ticketConnectionId} />
                )}

                {/* PR badge (a run's ticket lists its PRs in its own row below) */}
                {!isDocumentRunTicket && ticket.github_pr_number && ticket.github_pr_url && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation()
                      systemApi.openInChrome(ticket.github_pr_url!)
                    }}
                    title={`Open PR #${ticket.github_pr_number} in browser`}
                    className={cn(ticketPillClass, 'hover:border-muted-foreground/35 hover:text-foreground transition-colors')}
                  >
                    <GitPullRequest className="h-2.5 w-2.5" />
                    #{ticket.github_pr_number}
                  </button>
                )}

                {/* Creating PR indicator */}
                {isCreatingPR && (
                  <span className={ticketPillClass}>
                    <Loader2 className="h-2.5 w-2.5 animate-spin" />
                    Creating PR...
                  </span>
                )}

                {/* Run process alive indicator */}
                {isRunProcessAlive && (
                  <PulseAnimation className="h-3 w-3 text-emerald-500 shrink-0" />
                )}

                {/* Plan ready badge */}
                {ticket.plan_ready && (
                  <span className={cn(ticketPillBaseClass, 'border-violet-500/30 bg-violet-500/10 text-violet-500')}>
                    Plan ready
                  </span>
                )}

                {/* Auto-approve plan badge */}
                {ticket.auto_approve_plan && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        data-testid="kanban-ticket-auto-approve"
                        className={cn(ticketPillBaseClass, 'border-violet-500/30 bg-violet-500/10 text-violet-500 cursor-help')}
                      >
                        <FastForward className="h-2.5 w-2.5" />
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>
                      Auto approve plan: implementation starts automatically when the plan is ready
                    </TooltipContent>
                  </Tooltip>
                )}

                {/* Error badge + Continue nudge for the linked session */}
                {/* claude-cli spawn that never got going: nothing has run yet */}
                {launchStall && (
                  <span
                    data-testid="kanban-ticket-not-started-badge"
                    title={
                      launchStall === 'awaiting_trust'
                        ? 'Claude has not started: it is waiting on its folder-trust prompt. Open the session and answer "Yes, I trust this folder".'
                        : 'Claude has not started: no session start was reported. Open the session to see what it is waiting on.'
                    }
                    className={cn(ticketPillBaseClass, 'border-amber-500/30 bg-amber-500/10 text-amber-500')}
                  >
                    <Hourglass className="h-2.5 w-2.5" />
                    {launchStall === 'awaiting_trust' ? 'Not started · trust prompt' : 'Not started'}
                  </span>
                )}
                {isError && (
                  <>
                    <span
                      data-testid="kanban-ticket-error-badge"
                      title={errorTitle}
                      className={cn(ticketPillBaseClass, 'border-red-500/30 bg-red-500/10 text-red-500')}
                    >
                      <AlertCircle className="h-2.5 w-2.5" />
                      Error
                    </span>
                    {/* A shell command has no agent to nudge: it is re-run from its session */}
                    {!isShellCommandTicket && (
                      <button
                        type="button"
                        data-testid="kanban-ticket-continue"
                        title='Send "continue" to the linked session'
                        disabled={isContinuing || !ticket.current_session_id}
                        className={cn(
                          ticketPillClass,
                          'hover:bg-accent hover:text-foreground transition-colors disabled:opacity-60'
                        )}
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleContinue()
                        }}
                      >
                        {isContinuing ? (
                          <Loader2 className="h-2.5 w-2.5 animate-spin" />
                        ) : (
                          <Play className="h-2.5 w-2.5" />
                        )}
                        Continue
                      </button>
                    )}
                  </>
                )}

                {(() => {
                  switch (rightAlignedSlot) {
                    case 'conflicts': {
                      const isConflictFlowActive =
                        conflictFlow?.phase === 'starting' ||
                        conflictFlow?.phase === 'running' ||
                        conflictFlow?.phase === 'refreshing'
                      if (isConflictFlowActive) {
                        return (
                          <span
                            data-testid="kanban-ticket-conflict-progress"
                            className="ml-auto flex items-center gap-1.5"
                            onClick={(e) => {
                              e.stopPropagation()
                              if (conflictFlow?.phase !== 'starting') openAttachedSession()
                            }}
                          >
                            <IndeterminateProgressBar
                              mode={ticket.mode || 'build'}
                              isFixingConflicts
                              className="w-20"
                            />
                          </span>
                        )
                      }

                      if (mergeConflictMode === 'always-ask') {
                        return (
                          <span className="ml-auto" onClick={(e) => e.stopPropagation()}>
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <button
                                  className="inline-flex items-center rounded-[5px] border border-destructive/30 bg-destructive/8 px-2 py-0.5 text-[11px] font-medium text-destructive hover:bg-destructive/15 transition-colors"
                                  data-testid="kanban-ticket-fix-conflicts"
                                >
                                  <AlertTriangle className="h-3 w-3 mr-1" />
                                  Fix conflicts
                                  <ChevronDown className="h-3 w-3 ml-1" />
                                </button>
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
                          </span>
                        )
                      }

                      return (
                        <button
                          className="ml-auto inline-flex items-center rounded-[5px] border border-destructive/30 bg-destructive/8 px-2 py-0.5 text-[11px] font-medium text-destructive hover:bg-destructive/15 transition-colors"
                          data-testid="kanban-ticket-fix-conflicts"
                          onClick={(e) => {
                            e.stopPropagation()
                            void startFixFlow()
                          }}
                        >
                          <AlertTriangle className="h-3 w-3 mr-1" />
                          Fix conflicts
                        </button>
                      )
                    }
                    // A merged ticket's session updating the run's document. A click falls
                    // through to the card, which opens the ticket and its session, as on 'busy'.
                    // Stopped for the user, it waits: no moving bar, the orange of a question.
                    case 'editing-document':
                      return (
                        <span data-testid="kanban-ticket-editing-document" className="ml-auto flex items-center gap-1.5">
                          {documentEdit === 'waiting' ? (
                            <span
                              data-testid="kanban-ticket-document-edit-waiting"
                              title="The session stopped while it edits the run's document: answer it, or skip the document update in the run's dashboard"
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-orange-500"
                            >
                              <MessageCircleQuestion className="h-3 w-3" />
                              Waiting for you
                            </span>
                          ) : (
                            <>
                              <IndeterminateProgressBar
                                mode={ticket.mode || 'build'}
                                isEditingDocument
                                className="w-20"
                              />
                              <span className="text-[11px] font-medium text-pink-500">
                                {EDITING_DOCUMENT_LABEL}
                              </span>
                            </>
                          )}
                        </span>
                      )
                    case 'busy':
                      return (
                        <span data-testid="kanban-ticket-progress" className="ml-auto flex items-center gap-1.5">
                          {timerText && (
                            <span className={cn(
                              'text-[10px] tabular-nums font-normal',
                              isAsking
                                ? 'text-orange-500'
                                : isResolvingConflicts
                                  ? 'text-red-500'
                                  : isEditingDocument
                                    ? 'text-pink-500'
                                    : ticket.mode === 'build'
                                      ? 'text-blue-500'
                                      : 'text-violet-500'
                            )}>
                              {timerText}
                            </span>
                          )}
                          <IndeterminateProgressBar
                            mode={ticket.mode!}
                            isAsking={isAsking}
                            isFixingConflicts={isResolvingConflicts && !isAsking}
                            isEditingDocument={isEditingDocument && !isAsking}
                            className="w-20"
                          />
                          {isAsking && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-orange-500">
                              <MessageCircleQuestion className="h-3 w-3" />
                              Question
                            </span>
                          )}
                        </span>
                      )
                    case 'awaiting':
                      return (
                        <span
                          data-testid="ticket-awaiting-completion"
                          title={awaitingNote.title}
                          className="ml-auto flex items-center gap-1 text-amber-500"
                        >
                          <Hourglass
                            className="h-3 w-3"
                            aria-label="Still waiting for the agent to finish"
                          />
                          {awaitingNote.label && (
                            <span
                              data-testid="ticket-awaiting-wakeup-time"
                              className="text-[11px] font-medium tabular-nums"
                            >
                              {awaitingNote.label}
                            </span>
                          )}
                        </span>
                      )
                    case 'reviewing':
                      return (
                        <span data-testid="kanban-ticket-reviewing" className="ml-auto flex items-center gap-1.5">
                          <IndeterminateProgressBar mode={ticket.mode || 'build'} isReviewing className="w-20" />
                        </span>
                      )
                    case 'completed-review':
                      return (
                        <button
                          data-testid="kanban-ticket-go-to-review"
                          onClick={(e) => { e.stopPropagation(); handleGoToReview() }}
                          className="ml-auto inline-flex items-center gap-1 text-[11px] font-medium text-emerald-500 hover:underline cursor-pointer"
                        >
                          <Check className="h-3 w-3" />
                          Go to review
                        </button>
                      )
                    default:
                      return null
                  }
                })()}

                {/* Goal mode badge */}
                {ticket.goal_mode && (() => {
                  const isComplete = goalStatus === 'complete'
                  const isPaused = goalStatus === 'paused' || goalStatus === 'budgetLimited'
                  const tooltipText = isComplete ? 'Goal complete' : isPaused ? 'Goal paused' : 'Goal mode'

                  const badge = (
                    <span
                      data-testid="kanban-ticket-goal"
                      onContextMenu={isPaused ? (e) => e.stopPropagation() : undefined}
                      className={cn(
                        'inline-flex items-center rounded-full border border-border bg-secondary px-1.5 py-0.5 text-foreground',
                        isPaused ? 'cursor-context-menu' : 'cursor-help',
                        !hasRightAlignedStatus && 'ml-auto'
                      )}
                    >
                      <span className="relative inline-flex h-3 w-3 items-center justify-center">
                        <CheckeredFlagIcon className="h-3 w-3" />
                        {isComplete && (
                          <span className="absolute -right-1 -top-1 inline-flex h-2.5 w-2.5 items-center justify-center rounded-full bg-emerald-500 text-white ring-1 ring-background">
                            <Check className="h-2 w-2 stroke-[3]" />
                          </span>
                        )}
                        {isPaused && (
                          <span className="absolute -right-1 -top-1 inline-flex h-2.5 w-2.5 items-center justify-center rounded-full bg-amber-500 text-white ring-1 ring-background">
                            <Pause className="h-1.5 w-1.5 fill-current stroke-[3]" />
                          </span>
                        )}
                      </span>
                    </span>
                  )

                  return isPaused && !blockingDiagnostic ? (
                    <ContextMenu>
                      <Tooltip>
                        <ContextMenuTrigger asChild>
                          <TooltipTrigger asChild>{badge}</TooltipTrigger>
                        </ContextMenuTrigger>
                        <TooltipContent>{tooltipText}</TooltipContent>
                      </Tooltip>
                      <ContextMenuContent>
                        <ContextMenuItem
                          data-testid="ctx-resume-goal"
                          onClick={(e) => {
                            e.stopPropagation()
                            void handleResumeGoal()
                          }}
                          className="gap-2"
                        >
                          <Play className="h-3.5 w-3.5" />
                          Resume goal
                        </ContextMenuItem>
                      </ContextMenuContent>
                    </ContextMenu>
                  ) : (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        {badge}
                      </TooltipTrigger>
                      <TooltipContent>{tooltipText}</TooltipContent>
                    </Tooltip>
                  )
                })()}
              </div>
            )}
            {/* A launch on its way: what it is doing, at full strength on the dimmed card */}
            {launchPhase && (
              <div
                data-launch-status=""
                data-testid="kanban-ticket-launching"
                data-phase={launchPhase}
                role="status"
                className="mt-1.5 flex items-center gap-1.5 text-[11px] font-medium text-foreground"
              >
                <Loader2 className="h-3 w-3 shrink-0 animate-spin text-muted-foreground" />
                {ticketLaunchLabel(launchPhase)}
              </div>
            )}
            {/* ⌘ + middle-click (or ⌥ / ⌘ / Ctrl + right-click) pulled the base branch of the ticket's
                project: the band at the card's foot, one row per repository, until its result
                has been read. */}
            <TicketBasePullLedger
              ticketKey={basePullKey}
              elite={isDocumentRunTicket}
              flush
              squareBottom={isShellCommandTicket}
            />
              </div>
            </PopoverAnchor>
          </ContextMenuTrigger>

          <ContextMenuContent>
          {blockingDiagnostic ? (
            <>
              {isFlowTicket && !(connectionSession && !connectionName) && (
                <ContextMenuItem
                  data-testid="ctx-jump-to-session"
                  onClick={handleJumpToSession}
                  className="gap-2"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  Jump to session
                </ContextMenuItem>
              )}

              {ticket.worktree_id && (
                <ContextMenuItem
                  data-testid="ctx-edit-context"
                  onClick={handleEditContext}
                  className="gap-2"
                >
                  <FileText className="h-3.5 w-3.5" />
                  Edit Context
                </ContextMenuItem>
              )}
              <ContextMenuItem
                data-testid="ctx-toggle-base-pin"
                onClick={handleToggleBasePin}
                className="gap-2"
              >
                {isBasePinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
                {isBasePinned ? `Unpin ${baseLabel}` : `Pin ${baseLabel}`}
              </ContextMenuItem>

              {!isFlowTicket && !ticket.worktree_id && (
                <ContextMenuItem disabled className="text-muted-foreground text-xs">
                  Resolve markdown diagnostic before editing
                </ContextMenuItem>
              )}
            </>
          ) : (
            <>
          {documentRunId && (
            <ContextMenuItem
              data-testid="ctx-open-document-run"
              onClick={() =>
                useDocumentFlowStore.getState().openRun(ticket.project_id, documentRunId)
              }
              className="gap-2"
            >
              <FileText className="h-3.5 w-3.5" />
              Open {runKindLower}
            </ContextMenuItem>
          )}
          {/* An orchestrator takes more tickets before launch, while it runs and once it
              finished: its preview or dashboard has the picker */}
          {documentRunId && isTicketRunTicket && canAddRunTickets && (
            <ContextMenuItem
              data-testid="ctx-run-add-tickets"
              onClick={() =>
                useDocumentFlowStore.getState().openRun(ticket.project_id, documentRunId)
              }
              className="gap-2"
            >
              <Plus className="h-3.5 w-3.5" />
              Add tickets…
            </ContextMenuItem>
          )}
          {documentRunId && documentPath && (
            <ContextMenuItem
              data-testid="ctx-open-document"
              className="gap-2"
              onClick={() => {
                // The shell answers a missing file with an error text, not a rejection.
                void projectApi
                  .openPath(documentPath)
                  .then((failure) => {
                    if (failure) toast.info('The document was deleted from disk.')
                  })
                  .catch(() => toast.error('Could not open the document.'))
              }}
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Open document
            </ContextMenuItem>
          )}
          {documentRunId && documentRunPRs.targets.length > 0 && (
            <ContextMenuItem
              data-testid="ctx-create-run-prs"
              disabled={documentRunPRs.creating}
              onClick={() => void documentRunPRs.create()}
              className="gap-2"
            >
              <GitPullRequest className="h-3.5 w-3.5" />
              {documentRunPRs.creating
                ? documentRunPRs.targets.length > 1
                  ? 'Creating PRs…'
                  : 'Creating PR…'
                : documentRunPRs.label}
            </ContextMenuItem>
          )}
          {/* The tickets the run merged already, out of the way: to Done, worktrees archived.
              The dialog checks every branch and asks before anything moves */}
          {documentRunId && canMoveMergedChildren && (
            <ContextMenuItem
              data-testid="ctx-run-merged-children-done"
              onClick={() =>
                useRunMergedChildrenStore.getState().open({
                  runId: documentRunId,
                  ticketId: ticket.id,
                  projectId: ticket.project_id
                })
              }
              className="gap-2"
            >
              <CheckCheck className="h-3.5 w-3.5" />
              Move merged tickets to Done…
            </ContextMenuItem>
          )}
          {/* A fresh copy of the run in To Do, models and settings included: how a cancelled
              or finished one is run again */}
          {documentRunId && canDuplicateRun && (
            <ContextMenuItem
              data-testid="ctx-duplicate-run"
              onClick={() => void handleDuplicateRun()}
              className="gap-2"
            >
              <Copy className="h-3.5 w-3.5" />
              Duplicate
            </ContextMenuItem>
          )}

          {/* Todo tickets without worktree: pre-assign */}
          {isSimpleTicket && isTodo && !ticket.worktree_id && !isConnectionProjectTicket && !isShellCommandTicket && (
            <ContextMenuItem
              data-testid="ctx-assign-worktree"
              onClick={openPreAssignPicker}
              className="gap-2"
            >
              <GitBranch className="h-3.5 w-3.5" />
              Assign worktree
            </ContextMenuItem>
          )}

          {/* Todo tickets WITH pre-assigned worktree: change or unassign */}
          {isSimpleTicket && isTodo && ticket.worktree_id && !isDocumentRunTicket && (
            <>
              <ContextMenuItem
                data-testid="ctx-change-worktree"
                onClick={openPreAssignPicker}
                className="gap-2"
              >
                <GitBranch className="h-3.5 w-3.5" />
                Change worktree
              </ContextMenuItem>
              <ContextMenuItem
                data-testid="ctx-unassign-worktree"
                onClick={handleUnassignWorktree}
                className="gap-2"
              >
                <X className="h-3.5 w-3.5" />
                Unassign worktree
              </ContextMenuItem>
            </>
          )}

          {/* Non-todo simple tickets: full assign flow (existing behavior) */}
          {isSimpleTicket && !isTodo && !isConnectionProjectTicket && !isDocumentRunTicket && !isShellCommandTicket && (
            <ContextMenuItem
              data-testid="ctx-assign-worktree"
              onClick={() => {
                // This picker launches the ticket: one its run will launch (moved out of To Do
                // by hand) is launched by the run alone, as on a drop on In Progress
                const orchestrated = orchestratorLaunchRefusal(ticket.id)
                if (orchestrated) {
                  toast.error(orchestrated)
                  return
                }
                setShowWorktreePicker(true)
              }}
              className="gap-2"
            >
              <GitBranch className="h-3.5 w-3.5" />
              Assign to worktree
            </ContextMenuItem>
          )}

          {/* PRD flow: "Retry PRD flow" once the ticket's flow stopped, "Cancel PRD flow" while
              it has one; a flow saved for later is edited, launched or made an ordinary ticket */}
          <TicketPrdFlowMenuItems ticket={ticket} archived={isArchived} />

          {/* Jump to session — only for flow tickets with reachable session */}
          {isFlowTicket && !(connectionSession && !connectionName) && (
            <ContextMenuItem
              data-testid="ctx-jump-to-session"
              onClick={handleJumpToSession}
              className="gap-2"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Jump to session
            </ContextMenuItem>
          )}

          {/* Remote launch actions — only when the current session is a remote (client-role) launch */}
          {activeRemoteLaunch && (
            <>
              <ContextMenuItem
                data-testid="ctx-open-remote-terminal"
                onClick={() => setRemoteTerminalOpen(true)}
                className="gap-2"
              >
                <RadioTower className="h-3.5 w-3.5" />
                Open remote terminal
              </ContextMenuItem>
              <ContextMenuItem
                data-testid="ctx-stop-remote-session"
                onClick={() => setShowStopRemoteConfirm(true)}
                className="gap-2 text-destructive focus:text-destructive"
              >
                <Unplug className="h-3.5 w-3.5" />
                Stop remote session
              </ContextMenuItem>
            </>
          )}

          {/* Edit context (when worktree assigned) */}
          {ticket.worktree_id && (
            <ContextMenuItem
              data-testid="ctx-edit-context"
              onClick={handleEditContext}
              className="gap-2"
            >
              <FileText className="h-3.5 w-3.5" />
              Edit Context
            </ContextMenuItem>
          )}

          {/* Pin/unpin the project's base so its tickets show/hide on the pinned board */}
          <ContextMenuItem
            data-testid="ctx-toggle-base-pin"
            onClick={handleToggleBasePin}
            className="gap-2"
          >
            {isBasePinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
            {isBasePinned ? `Unpin ${baseLabel}` : `Pin ${baseLabel}`}
          </ContextMenuItem>

          {/* Update status on remote platform */}
          {isExternalTicket && (
            <ContextMenuItem
              data-testid="ctx-update-remote-status"
              onClick={() => setShowStatusUpdate(true)}
              className="gap-2"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Update on {getProviderLabel(ticket.external_provider!)}
            </ContextMenuItem>
          )}

          {/* Attach PR */}
          {hasGitRemote && (
            <ContextMenuItem
              data-testid="ctx-attach-pr"
              onClick={() => setShowPRPicker(true)}
              className="gap-2"
            >
              <GitPullRequest className="h-3.5 w-3.5" />
              Attach PR
            </ContextMenuItem>
          )}

          <ContextMenuItem onClick={() => setShowNoteEditor(true)} className="gap-2">
            <StickyNote className="h-3.5 w-3.5" />
            {hasNote ? 'Edit note' : 'Add note'}
          </ContextMenuItem>
          {hasNote && (
            <ContextMenuItem onClick={() => handleSaveNote(null)} className="gap-2">
              <X className="h-3.5 w-3.5" />
              Remove note
            </ContextMenuItem>
          )}
          <TicketLabelsSubmenu
            projectId={ticket.project_id}
            ticketId={ticket.id}
            labels={ticketLabels}
            session={labelSession}
            onCloseMenu={closeContextMenu}
          />

          {canToggleAutoApprove && !isDocumentRunTicket && (
            <ContextMenuItem
              data-testid="ctx-toggle-auto-approve"
              onClick={() => void handleToggleAutoApprove()}
              className="gap-2"
            >
              <FastForward className="h-3.5 w-3.5" />
              {ticket.auto_approve_plan ? 'Disable auto approve' : 'Auto approve'}
            </ContextMenuItem>
          )}

          <ContextMenuSeparator />
          <ContextMenuSub>
            <ContextMenuSubTrigger data-testid="ctx-mark-submenu" className="gap-2">
              <Sparkles className="h-3.5 w-3.5" />
              Mark
            </ContextMenuSubTrigger>
            <ContextMenuSubContent>
              <ContextMenuRadioGroup value={ticket.mark ?? 'none'} onValueChange={handleMarkChange}>
                <ContextMenuRadioItem value="none">No Mark</ContextMenuRadioItem>
                <ContextMenuRadioItem value="common">
                  <span className="h-2 w-2 rounded-full bg-green-500 inline-block mr-2" />
                  Common
                </ContextMenuRadioItem>
                <ContextMenuRadioItem value="rare">
                  <span className="h-2 w-2 rounded-full bg-blue-500 inline-block mr-2" />
                  Rare
                </ContextMenuRadioItem>
                <ContextMenuRadioItem value="epic">
                  <span className="h-2 w-2 rounded-full bg-pink-500 inline-block mr-2" />
                  Epic
                </ContextMenuRadioItem>
                <ContextMenuRadioItem value="legendary">
                  <span className="h-2 w-2 rounded-full bg-orange-500 inline-block mr-2" />
                  Legendary
                </ContextMenuRadioItem>
              </ContextMenuRadioGroup>
            </ContextMenuSubContent>
          </ContextMenuSub>

          {/* Dependencies, duplicates, favorites and other projects are for tickets an agent
              works on; a run's ticket stands for its run and stays with it */}
          {!isDocumentRunTicket && (
            <>
            <ContextMenuSub>
              <ContextMenuSubTrigger data-testid="ctx-dependencies-submenu" className="gap-2">
                <Link2 className="h-3.5 w-3.5" />
                Dependencies
              </ContextMenuSubTrigger>
              <ContextMenuSubContent>
                <ContextMenuItem
                  data-testid="ctx-add-dependency"
                  onClick={() => useKanbanStore.getState().enterDependencyMode(ticket.id, ticket.project_id)}
                  className="gap-2"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add dependency...
                </ContextMenuItem>
                {blockerTickets.length > 0 && <ContextMenuSeparator />}
                {blockerTickets.map(blocker => (
                  <ContextMenuItem
                    key={`${blocker.project_id}:${blocker.id}`}
                    className="gap-2 justify-between"
                    onSelect={(e) => {
                      e.preventDefault()
                      useKanbanStore.getState().removeDependency(
                        { projectId: ticket.project_id, ticketId: ticket.id },
                        { projectId: blocker.project_id, ticketId: blocker.id }
                      )
                    }}
                  >
                    <span className="truncate max-w-[180px]">{blocker.title}</span>
                    <X className="h-3 w-3 shrink-0 text-muted-foreground hover:text-foreground" />
                  </ContextMenuItem>
                ))}
                {blockerTickets.length === 0 && (
                  <ContextMenuItem disabled className="text-muted-foreground text-xs">
                    (No dependencies)
                  </ContextMenuItem>
                )}
              </ContextMenuSubContent>
            </ContextMenuSub>

            {/* Orchestrators made from board tickets: start one from this ticket, add it to
                one, open the run it is part of. Not for a shell command (no agent), an
                archived ticket, or one of another Mac's board */}
            {!isShellCommandTicket && !isArchived && !ticket.archived_at && (
              <TicketOrchestratorSubmenu ticket={ticket} />
            )}

            <ContextMenuItem
              data-testid="ctx-rename-ticket"
              onClick={() =>
                // The dialog is board-level (RenameTicketDialog) so it outlives this card
                useKanbanStore
                  .getState()
                  .setRenameTicketRef({ projectId: ticket.project_id, ticketId: ticket.id })
              }
              className="gap-2"
            >
              <Pencil className="h-3.5 w-3.5" />
              Rename
            </ContextMenuItem>

            <ContextMenuItem
              data-testid="ctx-duplicate-ticket"
              onClick={() => void handleDuplicate()}
              className="gap-2"
            >
              <Copy className="h-3.5 w-3.5" />
              Duplicate
            </ContextMenuItem>

            <ContextMenuItem
              data-testid="ctx-add-to-favorites"
              onClick={() => void handleAddToFavorites()}
              className="gap-2"
            >
              <Star className="h-3.5 w-3.5" />
              Add to favorites
            </ContextMenuItem>

            {/* A shell command belongs to its project: its ticket does not move */}
            {!isExternalTicket && !isMarkedShellCommandTicket && (
              <ContextMenuItem
                data-testid="ctx-move-to-project"
                disabled={prdFlow !== null || prdDraft !== null}
                onSelect={() => setShowMoveToProject(true)}
                className="gap-2"
              >
                <FolderInput className="h-3.5 w-3.5" />
                Move to project…
                {prdFlow && (
                  <span className="text-muted-foreground">{' · cancel its PRD flow first'}</span>
                )}
                {!prdFlow && prdDraft && (
                  <span className="text-muted-foreground">
                    {' · launch or convert its PRD draft first'}
                  </span>
                )}
              </ContextMenuItem>
            )}
            </>
          )}

          {shellCommandWorktreeLabel &&
            renderShellCommandMenuItems({
              commands: shellCommands,
              onRun: (command) => handleRunShellCommand(command, ticket.worktree_id),
              MenuItem: ContextMenuItem,
              MenuSeparator: ContextMenuSeparator,
              MenuSub: ContextMenuSub,
              MenuSubTrigger: ContextMenuSubTrigger,
              MenuSubContent: ContextMenuSubContent,
              label: shellCommandWorktreeLabel,
              MenuLabel: ContextMenuLabel
            })}
          {renderShellCommandMenuItems({
            commands: shellCommands,
            onRun: (command) => handleRunShellCommand(command, null),
            MenuItem: ContextMenuItem,
            MenuSeparator: ContextMenuSeparator,
            MenuSub: ContextMenuSub,
            MenuSubTrigger: ContextMenuSubTrigger,
            MenuSubContent: ContextMenuSubContent,
            ...(shellCommandWorktreeLabel
              ? { label: shellCommandBaseLabel, MenuLabel: ContextMenuLabel }
              : {})
          })}

          <ContextMenuSeparator />

          {/* Archive/Unarchive (done tickets) or Delete (all others) */}
          {isDone ? (
            isArchived ? (
              <ContextMenuItem
                data-testid="ctx-unarchive-ticket"
                onClick={handleUnarchive}
                className="gap-2"
              >
                <ArchiveRestore className="h-3.5 w-3.5" />
                Unarchive
              </ContextMenuItem>
            ) : (
              <ContextMenuItem
                data-testid="ctx-archive-ticket"
                onClick={handleArchive}
                className="gap-2"
              >
                <Archive className="h-3.5 w-3.5" />
                Archive
              </ContextMenuItem>
            )
          ) : (
            <ContextMenuItem
              data-testid="ctx-delete-ticket"
              onClick={requestDelete}
              className="gap-2 text-destructive focus:text-destructive"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete
            </ContextMenuItem>
          )}
            </>
          )}
          </ContextMenuContent>
        </ContextMenu>
        <AttachPRPopover ticket={ticket} open={showPRPicker} onOpenChange={setShowPRPicker} />
      </Popover>

      {/* Delete confirmation dialog (not used for done/archive tickets) */}
      {!isDone && (
        <AlertDialog open={showDeleteConfirm} onOpenChange={setShowDeleteConfirm}>
          <AlertDialogContent
            data-testid="ctx-delete-confirm-dialog"
            // Three answers side by side need a little more room than two
            className={deleteAsksAboutRunTickets ? 'data-[size=default]:sm:max-w-xl' : undefined}
            onOpenAutoFocus={(event) => {
              // Deleting the run's tickets with it is the default: Enter takes it, not Cancel
              if (!deleteAsksAboutRunTickets) return
              event.preventDefault()
              deleteRunTicketsButtonRef.current?.focus()
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>
                {isDocumentRunTicket ? `Delete ${runKindLower}` : 'Delete ticket'}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {deleteAsksAboutRunTickets ? (
                  <>
                    Are you sure you want to delete &ldquo;{ticket.title}&rdquo;? Its run record
                    (progress, report and log) is deleted with it. The run has {runTicketCount}{' '}
                    {runTicketCount === 1 ? 'ticket' : 'tickets'} on the board:{' '}
                    {runTicketCount === 1 ? 'it' : 'they'} can be deleted too, or kept. Branches
                    and worktrees are kept either way. This action cannot be undone.
                  </>
                ) : isDocumentRunTicket ? (
                  <>
                    Are you sure you want to delete &ldquo;{ticket.title}&rdquo;? Its run record
                    (progress, report and log) is deleted with it. The run&rsquo;s tickets,
                    branches and worktrees are kept. This action cannot be undone.
                  </>
                ) : (
                  <>
                    Are you sure you want to delete &ldquo;{ticket.title}&rdquo;? This action
                    cannot be undone.
                  </>
                )}
              </AlertDialogDescription>
            </AlertDialogHeader>
            {deleteAsksAboutRunTickets ? (
              /* The run has tickets on the board: with them (the default), or the run alone */
              <AlertDialogFooter>
                <AlertDialogCancel data-testid="ctx-delete-cancel-btn">Cancel</AlertDialogCancel>
                <AlertDialogAction
                  data-testid="ctx-delete-run-only-btn"
                  variant="outline"
                  onClick={handleDelete}
                >
                  {runTicketsDelete.runOnly}
                </AlertDialogAction>
                <AlertDialogAction
                  ref={deleteRunTicketsButtonRef}
                  data-testid="ctx-delete-run-and-tickets-btn"
                  variant="destructive"
                  onClick={handleDeleteRunAndTickets}
                >
                  {runTicketsDelete.withTickets}
                </AlertDialogAction>
              </AlertDialogFooter>
            ) : (
              <AlertDialogFooter>
                <AlertDialogCancel data-testid="ctx-delete-cancel-btn">Cancel</AlertDialogCancel>
                <AlertDialogAction
                  data-testid="ctx-delete-confirm-btn"
                  variant="destructive"
                  onClick={handleDelete}
                >
                  Delete
                </AlertDialogAction>
              </AlertDialogFooter>
            )}
          </AlertDialogContent>
        </AlertDialog>
      )}

      {/* Stop remote session confirmation */}
      {activeRemoteLaunch && (
        <AlertDialog open={showStopRemoteConfirm} onOpenChange={setShowStopRemoteConfirm}>
          <AlertDialogContent data-testid="ctx-stop-remote-confirm-dialog">
            <AlertDialogHeader>
              <AlertDialogTitle>Stop remote session</AlertDialogTitle>
              <AlertDialogDescription>
                Are you sure you want to stop the remote session for &ldquo;{ticket.title}&rdquo;?
                This kills the remote tmux session and can&rsquo;t be undone.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel data-testid="ctx-stop-remote-cancel-btn">Cancel</AlertDialogCancel>
              <AlertDialogAction
                data-testid="ctx-stop-remote-confirm-btn"
                variant="destructive"
                onClick={handleStopRemoteSession}
              >
                Stop
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      {/* Remote terminal attach dialog */}
      {activeRemoteLaunch && (
        <RemoteTerminalDialog
          open={remoteTerminalOpen}
          onOpenChange={setRemoteTerminalOpen}
          remoteLaunch={activeRemoteLaunch}
        />
      )}

      {/* Worktree picker modal for full assign (non-todo) */}
      <WorktreePickerModal
        ticket={ticket}
        projectId={ticket.project_id}
        open={showWorktreePicker}
        onOpenChange={setShowWorktreePicker}
      />

      {/* Pre-assign worktree picker (todo column) */}
      <WorktreePickerModal
        ticket={ticket}
        projectId={ticket.project_id}
        open={showPreAssignPicker}
        onOpenChange={setShowPreAssignPicker}
        preAssignOnly
      />

      {isExternalTicket && ticket.external_id && ticket.external_url && (
        <UpdateStatusModal
          open={showStatusUpdate}
          onOpenChange={setShowStatusUpdate}
          externalProvider={ticket.external_provider!}
          externalId={ticket.external_id}
          externalUrl={ticket.external_url}
          ticketTitle={ticket.title}
        />
      )}

      <NoteEditorModal
        open={showNoteEditor}
        onOpenChange={setShowNoteEditor}
        ticketTitle={ticket.title}
        initialNote={ticket.note}
        onSave={handleSaveNote}
      />

      {!isExternalTicket && (
        <MoveToProjectModal
          currentProjectId={ticket.project_id}
          ticketTitle={visibleTicketTitle(ticket)}
          open={showMoveToProject}
          onOpenChange={setShowMoveToProject}
          onSelect={handleMoveToProject}
        />
      )}
    </>
  )
})
