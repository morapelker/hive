import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import type {
  KanbanTicket,
  KanbanTicketColumn,
  KanbanTicketCreate,
  KanbanTicketDuplicateOverrides,
  KanbanTicketUpdate,
  MarkdownCardDiagnostic,
  Session,
  TicketDependency
} from '../../../main/db/types'
import {
  registerKanbanSessionSync,
  registerKanbanNewSession,
  registerKanbanAutoCreateTicket,
  registerKanbanRenameSync,
  registerKanbanModelSync,
  isTicketHeldByDocumentUpdate,
  isTicketHeldByPrdFlow,
  isTicketHeldByRun,
  isTicketInDocumentUpdateLane,
  leaveDataProjectThen,
  type KanbanSessionEvent
} from './store-coordination'
import { CUSTOM_MODEL_PROVIDER_ID } from '@shared/types/custom-provider'
import { documentRunIdOf, isDocumentRunTicket } from '@shared/document-flow/run-ticket'
import { isTicketRun } from '@shared/types/document-flow'
import { shellCommandIdOfTicket } from '@shared/lib/shell-commands'
import {
  applySavedTicketLabelChange,
  ticketLabelsOf,
  type SavedTicketLabelChange
} from '@shared/lib/ticket-labels'
import { isClaudeCliCompletionDetected } from '@shared/types/claude-cli-stop-completion'
import {
  isTicketShortcutTagEndedByPrompt,
  settleTicketShortcutTag
} from '@shared/lib/ticket-shortcut-tag'
import { isPlanLike } from '../lib/constants'
import { emitTicketTransition } from '../lib/ticket-transition-events'
import { useConnectionStore } from './useConnectionStore'
import { usePinnedStore } from './usePinnedStore'
import type { FollowUpTriggerColumn } from './useSettingsStore'
import { useWorktreeStatusStore } from './useWorktreeStatusStore'
import { kanbanApi as kanban } from '@/api/kanban-api'
import { dbApi } from '@/api/db-api'
import { toast } from '@/lib/toast'

export interface BoardTelegramTarget {
  ticketId: string
  projectId: string
  worktreeId: string
  sessionId: string
}

export interface TicketRef {
  projectId: string
  ticketId: string
}

export type TicketKey = string

export interface MarkdownCardPlaceholder {
  projectId: string
  filePath: string
  kind: MarkdownCardDiagnostic['kind']
  message: string
  blocking: true
}

export function ticketKey(projectId: string, ticketId: string): TicketKey {
  return `${encodeURIComponent(projectId)}:${encodeURIComponent(ticketId)}`
}

export function ticketRefKey(ref: TicketRef): TicketKey {
  return ticketKey(ref.projectId, ref.ticketId)
}

export function parseTicketKey(key: TicketKey): TicketRef {
  const separator = key.indexOf(':')
  if (separator === -1) return { projectId: '', ticketId: decodeURIComponent(key) }
  return {
    projectId: decodeURIComponent(key.slice(0, separator)),
    ticketId: decodeURIComponent(key.slice(separator + 1))
  }
}

// ── Shared drag state (module-level, avoids DataTransfer issues in Electron) ──
export interface KanbanDragData {
  projectId: string
  ticketId: string
  sourceColumn: string
  sourceIndex: number
  /**
   * Modifier keys held when the drag started. Shift on the ticket of a document run dropped
   * on Done/Merged merges and archives the run's branches as one batch (see
   * lib/document-flow/run-done-queue.ts); on any other ticket dragged from Merged to Done it
   * skips the merge checks and goes straight to archive/keep (see lib/archive-override.ts).
   * The drop event is consulted too, so Shift pressed mid-drag counts as well.
   *
   * Shift is the only modifier a drag can carry on macOS: AppKit filters the drag's allowed
   * operations by the modifier held (⌘ → generic, ⌥ → copy, ⌃ → link), and a card drags
   * with `effectAllowed = 'move'` only, so a drop with any of those held is refused by the
   * OS before the drop event ever fires. (Allowing more would not help ⌘: Chromium maps the
   * generic operation to none.) The one gesture with ⌘ — ⌘⇧ on a run's ticket, its archive
   * override — is therefore no drag at all: see components/kanban/useArchiveOverrideDrag.ts.
   */
  modifiers?: { shift: boolean }
}

let _kanbanDragData: KanbanDragData | null = null
let _pendingDragTicketKeyFrame: number | undefined

export function setKanbanDragData(data: KanbanDragData | null): void {
  _kanbanDragData = data

  // Cancel any pending delayed draggingTicketKey update
  if (_pendingDragTicketKeyFrame !== undefined) {
    cancelAnimationFrame(_pendingDragTicketKeyFrame)
    _pendingDragTicketKeyFrame = undefined
  }

  if (data) {
    // isDragging set immediately so columns show drag affordance
    useKanbanStore.setState({ isDragging: true })
    // Delay draggingTicketKey to next frame — the wrapper collapse must happen
    // AFTER the browser has committed the drag (captured the drag image and
    // started tracking the pointer). Collapsing during dragstart aborts the drag.
    _pendingDragTicketKeyFrame = requestAnimationFrame(() => {
      _pendingDragTicketKeyFrame = undefined
      useKanbanStore.setState({ draggingTicketKey: ticketKey(data.projectId, data.ticketId) })
    })
  } else {
    // Clear everything immediately on drag end / drop
    useKanbanStore.setState({ isDragging: false, draggingTicketKey: null })
  }
}

export function getKanbanDragData(): KanbanDragData | null {
  return _kanbanDragData
}

// ── Layout animation suppression (module-level, shared across all columns) ──
// Set during drag-and-drop so the resulting re-render uses instant transitions.
// Cleared after a short delay to ensure React has committed the render.
let _suppressLayoutAnimation = false

export function suppressLayoutAnimation(): void {
  _suppressLayoutAnimation = true
  setTimeout(() => {
    _suppressLayoutAnimation = false
  }, 300)
}

export function isLayoutAnimationSuppressed(): boolean {
  return _suppressLayoutAnimation
}

// ── Column ordering for sort comparisons ───────────────────────────────
const COLUMN_ORDER: Record<KanbanTicketColumn, number> = {
  todo: 0,
  in_progress: 1,
  review: 2,
  merged: 3,
  done: 4
}

// When the ticket last moved between columns. Falls back to updated_at for
// tickets created before column_changed_at existed (moves used to bump it).
export const ticketTransitionTime = (t: KanbanTicket): string =>
  t.column_changed_at ?? t.updated_at

// Latest transition first — used by Done/Merged (always) and by any column
// whose per-column transition-sort toggle is on
export const byTransitionDesc = (a: KanbanTicket, b: KanbanTicket): number =>
  ticketTransitionTime(b).localeCompare(ticketTransitionTime(a))

export const isDateSortedColumn = (column: KanbanTicketColumn): boolean =>
  column === 'done' || column === 'merged'

// The transition sort of a column. In Progress and Review keep the tickets of
// document runs (orchestrators) above every other ticket; time only orders
// tickets within each group
export const transitionSortFor = (
  column: KanbanTicketColumn
): ((a: KanbanTicket, b: KanbanTicket) => number) =>
  column === 'in_progress' || column === 'review'
    ? (a, b) =>
        Number(isDocumentRunTicket(b)) - Number(isDocumentRunTicket(a)) || byTransitionDesc(a, b)
    : byTransitionDesc

// Key for the persisted per-board, per-column transition-sort toggle
// (projectId is '' on pinned/connection boards, mirroring showArchivedByProject)
export const transitionSortKey = (projectId: string, column: KanbanTicketColumn): string =>
  `${projectId}:${column}`

// Whether the transition-sort toggle of a column is on. Columns are sorted by default:
// only a toggle explicitly turned off (a persisted `false`) leaves a column in manual order
export const isTransitionSortOn = (
  transitionSortByColumn: Readonly<Record<string, boolean>>,
  projectId: string,
  column: KanbanTicketColumn
): boolean => transitionSortByColumn[transitionSortKey(projectId, column)] ?? true

// ── Closing a ticket's session ───────────────────────────────────
/** Done and merged: a ticket's work is over there, and the move in closes its session. */
function isTerminalColumn(
  column: KanbanTicketColumn | null | undefined
): column is 'done' | 'merged' {
  return column === 'done' || column === 'merged'
}

// Statuses of a session that is doing (or about to do) work: a close then
// would kill a live turn.
function isLiveWorkStatus(status: string | null | undefined): boolean {
  return (
    status === 'working' ||
    status === 'planning' ||
    status === 'answering' ||
    status === 'permission' ||
    status === 'command_approval'
  )
}

/** A ticket whose work is not over: not archived, not done or merged. */
function isLiveTicket(ticket: KanbanTicket): boolean {
  return !ticket.archived_at && !isTerminalColumn(ticket.column)
}

/**
 * One session can serve several tickets (pre-assign attaches the worktree's
 * session to every ticket; handoffs relink in bulk). Whether a ticket other
 * than `ticketId` that is still live — not archived, not done or merged —
 * rides `sessionId`: closing the session would kill that ticket's work.
 * Rejects when the link set cannot be read; callers then skip the close.
 */
export async function isSessionSharedWithLiveTicket(
  sessionId: string,
  ticketId: string
): Promise<boolean> {
  const linked = await kanban.ticket.getBySession<KanbanTicket>(sessionId)
  return linked.some((t) => t.id !== ticketId && isLiveTicket(t))
}

/**
 * Whether any live ticket rides `sessionId`. Reads the database, not the store:
 * the ticket's board may not be loaded. Rejects when the link set cannot be read.
 */
export async function isSessionServingLiveTicket(sessionId: string): Promise<boolean> {
  const linked = await kanban.ticket.getBySession<KanbanTicket>(sessionId)
  return linked.some(isLiveTicket)
}

/**
 * A deleted or archived ticket's work is over: close its session so the
 * agent process dies with it instead of running until the app quits. Skipped
 * — the session is left exactly as it is — while it still serves another live
 * ticket, is working or being revived, or is still to update (or updating) a
 * document run's document, and when its row is already closed (a Done or
 * Merged move closed it: closing again would only re-stamp its completed_at).
 * Detached: the ticket change has already happened; failures are reported,
 * never thrown.
 */
function closeSessionOfRemovedTicket(ticket: KanbanTicket, action: 'deleted' | 'archived'): void {
  closeSessionsOfRemovedTickets([ticket], action)
}

/**
 * closeSessionOfRemovedTicket for a batch (archive all done): one close per
 * distinct session, one at a time. A session several of the tickets share is
 * kept when any of them is still in a document run's document edit lane.
 */
function closeSessionsOfRemovedTickets(
  tickets: readonly KanbanTicket[],
  action: 'deleted' | 'archived'
): void {
  const ticketBySession = new Map<string, KanbanTicket | null>()
  for (const ticket of tickets) {
    const sessionId = ticket.current_session_id
    if (!sessionId || ticketBySession.get(sessionId) === null) continue
    ticketBySession.set(sessionId, isTicketInDocumentUpdateLane(ticket.id) ? null : ticket)
  }
  const toClose = [...ticketBySession].filter(
    (entry): entry is [string, KanbanTicket] => entry[1] !== null
  )
  if (toClose.length === 0) return
  void (async () => {
    for (const [sessionId, ticket] of toClose) {
      try {
        await closeSessionOfFinishedTicket(sessionId, ticket.id, action)
      } catch (err) {
        console.error(`Skipping session close of ${action} ticket:`, sessionId, err)
      }
    }
  })()
}

/**
 * What became of a ticket whose session is being closed, for the error toast:
 * removed from the board, or settled in a terminal column (a document run
 * closes the session of a merged ticket once its document update is over).
 */
export type FinishedTicketContext = 'deleted' | 'archived' | 'merged' | 'done'

/**
 * Close the session of a ticket whose work is over, now. Skipped — the session
 * is left exactly as it is — while the ticket is still in a document run's
 * document edit lane (the run closes the session once the document is
 * updated), while the session still serves another live ticket, is working or
 * being revived, and when its row is already closed. Rejects when the link set
 * cannot be read; a close failure is reported, never thrown.
 */
export async function closeSessionOfFinishedTicket(
  sessionId: string,
  ticketId: string,
  context: FinishedTicketContext,
  opts: {
    /**
     * The caller moved the ticket into the terminal column itself, at this time (a PR merge
     * on a board that was never loaded): then, as for a drop on the board, only a status
     * stamped after the move counts as a revival, and a session that was merely still working
     * when the ticket moved is closed all the same — that is the feature. Without it, a
     * working session is always left alone.
     */
    movedAtMs?: number
  } = {}
): Promise<void> {
  if (isTicketInDocumentUpdateLane(ticketId)) return
  if (await isSessionSharedWithLiveTicket(sessionId, ticketId)) return
  let row: Session | null = null
  try {
    row = await dbApi.session.get<Session>(sessionId)
  } catch {
    // Unknown — close as if it were open
  }
  if (row && row.status !== 'active') return
  const statusEntry = useWorktreeStatusStore.getState().sessionStatuses[sessionId]
  if (
    statusEntry != null &&
    isLiveWorkStatus(statusEntry.status) &&
    (opts.movedAtMs === undefined || statusEntry.timestamp > opts.movedAtMs)
  ) {
    return
  }
  const { useSessionStore, isSessionReactivating } = await import('./useSessionStore')
  if (isSessionReactivating(sessionId)) return
  // No awaits between the guards above and the close, which re-checks the
  // revival mark inside its lifecycle lock (abortIfRevived).
  const result = await useSessionStore
    .getState()
    .closeSession(sessionId, { abortIfRevived: true, stopRemote: true })
  if (!result.success && !result.aborted) {
    console.error(`Failed to close session of ${context} ticket:`, sessionId, result.error)
    toast.error(
      `Ticket ${context}, but its session could not be closed: ${result.error ?? 'unknown error'}`
    )
  }
}

function findTicketByRef(
  ticketsByProject: Map<string, KanbanTicket[]>,
  ref: TicketRef
): KanbanTicket | null {
  return ticketsByProject.get(ref.projectId)?.find((ticket) => ticket.id === ref.ticketId) ?? null
}

function removeDependencyLinksForTicket(
  dependencyMap: Map<TicketKey, Set<TicketKey>>,
  removedKey: TicketKey
): Map<TicketKey, Set<TicketKey>> {
  const newMap = new Map(dependencyMap)
  newMap.delete(removedKey)
  for (const [depKey, blockers] of newMap) {
    if (!blockers.has(removedKey)) continue
    const newSet = new Set(blockers)
    newSet.delete(removedKey)
    if (newSet.size === 0) {
      newMap.delete(depKey)
    } else {
      newMap.set(depKey, newSet)
    }
  }
  return newMap
}

function placeholdersFromDiagnostics(
  projectId: string,
  diagnostics: MarkdownCardDiagnostic[],
  tickets: KanbanTicket[] = []
): MarkdownCardPlaceholder[] {
  const renderedTicketIds = new Set(tickets.map((ticket) => ticket.id))
  return diagnostics
    .filter(
      (diagnostic) =>
        diagnostic.blocking && (!diagnostic.ticketId || !renderedTicketIds.has(diagnostic.ticketId))
    )
    .map((diagnostic) => ({
      projectId,
      filePath: diagnostic.filePath,
      kind: diagnostic.kind,
      message: diagnostic.message,
      blocking: true
    }))
}

async function loadProjectTicketsSnapshot(
  projectId: string,
  includeArchived: boolean
): Promise<{ tickets: KanbanTicket[]; diagnostics: MarkdownCardDiagnostic[] }> {
  const tickets = await kanban.ticket.getByProject<KanbanTicket>(projectId, includeArchived)
  const diagnostics = await kanban.diagnostics
    .get<MarkdownCardDiagnostic>(projectId)
    .catch(() => [])
  return { tickets, diagnostics }
}

/**
 * Document-run batch on a connection project: one member worktree of the instance an entry
 * stands for (a ticket's instance has one worktree per member repository).
 */
export interface PendingDoneMoveMember {
  worktreeId: string
  projectId: string
  projectName: string
  branchName: string
  worktreePath: string
  /** The member's integration branch and worktree (what a `run-child` merges into). */
  integrationBranch?: string
  integrationWorktreeId?: string
}

/** One queued connection-member worktree of a pending done/merged move */
export interface PendingDoneMoveWorktree {
  worktreeId: string
  projectId: string
  /**
   * Nothing to commit or merge when the queue was built: only the archive/keep
   * step is left for it. The dialog's "Archive all" handles every such member
   * at once (see `completeDoneMove`'s `handledWorktreeIds`).
   */
  alreadyMerged?: boolean
  /**
   * Document-run batch (shift-drop of the run's ticket; its ⌘⇧ override queues the two
   * archive kinds only, unchecked — see `skipMergeChecks`): what the entry is.
   * - `run-child`: a ticket branch with work the integration branch lacks; merged INTO the
   *   integration branch through the run's own merge path. Its ticket moves to Merged on
   *   success and to the target column with its `run-child-archive` twin at the tail.
   * - `run-integration`: the run's integration worktree, merged into the base branch like a
   *   plain drop of the run's ticket; the archive/keep step offers "Archive all".
   * - `run-child-archive`: a ticket branch already on the integration branch; only the
   *   archive/keep step is left, and only once the integration branch is on base.
   */
  kind?: 'run-child' | 'run-integration' | 'run-child-archive'
  /** The entry's own ticket (a run's task ticket): moved when the entry completes. */
  ticketId?: string
  /** Tickets with no worktree of their own that move along with this entry. */
  alsoMoveTicketIds?: string[]
  /** `A3 · title` for the dialog header and the default commit message. */
  label?: string
  /** `run-child` only: the item to merge through `documentFlowApi.prepareMerge` / `merge`. */
  runId?: string
  itemId?: string
  integrationBranch?: string
  integrationWorktreeId?: string
  /**
   * Connection project: the entry stands for a ticket's whole INSTANCE — every member
   * worktree listed here. A `run-child` merges them all in one all-or-nothing call (the
   * run's own merge path), a `run-child-archive` archives them all or none. `worktreeId`
   * is the first member's, so the twin rule in `nextPendingDoneMove` still pairs the two
   * entries of one ticket. A `run-integration` entry is one member integration worktree
   * and carries no members.
   */
  members?: PendingDoneMoveMember[]
  /** Connection project: the instance (connection) the entry's worktrees belong to. */
  connectionId?: string
}

/** A run branch left out of the batch, named for the user. */
export interface PendingDoneMoveKept {
  label: string
  reason: string
  /** Set when a queued entry was skipped; children never queued carry only a reason. */
  worktreeId?: string
}

/** Pending "move to done/merged" data — drives the MergeOnDoneDialog */
export interface PendingDoneMove {
  ticketId: string
  projectId: string
  sortOrder: number
  targetColumn: 'merged' | 'done'
  /** Connection flow: merge this worktree instead of ticket.worktree_id (which is null) */
  worktreeId?: string
  /** Project owning `worktreeId` — may differ from the ticket's project */
  worktreeProjectId?: string
  /** Connection flow: member worktrees still to merge after the current one */
  remainingWorktrees?: PendingDoneMoveWorktree[]
  /**
   * Connection flow: member worktrees whose merge hit conflicts earlier in
   * this queue. The queue keeps going past them, but the ticket stays put
   * once the last member finishes so the conflicts can be fixed first.
   */
  conflictedWorktrees?: { worktreeId: string; projectId: string }[]
  /**
   * Connection flow: offer the archive/keep step for each member worktree,
   * and "Archive all" once only already-merged members are left in the
   * queue. Set by every connection flow (connection-project tickets, plain
   * connection tickets and document-run instances); a queue without it is
   * merge-only and advances past clean members without asking.
   */
  offerArchive?: boolean
  /**
   * Document-run batch: the queue entry being handled (its `worktreeId` / `projectId` are
   * mirrored above). Set on every entry of a batch, never on the connection flow.
   */
  entry?: PendingDoneMoveWorktree
  /** Document-run batch: the run, and the branches that were never queued. */
  run?: {
    runId: string
    title: string
    kept: PendingDoneMoveKept[]
    /** Children with no worktree of their own: moved along with the run's ticket. */
    alsoMoveTicketIds: string[]
  }
  /**
   * Document-run batch: queued entries the user skipped (or that picked up work since the
   * queue was built). Their branches are kept, and the run's ticket stays put at the end.
   */
  keptWorktrees?: PendingDoneMoveKept[]
  /**
   * The override: no commit or merge step. The dialog opens on the archive/keep step for
   * each worktree queued, unchecked: archiving discards whatever its branch still holds.
   * Two gestures set it: the shift-drag of a ticket from Merged to Done (its own worktrees;
   * lib/archive-override.ts), and the ⌘⇧-drag of a document run's ticket to Done/Merged
   * (with `run` and `entry`: every branch of the run, their tickets moving along;
   * lib/document-flow/run-archive-override.ts).
   */
  skipMergeChecks?: boolean
}

/**
 * Stale async completion (e.g. a merge resolving after the dialog was
 * dismissed and another ticket set a new pending move) must not advance or
 * move an unrelated pending state
 */
function pendingDoneMoveMatches(
  pending: PendingDoneMove,
  expected?: PendingDoneMoveIdentity
): boolean {
  return (
    !expected ||
    (expected.ticketId === pending.ticketId &&
      expected.projectId === pending.projectId &&
      expected.worktreeId === pending.worktreeId &&
      // A run batch queues a child's worktree twice (merge, then archive): the kind
      // tells the two entries apart
      expected.kind === pending.entry?.kind)
  )
}

/** The pending move a dialog completion was started for (see `completeDoneMove`). */
export interface PendingDoneMoveIdentity {
  ticketId: string
  projectId: string
  worktreeId?: string
  kind?: PendingDoneMoveWorktree['kind']
}

/**
 * Connection flow: the pending move for the next member worktree, or null
 * when the current member was the last one. `handledWorktreeIds` are skipped:
 * the dialog already dealt with them alongside the current member.
 */
function nextPendingDoneMove(
  pending: PendingDoneMove,
  conflictedWorktrees: NonNullable<PendingDoneMove['conflictedWorktrees']>,
  handledWorktreeIds?: ReadonlySet<string>
): PendingDoneMove | null {
  // A run batch queues a child's worktree for a merge and again for the archive step: once
  // its merge was skipped or hit conflicts, the branch is not on the integration branch, so
  // its archive turn is dropped too (archive deletes the branch)
  const keptWorktrees = pending.keptWorktrees ?? []
  const left = new Set<string>([
    ...conflictedWorktrees.map((w) => w.worktreeId),
    ...keptWorktrees.flatMap((w) => (w.worktreeId ? [w.worktreeId] : []))
  ])
  const [nextWorktree, ...restWorktrees] = (pending.remainingWorktrees ?? []).filter(
    (w) => !handledWorktreeIds?.has(w.worktreeId) && !left.has(w.worktreeId)
  )
  if (!nextWorktree) return null
  return {
    ticketId: pending.ticketId,
    projectId: pending.projectId,
    sortOrder: pending.sortOrder,
    targetColumn: pending.targetColumn,
    worktreeId: nextWorktree.worktreeId,
    worktreeProjectId: nextWorktree.projectId,
    remainingWorktrees: restWorktrees,
    offerArchive: pending.offerArchive,
    ...(pending.skipMergeChecks ? { skipMergeChecks: true } : {}),
    ...(conflictedWorktrees.length > 0 ? { conflictedWorktrees } : {}),
    ...(pending.run ? { entry: nextWorktree, run: pending.run } : {}),
    ...(keptWorktrees.length > 0 ? { keptWorktrees } : {})
  }
}

/**
 * Whether the entry being handled is the last one of its queue: completing it settles the move
 * (the ticket lands in its target column) instead of opening the next worktree's steps.
 */
export function isLastDoneMoveEntry(pending: PendingDoneMove): boolean {
  return nextPendingDoneMove(pending, pending.conflictedWorktrees ?? []) === null
}

function toastConflictedDoneMove(count: number, unit: 'project' | 'branch' = 'project'): void {
  toast.warning(
    `Merge conflicts in ${count} ${unit}${count !== 1 ? (unit === 'branch' ? 'es' : 's') : ''} — ticket not moved. Fix the conflicts and move it again.`
  )
}

/**
 * Document-run batch: move the tickets that a finished queue entry carries to the target
 * column. Each goes to the top of the column with the run's own completion effects off
 * (dependent auto-launch, follow-ups): the run scheduled its own dependents, and a batch
 * must not launch anything (what waits outside a run made from board tickets fires with the
 * move of the run's own ticket, last: `ticketsLandingWith`). Missing, archived and
 * already-moved tickets are left alone.
 */
async function moveRunEntryTickets(
  pending: PendingDoneMove,
  ticketIds: readonly string[]
): Promise<void> {
  const state = useKanbanStore.getState()
  for (const ticketId of new Set(ticketIds)) {
    if (ticketId === pending.ticketId) continue
    const ticket = state.tickets.get(pending.projectId)?.find((t) => t.id === ticketId)
    if (!ticket || ticket.archived_at || ticket.column === pending.targetColumn) continue
    const sortOrder = state.computeSortOrder(
      state.getTicketsByColumn(pending.projectId, pending.targetColumn),
      0
    )
    try {
      await state.moveTicket(ticketId, pending.projectId, pending.targetColumn, sortOrder, {
        skipCompletionEffects: true
      })
    } catch (err) {
      toast.error(
        `Could not move ${ticket.title}: ${err instanceof Error ? err.message : String(err)}`
      )
    }
  }
}

function toastKeptDoneMove(kept: readonly PendingDoneMoveKept[]): void {
  toast.warning(
    `Kept — not merged or archived: ${kept.map((k) => `${k.label} (${k.reason})`).join(', ')}`
  )
}

/**
 * The last entry of a merge-on-done queue is done: move the ticket (and, for a document-run
 * batch, the children that ride along) — unless a merge hit conflicts, which the user must
 * resolve first. Branches that were skipped are only named: the user left them as they are
 * on purpose, and their own tickets stayed put with them.
 */
async function settleDoneMove(
  pending: PendingDoneMove,
  conflictedWorktrees: NonNullable<PendingDoneMove['conflictedWorktrees']>,
  keptWorktrees: readonly PendingDoneMoveKept[]
): Promise<void> {
  if (conflictedWorktrees.length > 0) {
    toastConflictedDoneMove(conflictedWorktrees.length, pending.run ? 'branch' : 'project')
    return
  }
  if (keptWorktrees.length > 0) toastKeptDoneMove(keptWorktrees)
  if (pending.run) await moveRunEntryTickets(pending, pending.run.alsoMoveTicketIds)
  await useKanbanStore
    .getState()
    .moveTicket(pending.ticketId, pending.projectId, pending.targetColumn, pending.sortOrder, {
      interactive: true
    })
}

/**
 * The tickets whose work reaches the base branch with this move of `ticket`. A run made from
 * board tickets merges its tickets into its integration branch only, and moved them to Merged
 * with the completion effects off (`markMerged`): a ticket queued outside the run cuts from
 * base, and would have started without their work. Its own ticket moving to Done or Merged is
 * that branch landing on base, so this is when such a queued ticket fires. Every selected item
 * counts, whatever its status, as the blockers' columns decide what fires: one the run skipped
 * rides to Done with it, the same way with the effects off. Nothing for a document run: the
 * tickets it made are its own to schedule. Every run is in the store from the app's start on, so
 * a run missing from it no longer exists.
 */
async function ticketsLandingWith(
  ticket: KanbanTicket | undefined,
  column: KanbanTicketColumn
): Promise<string[]> {
  const runId = documentRunIdOf(ticket)
  if (!runId || (column !== 'done' && column !== 'merged')) return []
  const { useDocumentFlowStore } = await import('./useDocumentFlowStore')
  const detail = useDocumentFlowStore.getState().runsById[runId]
  if (!detail || !isTicketRun(detail.run)) return []
  return detail.items.flatMap((item) => (item.selected && item.ticket_id ? [item.ticket_id] : []))
}

/**
 * Auto-launch the queued tickets waiting on any of `blockerIds` whose blockers are now all
 * satisfied. One pass over the dependents, so a ticket waiting on several of them launches once.
 */
async function launchReadyDependents(
  projectId: string,
  blockerIds: readonly string[],
  triggerColumn: FollowUpTriggerColumn
): Promise<void> {
  const { isBlockerSatisfied } = await import('../lib/blocker-utils')
  const { dependencyMap, tickets: allTickets } = useKanbanStore.getState()
  const movedKeys = blockerIds.map((blockerId) => ticketKey(projectId, blockerId))
  // Find tickets that list one of these as a blocker
  for (const [depKey, blockers] of dependencyMap) {
    if (!movedKeys.some((movedKey) => blockers.has(movedKey))) continue
    // Check if ALL blockers of this dependent are now satisfied
    let allSatisfied = true
    for (const blockerKey of blockers) {
      const blockerRef = parseTicketKey(blockerKey)
      const blockerTicket = findTicketByRef(allTickets, blockerRef)
      if (
        blockerTicket &&
        !isBlockerSatisfied(blockerTicket.column, blockerTicket.mode, triggerColumn)
      ) {
        allSatisfied = false
        break
      }
    }
    if (allSatisfied) {
      const depTicket = findTicketByRef(allTickets, parseTicketKey(depKey))
      if (depTicket?.pending_launch_config) {
        // Auto-launch will be handled by the auto-launch module (Task 5)
        import('../lib/auto-launch')
          .then(({ autoLaunchTicket }) => {
            autoLaunchTicket(depTicket).catch((err) => {
              console.error('Auto-launch failed for ticket:', depTicket.id, err)
            })
          })
          .catch(() => {})
      }
    }
  }
}

// ── State interface ────────────────────────────────────────────────────
interface KanbanState {
  /** Tickets keyed by project ID */
  tickets: Map<string, KanbanTicket[]>
  isLoading: boolean
  /** Whether the kanban board view is active — persisted to localStorage */
  isBoardViewActive: boolean
  /** Per-project simple mode toggle — persisted to localStorage */
  simpleModeByProject: Record<string, boolean>
  /**
   * Per-board+column "sort by latest transition" toggle (transitionSortKey) — persisted.
   * A missing key means sorted (the default); read it through isTransitionSortOn
   */
  transitionSortByColumn: Record<string, boolean>
  /** Project chosen the last time a ticket was created from the pinned board — persisted */
  pinnedBoardLastCreateProjectId: string | null
  /** Currently selected ticket ID for the detail modal (null = closed) */
  selectedTicketId: string | null
  selectedTicketRef: TicketRef | null
  /** Ticket the board-level Rename dialog is open for (null = closed). Lives in the store so
   *  the dialog outlives its card: a board search can unmount the card the moment the
   *  optimistic title no longer matches, before the rename has settled. */
  renameTicketRef: TicketRef | null
  /** Whether a ticket is currently being dragged (reactive, for column styling) */
  isDragging: boolean
  draggingTicketKey: TicketKey | null
  /** Per-project archive visibility toggle — NOT persisted to localStorage */
  showArchivedByProject: Record<string, boolean>
  markdownDiagnostics: Map<string, MarkdownCardDiagnostic[]>
  markdownPlaceholders: Map<string, MarkdownCardPlaceholder[]>
  /** Pending "move to done/merged" data — set when a feature-branch ticket is dropped on Done or Merged, triggering the merge dialog */
  pendingDoneMove: PendingDoneMove | null
  /** Ephemeral board focus target used by the header Telegram toggle. */
  boardTelegramTarget: BoardTelegramTarget | null
  /** Ephemeral Cmd+F board search — NOT persisted (partialize is inclusion-based). */
  boardSearch: { open: boolean; query: string; searchDescriptions: boolean }

  // ── Actions ────────────────────────────────────────────────────────
  setSelectedTicketId: (id: null) => void
  setSelectedTicketRef: (ref: TicketRef | null) => void
  setRenameTicketRef: (ref: TicketRef | null) => void
  setBoardTelegramTarget: (target: BoardTelegramTarget | null) => void
  clearBoardTelegramTarget: () => void
  /** `rethrow`: a read that failed throws instead of leaving the board as it was. */
  loadTickets: (projectId: string, options?: { rethrow?: boolean }) => Promise<void>
  loadTicketsWithArchiveVisibility: (projectId: string, includeArchived: boolean) => Promise<void>
  reconcileFinishedSessions: (projectId: string) => void
  createTicket: (projectId: string, data: KanbanTicketCreate) => Promise<KanbanTicket>
  duplicateTicket: (
    projectId: string,
    ticketId: string,
    overrides?: KanbanTicketDuplicateOverrides
  ) => Promise<KanbanTicket | null>
  convertMarkdownPlaceholder: (projectId: string, filePath: string) => Promise<KanbanTicket>
  updateTicket: (ticketId: string, projectId: string, data: KanbanTicketUpdate) => Promise<void>
  /** Clear a ticket's unread flag (no-op when it isn't unread). */
  markTicketRead: (ticketId: string, projectId: string) => void
  deleteTicket: (ticketId: string, projectId: string) => Promise<void>
  moveTicketToProject: (
    ticketId: string,
    sourceProjectId: string,
    targetProjectId: string
  ) => Promise<KanbanTicket | null>
  moveTicket: (
    ticketId: string,
    projectId: string,
    column: KanbanTicketColumn,
    sortOrder: number,
    opts?: {
      /**
       * Restoring a prior column, not completing work — don't fire
       * terminal-move side effects (dependent auto-launch / follow-up
       * trigger, the revival of a closed session on leaving a terminal
       * column).
       */
      skipCompletionEffects?: boolean
      /**
       * Leave the ticket's session open on a move into Done or Merged: the
       * caller still has work for it (a document run's own move to Merged,
       * with the document update still to come) or is only restoring a
       * column the ticket was in. Every other move into a terminal column
       * closes the session.
       */
      keepSession?: boolean
      /**
       * The person at this desktop asked for this move and can answer a question about it
       * (lib/ticket-transition-events `interactive`): announced with the transition.
       */
      interactive?: boolean
    }
  ) => Promise<void>
  reorderTicket: (ticketId: string, projectId: string, newSortOrder: number) => Promise<void>
  toggleBoardView: () => void
  /** Close the board view unconditionally (navigation intent) — idempotent, unlike toggleBoardView. */
  closeBoardView: () => void
  setSimpleMode: (projectId: string, enabled: boolean) => Promise<void>
  setPinnedBoardLastCreateProjectId: (projectId: string | null) => void
  setTransitionSort: (projectId: string, column: KanbanTicketColumn, enabled: boolean) => void
  archiveTicket: (ticketId: string, projectId: string) => Promise<void>
  archiveAllDone: (projectId: string, includeMerged?: boolean) => Promise<number>
  unarchiveTicket: (ticketId: string, projectId: string) => Promise<void>
  detachWorktreeTickets: (worktreeId: string) => Promise<void>
  setShowArchived: (projectId: string, show: boolean) => void
  openBoardSearch: () => void
  closeBoardSearch: () => void
  setBoardSearchQuery: (query: string) => void
  setBoardSearchDescriptions: (on: boolean) => void
  setPendingDoneMove: (data: PendingDoneMove) => void
  clearPendingDoneMove: () => void
  /**
   * Resolves to false when nothing was done: no move is pending any more (the
   * dialog was dismissed) or `expected` no longer matches it. Callers that act
   * destructively afterwards (archive) must stop on false.
   */
  completeDoneMove: (
    expected?: PendingDoneMoveIdentity,
    opts?: {
      /**
       * Connection flow: queued members the dialog handled together with the
       * current one ("Archive all") — they are dropped from the queue instead
       * of getting their own turn. In a document-run batch their tickets move
       * along with the current entry's.
       */
      handledWorktreeIds?: ReadonlySet<string>
    }
  ) => Promise<boolean>
  /**
   * Connection flow: the current member's merge hit conflicts. Record it and
   * advance to the next member instead of aborting the whole queue.
   */
  continueDoneMoveAfterConflict: (expected?: PendingDoneMoveIdentity) => void
  /**
   * Document-run batch: leave the current entry's branch as it is (the user
   * skipped it, or it picked up work since the queue was built) and advance.
   * Its ticket does not move; the run's ticket still does at the end, with the
   * skipped branches named.
   */
  skipDoneMoveEntry: (expected: PendingDoneMoveIdentity | undefined, reason: string) => Promise<void>

  // ── Session coordination ────────────────────────────────────────────
  syncTicketWithSession: (sessionId: string, event: KanbanSessionEvent) => void
  relinkTicketsForHandoff: (
    oldSessionId: string,
    newSessionId: string,
    goalMode?: boolean
  ) => Promise<void>

  // ── Getters ────────────────────────────────────────────────────────
  getTicketsForProject: (projectId: string) => KanbanTicket[]
  getTicketsByColumn: (projectId: string, column: KanbanTicketColumn) => KanbanTicket[]
  getArchivedTicketsByColumn: (projectId: string, column: KanbanTicketColumn) => KanbanTicket[]
  getDiagnosticsForTicket: (projectId: string, ticketId: string) => MarkdownCardDiagnostic[]
  getInvalidPlaceholdersForProject: (projectId: string) => MarkdownCardPlaceholder[]
  loadTicketsForProjectInAggregate: (projectId: string) => Promise<void>

  // ── Connection-level accessors ──────────────────────────────────────
  getConnectionProjectIds: (connectionId: string) => string[]
  loadTicketsForConnection: (connectionId: string) => Promise<void>
  getTicketsByColumnForConnection: (
    connectionId: string,
    column: KanbanTicketColumn
  ) => KanbanTicket[]
  getInvalidPlaceholdersForConnection: (connectionId: string) => MarkdownCardPlaceholder[]

  // ── Pinned board accessors ──────────────────────────────────────────
  isPinnedBoardActive: boolean
  /**
   * Pinned mode is on but other main-pane content (a data project) is shown in front of the
   * board; the Board tab, the sidebar row and Cmd+P bring it back.
   */
  isPinnedBoardBehindSession: boolean
  togglePinnedBoard: () => void
  /** Close the pinned board unconditionally (navigation intent) — idempotent, unlike togglePinnedBoard. */
  closePinnedBoard: () => void
  /**
   * Keep pinned board mode on but show other main-pane content in front of it (a session, a
   * data project); the Board tab, the sidebar row and Cmd+P bring the board back.
   */
  showContentOverPinnedBoard: () => void
  /** Bring the pinned board back in front of content selected over it. */
  revealPinnedBoard: () => void
  loadTicketsForPinnedProjects: () => Promise<void>
  getTicketsByColumnForPinned: (column: KanbanTicketColumn) => KanbanTicket[]
  getInvalidPlaceholdersForPinned: () => MarkdownCardPlaceholder[]
  getPinnedProjectIdsArray: () => string[]

  // ── PR data sync ───────────────────────────────────────────────────
  syncPRToTicket: (worktreeId: string, prNumber: number, prUrl: string) => void
  clearPRFromTicket: (worktreeId: string) => void
  attachPRToTicket: (ticketId: string, projectId: string, prNumber: number, prUrl: string) => void
  detachPRFromTicket: (ticketId: string, projectId: string) => void

  // ── Ticket labels ──────────────────────────────────────────────────
  /**
   * Mirrors a saved-label catalog edit (rename, recolour, reorder, delete) on every loaded
   * ticket that carries the label. The DB has already rewritten the rows; this renderer
   * ignores the db:changed events it caused itself, so the cards need the local patch.
   * Untouched tickets and projects keep their object identity, so their cards do not re-render.
   */
  applySavedLabelChange: (change: SavedTicketLabelChange) => void

  // ── Helpers ────────────────────────────────────────────────────────
  computeSortOrder: (tickets: KanbanTicket[], targetIndex: number) => number

  // ── Dependency tracking ────────────────────────────────────────────
  dependencyMap: Map<TicketKey, Set<TicketKey>> // Map<dependent_ticket_key, Set<blocker_ticket_key>>
  dependencyMode: { active: boolean; sourceTicketId: string | null; sourceProjectId?: string | null } | null
  hoveredBlockedTicketKey: TicketKey | null

  // ── Dependency actions ─────────────────────────────────────────────
  loadDependencies: (projectId: string) => Promise<void>
  addDependency: (dependent: TicketRef, blocker: TicketRef) => Promise<{ success: boolean; error?: string }>
  removeDependency: (dependent: TicketRef, blocker: TicketRef) => Promise<void>
  enterDependencyMode: (sourceTicketId: string, sourceProjectId?: string) => void
  exitDependencyMode: () => void
  setHoveredBlockedTicketRef: (ref: TicketRef | null) => void
}

// Explicit follow-up sends that some project's tickets may not have seen —
// the board (or one of several linked projects) hadn't been loaded, so the
// one-shot explicit marker was consumed against an incomplete map.
// sessionId → project IDs whose tickets were loaded when the send fired
// (those already handled it live). reconcileFinishedSessions recovers the
// reopen for projects loaded later. In-memory per app run; entries drop as
// soon as the originating run stops being active (completed / plan_ready /
// error), so a stale marker can never attribute a future unrelated working
// status (e.g. a background auto-resume) to the old send.
const pendingExplicitReopens = new Map<string, Set<string>>()

// Same recovery for implement (plan approval) events: a manual ExitPlanMode
// approval in a CLI terminal emits implement + a PostToolUse working status —
// neither is an explicit send, so an unloaded project would otherwise lose
// the reopen. The auto_approve_plan exclusion is applied at reconcile time,
// when the ticket is available to check. Same lifecycle as above.
const pendingImplementReopens = new Map<string, Set<string>>()


// ── In-flight mutation counter ─────────────────────────────────────────
// Each optimistic mutation may hold a count for its project while its RPC is in flight;
// a board reload (lib/board-reload.ts) waits for the count to be back to 0, so a reload
// can never clobber an optimistic update with the pre-write server state.
const inFlightMutationsByProject = new Map<string, number>()
const mutationSettledWaiters = new Map<string, Set<() => void>>()
// Bumped on every beginKanbanMutation. A reload that captured the generation before its fetch
// can tell, once the response arrives, whether a mutation started during the round-trip.
const mutationGenerationByProject = new Map<string, number>()

export function getKanbanInFlightMutationCount(projectId: string): number {
  return inFlightMutationsByProject.get(projectId) ?? 0
}

/** Number of optimistic mutations ever begun for `projectId` (monotonic, per app run). */
export function getKanbanMutationGeneration(projectId: string): number {
  return mutationGenerationByProject.get(projectId) ?? 0
}

/** Resolves once no optimistic kanban mutation is in flight for `projectId`. */
export function whenKanbanMutationsSettled(projectId: string): Promise<void> {
  if (getKanbanInFlightMutationCount(projectId) === 0) return Promise.resolve()
  return new Promise((resolve) => {
    let waiters = mutationSettledWaiters.get(projectId)
    if (!waiters) {
      waiters = new Set()
      mutationSettledWaiters.set(projectId, waiters)
    }
    waiters.add(resolve)
  })
}

/** Marks a mutation as in flight for `projectId`; call the returned function when it settles. */
export function beginKanbanMutation(projectId: string): () => void {
  inFlightMutationsByProject.set(projectId, getKanbanInFlightMutationCount(projectId) + 1)
  mutationGenerationByProject.set(projectId, getKanbanMutationGeneration(projectId) + 1)
  let ended = false
  return () => {
    if (ended) return
    ended = true
    const remaining = getKanbanInFlightMutationCount(projectId) - 1
    if (remaining > 0) {
      inFlightMutationsByProject.set(projectId, remaining)
      return
    }
    inFlightMutationsByProject.delete(projectId)
    const waiters = mutationSettledWaiters.get(projectId)
    mutationSettledWaiters.delete(projectId)
    waiters?.forEach((resolve) => resolve())
  }
}

/** Runs `fn` while holding the in-flight count for `projectId` (released on settle or throw). */
export async function withKanbanMutation<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
  const end = beginKanbanMutation(projectId)
  try {
    return await fn()
  } finally {
    end()
  }
}

// ── Saved-label edits vs. ticket loads ─────────────────────────────────
// applySavedLabelChange patches the loaded tickets once the DB has rewritten their label
// snapshots. A ticket load answered before that rewrite but stored after the patch would put
// the old name (or a deleted label) back, and nothing would correct it: the rewrite's
// db:changed events are this renderer's own, so they are ignored. So every patch made while a
// load is in flight is logged with a number, and each load replays the ones made since it began
// onto its response before storing it. Replaying an edit the response already has changes
// nothing (applySavedTicketLabelChange returns the same labels). The log only has to outlive
// the loads in flight: it is emptied whenever none is.
let savedLabelChangeSeq = 0
const savedLabelChangeLog: Array<{ seq: number; change: SavedTicketLabelChange }> = []
let ticketLoadsInFlight = 0

/** A project's tickets after a catalog edit; the same array when no ticket carries the label. */
function applySavedLabelChangeToTickets(
  projectTickets: KanbanTicket[],
  change: SavedTicketLabelChange
): KanbanTicket[] {
  let updated: KanbanTicket[] | null = null
  for (let index = 0; index < projectTickets.length; index++) {
    const t = projectTickets[index]
    const labels = ticketLabelsOf(t)
    const next = applySavedTicketLabelChange(labels, change)
    if (next === labels) continue
    updated ??= [...projectTickets]
    updated[index] = { ...t, labels: [...next] }
  }
  return updated ?? projectTickets
}

interface TicketLoadLabelReplay {
  /** The fetched tickets with every saved-label edit made since the load began. */
  replay: (tickets: KanbanTicket[]) => KanbanTicket[]
  /** The load is over (stored, or failed). */
  end: () => void
}

/** Call before a ticket load's first fetch; replay inside its set(), end in its finally. */
function beginTicketLoad(): TicketLoadLabelReplay {
  ticketLoadsInFlight++
  const since = savedLabelChangeSeq
  let ended = false
  return {
    replay: (tickets) =>
      savedLabelChangeLog.reduce(
        (result, { seq, change }) =>
          seq > since ? applySavedLabelChangeToTickets(result, change) : result,
        tickets
      ),
    end: () => {
      if (ended) return
      ended = true
      ticketLoadsInFlight--
      if (ticketLoadsInFlight === 0) savedLabelChangeLog.length = 0
    }
  }
}

// ── Store ──────────────────────────────────────────────────────────────
export const useKanbanStore = create<KanbanState>()(
  persist(
    (set, get) => ({
      tickets: new Map(),
      isLoading: false,
      isBoardViewActive: false,
      isPinnedBoardActive: false,
      isPinnedBoardBehindSession: false,
      simpleModeByProject: {} as Record<string, boolean>,
      transitionSortByColumn: {} as Record<string, boolean>,
      pinnedBoardLastCreateProjectId: null,
      selectedTicketId: null,
      selectedTicketRef: null,
      renameTicketRef: null,
      isDragging: false,
      draggingTicketKey: null,
      showArchivedByProject: {} as Record<string, boolean>,
      markdownDiagnostics: new Map(),
      markdownPlaceholders: new Map(),
      pendingDoneMove: null,
      boardTelegramTarget: null,
      boardSearch: { open: false, query: '', searchDescriptions: false },
      dependencyMap: new Map(),
      dependencyMode: null,
      hoveredBlockedTicketKey: null,

      // ── setSelectedTicketId ────────────────────────────────────────
      setSelectedTicketId: (_id: null) => {
        set({ selectedTicketId: null, selectedTicketRef: null })
      },

      setSelectedTicketRef: (ref: TicketRef | null) => {
        // The ticket of a document run opens its run from every route, never the ticket
        // detail with its session launcher: the preview to launch it before launch, the
        // dashboard after
        const documentRunId = ref
          ? documentRunIdOf(
              get()
                .tickets.get(ref.projectId)
                ?.find((t) => t.id === ref.ticketId)
            )
          : null
        if (ref && documentRunId) {
          get().markTicketRead(ref.ticketId, ref.projectId)
          const { projectId } = ref
          void import('./useDocumentFlowStore').then(({ useDocumentFlowStore }) => {
            useDocumentFlowStore.getState().openRun(projectId, documentRunId)
          })
          return
        }
        set({ selectedTicketId: ref?.ticketId ?? null, selectedTicketRef: ref })
        // Opening the ticket detail (from any route) marks it read
        if (ref) get().markTicketRead(ref.ticketId, ref.projectId)
      },

      setRenameTicketRef: (ref: TicketRef | null) => {
        set({ renameTicketRef: ref })
      },

      setBoardTelegramTarget: (target: BoardTelegramTarget | null) => {
        set({ boardTelegramTarget: target })
      },

      clearBoardTelegramTarget: () => {
        set({ boardTelegramTarget: null })
      },

      // ── loadTickets ──────────────────────────────────────────────
      loadTickets: async (projectId: string, options?: { rethrow?: boolean }) => {
        set({ isLoading: true })
        const labelEdits = beginTicketLoad()
        let read = false
        try {
          const includeArchived = get().showArchivedByProject[projectId] ?? false
          const { tickets, diagnostics } = await loadProjectTicketsSnapshot(
            projectId,
            includeArchived
          )
          set((state) => {
            const next = new Map(state.tickets)
            const nextDiagnostics = new Map(state.markdownDiagnostics)
            const nextPlaceholders = new Map(state.markdownPlaceholders)
            next.set(projectId, labelEdits.replay(tickets))
            nextDiagnostics.set(projectId, diagnostics)
            nextPlaceholders.set(
              projectId,
              placeholdersFromDiagnostics(projectId, diagnostics, tickets)
            )
            return {
              tickets: next,
              markdownDiagnostics: nextDiagnostics,
              markdownPlaceholders: nextPlaceholders,
              isLoading: false
            }
          })
          read = true
          // Load dependencies for this project
          get().loadDependencies(projectId)
          // Recover any finished-session moves dropped before this load
          get().reconcileFinishedSessions(projectId)
        } catch (error) {
          set({ isLoading: false })
          if (options?.rethrow && !read) throw error
        } finally {
          labelEdits.end()
        }
      },

      loadTicketsWithArchiveVisibility: async (projectId: string, includeArchived: boolean) => {
        set({ isLoading: true })
        const labelEdits = beginTicketLoad()
        try {
          const { tickets, diagnostics } = await loadProjectTicketsSnapshot(
            projectId,
            includeArchived
          )
          set((state) => {
            const next = new Map(state.tickets)
            const nextDiagnostics = new Map(state.markdownDiagnostics)
            const nextPlaceholders = new Map(state.markdownPlaceholders)
            next.set(projectId, labelEdits.replay(tickets))
            nextDiagnostics.set(projectId, diagnostics)
            nextPlaceholders.set(
              projectId,
              placeholdersFromDiagnostics(projectId, diagnostics, tickets)
            )
            return {
              tickets: next,
              markdownDiagnostics: nextDiagnostics,
              markdownPlaceholders: nextPlaceholders,
              isLoading: false
            }
          })
          get().loadDependencies(projectId)
          get().reconcileFinishedSessions(projectId)
        } catch {
          set({ isLoading: false })
        } finally {
          labelEdits.end()
        }
      },

      // ── reconcileFinishedSessions ────────────────────────────────
      // Safety net for session events that were dropped because this project's
      // tickets weren't loaded when the event fired (e.g. on app relaunch the
      // idle→completed replay can beat the board load). Run after tickets load:
      // any in_progress ticket whose linked session is in a concrete "finished"
      // status is advanced to review, and a done/merged ticket whose session
      // got an explicit follow-up while unloaded is reopened to in_progress.
      reconcileFinishedSessions: (projectId: string) => {
        const tickets = get().tickets.get(projectId) ?? []
        const statuses = useWorktreeStatusStore.getState().sessionStatuses
        // Sessions whose pending explicit send / implement is being
        // attributed to this project in this pass — lets several linked
        // tickets all recover, while the handled-mark stops later reloads
        // from re-attributing.
        const recoveredExplicit = new Set<string>()
        const recoveredImplement = new Set<string>()
        for (const ticket of tickets) {
          if (!ticket.current_session_id) continue
          const status = statuses[ticket.current_session_id]?.status ?? null
          // Attribute pending events to this project on any linked ticket
          // visit (whatever its column) — a re-done ticket must not be
          // reopened by the same event on a future reload.
          const explicitHandled = pendingExplicitReopens.get(ticket.current_session_id)
          if (explicitHandled && !explicitHandled.has(projectId)) {
            explicitHandled.add(projectId)
            recoveredExplicit.add(ticket.current_session_id)
          }
          const implementHandled = pendingImplementReopens.get(ticket.current_session_id)
          if (implementHandled && !implementHandled.has(projectId)) {
            implementHandled.add(projectId)
            recoveredImplement.add(ticket.current_session_id)
          }
          // A prompt this project missed while unloaded takes the shortcut tag away, as the
          // live one does (see syncTicketWithSession).
          if (
            recoveredExplicit.has(ticket.current_session_id) &&
            isTicketShortcutTagEndedByPrompt(ticket)
          ) {
            get()
              .updateTicket(ticket.id, projectId, { shortcut_tag: null })
              .catch(() => {})
          }
          // Its session works on the run's document, not on the ticket, or a PRD flow that is
          // on has another prompt for it: it stays where it is (see syncTicketWithSession)
          if (isTicketHeldByDocumentUpdate(ticket.id) || isTicketHeldByPrdFlow(ticket.id)) continue
          if (ticket.column === 'in_progress') {
            // Only act on positive "finished" evidence — never on progressing/
            // asking/no-status, so we don't yank not-yet-started or actively-
            // running sessions out of in_progress.
            if (status !== 'completed' && status !== 'plan_ready') continue
            const entry = statuses[ticket.current_session_id]
            // An API-errored completion produced no plan — move to review
            // (needs attention) but never flag plan_ready, matching the
            // session_error path this reconcile stands in for.
            const apiErrored = Boolean(entry?.apiError)
            // Same completion rule as the live session_completed path: a
            // Claude CLI stop that was only a pause is not a finish. The
            // ticket stays in progress, marked awaiting completion, and is
            // advanced to review only once the real completion lands.
            const completion = entry?.completion
            if (
              status === 'completed' &&
              !apiErrored &&
              completion !== undefined &&
              !isClaudeCliCompletionDetected(completion)
            ) {
              if (!ticket.awaiting_completion) {
                get()
                  .updateTicket(ticket.id, projectId, { awaiting_completion: true })
                  .catch(() => {})
              }
              continue
            }
            if (isPlanLike(ticket.mode) && !ticket.plan_ready && !apiErrored) {
              get().updateTicket(ticket.id, projectId, { plan_ready: true }).catch(() => {})
            }
            get()
              .moveTicket(ticket.id, projectId, 'review', ticket.sort_order)
              .catch(() => {})
          } else if (ticket.column === 'done' || ticket.column === 'merged') {
            // Recover an explicit follow-up or plan-approval reopen this
            // project missed while unloaded. Only while the session's run is
            // still active — running or blocked awaiting user input. A
            // session that already finished (or never started) gives no
            // license to leave the terminal column. Archived tickets never
            // reopen, and auto-approved plans don't reopen armed tickets
            // (see the session_working / implement guards).
            if (ticket.archived_at) continue
            const viaExplicit = recoveredExplicit.has(ticket.current_session_id)
            const viaImplement =
              recoveredImplement.has(ticket.current_session_id) && !ticket.auto_approve_plan
            if (!viaExplicit && !viaImplement) continue
            if (
              status !== 'working' &&
              status !== 'planning' &&
              status !== 'answering' &&
              status !== 'permission' &&
              status !== 'command_approval'
            )
              continue
            get()
              .moveTicket(ticket.id, projectId, 'in_progress', ticket.sort_order)
              .catch(() => {})
          }
        }
        // Shell-command tickets carry their run state in the database (the main process
        // persists it): map it onto statuses so runs that finished while this board was
        // not loaded, or while the app was closed, still move their ticket.
        void import('@/lib/shell-command-status')
          .then(({ reconcileShellCommandTickets }) => reconcileShellCommandTickets(projectId))
          .catch(() => {})
      },

      loadTicketsForProjectInAggregate: async (projectId: string) => {
        set({ isLoading: true })
        const labelEdits = beginTicketLoad()
        try {
          const includeArchived = get().showArchivedByProject[projectId] ?? get().showArchivedByProject[''] ?? false
          const tickets = await kanban.ticket.getByProject<KanbanTicket>(
            projectId,
            includeArchived
          )
          const diagnostics = await kanban.diagnostics
            .get<MarkdownCardDiagnostic>(projectId)
            .catch(() => [])
          set((state) => {
            const next = new Map(state.tickets)
            const nextDiagnostics = new Map(state.markdownDiagnostics)
            const nextPlaceholders = new Map(state.markdownPlaceholders)
            next.set(projectId, labelEdits.replay(tickets))
            nextDiagnostics.set(projectId, diagnostics)
            nextPlaceholders.set(
              projectId,
              placeholdersFromDiagnostics(projectId, diagnostics, tickets)
            )
            return {
              tickets: next,
              markdownDiagnostics: nextDiagnostics,
              markdownPlaceholders: nextPlaceholders,
              isLoading: false
            }
          })
          get().loadDependencies(projectId)
          get().reconcileFinishedSessions(projectId)
        } catch {
          set({ isLoading: false })
        } finally {
          labelEdits.end()
        }
      },

      // ── createTicket ─────────────────────────────────────────────
      createTicket: async (projectId: string, data: KanbanTicketCreate) => {
        const ticket = await kanban.ticket.create<KanbanTicket, KanbanTicketCreate>(
          projectId,
          data
        )
        set((state) => {
          const next = new Map(state.tickets)
          const existing = next.get(projectId) ?? []
          next.set(projectId, [...existing, ticket])
          return { tickets: next }
        })
        return ticket
      },

      // ── duplicateTicket ──────────────────────────────────────────
      duplicateTicket: async (
        projectId: string,
        ticketId: string,
        overrides?: KanbanTicketDuplicateOverrides
      ) => {
        try {
          const ticket = await kanban.ticket.duplicate<KanbanTicket, KanbanTicketDuplicateOverrides>(
            projectId,
            ticketId,
            overrides
          )
          set((state) => {
            const next = new Map(state.tickets)
            const existing = next.get(projectId) ?? []
            next.set(projectId, [...existing, ticket])
            return { tickets: next }
          })
          return ticket
        } catch (err) {
          console.error('Failed to duplicate ticket:', ticketId, err)
          return null
        }
      },

      convertMarkdownPlaceholder: async (projectId: string, filePath: string) => {
        const ticket = await kanban.markdown.convertFileToCard<KanbanTicket>(projectId, filePath)
        const includeArchived =
          get().showArchivedByProject[projectId] ?? get().showArchivedByProject[''] ?? false
        await get().loadTicketsWithArchiveVisibility(projectId, includeArchived)
        return ticket
      },

      // ── updateTicket (optimistic) ────────────────────────────────
      updateTicket: async (ticketId: string, projectId: string, data: KanbanTicketUpdate) => {
        const prev = get().tickets.get(projectId) ?? []
        const snapshot = prev.map((t) => ({ ...t }))

        // Optimistic local update (column_changed_at mirrors the backend bump on
        // column changes so transition-sorted columns place the ticket right away)
        const updatedAt = new Date().toISOString()
        set((state) => {
          const next = new Map(state.tickets)
          const tickets = (next.get(projectId) ?? []).map((t) =>
            t.id === ticketId
              ? {
                  ...t,
                  ...data,
                  column_changed_at:
                    data.column !== undefined && data.column !== t.column
                      ? updatedAt
                      : t.column_changed_at,
                  // Mirror the backend rule: entering review marks unread,
                  // leaving clears it; an explicit data.unread wins
                  unread:
                    data.unread ??
                    (data.column !== undefined && data.column !== t.column
                      ? data.column === 'review'
                      : t.unread),
                  // Likewise a column change drops awaiting_completion unless
                  // the update sets it explicitly
                  awaiting_completion:
                    data.awaiting_completion ??
                    (data.column !== undefined && data.column !== t.column
                      ? false
                      : t.awaiting_completion),
                  // And it ends the flight of the shortcut tag (the tag itself stays)
                  // unless the update says what the tag is
                  ...(data.shortcut_tag === undefined &&
                  data.column !== undefined &&
                  data.column !== t.column &&
                  t.shortcut_tag?.in_flight
                    ? { shortcut_tag: settleTicketShortcutTag(t.shortcut_tag) }
                    : {})
                }
              : t
          )
          next.set(projectId, tickets)
          return { tickets: next }
        })

        try {
          await kanban.ticket.update(projectId, ticketId, data)
          const before = prev.find((t) => t.id === ticketId)
          if (before && data.column !== undefined && data.column !== before.column) {
            emitTicketTransition({
              ticketId,
              projectId,
              from: before.column,
              to: data.column,
              ticket: before
            })
          }
        } catch (err) {
          // Revert on failure
          set((state) => {
            const next = new Map(state.tickets)
            next.set(projectId, snapshot)
            return { tickets: next }
          })
          throw err
        }
      },

      // ── markTicketRead ───────────────────────────────────────────
      markTicketRead: (ticketId: string, projectId: string) => {
        const ticket = get()
          .tickets.get(projectId)
          ?.find((t) => t.id === ticketId)
        if (!ticket?.unread) return
        get()
          .updateTicket(ticketId, projectId, { unread: false })
          .catch(() => {})
      },

      // ── deleteTicket (optimistic) ────────────────────────────────
      deleteTicket: async (ticketId: string, projectId: string) => {
        const prev = get().tickets.get(projectId) ?? []
        const snapshot = prev.map((t) => ({ ...t }))
        const deletedTicket = prev.find((t) => t.id === ticketId)

        // Optimistic local delete
        set((state) => {
          const next = new Map(state.tickets)
          const tickets = (next.get(projectId) ?? []).filter((t) => t.id !== ticketId)
          next.set(projectId, tickets)
          return { tickets: next }
        })

        try {
          await kanban.ticket.delete(projectId, ticketId)

          // Remove all dependency links for deleted ticket
          kanban.dependency.removeAll(projectId, ticketId).catch(() => {})
          // Update local dependency map
          set((state) => {
            return { dependencyMap: removeDependencyLinksForTicket(state.dependencyMap, ticketKey(projectId, ticketId)) }
          })
          if (deletedTicket) closeSessionOfRemovedTicket(deletedTicket, 'deleted')
        } catch (err) {
          // Revert on failure
          set((state) => {
            const next = new Map(state.tickets)
            next.set(projectId, snapshot)
            return { tickets: next }
          })
          throw err
        }
      },

      // ── moveTicketToProject (optimistic) ─────────────────────────
      moveTicketToProject: async (
        ticketId: string,
        sourceProjectId: string,
        targetProjectId: string
      ) => {
        if (sourceProjectId === targetProjectId) return null

        const prevSource = get().tickets.get(sourceProjectId) ?? []
        const moved = prevSource.find((t) => t.id === ticketId)
        if (!moved) return null
        const sourceSnapshot = prevSource.map((t) => ({ ...t }))

        // Optimistic: remove from the source project's list
        set((state) => {
          const next = new Map(state.tickets)
          next.set(
            sourceProjectId,
            (next.get(sourceProjectId) ?? []).filter((t) => t.id !== ticketId)
          )
          const update: Partial<KanbanState> = { tickets: next }
          // Selection lives under the source board; clear it if this ticket was selected
          if (
            state.selectedTicketRef?.projectId === sourceProjectId &&
            state.selectedTicketRef.ticketId === ticketId
          ) {
            update.selectedTicketId = null
            update.selectedTicketRef = null
          } else if (!state.selectedTicketRef && state.selectedTicketId === ticketId) {
            update.selectedTicketId = null
          }
          return update
        })

        try {
          const updated = await kanban.ticket.moveToProject<KanbanTicket | null>(
            sourceProjectId,
            ticketId,
            targetProjectId
          )

          // If the target board is already loaded, surface the moved ticket there
          if (updated) {
            set((state) => {
              if (!state.tickets.has(targetProjectId)) return {}
              const next = new Map(state.tickets)
              const targetTickets = next.get(targetProjectId) ?? []
              if (targetTickets.some((t) => t.id === ticketId)) return {}
              next.set(targetProjectId, [...targetTickets, updated])
              return { tickets: next }
            })
          }

          // Detach dependency links (they reference the source project's board)
          kanban.dependency.removeAll(sourceProjectId, ticketId).catch(() => {})
          set((state) => {
            return {
              dependencyMap: removeDependencyLinksForTicket(
                state.dependencyMap,
                ticketKey(sourceProjectId, ticketId)
              )
            }
          })

          return updated
        } catch (err) {
          // Revert on failure
          set((state) => {
            const next = new Map(state.tickets)
            next.set(sourceProjectId, sourceSnapshot)
            return { tickets: next }
          })
          throw err
        }
      },

      // ── archiveTicket (optimistic) ─────────────────────────────────
      archiveTicket: async (ticketId: string, projectId: string) => {
        const prev = get().tickets.get(projectId) ?? []
        const snapshot = prev.map((t) => ({ ...t }))
        const archivedTicket = prev.find((t) => t.id === ticketId)

        const now = new Date().toISOString()
        // Optimistic local archive
        set((state) => {
          const next = new Map(state.tickets)
          const tickets = (next.get(projectId) ?? []).map((t) =>
            t.id === ticketId ? { ...t, archived_at: now, updated_at: now } : t
          )
          next.set(projectId, tickets)
          return { tickets: next }
        })

        try {
          await kanban.ticket.archive(projectId, ticketId)

          // Remove all dependency links for archived ticket
          await kanban.dependency.removeAll(projectId, ticketId)
          // Update local dependency map
          set((state) => {
            return { dependencyMap: removeDependencyLinksForTicket(state.dependencyMap, ticketKey(projectId, ticketId)) }
          })
          if (archivedTicket) closeSessionOfRemovedTicket(archivedTicket, 'archived')
        } catch (err) {
          // Revert on failure
          set((state) => {
            const next = new Map(state.tickets)
            next.set(projectId, snapshot)
            return { tickets: next }
          })
          throw err
        }
      },

      // ── archiveAllDone (optimistic) ────────────────────────────────
      // includeMerged: when the Merged column is hidden, merged tickets fold
      // into Done, so "Archive all" covers them too
      archiveAllDone: async (projectId: string, includeMerged?: boolean): Promise<number> => {
        const prev = get().tickets.get(projectId) ?? []
        const snapshot = prev.map((t) => ({ ...t }))

        const now = new Date().toISOString()
        let count = 0
        const archived: KanbanTicket[] = []
        // Optimistic local archive of all non-archived done tickets
        set((state) => {
          const next = new Map(state.tickets)
          const tickets = (next.get(projectId) ?? []).map((t) => {
            if (
              (t.column === 'done' || (includeMerged && t.column === 'merged')) &&
              !t.archived_at
            ) {
              count++
              archived.push(t)
              return { ...t, archived_at: now, updated_at: now }
            }
            return t
          })
          next.set(projectId, tickets)
          return { tickets: next }
        })

        try {
          await kanban.ticket.archiveAllDone(projectId, includeMerged)
          // Like archiveTicket: merged tickets keep their sessions on the
          // move, and a skipped Done close leaves one running.
          closeSessionsOfRemovedTickets(archived, 'archived')
          return count
        } catch (err) {
          // Revert on failure
          set((state) => {
            const next = new Map(state.tickets)
            next.set(projectId, snapshot)
            return { tickets: next }
          })
          throw err
        }
      },

      // ── unarchiveTicket (optimistic) ───────────────────────────────
      unarchiveTicket: async (ticketId: string, projectId: string) => {
        const prev = get().tickets.get(projectId) ?? []
        const snapshot = prev.map((t) => ({ ...t }))

        const now = new Date().toISOString()
        // Optimistic local unarchive
        set((state) => {
          const next = new Map(state.tickets)
          const tickets = (next.get(projectId) ?? []).map((t) =>
            t.id === ticketId ? { ...t, archived_at: null, updated_at: now } : t
          )
          next.set(projectId, tickets)
          return { tickets: next }
        })

        try {
          await kanban.ticket.unarchive(projectId, ticketId)
        } catch (err) {
          // Revert on failure
          set((state) => {
            const next = new Map(state.tickets)
            next.set(projectId, snapshot)
            return { tickets: next }
          })
          throw err
        }
      },

      // ── detachWorktreeTickets (optimistic) ────────────────────────
      detachWorktreeTickets: async (worktreeId: string) => {
        const snapshot = new Map<string, KanbanTicket[]>()
        const now = new Date().toISOString()

        set((state) => {
          const next = new Map(state.tickets)
          let anyChanged = false

          for (const [projectId, projectTickets] of next) {
            let projectChanged = false
            const updated = projectTickets.map((ticket) => {
              if (ticket.worktree_id !== worktreeId) return ticket
              projectChanged = true
              return {
                ...ticket,
                worktree_id: null,
                updated_at: now
              }
            })

            if (projectChanged) {
              anyChanged = true
              snapshot.set(
                projectId,
                projectTickets.map((t) => ({ ...t }))
              )
              next.set(projectId, updated)
            }
          }

          return anyChanged ? { tickets: next } : {}
        })

        try {
          await kanban.ticket.detachWorktree(worktreeId)
        } catch (err) {
          if (snapshot.size > 0) {
            set((state) => {
              const next = new Map(state.tickets)
              for (const [projectId, projectTickets] of snapshot) {
                next.set(projectId, projectTickets)
              }
              return { tickets: next }
            })
          }
          throw err
        }
      },

      // ── setShowArchived ────────────────────────────────────────────
      setShowArchived: (projectId: string, show: boolean) => {
        set((state) => ({
          showArchivedByProject: { ...state.showArchivedByProject, [projectId]: show }
        }))
        // Re-fetch tickets with updated archive visibility
        // (multi-project boards use '' as key and re-fetch via their own effect)
        if (projectId) {
          get().loadTickets(projectId)
        }
      },

      // ── Board search (Cmd+F) ───────────────────────────────────────
      openBoardSearch: () => {
        const s = get().boardSearch
        if (!s.open) set({ boardSearch: { ...s, open: true } })
      },
      // Close = clear query + restore full board; searchDescriptions persists for the app session.
      closeBoardSearch: () => {
        const s = get().boardSearch
        if (!s.open && s.query === '') return
        set({ boardSearch: { ...s, open: false, query: '' } })
      },
      setBoardSearchQuery: (query: string) => {
        set({ boardSearch: { ...get().boardSearch, query } })
      },
      setBoardSearchDescriptions: (on: boolean) => {
        set({ boardSearch: { ...get().boardSearch, searchDescriptions: on } })
      },

      // ── moveTicket (optimistic) ──────────────────────────────────
      moveTicket: async (
        ticketId: string,
        projectId: string,
        column: KanbanTicketColumn,
        sortOrder: number,
        opts?: { skipCompletionEffects?: boolean; keepSession?: boolean; interactive?: boolean }
      ) => {
        const prev = get().tickets.get(projectId) ?? []
        const snapshot = prev.map((t) => ({ ...t }))

        // Optimistic local update (updated_at/column_changed_at mirror the backend
        // bumps so transition-sorted columns place the ticket correctly right away)
        const moveStartedAtMs = Date.now()
        const movedAt = new Date(moveStartedAtMs).toISOString()
        set((state) => {
          const next = new Map(state.tickets)
          const tickets = (next.get(projectId) ?? []).map((t) =>
            t.id === ticketId
              ? {
                  ...t,
                  column,
                  sort_order: sortOrder,
                  updated_at: movedAt,
                  column_changed_at: t.column === column ? t.column_changed_at : movedAt,
                  unread: t.column === column ? t.unread : column === 'review',
                  // Mirror the backend rule: a column change drops
                  // awaiting_completion (only a paused in-progress session sets it).
                  awaiting_completion: t.column === column ? t.awaiting_completion : false,
                  // And it ends the flight of the shortcut tag: the tag stays on the card,
                  // and the next prompt to the session takes it away.
                  ...(t.column !== column && t.shortcut_tag?.in_flight
                    ? { shortcut_tag: settleTicketShortcutTag(t.shortcut_tag) }
                    : {})
                }
              : t
          )
          next.set(projectId, tickets)
          return { tickets: next }
        })

        // Clear "Go to review" indicator when ticket moves columns (optimistic)
        const movedTicket = prev.find((t) => t.id === ticketId)
        if (movedTicket?.worktree_id) {
          useWorktreeStatusStore.getState().clearCompletedReviewSession(movedTicket.worktree_id)
        }

        try {
          await kanban.ticket.move(projectId, ticketId, column, sortOrder)
          // The backend accepted the move: tell whoever watches column changes where the ticket
          // came from and where it went.
          if (movedTicket && movedTicket.column !== column) {
            emitTicketTransition({
              ticketId,
              projectId,
              from: movedTicket.column,
              to: column,
              ticket: movedTicket,
              ...(opts?.interactive && { interactive: true })
            })
          }

          // Entering a terminal column — done or merged — ends the ticket's
          // work: close the attached session so its agent process dies now and
          // the tab is not restored on the next worktree selection or app
          // launch. It is the move itself that stops the session: a tap on the
          // card afterwards still opens it (the modal respawns the process for
          // as long as it is open), and a move back out revives it (below).
          // Not for a ticket still in a document run's document edit lane: the
          // run has one more prompt for that session (update the run's
          // document) and closes it once that is over — its own move to merged
          // asks to keep the session, as does a move that only restores a
          // column (keepSession). Batch moves that skip the completion effects
          // (a run's tickets moved along with its own) still close. Lives in
          // the renderer because it is the only production caller of this RPC
          // and the server child cannot reach main-process PTYs — a future
          // non-renderer mover (bots, automations) needs its own server-side
          // hook.
          if (
            !opts?.keepSession &&
            isTerminalColumn(column) &&
            movedTicket?.current_session_id &&
            movedTicket.column !== column &&
            !isTicketInDocumentUpdateLane(ticketId)
          ) {
            const sessionIdToClose = movedTicket.current_session_id
            try {
              // Closing a session another live ticket still rides would kill
              // that ticket's in-flight work — skip, and skip too when the
              // link set cannot be verified (the helper rejects). A row that is
              // already closed (a merged → done move after the merged move
              // closed it) is left alone: closing again would only re-stamp its
              // completed_at. A row that cannot be read counts as open.
              const [sharedWithLiveTicket, row] = await Promise.all([
                isSessionSharedWithLiveTicket(sessionIdToClose, ticketId),
                dbApi.session.get<Session>(sessionIdToClose).catch(() => null)
              ])
              // The awaits above race two newer intents: the user dragging the
              // ticket back out of the terminal column, and a background
              // revival (follow-up send, plan approval) putting the session
              // back to work. Re-check both from current state right before
              // closing — the newer intent wins. Only status transitions
              // stamped AFTER this move count as revivals: a session that was
              // merely still working when the user dragged to done or merged
              // must still be closed (that is the feature).
              const ticketNow = get()
                .tickets.get(projectId)
                ?.find((t) => t.id === ticketId)
              const statusEntry =
                useWorktreeStatusStore.getState().sessionStatuses[sessionIdToClose]
              const revivedDuringMove =
                statusEntry != null &&
                statusEntry.timestamp > moveStartedAtMs &&
                isLiveWorkStatus(statusEntry.status)
              const { useSessionStore, isSessionReactivating } = await import('./useSessionStore')
              if (
                !sharedWithLiveTicket &&
                (!row || row.status === 'active') &&
                isTerminalColumn(ticketNow?.column) &&
                !revivedDuringMove &&
                // A revival can start before its status stamp lands — never
                // close while a reactivation/reopen is in flight.
                !isSessionReactivating(sessionIdToClose)
              ) {
                // No awaits sit between the guards above and this call, and
                // closeSession performs the remote stop and the close INSIDE
                // its per-session lifecycle lock (after re-checking
                // abortIfRevived there), so guard and transitions are atomic.
                // closeSession reports failures via its result, not by
                // throwing — surface non-aborted failures.
                void (async () => {
                  const result = await useSessionStore
                    .getState()
                    .closeSession(sessionIdToClose, { abortIfRevived: true, stopRemote: true })
                  if (!result.success && !result.aborted) {
                    console.error(
                      'Failed to close session for completed ticket:',
                      sessionIdToClose,
                      result.error
                    )
                    toast.error(
                      `Ticket is ${column}, but its session could not be closed: ${result.error ?? 'unknown error'}`
                    )
                  }
                  if (result.success) {
                    // A drag back out of the terminal columns during the close
                    // (which does not mark the session reactivating) means the
                    // newer intent is to keep working — undo: restore active
                    // status and tab. Only when the ticket still references
                    // this session; the backward-drag-to-todo flow completes
                    // and unlinks it on purpose and must not be undone.
                    const ticketAfter = get()
                      .tickets.get(projectId)
                      ?.find((t) => t.id === ticketId)
                    if (
                      ticketAfter &&
                      !isTerminalColumn(ticketAfter.column) &&
                      ticketAfter.current_session_id === sessionIdToClose
                    ) {
                      await useSessionStore.getState().reactivateSession(sessionIdToClose)
                    }
                  }
                })().catch((err) => {
                  console.error(
                    'Failed to close session for completed ticket:',
                    sessionIdToClose,
                    err
                  )
                })
              }
            } catch (err) {
              console.error('Skipping session close — link check failed:', sessionIdToClose, err)
            }
          }

          // Leaving the terminal columns resumes the ticket's work. The move
          // into done or merged above closed its session (completed, tab-less),
          // and a modal that opens a completed session respawns the process
          // only for the modal-release cleanup to kill it again on close — so
          // every tap on the ticket resumed the session from scratch. Revive it
          // once here (active status + tab restored, no focus change): later
          // modal opens re-attach to the same process, and the cleanup leaves
          // it alone. A move between the two terminal columns stays closed.
          // No-op for a session that is not completed (reactivateSession
          // checks the DB row), so a move back that races the in-flight close
          // above is fine: the close aborts on the reactivation mark, or its
          // own undo path and this one both land on an active session.
          if (
            !opts?.skipCompletionEffects &&
            movedTicket &&
            isTerminalColumn(movedTicket.column) &&
            !isTerminalColumn(column) &&
            movedTicket.current_session_id
          ) {
            const sessionIdToRevive = movedTicket.current_session_id
            import('./useSessionStore')
              .then(({ useSessionStore }) =>
                useSessionStore.getState().reactivateSession(sessionIdToRevive)
              )
              .catch((err) => {
                console.error(
                  'Failed to reactivate session for a ticket moved out of done or merged:',
                  sessionIdToRevive,
                  err
                )
              })
          }

          // When a ticket moves to done (or review, if that's the trigger), check if any dependents can be auto-launched
          const { useSettingsStore } = await import('./useSettingsStore')
          const triggerColumn = useSettingsStore.getState().followUpTriggerColumn
          if (
            !opts?.skipCompletionEffects &&
            (column === 'done' ||
              column === 'merged' ||
              (triggerColumn === 'review' && column === 'review' && movedTicket?.mode === 'build'))
          ) {
            const landing = await ticketsLandingWith(movedTicket, column)
            await launchReadyDependents(projectId, [ticketId, ...landing], triggerColumn)
          }
        } catch (err) {
          // Revert on failure
          set((state) => {
            const next = new Map(state.tickets)
            next.set(projectId, snapshot)
            return { tickets: next }
          })
          throw err
        }
      },

      // ── reorderTicket (optimistic) ───────────────────────────────
      reorderTicket: async (ticketId: string, projectId: string, newSortOrder: number) => {
        const prev = get().tickets.get(projectId) ?? []
        const snapshot = prev.map((t) => ({ ...t }))

        // Optimistic local update
        set((state) => {
          const next = new Map(state.tickets)
          const tickets = (next.get(projectId) ?? []).map((t) =>
            t.id === ticketId ? { ...t, sort_order: newSortOrder } : t
          )
          next.set(projectId, tickets)
          return { tickets: next }
        })

        try {
          await kanban.ticket.reorder(projectId, ticketId, newSortOrder)
        } catch (err) {
          // Revert on failure
          set((state) => {
            const next = new Map(state.tickets)
            next.set(projectId, snapshot)
            return { tickets: next }
          })
          throw err
        }
      },

      // ── toggleBoardView ──────────────────────────────────────────
      toggleBoardView: () => {
        // If the tiled-sessions tab holds the pane, the user's intent is
        // "show the board": deactivate the tiled tab and force the board ON
        // (toggling would flip an already-true persisted flag to false with
        // no visible change). Dynamic import avoids a store dependency cycle.
        const toggle = (): void => {
          void import('./useSessionStore').then(({ useSessionStore }) => {
            const wasTiled = useSessionStore.getState().isTiledSessionsActive
            if (wasTiled) useSessionStore.getState().deactivateTiledSessions()
            set((state) => ({ isBoardViewActive: wasTiled ? true : !state.isBoardViewActive }))
          })
        }
        // Opening the board replaces an open data project: staged table edits ask first.
        if (get().isBoardViewActive) toggle()
        else leaveDataProjectThen(toggle)
      },

      // ── closeBoardView ───────────────────────────────────────────
      // Navigation to a session closes the board by setting the flag directly:
      // toggleBoardView is async (dynamic import) and tiled-aware, so it would
      // force the board ON when the tiled tab holds the pane.
      closeBoardView: () => {
        set((state) => (state.isBoardViewActive ? { isBoardViewActive: false } : state))
      },

      // ── setTransitionSort ────────────────────────────────────────
      setTransitionSort: (projectId: string, column: KanbanTicketColumn, enabled: boolean) => {
        set((state) => ({
          transitionSortByColumn: {
            ...state.transitionSortByColumn,
            [transitionSortKey(projectId, column)]: enabled
          }
        }))
      },

      // ── setPinnedBoardLastCreateProjectId ────────────────────────
      setPinnedBoardLastCreateProjectId: (projectId: string | null) => {
        set({ pinnedBoardLastCreateProjectId: projectId })
      },

      // ── setSimpleMode ────────────────────────────────────────────
      setSimpleMode: async (projectId: string, enabled: boolean) => {
        set((state) => ({
          simpleModeByProject: { ...state.simpleModeByProject, [projectId]: enabled }
        }))
        await kanban.simpleMode.toggle(projectId, enabled)
      },

      // ── syncTicketWithSession (called via store-coordination) ────
      syncTicketWithSession: (sessionId: string, event: KanbanSessionEvent) => {
        // Find all tickets across all projects referencing this session
        const allTickets = get().tickets
        // An 'implement' the armed auto-approve answered: nobody prompted the session
        let planAutoApproved = false
        for (const [projectId, tickets] of allTickets.entries()) {
          for (const ticket of tickets) {
            if (ticket.current_session_id !== sessionId) continue

            // 'done' and 'merged' are terminal columns: once a user moves a
            // ticket there, no session event may auto-move it back. This
            // matters on app relaunch/focus, when a still-active session
            // re-emits its status (e.g. an `idle` replay → session_completed)
            // for a done/merged ticket. Each column-moving branch below guards
            // on those columns. Exceptions: a session_working caused by an
            // explicit user follow-up (event.explicitSend) and a plan approval
            // (implement) return the ticket to in_progress — resuming work on
            // a done/merged ticket reopens it.
            //
            // A document run's merged ticket whose session the run told to update
            // the run's document is held where it is: that prompt
            // is an explicit send, and the turn ends like any other, but the work is
            // the run's, not the ticket's. No session event moves it, in any column,
            // until the update is over; the run puts it back in Merged then.
            const heldByDocumentUpdate = isTicketHeldByDocumentUpdate(ticket.id)
            // A ticket whose PRD flow is on ("New PRD → orchestrator ticket…") is held as well:
            // the flow prompts its session twice, for the PRD and then for the tasks document,
            // and the turn that ends in between is not the end of the ticket's work. It stays
            // In Progress, and the flow moves it itself: back to In Progress with a prompt, to
            // Review once it is over or needs the person. A flow that needs attention holds
            // nothing.
            const held = heldByDocumentUpdate || isTicketHeldByPrdFlow(ticket.id)
            switch (event.type) {
              case 'session_completed': {
                // Claude CLI sessions say whether the turn ended with a real
                // completion or a pause (background tasks / scheduled wakeups
                // still pending, or no Stop hook at all). Other providers carry
                // no signal, so their tickets are never held back.
                const paused =
                  event.completion !== undefined && !isClaudeCliCompletionDetected(event.completion)
                if (paused) {
                  // Not finished: the ticket stays in progress with the "still
                  // waiting" hourglass where its progress bar was. No review
                  // move — and so no push notification — until the real
                  // completion lands. A repeated pause changes nothing.
                  if (ticket.column === 'in_progress' && !ticket.awaiting_completion) {
                    get()
                      .updateTicket(ticket.id, projectId, { awaiting_completion: true })
                      .catch(() => {})
                  }
                } else {
                  // Plan tickets: surface the finished plan for the review UI.
                  if (isPlanLike(ticket.mode) && !ticket.plan_ready) {
                    get()
                      .updateTicket(ticket.id, projectId, { plan_ready: true })
                      .catch(() => {})
                  }
                  // The session finished → its progress bar is gone. Any non-terminal
                  // ticket must advance to review regardless of mode/plan state (board
                  // invariant: in_progress ⇔ a running progress bar or a paused one).
                  // Move is idempotent; entering review drops awaiting_completion.
                  if (
                    !held &&
                    ticket.column !== 'review' &&
                    ticket.column !== 'done' &&
                    ticket.column !== 'merged'
                  ) {
                    get()
                      .moveTicket(ticket.id, projectId, 'review', ticket.sort_order)
                      .catch(() => {})
                  } else if (ticket.column === 'review' && ticket.awaiting_completion) {
                    // A ticket an earlier version parked in review while paused:
                    // the real completion clears the mark and re-arms the unread
                    // dot so the finish is noticed.
                    get()
                      .updateTicket(ticket.id, projectId, {
                        awaiting_completion: false,
                        unread: true
                      })
                      .catch(() => {})
                  }
                }
                // Accumulate token delta to ticket's persistent total
                if (event.tokenDelta && event.tokenDelta > 0) {
                  kanban.ticket
                    .addTokens<KanbanTicket | null>(projectId, ticket.id, event.tokenDelta)
                    .then((updated) => {
                      if (updated) {
                        set((state) => {
                          const next = new Map(state.tickets)
                          const tickets = (next.get(projectId) ?? []).map((t) =>
                            t.id === ticket.id ? { ...t, total_tokens: updated.total_tokens } : t
                          )
                          next.set(projectId, tickets)
                          return { tickets: next }
                        })
                      }
                    })
                    .catch(() => {})
                }
                break
              }

              case 'plan_ready': {
                // Explicit plan.ready event — set the flag for plan tickets...
                if (isPlanLike(ticket.mode) && !ticket.plan_ready) {
                  get()
                    .updateTicket(ticket.id, projectId, { plan_ready: true })
                    .catch(() => {})
                }
                // ...and move any non-terminal ticket to review. A build ticket can
                // land here when its completion is rerouted to plan_ready by a stale
                // lastSendMode, so the move must not be gated on mode.
                if (
                  !held &&
                  ticket.column !== 'review' &&
                  ticket.column !== 'done' &&
                  ticket.column !== 'merged'
                ) {
                  get()
                    .moveTicket(ticket.id, projectId, 'review', ticket.sort_order)
                    .catch(() => {})
                }
                break
              }

              case 'plan_followup': {
                // User rejected or revised a ready plan in the Claude CLI terminal.
                // The session is planning again, so clear review state and return
                // the ticket to active work.
                if (ticket.plan_ready) {
                  get()
                    .updateTicket(ticket.id, projectId, { plan_ready: false })
                    .catch(() => {})
                }
                if (
                  !held &&
                  ticket.column !== 'in_progress' &&
                  ticket.column !== 'done' &&
                  ticket.column !== 'merged'
                ) {
                  get()
                    .moveTicket(ticket.id, projectId, 'in_progress', ticket.sort_order)
                    .catch(() => {})
                }
                break
              }

              case 'supercharge': {
                // Supercharge creates a new session — re-attach ticket and reset plan_ready
                // Idempotent: skip if already pointing at the new session
                if (event.newSessionId && ticket.current_session_id !== event.newSessionId) {
                  get()
                    .updateTicket(ticket.id, projectId, {
                      current_session_id: event.newSessionId,
                      plan_ready: false,
                      mode: 'build'
                    })
                    .catch(() => {})
                }
                break
              }

              case 'mode_change': {
                // Mode toggled outside the Kanban board — sync ticket mode + plan_ready
                const targetMode = event.sessionMode ?? null
                const targetPlanReady = targetMode === 'build' ? false : ticket.plan_ready
                if (ticket.mode !== targetMode || ticket.plan_ready !== targetPlanReady) {
                  get()
                    .updateTicket(ticket.id, projectId, {
                      mode: targetMode,
                      plan_ready: targetPlanReady
                    })
                    .catch(() => {})
                }
                break
              }

              case 'implement': {
                // Plan approved from session view — clear plan_ready, set mode to
                // build, and consume the one-shot auto-approve flag.
                if (ticket.auto_approve_plan) planAutoApproved = true
                if (ticket.plan_ready || ticket.mode !== 'build' || ticket.auto_approve_plan) {
                  get()
                    .updateTicket(ticket.id, projectId, {
                      plan_ready: false,
                      mode: 'build',
                      auto_approve_plan: false
                    })
                    .catch(() => {})
                }
                // Approving a plan on a done/merged ticket resumes real work,
                // but its working status carries no send stamp (opencode) or a
                // PostToolUse hook (CLI), so session_working won't reopen it —
                // reopen here instead. Except when auto_approve_plan is armed:
                // the hook server answers ExitPlanMode with no fresh user
                // action, and the manual move to done/merged is the newer
                // intent. Manual modal / plan-card approvals still reopen via
                // their explicit send stamps. Other columns keep moving via
                // session_working as before.
                if (
                  !held &&
                  (ticket.column === 'done' || ticket.column === 'merged') &&
                  !ticket.auto_approve_plan &&
                  !ticket.archived_at
                ) {
                  get()
                    .moveTicket(ticket.id, projectId, 'in_progress', ticket.sort_order)
                    .catch(() => {})
                  // The done-move closed this session; the approved plan puts it
                  // back to work — restore its active status and tab (no focus
                  // change) so the process is not culled as a completed leftover.
                  import('./useSessionStore')
                    .then(({ useSessionStore }) =>
                      useSessionStore.getState().reactivateSession(sessionId)
                    )
                    .catch(() => {})
                }
                break
              }

              case 'session_error': {
                // Error requires user attention — move to review if currently in_progress
                if (!held && ticket.column === 'in_progress') {
                  get()
                    .moveTicket(ticket.id, projectId, 'review', ticket.sort_order)
                    .catch(() => {})
                }
                break
              }

              case 'session_working': {
                // Session became active — move ticket to in_progress if it's in
                // todo (pre-assigned, first activity) or review (returning to
                // work). done/merged move only for explicit user follow-ups
                // (never for streaming re-emits or status replays).
                if (ticket.plan_ready) {
                  get()
                    .updateTicket(ticket.id, projectId, { plan_ready: false })
                    .catch(() => {})
                }
                // A resumed run (a background task's notification, a fired
                // wakeup, a follow-up) ends a pause: the hourglass gives way to
                // the progress bar again.
                if (ticket.column === 'in_progress' && ticket.awaiting_completion) {
                  get()
                    .updateTicket(ticket.id, projectId, { awaiting_completion: false })
                    .catch(() => {})
                }
                // A prompt went to the session: the tag of the follow-up shortcut
                // sent before it has had its day. Not the shortcut's own prompt,
                // which is reported while its turn still runs (by the dialog, by
                // the delivery and by a CLI's prompt hook), and never a streaming
                // re-emit or a background task's auto-resume: the work those
                // continue is still the shortcut's.
                if (event.explicitSend === true && isTicketShortcutTagEndedByPrompt(ticket)) {
                  get()
                    .updateTicket(ticket.id, projectId, { shortcut_tag: null })
                    .catch(() => {})
                }
                // Archived tickets never reopen: clearing the column while
                // archived_at persists would strand them (the archive UI only
                // renders archived done/merged, so Unarchive would be lost).
                const reopenedByFollowup =
                  event.explicitSend === true &&
                  (ticket.column === 'done' || ticket.column === 'merged') &&
                  !ticket.archived_at
                if (ticket.column === 'todo' || ticket.column === 'review' || reopenedByFollowup) {
                  if (!held) {
                    get()
                      .moveTicket(ticket.id, projectId, 'in_progress', ticket.sort_order)
                      .catch(() => {})
                  }
                  // Held or not, a prompt to a done-closed session puts it back to work
                  if (reopenedByFollowup) {
                    // An explicit follow-up revived a done-closed session —
                    // restore its active status and tab (no focus change).
                    import('./useSessionStore')
                      .then(({ useSessionStore }) =>
                        useSessionStore.getState().reactivateSession(sessionId)
                      )
                      .catch(() => {})
                  }
                }
                break
              }
            }
          }
        }
        // Remember explicit sends and plan approvals so projects whose
        // tickets weren't loaded yet can recover the reopen on load
        // (reconcileFinishedSessions). The currently-loaded projects have
        // already handled the event live.
        if (event.type === 'session_working' && event.explicitSend === true) {
          pendingExplicitReopens.set(sessionId, new Set(allTickets.keys()))
        }
        if (event.type === 'implement') {
          pendingImplementReopens.set(sessionId, new Set(allTickets.keys()))
        }
        // A follow-up prompt is a board prompt like the one that launched the ticket: pin per
        // the auto-pin setting, so the ticket it puts back to work shows on the pinned board
        // (a project unpinned since, say with "Archive & Unpin", returns to it). Plan feedback
        // typed into a CLI terminal ('plan_followup') arrives here as the explicit
        // session_working that follows it. The pin goes by the session's tickets in the
        // database, so a project whose board is not loaded is pinned too.
        if (
          (event.type === 'session_working' && event.explicitSend === true) ||
          (event.type === 'implement' && !planAutoApproved)
        ) {
          import('@/lib/auto-pin')
            .then(({ autoPinForSessionFollowup }) => autoPinForSessionFollowup(sessionId))
            .catch(() => {})
        }
        // The run ended or its status was cleared (canceled dispatch,
        // interrupt, teardown) — any not-yet-recovered reopen is moot, and a
        // stale marker must not reopen a ticket on a future unrelated run.
        if (
          event.type === 'session_completed' ||
          event.type === 'plan_ready' ||
          event.type === 'session_error' ||
          event.type === 'status_cleared'
        ) {
          pendingExplicitReopens.delete(sessionId)
          pendingImplementReopens.delete(sessionId)
        }
      },

      relinkTicketsForHandoff: async (
        oldSessionId: string,
        newSessionId: string,
        goalMode?: boolean
      ) => {
        const linkedTickets = await kanban.ticket.getBySession<KanbanTicket>(oldSessionId)
        if (!linkedTickets || linkedTickets.length === 0) return

        const nextGoalMode = goalMode === true
        const relinkedByKey = new Map<TicketKey, KanbanTicket>()

        for (const ticket of linkedTickets) {
          const nextGoalSuccessCriteria = nextGoalMode
            ? (ticket.goal_success_criteria ?? null)
            : null
          const alreadyRelinked =
            ticket.current_session_id === newSessionId &&
            ticket.plan_ready === false &&
            ticket.mode === 'build' &&
            ticket.goal_mode === nextGoalMode &&
            ticket.goal_success_criteria === nextGoalSuccessCriteria

          if (!alreadyRelinked) {
            await kanban.ticket.update(ticket.project_id, ticket.id, {
              current_session_id: newSessionId,
              plan_ready: false,
              mode: 'build',
              goal_mode: nextGoalMode,
              goal_success_criteria: nextGoalSuccessCriteria
            })
          }

          relinkedByKey.set(ticketKey(ticket.project_id, ticket.id), {
            ...ticket,
            current_session_id: newSessionId,
            plan_ready: false,
            mode: 'build',
            goal_mode: nextGoalMode,
            goal_success_criteria: nextGoalSuccessCriteria
          })
        }

        set((state) => {
          const next = new Map(state.tickets)
          let changed = false
          let boardTelegramTarget = state.boardTelegramTarget

          for (const [projectId, projectTickets] of next.entries()) {
            let projectChanged = false
            const updatedTickets = projectTickets.map((ticket) => {
              const relinked = relinkedByKey.get(ticketKey(projectId, ticket.id))
              if (!relinked) return ticket
              projectChanged = true
              if (boardTelegramTarget?.projectId === projectId && boardTelegramTarget.ticketId === ticket.id) {
                boardTelegramTarget = {
                  ...boardTelegramTarget,
                  sessionId: newSessionId,
                  worktreeId: relinked.worktree_id ?? boardTelegramTarget.worktreeId
                }
              }
              return {
                ...ticket,
                current_session_id: relinked.current_session_id,
                plan_ready: relinked.plan_ready,
                mode: relinked.mode,
                goal_mode: relinked.goal_mode,
                goal_success_criteria: relinked.goal_success_criteria
              }
            })

            if (projectChanged) {
              changed = true
              next.set(projectId, updatedTickets)
            }
          }

          return changed ? { tickets: next, boardTelegramTarget } : { boardTelegramTarget }
        })
      },

      // ── Merge-on-done state ──────────────────────────────────────────
      setPendingDoneMove: (data) => {
        // A drop waits on origin before it gets here, so one can land while another's dialog
        // is open. Taking the dialog over would lose that move, and a merge in flight would
        // finish into the wrong ticket's steps: the open move wins, and the newcomer is told.
        const open = get().pendingDoneMove
        if (open) {
          if (open.ticketId !== data.ticketId || open.projectId !== data.projectId) {
            const title = get()
              .tickets.get(data.projectId)
              ?.find((t) => t.id === data.ticketId)?.title
            toast.warning(
              `${title ? `"${title}"` : 'The ticket'} stays where it is - finish the open merge, then move it again`
            )
          }
          return
        }
        set({ pendingDoneMove: data })
      },

      clearPendingDoneMove: () => {
        set({ pendingDoneMove: null })
      },

      completeDoneMove: async (expected, opts) => {
        const pending = get().pendingDoneMove
        if (!pending || !pendingDoneMoveMatches(pending, expected)) return false
        // Connection flow: advance to the next member worktree before moving
        // the ticket — the move only happens after the last worktree finishes
        const conflictedWorktrees = pending.conflictedWorktrees ?? []
        const next = nextPendingDoneMove(pending, conflictedWorktrees, opts?.handledWorktreeIds)
        if (next) {
          set({ pendingDoneMove: next })
        } else {
          set({ pendingDoneMove: null })
        }
        // Document-run batch: the finished entry's tickets follow it. A merge entry's
        // ticket waits for its archive twin at the tail (the dialog moved it to Merged).
        if (pending.run) {
          const finished = [
            ...(pending.entry && pending.entry.kind !== 'run-child' ? [pending.entry] : []),
            ...(pending.remainingWorktrees ?? []).filter((w) =>
              opts?.handledWorktreeIds?.has(w.worktreeId)
            )
          ]
          await moveRunEntryTickets(
            pending,
            finished.flatMap((w) => [...(w.ticketId ? [w.ticketId] : []), ...(w.alsoMoveTicketIds ?? [])])
          )
        }
        if (next) return true
        // The queue ran to the end so every member got checked; conflicts hold the ticket
        await settleDoneMove(pending, conflictedWorktrees, pending.keptWorktrees ?? [])
        return true
      },

      continueDoneMoveAfterConflict: (expected) => {
        const pending = get().pendingDoneMove
        if (!pending || !pendingDoneMoveMatches(pending, expected)) return
        const conflictedWorktrees = [
          ...(pending.conflictedWorktrees ?? []),
          ...(pending.worktreeId
            ? [
                {
                  worktreeId: pending.worktreeId,
                  projectId: pending.worktreeProjectId ?? pending.projectId
                }
              ]
            : [])
        ]
        const next = nextPendingDoneMove(pending, conflictedWorktrees)
        if (next) {
          set({ pendingDoneMove: next })
          return
        }
        // Last member — never move the ticket past unresolved conflicts
        set({ pendingDoneMove: null })
        toastConflictedDoneMove(conflictedWorktrees.length, pending.run ? 'branch' : 'project')
      },

      skipDoneMoveEntry: async (expected, reason) => {
        const pending = get().pendingDoneMove
        if (!pending || !pendingDoneMoveMatches(pending, expected)) return
        const keptWorktrees: PendingDoneMoveKept[] = [
          ...(pending.keptWorktrees ?? []),
          {
            label: pending.entry?.label ?? pending.worktreeId ?? pending.ticketId,
            reason,
            ...(pending.worktreeId ? { worktreeId: pending.worktreeId } : {})
          }
        ]
        const conflictedWorktrees = pending.conflictedWorktrees ?? []
        const next = nextPendingDoneMove({ ...pending, keptWorktrees }, conflictedWorktrees)
        if (next) {
          set({ pendingDoneMove: next })
          return
        }
        // Last entry
        set({ pendingDoneMove: null })
        await settleDoneMove(pending, conflictedWorktrees, keptWorktrees)
      },

      // ── getTicketsForProject ─────────────────────────────────────
      getTicketsForProject: (projectId: string): KanbanTicket[] => {
        const tickets = get().tickets.get(projectId) ?? []
        return [...tickets].sort((a, b) => {
          const colDiff = COLUMN_ORDER[a.column] - COLUMN_ORDER[b.column]
          if (colDiff !== 0) return colDiff
          return a.sort_order - b.sort_order
        })
      },

      // ── getTicketsByColumn ───────────────────────────────────────
      getTicketsByColumn: (projectId: string, column: KanbanTicketColumn): KanbanTicket[] => {
        const tickets = get().tickets.get(projectId) ?? []
        const sortByTransition =
          isDateSortedColumn(column) ||
          isTransitionSortOn(get().transitionSortByColumn, projectId, column)
        return tickets
          .filter((t) => t.column === column && !t.archived_at)
          .sort(
            sortByTransition ? transitionSortFor(column) : (a, b) => a.sort_order - b.sort_order
          )
      },

      // ── getArchivedTicketsByColumn ─────────────────────────────────
      getArchivedTicketsByColumn: (
        projectId: string,
        column: KanbanTicketColumn
      ): KanbanTicket[] => {
        const tickets = get().tickets.get(projectId) ?? []
        return tickets
          .filter((t) => t.column === column && t.archived_at)
          .sort((a, b) => (b.archived_at ?? '').localeCompare(a.archived_at ?? ''))
      },

      getDiagnosticsForTicket: (projectId: string, ticketId: string): MarkdownCardDiagnostic[] => {
        return (get().markdownDiagnostics.get(projectId) ?? []).filter(
          (diagnostic) => diagnostic.ticketId === ticketId
        )
      },

      getInvalidPlaceholdersForProject: (projectId: string): MarkdownCardPlaceholder[] => {
        return get().markdownPlaceholders.get(projectId) ?? []
      },

      // ── getConnectionProjectIds ─────────────────────────────────
      getConnectionProjectIds: (connectionId: string): string[] => {
        const connection = useConnectionStore
          .getState()
          .connections.find((c) => c.id === connectionId)
        if (!connection) return []
        return [...new Set(connection.members.map((m) => m.project_id))]
      },

      // ── loadTicketsForConnection ────────────────────────────────
      loadTicketsForConnection: async (connectionId: string) => {
        let projectIds = get().getConnectionProjectIds(connectionId)
        if (projectIds.length === 0) {
          const connStore = useConnectionStore.getState()
          if (!connStore.loaded) {
            await connStore.loadConnections()
            projectIds = get().getConnectionProjectIds(connectionId)
          }
          if (projectIds.length === 0) return
        }

        set({ isLoading: true })
        const labelEdits = beginTicketLoad()
        try {
          const includeArchived = (pid: string) =>
            get().showArchivedByProject[pid] ?? get().showArchivedByProject[''] ?? false
          const results = await Promise.all(
            projectIds.map(async (pid) => ({
              projectId: pid,
              tickets: await kanban.ticket.getByProject<KanbanTicket>(pid, includeArchived(pid))
            }))
          )
          const diagnosticsByProject = await Promise.all(
            results.map(async (result) => ({
              projectId: result.projectId,
              diagnostics: await kanban.diagnostics
                .get<MarkdownCardDiagnostic>(result.projectId)
                .catch(() => [])
            }))
          )
          const diagnosticsMap = new Map(diagnosticsByProject.map((result) => [result.projectId, result.diagnostics]))

          // Batch update all projects at once
          set((state) => {
            const newTickets = new Map(state.tickets)
            const newDiagnostics = new Map(state.markdownDiagnostics)
            const newPlaceholders = new Map(state.markdownPlaceholders)
            results.forEach((result) => {
              const diagnostics = diagnosticsMap.get(result.projectId) ?? []
              newTickets.set(result.projectId, labelEdits.replay(result.tickets))
              newDiagnostics.set(result.projectId, diagnostics)
              newPlaceholders.set(
                result.projectId,
                placeholdersFromDiagnostics(result.projectId, diagnostics, result.tickets)
              )
            })
            return {
              tickets: newTickets,
              markdownDiagnostics: newDiagnostics,
              markdownPlaceholders: newPlaceholders
            }
          })
          // Load dependencies + recover dropped finished-session moves per project
          for (const pid of projectIds) {
            get().loadDependencies(pid)
            get().reconcileFinishedSessions(pid)
          }
        } catch (error) {
          console.error('Failed to load tickets for connection:', error)
        } finally {
          labelEdits.end()
          set({ isLoading: false })
        }
      },

      // ── getTicketsByColumnForConnection ─────────────────────────
      getTicketsByColumnForConnection: (
        connectionId: string,
        column: KanbanTicketColumn
      ): KanbanTicket[] => {
        const projectIds = get().getConnectionProjectIds(connectionId)
        const merged = projectIds.flatMap((pid) => get().getTicketsByColumn(pid, column))
        const sortByTransition =
          isDateSortedColumn(column) || isTransitionSortOn(get().transitionSortByColumn, '', column)
        merged.sort(
          sortByTransition ? transitionSortFor(column) : (a, b) => a.sort_order - b.sort_order
        )
        return merged
      },

      getInvalidPlaceholdersForConnection: (connectionId: string): MarkdownCardPlaceholder[] => {
        const projectIds = get().getConnectionProjectIds(connectionId)
        return projectIds.flatMap((pid) => get().getInvalidPlaceholdersForProject(pid))
      },

      // ── togglePinnedBoard ────────────────────────────────────────
      togglePinnedBoard: () => {
        // Same intent resolution as toggleBoardView (see comment there). An open data project
        // always has the board behind it, so the toggle replaces it: staged table edits ask first.
        leaveDataProjectThen(() => {
          void import('./useSessionStore').then(({ useSessionStore }) => {
            const wasTiled = useSessionStore.getState().isTiledSessionsActive
            if (wasTiled) useSessionStore.getState().deactivateTiledSessions()
            set((state) => {
              const wasBehindSession = state.isPinnedBoardActive && state.isPinnedBoardBehindSession
              return {
                isPinnedBoardActive:
                  wasTiled || wasBehindSession ? true : !state.isPinnedBoardActive,
                isPinnedBoardBehindSession: false
              }
            })
          })
        })
      },

      // ── closePinnedBoard ─────────────────────────────────────────
      // Sidebar navigation closes the board by setting the flag directly:
      // togglePinnedBoard is async (dynamic import) and tiled-aware, so two
      // queued "close" toggles cancel out and leave the board active.
      closePinnedBoard: () => {
        set((state) =>
          state.isPinnedBoardActive || state.isPinnedBoardBehindSession
            ? { isPinnedBoardActive: false, isPinnedBoardBehindSession: false }
            : state
        )
      },

      // ── showContentOverPinnedBoard ───────────────────────────────
      // The "behind" flag is generic: whatever the main pane shows in front (a data project) the
      // board stays on and togglePinnedBoard reveals it again.
      showContentOverPinnedBoard: () => {
        set((state) =>
          state.isPinnedBoardActive && !state.isPinnedBoardBehindSession
            ? { isPinnedBoardBehindSession: true }
            : state
        )
      },

      // ── revealPinnedBoard ────────────────────────────────────────
      revealPinnedBoard: () => {
        const reveal = (): void => {
          set((state) =>
            state.isPinnedBoardBehindSession ? { isPinnedBoardBehindSession: false } : state
          )
        }
        // In front of an open data project: staged table edits ask first.
        if (get().isPinnedBoardActive && get().isPinnedBoardBehindSession) {
          leaveDataProjectThen(reveal)
        } else {
          reveal()
        }
      },

      // ── loadTicketsForPinnedProjects ─────────────────────────────
      loadTicketsForPinnedProjects: async () => {
        let projectIds = [...usePinnedStore.getState().pinnedProjectIds]
        if (projectIds.length === 0) {
          const pinnedStore = usePinnedStore.getState()
          if (!pinnedStore.loaded) {
            await pinnedStore.loadPinned()
            projectIds = [...usePinnedStore.getState().pinnedProjectIds]
          }
          if (projectIds.length === 0) return
        }

        set({ isLoading: true })
        const labelEdits = beginTicketLoad()
        try {
          const includeArchived = (pid: string) =>
            get().showArchivedByProject[pid] ?? get().showArchivedByProject[''] ?? false
          const results = await Promise.all(
            projectIds.map(async (pid) => ({
              projectId: pid,
              tickets: await kanban.ticket.getByProject<KanbanTicket>(pid, includeArchived(pid))
            }))
          )
          const diagnosticsByProject = await Promise.all(
            results.map(async (result) => ({
              projectId: result.projectId,
              diagnostics: await kanban.diagnostics
                .get<MarkdownCardDiagnostic>(result.projectId)
                .catch(() => [])
            }))
          )
          const diagnosticsMap = new Map(diagnosticsByProject.map((result) => [result.projectId, result.diagnostics]))

          // Batch update all projects at once
          set((state) => {
            const newTickets = new Map(state.tickets)
            const newDiagnostics = new Map(state.markdownDiagnostics)
            const newPlaceholders = new Map(state.markdownPlaceholders)
            results.forEach((result) => {
              const diagnostics = diagnosticsMap.get(result.projectId) ?? []
              newTickets.set(result.projectId, labelEdits.replay(result.tickets))
              newDiagnostics.set(result.projectId, diagnostics)
              newPlaceholders.set(
                result.projectId,
                placeholdersFromDiagnostics(result.projectId, diagnostics, result.tickets)
              )
            })
            return {
              tickets: newTickets,
              markdownDiagnostics: newDiagnostics,
              markdownPlaceholders: newPlaceholders
            }
          })
          // Load dependencies + recover dropped finished-session moves per project
          for (const pid of projectIds) {
            get().loadDependencies(pid)
            get().reconcileFinishedSessions(pid)
          }
        } catch (error) {
          console.error('Failed to load tickets for pinned projects:', error)
        } finally {
          labelEdits.end()
          set({ isLoading: false })
        }
      },

      // ── getTicketsByColumnForPinned ──────────────────────────────
      getTicketsByColumnForPinned: (column: KanbanTicketColumn): KanbanTicket[] => {
        const projectIds = [...usePinnedStore.getState().pinnedProjectIds]
        const merged = projectIds.flatMap((pid) => get().getTicketsByColumn(pid, column))
        const sortByTransition =
          isDateSortedColumn(column) || isTransitionSortOn(get().transitionSortByColumn, '', column)
        merged.sort(
          sortByTransition ? transitionSortFor(column) : (a, b) => a.sort_order - b.sort_order
        )
        return merged
      },

      getInvalidPlaceholdersForPinned: (): MarkdownCardPlaceholder[] => {
        const projectIds = [...usePinnedStore.getState().pinnedProjectIds]
        return projectIds.flatMap((pid) => get().getInvalidPlaceholdersForProject(pid))
      },

      // ── getPinnedProjectIdsArray ─────────────────────────────────
      getPinnedProjectIdsArray: (): string[] => {
        return [...usePinnedStore.getState().pinnedProjectIds].sort()
      },

      // ── syncPRToTicket ───────────────────────────────────────────
      syncPRToTicket: (worktreeId: string, prNumber: number, prUrl: string) => {
        set((state) => {
          const newTickets = new Map(state.tickets)
          let anyChanged = false
          for (const [projectId, projectTickets] of newTickets) {
            let projectChanged = false
            const updated = projectTickets.map((t) => {
              if (t.worktree_id === worktreeId) {
                projectChanged = true
                return { ...t, github_pr_number: prNumber, github_pr_url: prUrl }
              }
              return t
            })
            if (projectChanged) {
              anyChanged = true
              newTickets.set(projectId, updated)
            }
          }
          return anyChanged ? { tickets: newTickets } : {}
        })
      },

      // ── clearPRFromTicket ──────────────────────────────────────────
      clearPRFromTicket: (worktreeId: string) => {
        set((state) => {
          const newTickets = new Map(state.tickets)
          let anyChanged = false
          for (const [projectId, projectTickets] of newTickets) {
            let projectChanged = false
            const updated = projectTickets.map((t) => {
              if (t.worktree_id === worktreeId) {
                projectChanged = true
                return { ...t, github_pr_number: null, github_pr_url: null }
              }
              return t
            })
            if (projectChanged) {
              anyChanged = true
              newTickets.set(projectId, updated)
            }
          }
          return anyChanged ? { tickets: newTickets } : {}
        })
      },

      // ── attachPRToTicket ──────────────────────────────────────────
      attachPRToTicket: (ticketId: string, projectId: string, prNumber: number, prUrl: string) => {
        set((state) => {
          const projectTickets = state.tickets.get(projectId)
          if (!projectTickets) return {}
          const updated = projectTickets.map((t) =>
            t.id === ticketId ? { ...t, github_pr_number: prNumber, github_pr_url: prUrl } : t
          )
          const newTickets = new Map(state.tickets)
          newTickets.set(projectId, updated)
          return { tickets: newTickets }
        })
      },

      // ── detachPRFromTicket ──────────────────────────────────────────
      detachPRFromTicket: (ticketId: string, projectId: string) => {
        set((state) => {
          const projectTickets = state.tickets.get(projectId)
          if (!projectTickets) return {}
          const updated = projectTickets.map((t) =>
            t.id === ticketId ? { ...t, github_pr_number: null, github_pr_url: null } : t
          )
          const newTickets = new Map(state.tickets)
          newTickets.set(projectId, updated)
          return { tickets: newTickets }
        })
      },

      // ── applySavedLabelChange ────────────────────────────────────
      // Every board (project, connection, pinned, aggregate) reads its tickets from `tickets`,
      // so this one map is all there is to patch. Not a kanban mutation: the DB write already
      // happened, and nothing is sent from here. A load still in flight replays it (see
      // beginTicketLoad), as its response may predate the rewrite.
      applySavedLabelChange: (change: SavedTicketLabelChange) => {
        savedLabelChangeSeq++
        if (ticketLoadsInFlight > 0) {
          savedLabelChangeLog.push({ seq: savedLabelChangeSeq, change })
        }
        set((state) => {
          let newTickets: Map<string, KanbanTicket[]> | null = null
          for (const [projectId, projectTickets] of state.tickets) {
            const updated = applySavedLabelChangeToTickets(projectTickets, change)
            if (updated !== projectTickets) {
              newTickets ??= new Map(state.tickets)
              newTickets.set(projectId, updated)
            }
          }
          return newTickets ? { tickets: newTickets } : state
        })
      },

      // ── computeSortOrder ─────────────────────────────────────────
      computeSortOrder: (tickets: KanbanTicket[], targetIndex: number): number => {
        if (tickets.length === 0) return 0

        // Insert at beginning: above every ticket's manual position. Not tickets[0]: a column
        // sorted by transition (the default) lists its tickets in another order than sort_order
        if (targetIndex <= 0) {
          return tickets.reduce((min, t) => Math.min(min, t.sort_order), Infinity) - 1
        }

        // Insert at end: below every ticket's manual position
        if (targetIndex >= tickets.length) {
          return tickets.reduce((max, t) => Math.max(max, t.sort_order), -Infinity) + 1
        }

        // Insert between
        const before = tickets[targetIndex - 1]
        const after = tickets[targetIndex]
        return (before.sort_order + after.sort_order) / 2
      },

      // ── loadDependencies ────────────────────────────────────────────
      loadDependencies: async (projectId: string) => {
        try {
          const deps = await kanban.dependency.getForProject<TicketDependency>(projectId)
          set((state) => {
            const newMap = new Map(state.dependencyMap)
            for (const [depKey] of newMap) {
              if (parseTicketKey(depKey).projectId === projectId) newMap.delete(depKey)
            }
            // Populate from fetched data
            for (const dep of deps) {
              const dependentKey = ticketKey(projectId, dep.dependent_id)
              const blockerKey = ticketKey(projectId, dep.blocker_id)
              const existing = newMap.get(dependentKey) ?? new Set<TicketKey>()
              existing.add(blockerKey)
              newMap.set(dependentKey, existing)
            }
            return { dependencyMap: newMap }
          })
        } catch (err) {
          console.error('Failed to load dependencies:', err)
        }
      },

      // ── addDependency ───────────────────────────────────────────────
      addDependency: async (dependent: TicketRef, blocker: TicketRef) => {
        if (dependent.projectId !== blocker.projectId) {
          return { success: false, error: 'Dependencies can only be created within the same project' }
        }
        const result = await kanban.dependency.add(
          dependent.projectId,
          dependent.ticketId,
          blocker.ticketId
        )
        if (result.success) {
          set((state) => {
            const newMap = new Map(state.dependencyMap)
            const dependentKey = ticketRefKey(dependent)
            const existing = newMap.get(dependentKey) ?? new Set<TicketKey>()
            const newSet = new Set(existing)
            newSet.add(ticketRefKey(blocker))
            newMap.set(dependentKey, newSet)
            return { dependencyMap: newMap }
          })
        }
        return result
      },

      // ── removeDependency ────────────────────────────────────────────
      removeDependency: async (dependent: TicketRef, blocker: TicketRef) => {
        if (dependent.projectId !== blocker.projectId) return
        await kanban.dependency.remove(dependent.projectId, dependent.ticketId, blocker.ticketId)
        set((state) => {
          const newMap = new Map(state.dependencyMap)
          const dependentKey = ticketRefKey(dependent)
          const existing = newMap.get(dependentKey)
          if (existing) {
            const newSet = new Set(existing)
            newSet.delete(ticketRefKey(blocker))
            if (newSet.size === 0) {
              newMap.delete(dependentKey)
            } else {
              newMap.set(dependentKey, newSet)
            }
          }
          return { dependencyMap: newMap }
        })
      },

      // ── enterDependencyMode ─────────────────────────────────────────
      enterDependencyMode: (sourceTicketId: string, sourceProjectId?: string) => {
        set({ dependencyMode: { active: true, sourceTicketId, sourceProjectId: sourceProjectId ?? null } })
      },

      // ── exitDependencyMode ──────────────────────────────────────────
      exitDependencyMode: () => {
        set({ dependencyMode: null })
      },

      // ── setHoveredBlockedTicketRef ──────────────────────────────────
      setHoveredBlockedTicketRef: (ref: TicketRef | null) => {
        set({ hoveredBlockedTicketKey: ref ? ticketRefKey(ref) : null })
      }
    }),
    {
      name: 'hive-kanban',
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        isBoardViewActive: state.isBoardViewActive,
        isPinnedBoardActive: state.isPinnedBoardActive,
        simpleModeByProject: state.simpleModeByProject,
        transitionSortByColumn: state.transitionSortByColumn,
        pinnedBoardLastCreateProjectId: state.pinnedBoardLastCreateProjectId
      })
    }
  )
)

// ── Register coordination callback after store creation ──────────────
registerKanbanSessionSync((sessionId, event) => {
  useKanbanStore.getState().syncTicketWithSession(sessionId, event)
})

// ── Register new-session callback: auto-attach pre-assigned tickets ──
registerKanbanNewSession((sessionId, worktreeId, projectId, sessionMode) => {
  const store = useKanbanStore.getState()
  const tickets = store.tickets.get(projectId) ?? []

  // Find the first ticket pre-assigned to this worktree with no active session. The ticket of
  // a document run sits session-less on its integration worktree for good: the fix sessions
  // launched there belong to their own tickets. A shell command's ticket only ever takes
  // the session of its own run. A ticket a run is holding is the run's to start: it could not
  // launch or adopt a session the user opened in that worktree for something else.
  const orphan = tickets.find(
    (t) =>
      t.worktree_id === worktreeId &&
      !t.current_session_id &&
      !t.archived_at &&
      !isDocumentRunTicket(t) &&
      !shellCommandIdOfTicket(t) &&
      !isTicketHeldByRun(t.id)
  )
  if (!orphan) return

  // Auto-attach: link session and move to in_progress.
  // Setting `mode` is critical — the progress bar only renders when
  // ticket.mode is truthy, and session_completed only advances tickets
  // whose mode matches 'build' or a plan-like mode.
  const sortOrder = store.computeSortOrder(store.getTicketsByColumn(projectId, 'in_progress'), 0)
  store.updateTicket(orphan.id, projectId, {
    current_session_id: sessionId,
    column: 'in_progress',
    sort_order: sortOrder,
    mode: sessionMode as 'build' | 'plan',
    plan_ready: false
  })
  if (store.isBoardViewActive || store.isPinnedBoardActive) {
    store.setBoardTelegramTarget({
      ticketId: orphan.id,
      projectId,
      worktreeId,
      sessionId
    })
  }
})

// ── Register auto-create-ticket callback (first message of a session) ──
// Creates a kanban ticket in the session's project on the first user message,
// when the "automatically create ticket" setting is on. Idempotent: skips if a
// ticket is already linked to the session (e.g. auto-attach above already ran).
registerKanbanAutoCreateTicket(({ sessionId, rawPrompt }) => {
  void (async () => {
    try {
      const [{ useSettingsStore }, { useSessionStore }] = await Promise.all([
        import('./useSettingsStore'),
        import('./useSessionStore')
      ])
      if (!useSettingsStore.getState().automaticallyCreateTicket) return

      const session = useSessionStore.getState().getSessionById(sessionId)
      if (!session) return
      // Raw terminals and the board assistant have no real "prompt" to capture.
      if (session.session_type === 'board-assistant' || session.agent_sdk === 'terminal') return

      // The session executing a document run's migrations gets its ticket from the launch
      // itself (lib/document-flow/migrations): it must not get a second one here.
      const { isMigrationSession } = await import('@/lib/document-flow/migrations')
      if (isMigrationSession(sessionId)) return

      // Idempotency gate (authoritative — immune to the auto-attach timing and a
      // stale in-memory tickets map): skip if any non-archived ticket is linked.
      const existing = await kanban.ticket.getBySession<KanbanTicket>(sessionId)
      if (existing.some((t) => !t.archived_at)) return

      const trimmed = rawPrompt.trim()
      const hasText = trimmed.length > 0
      const title = hasText ? trimmed.split(/\s+/).slice(0, 10).join(' ') : 'Untitled session'

      const store = useKanbanStore.getState()
      const sortOrder = store.computeSortOrder(
        store.getTicketsByColumn(session.project_id, 'in_progress'),
        0
      )
      await store.createTicket(session.project_id, {
        project_id: session.project_id,
        title,
        description: hasText ? rawPrompt : null,
        column: 'in_progress',
        sort_order: sortOrder,
        current_session_id: sessionId,
        worktree_id: session.worktree_id,
        mode: session.mode,
        created_from_session: true
      })

      // Mirror the manual-open behavior: pin per the auto-pin setting (the
      // project's root/base worktree, or the session's own worktree /
      // connection instance) so the auto-created ticket shows on the pinned
      // board. No-op when `autoPinOnBoardPrompt` is 'off'.
      const { autoPinForBoardPrompt } = await import('@/lib/auto-pin')
      void autoPinForBoardPrompt({
        projectId: session.project_id,
        worktreeId: session.worktree_id,
        connectionId: session.connection_id
      })
    } catch {
      // Best-effort — never disrupt the user's send/prompt flow.
    }
  })()
})

// ── Register rename-sync callback (session renamed → ticket title) ────
// Keeps an auto-created ticket's title in sync with its session's name, for
// both manual renames and LLM auto-titles. Gated on the setting so disabling it
// freezes existing auto-created tickets too. Only touches created_from_session
// tickets, so a session started FROM a hand-written ticket is never clobbered.
registerKanbanRenameSync((sessionId, name) => {
  void (async () => {
    try {
      const { useSettingsStore } = await import('./useSettingsStore')
      if (!useSettingsStore.getState().automaticallyCreateTicket) return
      if (/^Session \d+$/.test(name.trim())) return // never sync a placeholder over a real title

      const store = useKanbanStore.getState()
      for (const [projectId, tickets] of store.tickets.entries()) {
        for (const ticket of tickets) {
          if (
            ticket.current_session_id === sessionId &&
            ticket.created_from_session &&
            !ticket.archived_at
          ) {
            if (ticket.title !== name) {
              store.updateTicket(ticket.id, projectId, { title: name }).catch(() => {})
            }
            return
          }
        }
      }

      // Fallback: the ticket's board may not be loaded into the map yet.
      const linked = await kanban.ticket.getBySession<KanbanTicket>(sessionId)
      const target = linked.find((t) => t.created_from_session && !t.archived_at)
      if (target && target.title !== name) {
        store.updateTicket(target.id, target.project_id, { title: name }).catch(() => {})
      }
    } catch {
      // Best-effort.
    }
  })()
})

// ── Register model-sync callback (mid-session model change → ticket badge) ──
// The CLI can switch models mid-session (usage-limit or safety degradation,
// /model in the terminal). Main persists the session row and the session store
// patches its maps; this syncs the linked ticket's badge so the board shows
// the model actually running. Only tickets that already carry a model are
// touched — a model-less ticket has no stale badge to fix — and custom-provider
// slugs are never overwritten with a stock alias.
registerKanbanModelSync((sessionId, model) => {
  void (async () => {
    try {
      const store = useKanbanStore.getState()
      const apply = (ticket: KanbanTicket, projectId: string): void => {
        if (!ticket.model_id || ticket.model_provider_id === CUSTOM_MODEL_PROVIDER_ID) return
        const patch: KanbanTicketUpdate = {}
        if (ticket.model_id !== model.modelId) patch.model_id = model.modelId
        if (model.modelVariant !== undefined && ticket.model_variant !== model.modelVariant) {
          patch.model_variant = model.modelVariant
        }
        if (Object.keys(patch).length === 0) return
        store.updateTicket(ticket.id, projectId, patch).catch(() => {})
      }

      let matched = false
      for (const [projectId, tickets] of store.tickets.entries()) {
        for (const ticket of tickets) {
          if (ticket.current_session_id === sessionId && !ticket.archived_at) {
            matched = true
            apply(ticket, projectId)
          }
        }
      }
      if (matched) return

      // Fallback: the ticket's board may not be loaded into the map yet.
      const linked = await kanban.ticket.getBySession<KanbanTicket>(sessionId)
      for (const target of linked) {
        if (!target.archived_at) apply(target, target.project_id)
      }
    } catch {
      // Best-effort.
    }
  })()
})
