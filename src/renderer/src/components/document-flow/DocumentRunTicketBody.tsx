import {
  AlertTriangle,
  CircleCheck,
  CircleSlash,
  FilePenLine,
  FileText,
  Loader2,
  MessageCircleQuestion,
  Pause,
  Zap
} from 'lucide-react'
import { ticketPillBaseClass, ticketPillClass } from '@/components/kanban/pill'
import { cn } from '@/lib/utils'
import { IndeterminateProgressBar } from '@/components/sessions/IndeterminateProgressBar'
import { TicketRunIcon } from './RunKindIcon'
import {
  documentNameFromPath,
  isUnlaunchedCardPhase,
  pluralize,
  type RunBoardCardState
} from './document-flow-ui'
import type { DocumentRunTicketView } from './useDocumentRunTicket'

const LABEL_CLASSES: Record<RunBoardCardState['phase'], string> = {
  extracting: 'text-blue-500',
  ready: 'text-emerald-500',
  extract_failed: 'text-red-500',
  running: 'text-blue-500',
  paused: 'text-muted-foreground',
  completed: 'text-emerald-500',
  issues: 'text-red-500',
  cancelled: 'text-muted-foreground',
  migrating: 'text-fuchsia-500'
}

type MovingPhase = 'extracting' | 'running' | 'migrating'

// A run that is no longer moving shows how far it got: processed of total, in its phase's color.
// Before launch the bar is full in the state's color: green once ready, red when it failed.
const STILL_BAR_CLASSES: Record<Exclude<RunBoardCardState['phase'], MovingPhase>, string> = {
  ready: 'bg-emerald-500',
  extract_failed: 'bg-red-500',
  paused: 'bg-muted-foreground/40',
  completed: 'bg-emerald-500',
  issues: 'bg-red-500',
  cancelled: 'bg-muted-foreground/40'
}

const isMovingPhase = (phase: RunBoardCardState['phase']): phase is MovingPhase =>
  phase === 'extracting' || phase === 'running' || phase === 'migrating'

/** How full the still bar is: processed of total once launched; full before launch (its color says the state). */
function stillBarWidth(state: RunBoardCardState): string {
  if (isUnlaunchedCardPhase(state.phase)) return '100%'
  return `${state.total > 0 ? (state.processed / state.total) * 100 : 0}%`
}

/**
 * The count at the right of the label before launch: the tickets to launch. Once the run is
 * launched its tickets are counted by the breakdown under the label instead.
 */
function countLabel(state: RunBoardCardState): string | null {
  return state.phase === 'ready' ? pluralize(state.total, 'ticket') : null
}

interface BreakdownRowProps {
  name: string
  count: number
  /** The total the count is of; only the first row has one. */
  of?: number
  /** One of the two parts of Processed: indented under it, and quieter. */
  part?: boolean
  /** The square in front of the name, as the classes that paint it. */
  swatchClassName?: string
  /** What the row says between its name and its count (the keys of the skipped tickets). */
  detail?: string
  title: string
  testId: string
}

function BreakdownRow({
  name,
  count,
  of,
  part = false,
  swatchClassName,
  detail,
  title,
  testId
}: BreakdownRowProps): React.JSX.Element {
  return (
    <div
      className={cn(
        'flex items-center gap-[5px] border-b border-border py-1 last:border-b-0 last:pb-0',
        part && 'pl-[11px]'
      )}
      title={title}
      data-testid={testId}
    >
      {swatchClassName && (
        <i
          className={cn('h-[7px] w-[7px] shrink-0 rounded-[2px]', swatchClassName)}
          aria-hidden="true"
        />
      )}
      {/* The spaces are part of the text, so a row reads whole when copied or read aloud; on
          screen the gap between the parts stands for them. */}
      <span
        className={cn('shrink-0', part ? 'text-muted-foreground' : 'font-medium text-foreground')}
      >
        {name}{' '}
      </span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">
        {detail && `${detail} `}
      </span>
      <span className="shrink-0 text-[11px] font-semibold text-foreground">
        {count}
        {of !== undefined && (
          <span className="text-[10px] font-medium text-muted-foreground">/{of}</span>
        )}
      </span>
    </div>
  )
}

/**
 * The tickets of a launched run, counted: processed of total first (merged or skipped: the
 * tickets the run is done with), its two parts indented under it (the skipped row names its
 * tickets), then those that have not started. While nothing is skipped, processed and merged
 * are the same count: the first row reads "Merged" and has no parts under it. A row at zero is
 * left out, so a finished run has no Pending row. Whatever is in none of them (at work, waiting
 * to merge, flagged) is what the label above speaks for.
 */
function RunBreakdown({
  runId,
  state
}: {
  runId: string
  state: RunBoardCardState
}): React.JSX.Element {
  const skippedKeys = state.skippedKeys.join(', ')
  // Nothing skipped: every processed ticket is a merged one, so one row says both
  const mergedOnly = state.skipped === 0
  return (
    <div
      className="mt-[7px] border-t border-border text-[10px] leading-[1.4] tabular-nums"
      data-testid={`kanban-docflow-run-breakdown-${runId}`}
    >
      <BreakdownRow
        name={mergedOnly ? 'Merged' : 'Processed'}
        count={state.processed}
        of={state.total}
        title={
          mergedOnly
            ? `${state.merged} of ${pluralize(state.total, 'ticket')} merged into the run's integration branch`
            : `${state.processed} of ${pluralize(state.total, 'ticket')} processed: ${state.merged} merged, ${state.skipped} skipped`
        }
        testId={`kanban-docflow-run-progress-${runId}`}
      />
      {!mergedOnly && state.merged > 0 && (
        <BreakdownRow
          part
          name="Merged"
          count={state.merged}
          swatchClassName="bg-emerald-500"
          title="Merged into the run's integration branch"
          testId={`kanban-docflow-run-merged-${runId}`}
        />
      )}
      {state.skipped > 0 && (
        <BreakdownRow
          part
          name="Skipped"
          count={state.skipped}
          // Processed, like merged, so the same green; an outline, since nothing was merged
          swatchClassName="border-[1.5px] border-emerald-500/80"
          detail={skippedKeys}
          title={`Skipped: ${skippedKeys}. Counted as processed.`}
          testId={`kanban-docflow-run-skipped-${runId}`}
        />
      )}
      {state.pending > 0 && (
        <BreakdownRow
          name="Pending"
          count={state.pending}
          swatchClassName="bg-muted-foreground/30"
          title="Not started: waiting for a dependency to merge, or for a free slot"
          testId={`kanban-docflow-run-pending-${runId}`}
        />
      )}
    </div>
  )
}

interface DocumentRunTicketBodyProps {
  runId: string
  view: DocumentRunTicketView
  /** The document the run was made from; named in the card's footer when known. */
  documentPath?: string | null
  /** The card wears a red perimeter: the footer says "Error" in place of the document. */
  error?: boolean
  /**
   * Drawn right under the run's state, above the footer: the sessions started from the run's
   * dashboard that are running (DocumentRunSpawnedSessions), on a card of this Mac's board.
   */
  children?: React.ReactNode
}

/**
 * The body of a run's ticket card, under the ticket's own title: the "Document run" marker (an
 * "Orchestrator" one for a run made from board tickets, which has no document footer either),
 * one progress bar (moving while the run is on, like any ticket at work, and again in its own
 * color while a session executes the run's migrations, or in pink while the only session at work
 * is a merged ticket's updating the document), the sessions at work or waiting for an answer
 * (or how the run ended), the run's tickets counted (processed of total, merged, skipped and
 * pending, or merged of total and pending while nothing is skipped: `RunBreakdown`), the
 * tickets of the sessions started from the run's dashboard while they run (`children`), then a
 * footer naming the document.
 */
export function DocumentRunTicketBody({
  runId,
  view,
  documentPath = null,
  error = false,
  children
}: DocumentRunTicketBodyProps): React.JSX.Element {
  const { state, missing } = view
  // Known once the run is loaded; until then the card reads as it always did.
  const ticketRun = state?.sourceKind === 'tickets'
  // A run made from board tickets has no document to name, whatever the ticket row says.
  const documentName = ticketRun ? null : documentPath
  return (
    <div
      className="mt-1.5"
      data-testid={`kanban-docflow-run-${runId}`}
      data-phase={state?.phase}
      data-waiting-on-user={state?.waitingOnUser ? '' : undefined}
      data-paused={state?.paused ? '' : undefined}
      data-run-missing={missing ? '' : undefined}
    >
      <div className="flex items-center gap-1.5">
        <span
          className={ticketPillClass}
          data-testid={`kanban-docflow-run-marker-${runId}`}
          data-run-kind={ticketRun ? 'tickets' : undefined}
        >
          {ticketRun ? (
            <TicketRunIcon className="h-2.5 w-2.5" />
          ) : (
            <FileText className="h-2.5 w-2.5" />
          )}
          {ticketRun ? 'Orchestrator' : 'Document run'}
        </span>
        {/* Every parallel slot is held: the tag, in the gold of the frame, is the only place
            the card mentions the cap. Only a run at work can be at it, so it never meets the
            "Needs you" of a paused run. */}
        {state?.atCap && (
          <span
            className={cn(
              ticketPillBaseClass,
              'ml-auto shrink-0 border-(--elite-gold)/40 bg-(--elite-gold)/10 text-(--elite-gold)'
            )}
            title="Every parallel slot is taken; the next ticket starts when one frees up"
            data-testid={`kanban-docflow-run-at-cap-${runId}`}
          >
            <Zap className="h-2.5 w-2.5 shrink-0" fill="currentColor" strokeWidth={0} />
            At cap
          </span>
        )}
        {/* A run at work says so in its label; a paused one's label is taken by "Paused" */}
        {state?.waitingOnUser && state.paused && (
          <span
            className="ml-auto inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-orange-500"
            data-testid={`kanban-docflow-run-needs-you-${runId}`}
          >
            <MessageCircleQuestion className="h-3 w-3" />
            Needs you
          </span>
        )}
      </div>
      {missing && (
        <p
          className="mt-1.5 inline-flex items-center gap-1 text-[11px] text-muted-foreground"
          data-testid={`kanban-docflow-run-missing-${runId}`}
        >
          <CircleSlash className="h-3 w-3" />
          Run record missing
        </p>
      )}
      {state && (
        <>
          {isMovingPhase(state.phase) ? (
            <div data-testid={`kanban-docflow-run-bar-${runId}`} data-moving="">
              <IndeterminateProgressBar
                mode="build"
                isAsking={state.waitingOnUser}
                isRunningMigrations={state.phase === 'migrating'}
                isEditingDocument={state.editingDocument !== null}
                className="mt-2 w-full"
              />
            </div>
          ) : (
            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={state.total}
              aria-valuenow={state.processed}
              data-testid={`kanban-docflow-run-bar-${runId}`}
              className="mt-2 h-[3px] overflow-hidden rounded-[2px] bg-[color-mix(in_srgb,var(--foreground)_8%,transparent)]"
            >
              <div
                className={cn('h-full rounded-[2px]', STILL_BAR_CLASSES[state.phase])}
                style={{ width: stillBarWidth(state) }}
              />
            </div>
          )}
          <div className="mt-1.5 flex items-center gap-1.5 text-[11px] tabular-nums">
            <span
              className={cn(
                'inline-flex min-w-0 items-center gap-1 font-medium',
                state.waitingOnUser && !state.paused
                  ? 'text-orange-500'
                  : state.editingDocument
                    ? 'text-pink-500'
                    : LABEL_CLASSES[state.phase]
              )}
              data-testid={`kanban-docflow-run-running-${runId}`}
            >
              {state.paused && <Pause className="h-2.5 w-2.5 shrink-0" />}
              {state.phase === 'extracting' && (
                <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin" />
              )}
              {state.phase === 'ready' && <CircleCheck className="h-2.5 w-2.5 shrink-0" />}
              {state.editingDocument && <FilePenLine className="h-2.5 w-2.5 shrink-0" />}
              {state.phase === 'extract_failed' && (
                <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
              )}
              <span className="truncate">{state.label}</span>
            </span>
            {countLabel(state) !== null && (
              <span
                className="ml-auto shrink-0 text-muted-foreground"
                data-testid={`kanban-docflow-run-progress-${runId}`}
              >
                {countLabel(state)}
              </span>
            )}
          </div>
          {!isUnlaunchedCardPhase(state.phase) && <RunBreakdown runId={runId} state={state} />}
        </>
      )}
      {children}
      {(error || documentName) && (
        <div
          className="mt-[7px] flex items-center gap-1"
          data-testid={`kanban-docflow-run-footer-${runId}`}
        >
          {error ? (
            <span
              className={cn(
                ticketPillBaseClass,
                'border-red-500/25 bg-transparent px-1.5 text-[9px] text-red-500'
              )}
            >
              <AlertTriangle className="h-2.5 w-2.5 shrink-0" />
              Error
            </span>
          ) : (
            <span
              className={cn(ticketPillClass, 'min-w-0 max-w-full px-1.5 text-[9px]')}
              title={documentName ?? undefined}
            >
              <FileText className="h-2.5 w-2.5 shrink-0" />
              <span className="truncate">{documentNameFromPath(documentName ?? '')}</span>
            </span>
          )}
        </div>
      )}
    </div>
  )
}
