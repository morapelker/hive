import { useEffect } from 'react'
import { AlertTriangle, ArrowDownToLine, Check, GitBranch, Loader2 } from 'lucide-react'
import { formatCount, pulledCommitsLabel, pulledFilesLabel } from '@/lib/pulled-changes'
import {
  holdTicketBasePull,
  useTicketBasePullStore,
  type TicketBasePullRepo
} from '@/lib/ticket-base-pull'
import { cn } from '@/lib/utils'
import { PROJECT_TAG_COLORS } from './project-tag-colors'

interface TicketBasePullLedgerProps {
  /** `ticketBasePullKey` of the card's ticket. */
  ticketKey: string
  /** The card is an orchestrator's: it has its own padding, and the dragon down its left edge. */
  elite?: boolean
  /** Nothing follows the band on the card: it bleeds into the card's bottom padding. */
  flush?: boolean
  /** The card's bottom edge is square (the torn edge of a shell command hangs below it). */
  squareBottom?: boolean
}

function LineCounts({ repo }: { repo: TicketBasePullRepo }): React.JSX.Element | null {
  const insertions = repo.insertions ?? 0
  const deletions = repo.deletions ?? 0
  if (insertions === 0 && deletions === 0) return null
  return (
    <span className="flex gap-1">
      {insertions > 0 && <span className="text-green-500">+{formatCount(insertions)}</span>}
      {deletions > 0 && <span className="text-red-500">−{formatCount(deletions)}</span>}
    </span>
  )
}

/** The whole of what a row abbreviates, for its hover. */
function describeRepo(repo: TicketBasePullRepo): string {
  const where = repo.branch ? `${repo.name} (${repo.branch})` : repo.name
  switch (repo.status) {
    case 'pulling':
      return `${where} · pulling…`
    case 'up-to-date':
      return `${where} · already up to date`
    case 'no-upstream':
      return `${where} · no upstream branch to pull from`
    case 'failed':
      return `${where} · could not pull${repo.error ? `: ${repo.error}` : ''}`
    case 'updated': {
      if (!repo.commits) return `${where} · updated`
      const lines = [
        repo.insertions ? `+${formatCount(repo.insertions)}` : '',
        repo.deletions ? `−${formatCount(repo.deletions)}` : ''
      ].filter(Boolean)
      return [
        `${where} · ${pulledCommitsLabel(repo.commits)}`,
        pulledFilesLabel(repo.fileCount ?? 0),
        ...lines
      ].join(', ')
    }
  }
}

/** Where a repository's pull is: a spinner while it runs, then what it got. */
function RepoStatus({
  repo,
  single
}: {
  repo: TicketBasePullRepo
  single: boolean
}): React.JSX.Element {
  switch (repo.status) {
    case 'pulling':
      return (
        <>
          {single && <span className="font-normal">Pulling…</span>}
          <Loader2 className="h-2.5 w-2.5 animate-spin" aria-label={single ? undefined : 'Pulling'} />
        </>
      )
    case 'updated':
      return (
        <>
          <ArrowDownToLine className="h-2.5 w-2.5 text-green-500" />
          <span className="text-foreground">
            {/* One repository has the room for the word; a connection's rows read "↓ 4" */}
            {!repo.commits
              ? 'updated'
              : single
                ? pulledCommitsLabel(repo.commits)
                : formatCount(repo.commits)}
          </span>
          <LineCounts repo={repo} />
        </>
      )
    case 'up-to-date':
      return (
        <>
          <Check className="h-2.5 w-2.5" />
          <span className="font-normal">up to date</span>
        </>
      )
    case 'no-upstream':
      return <span className="font-normal">no upstream</span>
    case 'failed':
      return (
        <>
          <AlertTriangle className="h-2.5 w-2.5 text-amber-500" />
          <span className="text-amber-600 dark:text-amber-500">failed</span>
        </>
      )
  }
}

/**
 * ⌘ + middle-click (or ⌥ / ⌘ / Ctrl + right-click) on a ticket pulled the base branch of its project
 * (lib/ticket-base-pull.ts):
 * the band across the foot of the card, with one row per repository. A ticket of a project has
 * one row, named by the branch; a ticket of a connection has a row per member project, each
 * finishing on its own. The band opens with the pull, stays for a few seconds after it (while
 * the pointer is on the card: the card tells the store), and closes. Nothing on a card that
 * shows no pull.
 */
export function TicketBasePullLedger({
  ticketKey,
  elite = false,
  flush = true,
  squareBottom = false
}: TicketBasePullLedgerProps): React.JSX.Element | null {
  const pull = useTicketBasePullStore((state) => state.pulls[ticketKey])

  // A card that goes while the pointer is on it gets no mouse-leave: it lets go of the result
  useEffect(() => () => holdTicketBasePull(ticketKey, false), [ticketKey])

  if (!pull) return null
  const single = pull.repos.length === 1

  return (
    <div
      data-testid="kanban-ticket-base-pull"
      data-phase={pull.phase}
      role="status"
      aria-live="polite"
      // Bleeds to the card's edges, so it undoes the card's padding; the bottom one only when
      // it is the last thing on the card
      className={cn('ticket-pull-ledger', elite ? '-mr-3 -ml-[34px]' : '-mx-2.5')}
      style={
        { '--ticket-pull-bleed': flush ? (elite ? '-10px' : '-8px') : '0px' } as React.CSSProperties
      }
    >
      <div className="min-h-0 overflow-hidden">
        <div
          className={cn(
            'mt-2 border-t border-border bg-foreground/[0.035] pt-[3px] pb-1',
            elite ? 'pr-3 pl-[34px]' : 'px-2.5',
            flush && !squareBottom && 'rounded-b-[5px]'
          )}
        >
          {pull.repos.map((repo, index) => (
            <div
              key={repo.worktreePath}
              data-testid="kanban-ticket-base-pull-repo"
              data-status={repo.status}
              title={describeRepo(repo)}
              // Above the dragon, which reaches down the left edge of an orchestrator's card
              className="relative z-[3] flex h-[21px] min-w-0 items-center gap-1.5 text-[10.5px] leading-none text-muted-foreground"
            >
              {single ? (
                <GitBranch className="h-[11px] w-[11px] shrink-0" />
              ) : (
                <span
                  aria-hidden="true"
                  className="h-[7px] w-[7px] shrink-0 rounded-full"
                  style={{ backgroundColor: PROJECT_TAG_COLORS[index % PROJECT_TAG_COLORS.length] }}
                />
              )}
              <span className={cn('min-w-0 truncate font-medium text-foreground', single && 'font-mono')}>
                {single ? repo.branch || repo.name : repo.name}
              </span>
              {!single && repo.branch && (
                <span className="shrink-0 font-mono text-[9.5px] opacity-80">{repo.branch}</span>
              )}
              {/* Keyed by the status, so what the repository got comes in on its own small rise */}
              <span
                key={repo.status}
                className="ticket-pull-status ml-auto flex shrink-0 items-center gap-1 font-medium tabular-nums"
              >
                <RepoStatus repo={repo} single={single} />
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
