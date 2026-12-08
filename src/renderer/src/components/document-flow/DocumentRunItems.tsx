import { useCallback, useMemo, useState } from 'react'
import {
  Check,
  CircleMinus,
  FilePenLine,
  FileX,
  GitBranch,
  MessageCircleQuestion,
  Pencil,
  Radar,
  RotateCcw,
  SkipForward,
  SquareArrowOutUpRight
} from 'lucide-react'
import { AgentStateDot } from '@/components/sidebar/AgentStateDot'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { useDocumentFlowStore } from '@/stores/useDocumentFlowStore'
import { useWorktreeStatusStore } from '@/stores/useWorktreeStatusStore'
import {
  isTicketRun,
  type DocumentRun,
  type DocumentRunItem,
  type DocumentRunLaunchConfig,
  type DocumentVerificationMethod
} from '@shared/types/document-flow'
import {
  LaunchConfigBadge,
  LaunchConfigChip,
  TonePill,
  VerificationChips
} from './DocumentFlowBadges'
import { LaunchConfigPopover } from './LaunchConfigPopover'
import { RunItemDependencyEditor } from './RunItemDependencyEditor'
import { TicketBriefEditor } from './TicketBriefEditor'
import { openSession } from './document-flow-navigation'
import {
  effectiveLaunchConfig,
  mergeLaunchConfigs,
  quickLaunchChoices,
  sameLaunchConfig
} from './document-flow-launch'
import {
  canEditLaunchConfig,
  canEditTicketRunItem,
  canEditVerification,
  canRetryDocumentUpdate,
  canSkipDocumentUpdate,
  describeItemBranches,
  describeTicketRunItemRemoval,
  isAddedAfterLaunch,
  isActiveRunStatus,
  isPausedItem,
  isRequeueableItem,
  isSkippableItem,
  itemDetailDisplay,
  itemSessionTarget,
  itemStatusDisplay,
  needsUser,
  needsUserMessage,
  pluralize,
  toggleVerificationMethod
} from './document-flow-ui'

const SECTION_LABEL_CLASS = 'text-xs font-medium uppercase tracking-wider text-muted-foreground'

const MARK_DONE_TITLE = 'Treat the ticket as done and queue it for merging'
const MARK_DONE_WORKING_TITLE =
  'Its session is still working; wait for it to finish before marking the ticket done'

export interface RunItemActions {
  /** Item actions only make sense while the orchestrator still drives the run. */
  enabled: boolean
  /** The label of `open`. */
  openLabel: string
  /**
   * The item's session is visibly busy (the user answered it, say): what it is doing has to
   * land before the ticket can be declared done, or an unfinished branch gets merged.
   */
  isSessionWorking: (item: DocumentRunItem) => boolean
  open: (item: DocumentRunItem) => void
  retry: (item: DocumentRunItem) => void
  markDone: (item: DocumentRunItem) => void
  skip: (item: DocumentRunItem) => void
  /**
   * Put a merged item's failed or skipped document update back in the document edit lane, and
   * take one out of it.
   */
  retryDocumentUpdate: ((item: DocumentRunItem) => void) | null
  skipDocumentUpdate: ((item: DocumentRunItem) => void) | null
  /**
   * Ask a paused session now whether the monitors or wake-ups it holds the ticket with are
   * still needed, instead of at the end of its hold: the hold is expired, and the orchestrator
   * sends the wrap-up question on its next pass.
   */
  wrapUp: (item: DocumentRunItem) => void
  /** Flip one verification method of a ticket that has not launched yet. */
  toggleVerification: (item: DocumentRunItem, method: DocumentVerificationMethod) => void
  /** Change the model and effort of a ticket that has not launched yet; null = the run default. */
  setLaunchConfig: (
    item: DocumentRunItem,
    launchConfig: DocumentRunLaunchConfig | null
  ) => Promise<void>
  /** Give every ticket in `targets` the same model; each failure is reported on its own. */
  applyLaunchConfig: (
    targets: readonly DocumentRunItem[],
    launchConfig: DocumentRunLaunchConfig | null
  ) => Promise<void>
  /**
   * A run made from board tickets: take a ticket that has not launched out of the run (it stays
   * on the board), reporting a failure. Null for a document run.
   */
  removeItem: ((item: DocumentRunItem) => Promise<void>) | null
  /**
   * A run made from board tickets: whether what a ticket that has not launched starts after,
   * and its brief, can be changed from this dashboard (the editors write through the store and
   * the board). False for a document run.
   */
  canEditTicketRunItems: boolean
}

export function useRunItemActions(run: DocumentRun): RunItemActions {
  const removeRunItem = useDocumentFlowStore((s) => s.removeRunItem)
  const retryItem = useDocumentFlowStore((s) => s.retryItem)
  const markItemDone = useDocumentFlowStore((s) => s.markItemDone)
  const skipItem = useDocumentFlowStore((s) => s.skipItem)
  const retryDocumentUpdate = useDocumentFlowStore((s) => s.retryDocumentUpdate)
  const skipDocumentUpdate = useDocumentFlowStore((s) => s.skipDocumentUpdate)
  const updateItem = useDocumentFlowStore((s) => s.updateItem)
  const closeDashboard = useDocumentFlowStore((s) => s.closeDashboard)
  const sessionStatuses = useWorktreeStatusStore((s) => s.sessionStatuses)

  return useMemo(() => {
    const report =
      (item: DocumentRunItem, action: string) =>
      (cause: unknown): void => {
        toast.error(
          `Could not ${action} ${item.key}: ${cause instanceof Error ? cause.message : String(cause)}`
        )
      }
    const ticketRun = isTicketRun(run)
    return {
      enabled: isActiveRunStatus(run.status),
      openLabel: 'Open session',
      isSessionWorking: (item) => {
        const target = itemSessionTarget(run, item)
        const status = target ? sessionStatuses[target.sessionId]?.status : undefined
        return status === 'working' || status === 'planning'
      },
      open: (item) => {
        const target = itemSessionTarget(run, item)
        if (!target) return
        openSession(run.project_id, target.worktreeId, target.sessionId, target.connectionId)
        closeDashboard()
      },
      retry: (item) => {
        retryItem(run.id, item.id).catch(report(item, 'retry'))
      },
      markDone: (item) => {
        markItemDone(run.id, item.id).catch(report(item, 'mark done'))
      },
      skip: (item) => {
        skipItem(run.id, item.id).catch(report(item, 'skip'))
      },
      retryDocumentUpdate: (item) => {
        retryDocumentUpdate(run.id, item.id).catch(report(item, 'retry the document update of'))
      },
      skipDocumentUpdate: (item) => {
        skipDocumentUpdate(run.id, item.id).catch(report(item, 'skip the document update of'))
      },
      wrapUp: (item) => {
        updateItem(run.id, item.id, { wait_until: new Date().toISOString() }).catch(
          report(item, 'ask for the wrap-up of')
        )
      },
      toggleVerification: (item, method) => {
        updateItem(run.id, item.id, {
          verification: toggleVerificationMethod(item.verification, method)
        }).catch(report(item, 'change the verification of'))
      },
      setLaunchConfig: (item, launch_config) =>
        updateItem(run.id, item.id, { launch_config }).then(
          () => undefined,
          report(item, 'change the model of')
        ),
      applyLaunchConfig: async (targets, launch_config) => {
        await Promise.all(
          targets.map((item) =>
            updateItem(run.id, item.id, { launch_config }).then(
              () => undefined,
              report(item, 'change the model of')
            )
          )
        )
      },
      removeItem: ticketRun
        ? (item) =>
            removeRunItem(run.id, item.id).then(
              () => undefined,
              (cause: unknown) => {
                toast.error(
                  `Could not take ${item.key} out of the run: ${cause instanceof Error ? cause.message : String(cause)}`
                )
              }
            )
        : null,
      canEditTicketRunItems: ticketRun
    }
  }, [
    run,
    removeRunItem,
    retryItem,
    markItemDone,
    skipItem,
    retryDocumentUpdate,
    skipDocumentUpdate,
    updateItem,
    closeDashboard,
    sessionStatuses
  ])
}

interface RunItemsProps {
  run: DocumentRun
  items: readonly DocumentRunItem[]
}

/** The items the run cannot get past without the user, with the question each one has. */
export function NeedsYouSection({ run, items }: RunItemsProps): React.JSX.Element | null {
  const actions = useRunItemActions(run)
  const waiting = items.filter(needsUser)
  if (waiting.length === 0) return null

  return (
    <section
      className="rounded-[8px] border border-amber-500/30 bg-amber-500/5"
      data-testid="docflow-needs-you"
    >
      <p className="flex items-center gap-1.5 px-3 pt-2.5 text-[12px] font-medium text-amber-600 dark:text-amber-400">
        <MessageCircleQuestion className="h-3.5 w-3.5" />
        Needs you ({waiting.length})
      </p>
      <div className="divide-y divide-amber-500/20">
        {waiting.map((item) => {
          const status = itemStatusDisplay(item, items)
          const canRequeue = actions.enabled && isRequeueableItem(item)
          const sessionWorking = canRequeue && actions.isSessionWorking(item)
          return (
            <div
              key={item.id}
              className="space-y-1.5 px-3 py-2.5"
              data-testid={`docflow-needs-you-${item.key}`}
            >
              <div className="flex items-center gap-2">
                <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                  {item.key}
                </span>
                <span className="truncate text-[13px] font-medium text-foreground">
                  {item.title}
                </span>
                <TonePill tone={status.tone} className="shrink-0">
                  {status.label}
                </TonePill>
              </div>
              <p
                className="whitespace-pre-wrap break-words text-[12px] leading-snug text-foreground/90"
                data-testid={`docflow-needs-you-reason-${item.key}`}
              >
                {needsUserMessage(item)}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {itemSessionTarget(run, item) && (
                  <Button
                    type="button"
                    size="sm"
                    data-testid={`docflow-needs-you-open-${item.key}`}
                    onClick={() => actions.open(item)}
                  >
                    Open session
                  </Button>
                )}
                {canRequeue && (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      title="Judge the session's result again, or relaunch the ticket"
                      data-testid={`docflow-needs-you-retry-${item.key}`}
                      onClick={() => actions.retry(item)}
                    >
                      Retry
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      title={sessionWorking ? MARK_DONE_WORKING_TITLE : MARK_DONE_TITLE}
                      disabled={sessionWorking}
                      data-testid={`docflow-needs-you-done-${item.key}`}
                      onClick={() => actions.markDone(item)}
                    >
                      Mark done &amp; merge
                    </Button>
                  </>
                )}
                {actions.enabled && isSkippableItem(item) && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    title="Leave this ticket out; tickets that depend on it stop waiting"
                    data-testid={`docflow-needs-you-skip-${item.key}`}
                    onClick={() => actions.skip(item)}
                  >
                    Skip
                  </Button>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}

// Every row is its own grid, so each track has a fixed or fractional size: an `auto` track would
// size per row and the columns would stop lining up. The tracks hold what has a known width: the
// state dot, the key (as wide as the longest key of the run, `keyTrackStyle`), the model (a
// badge, and on a ticket that has not launched the one-tap models too, which wrap under it), the
// three verification chips and the row's actions. The title takes the rest.
//
// What a row says in words has no track, since a track cuts words short ("Document updated" in
// 60px read "Docume…"): the status, its marks, the detail of the status and the branch are on a
// second line under the title (`ROW_META_CLASS`), across every track from there to the end of
// the row. A pill there is as wide as its label, a sentence wraps, and the branch sits at the end.
const ROW_GRID_CLASS =
  'grid grid-cols-[14px_var(--docflow-key-track,48px)_minmax(0,1fr)_210px_216px_104px] items-start gap-x-2 gap-y-1 px-3'

// A cell of a row's first line: as tall as the tallest thing on it (a chip, an action), with its
// own content centred, so that a title, a key and a badge read as one line whatever their size.
const ROW_CELL_CLASS = 'flex min-h-6 min-w-0 items-center'

// Under the title, from where it starts to the end of the row.
const ROW_UNDER_TITLE_CLASS = 'col-start-3 col-end-[-1] min-w-0'

const ROW_META_CLASS =
  'flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-[11px] leading-snug'

const KEY_TRACK_MIN_PX = 48
// The advance of one character of a key (11px monospace), rounded up.
const KEY_CHAR_PX = 7

/**
 * The key track, wide enough for the longest key of the run: a run made from a document has
 * short ones (`A12`), one made from board tickets has the tickets' own (`SHOP-1204`), which a
 * track of one fixed width cut short. Set once on the table, so every row lines up.
 */
function keyTrackStyle(items: readonly DocumentRunItem[]): React.CSSProperties {
  const longest = items.reduce((length, item) => Math.max(length, item.key.length), 0)
  const width = Math.max(KEY_TRACK_MIN_PX, Math.ceil(longest * KEY_CHAR_PX))
  return { '--docflow-key-track': `${width}px` } as React.CSSProperties
}

const MODEL_TITLE = 'Change model and effort (until the ticket launches)'

const EDIT_TICKET_TITLE = 'Edit the ticket and what it starts after (until it launches)'
const REMOVE_TITLE = 'Take the ticket out of the run (it stays on the board)'

/**
 * Every ticket of the run in document order; the ones left out of the run come last.
 *
 * A run made from board tickets (an orchestrator) can still change shape while it runs, ticket
 * by ticket: a ticket that has not launched gets an Edit toggle, which opens a panel under its
 * row with what it starts after (written as the board's dependencies) and its brief (the board
 * ticket's title and description, which is what its agent gets at launch), and a Remove that
 * takes it out of the run after a confirmation. Once a ticket launched, both go: its brief was
 * sent and what it waited for is history. A ticket that joined after launch says so. None of
 * this is offered for a run made from a document, whose rows read as they always did.
 */
export function RunItemsTable({ run, items }: RunItemsProps): React.JSX.Element {
  const actions = useRunItemActions(run)
  const ordered = [
    ...items.filter((item) => item.selected),
    ...items.filter((item) => !item.selected)
  ]
  const ticketRun = isTicketRun(run)
  // The ticket whose editing panel is open (one at a time), and the one asked to be removed
  const [editingItemId, setEditingItemId] = useState<string | null>(null)
  const [removingItemId, setRemovingItemId] = useState<string | null>(null)
  const { removeItem } = actions
  // Both follow the run as it is now: a ticket that launched (or left the run) meanwhile closes
  // its panel and its confirmation for good, rather than reopening them should it ever wait
  // again, or asking to remove a ticket the server would refuse.
  const stillOpen = (itemId: string | null): DocumentRunItem | null =>
    (itemId && items.find((item) => item.id === itemId && canEditTicketRunItem(run, item))) || null
  const removing = stillOpen(removingItemId)
  if (removingItemId !== null && removing === null) setRemovingItemId(null)
  if (editingItemId !== null && stillOpen(editingItemId) === null) setEditingItemId(null)
  const confirmRemove = (item: DocumentRunItem): void => {
    setRemovingItemId(null)
    if (editingItemId === item.id) setEditingItemId(null)
    void removeItem?.(item)
  }

  // The model of a ticket that has not launched is still open, like its verification. A model
  // any ticket settled on becomes a one-tap choice on every such row, and stays one for this
  // dashboard even when no ticket uses it any more. A model still being picked is held back:
  // the picker saves every step on the way to it. Same bookkeeping as the wizard preview.
  const [pickingItemIds, setPickingItemIds] = useState<readonly string[]>([])
  const [knownLaunchConfigs, setKnownLaunchConfigs] = useState<readonly DocumentRunLaunchConfig[]>(
    []
  )
  const setItemPicking = useCallback((itemId: string, picking: boolean): void => {
    setPickingItemIds((current) => {
      if (current.includes(itemId) === picking) return current
      return picking ? [...current, itemId] : current.filter((id) => id !== itemId)
    })
  }, [])
  const settledLaunchConfigs = mergeLaunchConfigs(
    knownLaunchConfigs,
    items.filter((item) => !pickingItemIds.includes(item.id)).map((item) => item.launch_config)
  )
  if (settledLaunchConfigs !== knownLaunchConfigs) setKnownLaunchConfigs(settledLaunchConfigs)
  // A ticket left out of the run has no board ticket and never launches: nothing to choose.
  const modelEditable = actions.enabled
    ? items.filter((item) => item.selected && canEditLaunchConfig(run, item))
    : []
  const quickChoices =
    modelEditable.length > 0
      ? quickLaunchChoices(settledLaunchConfigs, run.config.defaultLaunch)
      : []

  return (
    <section className="space-y-1.5" data-testid="docflow-items">
      <p className={SECTION_LABEL_CLASS}>Tickets</p>
      <div className="rounded-[8px] border border-border" style={keyTrackStyle(items)}>
        <div
          className={cn(
            ROW_GRID_CLASS,
            'border-b border-border py-1.5 text-[11px] text-muted-foreground'
          )}
        >
          <span />
          <span>Task</span>
          <span>Ticket</span>
          <span>Model</span>
          <span>Verify by</span>
          <span />
        </div>
        <div className="divide-y divide-border/60">
          {ordered.map((item) => {
            const status = itemStatusDisplay(item, items)
            const detail = itemDetailDisplay(item, items)
            const canRequeue = actions.enabled && isRequeueableItem(item)
            const sessionWorking = canRequeue && actions.isSessionWorking(item)
            // A run made from board tickets: still open while the ticket has not launched
            const changeable = ticketRun && canEditTicketRunItem(run, item)
            const editable = changeable && actions.canEditTicketRunItems
            const removable = changeable && removeItem !== null
            const editing = editable && editingItemId === item.id
            const addedMidRun = ticketRun && isAddedAfterLaunch(run, item)
            // A ticket that has not launched has more than a badge in its model track (the
            // one-tap models), which makes the first line tall: what the row says in
            // words then sits right under the title, in the title's track, rather than under all
            // of that. It has no branch yet, and little to say.
            const stacked = modelEditable.includes(item)
            // A long title takes a second line before it is cut
            const titleCell = (
              <span className={ROW_CELL_CLASS}>
                <span
                  className="line-clamp-2 break-words font-medium leading-snug text-foreground"
                  title={item.title}
                >
                  {item.title}
                </span>
              </span>
            )
            // The second line: what the row says in words, none of it cut. The status and its
            // marks first, then the detail of the status, which takes what is left and wraps,
            // then the branch at the end (on a line of its own when there is no room).
            const metaLine = (
              <div className={cn(ROW_META_CLASS, !stacked && ROW_UNDER_TITLE_CLASS)}>
                {/* A label too long for the line (a ticket that waits for many others) wraps
                    inside its pill, which keeps the corners of a pill of one line */}
                <TonePill
                  tone={status.tone}
                  className="max-w-full rounded-[10px]"
                  title={status.label}
                  testId={`docflow-row-status-${item.key}`}
                >
                  {status.label}
                </TonePill>
                {addedMidRun && (
                  <TonePill
                    tone="info"
                    className="shrink-0"
                    title="Added to the run after it launched"
                    testId={`docflow-row-added-${item.key}`}
                  >
                    added mid-run
                  </TonePill>
                )}
                <span
                  className={cn(
                    'line-clamp-3 min-w-0 flex-1 break-words',
                    detail.text ? 'basis-48' : 'basis-0',
                    detail.tone === 'warning'
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-muted-foreground'
                  )}
                  title={detail.title ?? undefined}
                  data-testid={`docflow-row-detail-${item.key}`}
                >
                  {detail.text}
                </span>
                {/* A connection run names the branch in every member in the tooltip */}
                <span
                  className="ml-auto inline-flex min-w-0 max-w-full items-baseline gap-1 text-muted-foreground"
                  title={describeItemBranches(run, item) ?? item.branch_name ?? undefined}
                  data-testid={`docflow-row-branch-${item.key}`}
                >
                  {item.branch_name && (
                    <>
                      <GitBranch className="h-3 w-3 shrink-0 translate-y-0.5" />
                      <span className="min-w-0 break-all font-mono">{item.branch_name}</span>
                    </>
                  )}
                </span>
              </div>
            )
            return (
              <div
                key={item.id}
                className={cn(ROW_GRID_CLASS, 'py-1.5 text-[12px]', !item.selected && 'opacity-50')}
                data-testid={`docflow-row-${item.key}`}
              >
                <span className={ROW_CELL_CLASS}>
                  <AgentStateDot state={status.dot} />
                </span>
                <span
                  className={cn(
                    ROW_CELL_CLASS,
                    'whitespace-nowrap font-mono text-[11px] text-muted-foreground'
                  )}
                >
                  {item.key}
                </span>
                {stacked ? (
                  <div className="flex min-w-0 flex-col gap-1">
                    {titleCell}
                    {metaLine}
                  </div>
                ) : (
                  titleCell
                )}
                <span className={ROW_CELL_CLASS}>
                  <ModelCell
                    run={run}
                    item={item}
                    editable={stacked}
                    others={modelEditable.filter(
                      (other) =>
                        other.id !== item.id &&
                        !sameLaunchConfig(other.launch_config, item.launch_config)
                    )}
                    quickChoices={quickChoices}
                    actions={actions}
                    onPickingChange={setItemPicking}
                  />
                </span>
                <span className={ROW_CELL_CLASS}>
                  {/* Still open while the ticket waits its turn; fixed once its brief was sent. */}
                  <VerificationChips
                    itemKey={item.key}
                    item={item}
                    disabled={run.config.verificationDisabled}
                    readOnly={!(actions.enabled && canEditVerification(run, item))}
                    onToggle={(method) => actions.toggleVerification(item, method)}
                    testIdPrefix="docflow-row-verify"
                  />
                </span>
                {/* A run made from board tickets may need more buttons than the track holds
                    (a failed launch: Retry, Mark done, Skip, Edit, Remove): they wrap */}
                <span
                  className={cn(
                    'flex min-h-6 items-center justify-end gap-0.5',
                    ticketRun && 'flex-wrap'
                  )}
                >
                  {itemSessionTarget(run, item) && (
                    <RowAction
                      label="Open session"
                      testId={`docflow-row-open-${item.key}`}
                      onClick={() => actions.open(item)}
                    >
                      <SquareArrowOutUpRight />
                    </RowAction>
                  )}
                  {actions.enabled && isPausedItem(item) && (
                    <RowAction
                      label="Ask to wrap up"
                      title="Ask the session now whether its monitors are still needed, and to stop them if not"
                      testId={`docflow-row-wrap-up-${item.key}`}
                      onClick={() => actions.wrapUp(item)}
                    >
                      <Radar />
                    </RowAction>
                  )}
                  {canRequeue && (
                    <>
                      <RowAction
                        label="Retry"
                        testId={`docflow-row-retry-${item.key}`}
                        onClick={() => actions.retry(item)}
                      >
                        <RotateCcw />
                      </RowAction>
                      <RowAction
                        label="Mark done & merge"
                        title={sessionWorking ? MARK_DONE_WORKING_TITLE : undefined}
                        disabled={sessionWorking}
                        testId={`docflow-row-done-${item.key}`}
                        onClick={() => actions.markDone(item)}
                      >
                        <Check />
                      </RowAction>
                    </>
                  )}
                  {actions.enabled && isSkippableItem(item) && (
                    <RowAction
                      label="Skip"
                      testId={`docflow-row-skip-${item.key}`}
                      onClick={() => actions.skip(item)}
                    >
                      <SkipForward />
                    </RowAction>
                  )}
                  {/* The document update of a merged ticket: its own Retry and Skip, which
                      leave the merge and the ticket's status alone */}
                  {actions.retryDocumentUpdate && canRetryDocumentUpdate(run, item) && (
                    <RowAction
                      label="Retry document update"
                      testId={`docflow-row-retry-doc-${item.key}`}
                      onClick={() => actions.retryDocumentUpdate?.(item)}
                    >
                      <FilePenLine />
                    </RowAction>
                  )}
                  {actions.skipDocumentUpdate && canSkipDocumentUpdate(run, item) && (
                    <RowAction
                      label="Skip document update"
                      testId={`docflow-row-skip-doc-${item.key}`}
                      onClick={() => actions.skipDocumentUpdate?.(item)}
                    >
                      <FileX />
                    </RowAction>
                  )}
                  {editable && (
                    <RowAction
                      label="Edit ticket"
                      title={EDIT_TICKET_TITLE}
                      pressed={editing}
                      testId={`docflow-item-edit-${item.key}`}
                      onClick={() => setEditingItemId(editing ? null : item.id)}
                    >
                      <Pencil />
                    </RowAction>
                  )}
                  {removable && (
                    <RowAction
                      label="Remove from run"
                      title={REMOVE_TITLE}
                      testId={`docflow-item-remove-${item.key}`}
                      onClick={() => setRemovingItemId(item.id)}
                    >
                      <CircleMinus />
                    </RowAction>
                  )}
                </span>
                {!stacked && metaLine}
                {/* Under the row, across every column */}
                {editing && <TicketRunItemPanel run={run} item={item} items={items} />}
              </div>
            )
          })}
        </div>
      </div>

      {ticketRun && (
        <AlertDialog
          open={removing !== null}
          onOpenChange={(next) => {
            if (!next) setRemovingItemId(null)
          }}
        >
          <AlertDialogContent data-docflow-dialog="" data-testid="docflow-item-remove-dialog">
            {removing && (
              <>
                <AlertDialogHeader>
                  <AlertDialogTitle>Remove {removing.key} from the run?</AlertDialogTitle>
                  <AlertDialogDescription>
                    {describeTicketRunItemRemoval(removing, items)}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel data-testid="docflow-item-remove-cancel">
                    Keep it
                  </AlertDialogCancel>
                  <AlertDialogAction
                    variant="destructive"
                    data-testid="docflow-item-remove-confirm"
                    onClick={() => confirmRemove(removing)}
                  >
                    Remove from run
                  </AlertDialogAction>
                </AlertDialogFooter>
              </>
            )}
          </AlertDialogContent>
        </AlertDialog>
      )}
    </section>
  )
}

/**
 * The editing panel of a ticket of a run made from board tickets that has not launched, under
 * its row: what it starts after (the board's dependencies between the run's tickets, which the
 * run follows; a cycle is refused) and its brief (the board ticket's title and description).
 * While the run is going, a ticket whose dependencies are all met starts as soon as a slot is
 * free, so the panel says so and points at Pause for a batch of changes.
 */
function TicketRunItemPanel({
  run,
  item,
  items
}: {
  run: DocumentRun
  item: DocumentRunItem
  items: readonly DocumentRunItem[]
}): React.JSX.Element {
  return (
    <div
      className="col-span-full -mx-3 -mb-1.5 mt-1 space-y-3 bg-muted/20 py-3 pl-[calc(var(--docflow-key-track,48px)+42px)] pr-3"
      data-testid={`docflow-item-editor-${item.key}`}
    >
      <RunItemDependencyEditor run={run} item={item} items={items} />
      <TicketBriefEditor run={run} item={item} />
      {run.status === 'running' && (
        <p className="text-[11px] leading-snug text-muted-foreground">
          The run is going: once everything {item.key} starts after is merged, it launches as soon
          as a slot is free, with the brief as it is then. Pause the run to make several changes
          first.
        </p>
      )}
    </div>
  )
}

interface ModelCellProps {
  run: DocumentRun
  item: DocumentRunItem
  /** The ticket has not launched: its model can be changed, and copied to the others. */
  editable: boolean
  /** The other tickets that have not launched and are on a different model. */
  others: readonly DocumentRunItem[]
  quickChoices: ReturnType<typeof quickLaunchChoices>
  actions: RunItemActions
  onPickingChange: (itemId: string, picking: boolean) => void
}

/**
 * The model a ticket launches with. Read-only once launched; before that, the badge opens the
 * picker (which starts from the model the ticket would get, so one change of effort is one
 * step), the one-tap models sit under it, and the picker offers the same model to every other
 * ticket that has not launched.
 */
function ModelCell({
  run,
  item,
  editable,
  others,
  quickChoices,
  actions,
  onPickingChange
}: ModelCellProps): React.JSX.Element {
  const effective = effectiveLaunchConfig(item, run.config.defaultLaunch)
  const onItemPickingChange = useCallback(
    (picking: boolean) => onPickingChange(item.id, picking),
    [onPickingChange, item.id]
  )
  const badge = (
    <LaunchConfigBadge
      config={effective}
      inheritLabel="app default"
      testId={`docflow-row-model-${item.key}`}
    />
  )
  if (!editable) return <span className="flex min-w-0 overflow-hidden">{badge}</span>

  // The pressed chip already names the model; the trigger then only keeps its arrows.
  const usesQuickChoice = quickChoices.some((choice) =>
    sameLaunchConfig(choice.config, item.launch_config)
  )
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1">
      <LaunchConfigPopover
        itemKey={item.key}
        value={effective}
        badge={!usesQuickChoice && badge}
        inheritLabel="Run default"
        clearLabel="Use run default"
        title={MODEL_TITLE}
        testIdPrefix="docflow-row-model"
        onChange={(launch_config) => actions.setLaunchConfig(item, launch_config)}
        onPickingChange={onItemPickingChange}
        footer={
          others.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-full"
              title="Every ticket that has not launched yet gets this model too"
              data-testid={`docflow-row-model-apply-${item.key}`}
              onClick={() => void actions.applyLaunchConfig(others, item.launch_config)}
            >
              {item.launch_config
                ? `Also use for ${pluralize(others.length, 'other pending ticket')}`
                : `Use the run default for ${pluralize(others.length, 'other pending ticket')}`}
            </Button>
          )
        }
      />
      {quickChoices.length > 0 && (
        <span
          role="group"
          aria-label={`Quick models for ${item.key}`}
          data-testid={`docflow-row-quick-models-${item.key}`}
          className="flex min-w-0 flex-wrap items-center gap-1"
        >
          {quickChoices.map((choice, index) => {
            const pressed = sameLaunchConfig(choice.config, item.launch_config)
            return (
              <LaunchConfigChip
                key={choice.key}
                choice={choice}
                pressed={pressed}
                testId={`docflow-row-quick-model-${item.key}-${index}`}
                onClick={() => void actions.setLaunchConfig(item, pressed ? null : choice.config)}
              />
            )
          })}
        </span>
      )}
    </span>
  )
}

function RowAction({
  label,
  title,
  disabled,
  pressed,
  testId,
  onClick,
  children
}: {
  label: string
  /** Replaces the label as tooltip, e.g. to say why the action is disabled. */
  title?: string
  disabled?: boolean
  /** A toggle (the editing panel of a ticket): whether it is on. Undefined for a plain button. */
  pressed?: boolean
  testId: string
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      title={title ?? label}
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      data-testid={testId}
      className={cn(
        'text-muted-foreground hover:text-foreground',
        pressed && 'bg-accent text-foreground'
      )}
      onClick={onClick}
    >
      {children}
    </Button>
  )
}
