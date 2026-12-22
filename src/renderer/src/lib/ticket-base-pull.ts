// ⌘ + middle-click on a ticket card (Ctrl elsewhere), or a right-click with ⌥, ⌘ or Ctrl for a
// mouse or trackpad with no middle button: pull the base branch of the ticket's
// project, and say how it goes on the card itself, in the band at its foot
// (TicketBasePullLedger): one row per repository, each spinning until its repository has
// answered, then what it got, for a few seconds.
//
// What is pulled is what the pull shortcut pulls with the project's base selected, and what
// "Pull all" pulls in a connection's base git view: the base checkout of the ticket's project,
// or, for a ticket of a connection, the base checkout of every member project, a few at a time
// (TICKET_BASE_PULL_CONCURRENCY). The state lives here and not in the card, so a card that
// leaves the board mid-pull (a filter, another board) finds its pull when it is back.
import { create } from 'zustand'
import { resolveConnectionGitMembers } from '@/lib/connection-git-view'
import { loadBaseInstanceConnection } from '@/lib/connection-project'
import { setConnectionGitBusy, useConnectionGitBusyStore } from '@/lib/connection-push-pull'
import { toast } from '@/lib/toast'
import { useConnectionStore, type ConnectionMemberEnriched } from '@/stores/useConnectionStore'
import { useGitStore } from '@/stores/useGitStore'
import { useProjectStore } from '@/stores/useProjectStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'

export type TicketBasePullStatus = 'pulling' | 'updated' | 'up-to-date' | 'no-upstream' | 'failed'

/** One repository of a ticket's pull: a row of the band. */
export interface TicketBasePullRepo {
  /** The base checkout that is pulled. */
  worktreePath: string
  /** The project the checkout is the base of. */
  name: string
  /** The branch the checkout is on; '' when nothing said which. */
  branch: string
  status: TicketBasePullStatus
  /** What an `updated` pull brought. Absent when its answer carried no summary. */
  commits?: number
  fileCount?: number
  insertions?: number
  deletions?: number
  /** Why a `failed` pull failed. */
  error?: string
}

/** `leaving`: the result has been shown, and the band closes before it is gone. */
export type TicketBasePullPhase = 'pulling' | 'done' | 'leaving'

export interface TicketBasePull {
  phase: TicketBasePullPhase
  repos: readonly TicketBasePullRepo[]
}

interface TicketBasePullState {
  /** The pulls on show, by `ticketBasePullKey`. */
  pulls: Record<string, TicketBasePull>
}

export const useTicketBasePullStore = create<TicketBasePullState>()(() => ({ pulls: {} }))

/** A ticket id is only unique within its project. */
export const ticketBasePullKey = (ticket: { project_id: string; id: string }): string =>
  `${ticket.project_id}:${ticket.id}`

/** How long a result stays on the card: nothing new is read at a glance, a failure is not. */
export const TICKET_BASE_PULL_HOLD_MS = { upToDate: 2_200, updated: 4_500, failed: 6_500 } as const
/** The band closing (the `ticket-pull-ledger-out` animation in globals.css). */
export const TICKET_BASE_PULL_LEAVE_MS = 240
/** A result held by the pointer goes this long after the pointer left the card. */
export const TICKET_BASE_PULL_RELEASE_MS = 500
/** However long the pointer rests on the card: a card can go from under it with no mouse-leave. */
export const TICKET_BASE_PULL_MAX_HOLD_MS = 60_000
/**
 * How many repositories of a connection are pulled at once. Git locks per repository, so pulls
 * of different ones do not wait on each other, and the wait is the slowest one's instead of
 * their sum. The cap keeps a large connection from opening a dozen connections to the remote,
 * and as many sign-in prompts, at the same moment.
 */
export const TICKET_BASE_PULL_CONCURRENCY = 4

export interface TicketBasePullSource {
  ticketKey: string
  projectId: string
  /** The connection the ticket runs on (its session's, or the board's own); null for none. */
  connectionId: string | null
  /** The ticket is on a worktree: it runs there, whatever board it is on, and its base is its project's. */
  onWorktree: boolean
  /** The pointer is on the card (the gesture is a click on it): the result waits for it to leave. */
  held?: boolean
}

type PullTarget = Pick<TicketBasePullRepo, 'worktreePath' | 'name' | 'branch'>

const toTargets = (members: readonly ConnectionMemberEnriched[]): PullTarget[] => {
  const targets = new Map<string, PullTarget>()
  for (const member of members) {
    if (!member.worktree_path || targets.has(member.worktree_path)) continue
    targets.set(member.worktree_path, {
      worktreePath: member.worktree_path,
      name: member.project_name,
      branch: member.worktree_branch
    })
  }
  return [...targets.values()]
}

/** The base checkout of each member project of the connection the ticket runs on. */
async function connectionBaseTargets(connectionId: string): Promise<PullTarget[]> {
  if (!useConnectionStore.getState().loaded) await useConnectionStore.getState().loadConnections()
  const connection = useConnectionStore.getState().connections.find((c) => c.id === connectionId)
  if (!connection) return []
  // A project nobody selected yet has no worktrees in the store
  await Promise.all(
    [...new Set(connection.members.map((member) => member.project_id))]
      .filter((projectId) => !useWorktreeStore.getState().worktreesByProject.has(projectId))
      .map((projectId) => useWorktreeStore.getState().loadWorktrees(projectId))
  )
  return toTargets(
    resolveConnectionGitMembers(connection, 'base', useWorktreeStore.getState().worktreesByProject)
  )
}

/**
 * The checkouts a ticket's pull covers, in the order of their rows:
 *
 *   ticket of a connection project   the members of its base instance (each member project's
 *                                    base checkout)
 *   ticket that runs on a connection each member project's base checkout
 *   any other ticket                 its project's base checkout
 *
 * The ticket of an orchestrator is a ticket like any other here: its project's base, not the
 * run's integration branch. Empty when the project is gone or has no checkout.
 */
export async function resolveTicketBasePullTargets(
  source: Pick<TicketBasePullSource, 'projectId' | 'connectionId' | 'onWorktree'>
): Promise<PullTarget[]> {
  const project = useProjectStore.getState().projects.find((p) => p.id === source.projectId)
  if (!project) return []

  if (project.kind === 'connection') {
    const base = await loadBaseInstanceConnection(project.id)
    const targets = base ? toTargets(base.members) : []
    if (targets.length > 0) return targets
  }
  if (source.connectionId && !source.onWorktree) {
    const targets = await connectionBaseTargets(source.connectionId)
    if (targets.length > 0) return targets
  }
  if (project.kind === 'connection') return []

  if (!useWorktreeStore.getState().worktreesByProject.has(project.id)) {
    await useWorktreeStore.getState().loadWorktrees(project.id)
  }
  // The base worktree's row when it is there; the project's own folder is the same checkout
  const base = useWorktreeStore.getState().getDefaultWorktree(project.id)
  const worktreePath = base?.path ?? project.path
  if (!worktreePath) return []
  return [{ worktreePath, name: project.name, branch: base?.branch_name ?? '' }]
}

/** The reason on the row of a pull the user left at the pull-setup dialog. */
const PULL_SETUP_CANCELLED = 'pull setup cancelled'

/** A pull under way: the checkouts it covers and every card that shows it. */
interface Run {
  tickets: Set<string>
  repos: TicketBasePullRepo[]
}

/** What a card's timers and the pointer on it have come to, while its pull is on show. */
interface CardHold {
  held: boolean
  /** Its time on show ran out with the pointer on the card: it goes when the pointer does. */
  overdue: boolean
  timers: ReturnType<typeof setTimeout>[]
}

/** Pulls under way, by the checkouts they pull: a second ticket of the project joins the first's. */
const runs = new Map<string, Run>()
const holds = new Map<string, CardHold>()
/** Tickets whose checkouts are being looked up: a second click meanwhile starts nothing. */
const resolving = new Set<string>()

const runKeyOf = (targets: readonly PullTarget[]): string =>
  targets
    .map((target) => target.worktreePath)
    .sort()
    .join('\0')

function show(ticketKey: string, pull: TicketBasePull | null): void {
  useTicketBasePullStore.setState((state) => {
    const pulls = { ...state.pulls }
    if (pull) pulls[ticketKey] = pull
    else delete pulls[ticketKey]
    return { pulls }
  })
}

function clearTimers(ticketKey: string): void {
  const hold = holds.get(ticketKey)
  if (!hold) return
  hold.timers.forEach(clearTimeout)
  hold.timers = []
}

/** A card starts showing a pull: whatever it showed of an earlier one is over. */
function beginHold(ticketKey: string, held: boolean): void {
  clearTimers(ticketKey)
  holds.set(ticketKey, { held, overdue: false, timers: [] })
}

function publish(run: Run, phase: 'pulling' | 'done'): void {
  for (const ticketKey of run.tickets) show(ticketKey, { phase, repos: run.repos })
}

/** Close the band, then forget the pull. */
function leave(ticketKey: string): void {
  clearTimers(ticketKey)
  const pull = useTicketBasePullStore.getState().pulls[ticketKey]
  const hold = holds.get(ticketKey)
  if (!pull || !hold) return
  show(ticketKey, { ...pull, phase: 'leaving' })
  hold.timers.push(
    setTimeout(() => {
      holds.delete(ticketKey)
      show(ticketKey, null)
    }, TICKET_BASE_PULL_LEAVE_MS)
  )
}

function holdMsOf(repos: readonly TicketBasePullRepo[]): number {
  if (repos.some((repo) => repo.status === 'failed')) return TICKET_BASE_PULL_HOLD_MS.failed
  // A repository that was left out takes as long to read as one that got something
  return repos.some((repo) => repo.status === 'updated' || repo.status === 'no-upstream')
    ? TICKET_BASE_PULL_HOLD_MS.updated
    : TICKET_BASE_PULL_HOLD_MS.upToDate
}

/** The result is up: it goes when its time is over, or once the pointer has left the card. */
function settle(ticketKey: string, holdMs: number): void {
  const hold = holds.get(ticketKey)
  if (!hold) return
  hold.timers.push(
    setTimeout(() => {
      if (hold.held) hold.overdue = true
      else leave(ticketKey)
    }, holdMs),
    setTimeout(() => leave(ticketKey), TICKET_BASE_PULL_MAX_HOLD_MS)
  )
}

/**
 * The pointer came onto the card of a ticket, or left it. A result on show stays while the
 * pointer is on its card, so it is not taken away from someone reading it. Nothing happens for
 * a card that shows no pull.
 */
export function holdTicketBasePull(ticketKey: string, held: boolean): void {
  const hold = holds.get(ticketKey)
  if (!hold) return
  hold.held = held
  if (held || !hold.overdue) return
  hold.overdue = false
  hold.timers.push(
    setTimeout(() => {
      // Back on the card before it went: it stays again
      if (hold.held) hold.overdue = true
      else leave(ticketKey)
    }, TICKET_BASE_PULL_RELEASE_MS)
  )
}

type PullOutcome = Pick<
  TicketBasePullRepo,
  'status' | 'branch' | 'commits' | 'fileCount' | 'insertions' | 'deletions' | 'error'
>

async function pullOne(target: PullTarget): Promise<PullOutcome> {
  let branch = target.branch
  try {
    // A branch without an upstream has nothing to pull from: say that, in place of git's page
    // of hints ("Pull all" leaves such a member out for the same reason)
    await useGitStore.getState().loadBranchInfo(target.worktreePath)
    const info = useGitStore.getState().branchInfoByWorktree.get(target.worktreePath)
    // The checkout says which branch it is on better than the row that was read a while ago
    if (info?.name) branch = info.name
    if (info && !info.tracking) return { status: 'no-upstream', branch }

    const result = await useGitStore.getState().pull(target.worktreePath)
    if (!result.success) {
      return {
        status: 'failed',
        branch,
        // Left at the pull-setup dialog
        error: result.cancelled ? PULL_SETUP_CANCELLED : result.error || 'Failed to pull'
      }
    }
    const { summary } = result
    if (summary && (summary.commits > 0 || summary.fileCount > 0)) {
      return {
        status: 'updated',
        branch,
        commits: summary.commits,
        fileCount: summary.fileCount,
        insertions: summary.insertions,
        deletions: summary.deletions
      }
    }
    // An answer without a summary (an older version) can still say that it moved the branch
    return { status: result.updated === true ? 'updated' : 'up-to-date', branch }
  } catch (error) {
    return {
      status: 'failed',
      branch,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

/** A pull started elsewhere (the shortcut, a button, "Pull all") holds git. */
function pullBusyElsewhere(): boolean {
  if (useGitStore.getState().isPulling) return true
  const busy = useConnectionGitBusyStore.getState()
  return busy.pull || busy.push
}

function toastFailures(repos: readonly TicketBasePullRepo[]): void {
  // The user left the pull-setup dialog themselves: that one needs no telling
  const failed = repos.filter(
    (repo) => repo.status === 'failed' && repo.error !== PULL_SETUP_CANCELLED
  )
  if (failed.length === 0) return
  if (repos.length === 1) {
    toast.error(`Could not pull ${failed[0].branch || failed[0].name}`, {
      description: failed[0].error
    })
    return
  }
  toast.error(`Pull failed for ${failed.length} of ${repos.length} repos`, {
    description: failed.map((repo) => `${repo.name}: ${repo.error || 'unknown error'}`).join('\n')
  })
}

/**
 * Pull the base branch of the ticket's project and show how it goes on the ticket's card.
 *
 * A second ask for a ticket whose pull is running changes nothing, and a ticket whose
 * checkouts another ticket is already pulling joins that pull: both cards show the one pull.
 * A pull that fails is said on the card and, with git's answer, in a toast: the card has no
 * room for it.
 */
export async function pullTicketBase(source: TicketBasePullSource): Promise<void> {
  const { ticketKey } = source
  if (resolving.has(ticketKey)) return
  if (useTicketBasePullStore.getState().pulls[ticketKey]?.phase === 'pulling') return

  resolving.add(ticketKey)
  let targets: PullTarget[]
  try {
    targets = await resolveTicketBasePullTargets(source)
  } catch {
    targets = []
  } finally {
    resolving.delete(ticketKey)
  }
  if (targets.length === 0) {
    toast.error('This ticket has no base branch to pull')
    return
  }

  const runKey = runKeyOf(targets)
  const running = runs.get(runKey)
  if (running) {
    beginHold(ticketKey, source.held === true)
    running.tickets.add(ticketKey)
    show(ticketKey, { phase: 'pulling', repos: running.repos })
    return
  }
  if (pullBusyElsewhere()) {
    toast.info('A pull is already running')
    return
  }

  const run: Run = {
    tickets: new Set([ticketKey]),
    repos: targets.map((target) => ({ ...target, status: 'pulling' }))
  }
  runs.set(runKey, run)
  beginHold(ticketKey, source.held === true)
  publish(run, 'pulling')

  // Several repositories are a "Pull all": its button spins and holds for as long
  const several = targets.length > 1
  if (several) setConnectionGitBusy('pull', true)
  try {
    // Each lane takes the next repository nobody has started, until none is left
    let next = 0
    const lane = async (): Promise<void> => {
      while (next < targets.length) {
        const index = next++
        const outcome = await pullOne(targets[index])
        run.repos = run.repos.map((repo, i) => (i === index ? { ...repo, ...outcome } : repo))
        // The last answer is shown as the result, below
        if (run.repos.some((repo) => repo.status === 'pulling')) publish(run, 'pulling')
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(TICKET_BASE_PULL_CONCURRENCY, targets.length) }, () => lane())
    )
  } finally {
    if (several) setConnectionGitBusy('pull', false)
    runs.delete(runKey)
  }

  publish(run, 'done')
  const holdMs = holdMsOf(run.repos)
  for (const key of run.tickets) settle(key, holdMs)
  toastFailures(run.repos)
}

/** Forget every pull and timer. For tests. */
export function resetTicketBasePullsForTests(): void {
  for (const ticketKey of holds.keys()) clearTimers(ticketKey)
  holds.clear()
  runs.clear()
  resolving.clear()
  useTicketBasePullStore.setState({ pulls: {} })
}
