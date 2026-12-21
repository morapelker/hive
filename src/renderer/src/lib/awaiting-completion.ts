import type { SessionStatusEntry } from '@/stores/useWorktreeStatusStore'

/**
 * What the hourglass on an in-progress ticket says: the ticket's Claude CLI session stopped
 * without a detected completion (see `awaiting_completion` on the ticket), and this is what
 * it waits for, or why nothing says it finished.
 *
 * The card's badges count background shells, monitors and subagents only. A scheduled wake-up
 * has no badge, so without these words a ticket that waits for one shows an hourglass and
 * nothing running.
 */
export interface AwaitingCompletionNote {
  /** The hover text. */
  title: string
  /** Shown beside the hourglass when one thing says it all: the time of the wake-up. */
  label: string | null
}

type AwaitingEntry = Pick<
  SessionStatusEntry,
  | 'completion'
  | 'reason'
  | 'pendingTasks'
  | 'pendingMonitors'
  | 'pendingWakeups'
  | 'nextWakeupAt'
  | 'monitors'
>

const MOVE_IT = 'or move the ticket yourself'

/** Where the session's status does not say how the turn ended. */
const UNKNOWN_TITLE =
  'Still waiting: the agent stopped without finishing (a subagent, workflow, monitor or scheduled wake-up may be pending)'

const clockTime = (ms: number): string => {
  const date = new Date(ms)
  const pad = (part: number): string => String(part).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const counted = (count: number, one: string, many: string): string =>
  count === 1 ? one : `${count} ${many}`

function joinParts(parts: string[]): string {
  if (parts.length <= 1) return parts.join('')
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
}

function describePaused(entry: AwaitingEntry): AwaitingCompletionNote {
  const monitors = entry.pendingMonitors ?? 0
  const agents = Math.max(0, (entry.pendingTasks ?? 0) - monitors)
  const wakeups = entry.pendingWakeups ?? 0
  const parts: string[] = []
  if (agents > 0) parts.push(counted(agents, 'a background agent', 'background agents'))
  if (monitors > 0) {
    const watched = (entry.monitors ?? []).filter(Boolean)
    const names = watched.length > 0 ? ` (${watched.join(' · ')})` : ''
    parts.push(`${counted(monitors, 'a monitor', 'monitors')}${names}`)
  }
  let label: string | null = null
  if (wakeups > 0) {
    const at = entry.nextWakeupAt
    const what = counted(wakeups, 'a scheduled wake-up', 'scheduled wake-ups')
    if (at === undefined) parts.push(what)
    else if (wakeups === 1) parts.push(`${what} at ${clockTime(at)}`)
    else parts.push(`${what}, the next at ${clockTime(at)}`)
    // The time alone says it all only when nothing else holds the turn. It stays on the card
    // once it has passed: a wake-up that did not fire is then plain to see.
    if (at !== undefined && parts.length === 1) label = clockTime(at)
  }
  if (parts.length === 0) {
    return {
      title: 'Still waiting: the agent paused for background work and will be woken again',
      label
    }
  }
  return {
    title: `Still waiting: the agent paused and will be woken by ${joinParts(parts)}`,
    label
  }
}

/**
 * The note for a ticket's hourglass.
 *
 * @param entry the session's status entry; null when this app has none for it (nothing was
 *   heard from the session since the app started).
 */
export function describeAwaitingCompletion(entry: AwaitingEntry | null): AwaitingCompletionNote {
  if (entry === null) {
    return {
      title: `The agent stopped without saying it finished, and the app has not heard from its session since it started. Open the session to continue, ${MOVE_IT}`,
      label: null
    }
  }
  if (entry.completion === 'waiting') return describePaused(entry)
  if (entry.completion === 'none') {
    if (entry.reason === 'user_interrupt') {
      return {
        title: `The turn was stopped before the agent finished. Send the session a prompt to continue, ${MOVE_IT}`,
        label: null
      }
    }
    if (entry.reason === 'pty_exit') {
      return {
        title: `The agent's process ended before it finished. Open the session to resume it, ${MOVE_IT}`,
        label: null
      }
    }
    return {
      title: `The agent's last turn ended without a completion message. Send the session a prompt to continue, ${MOVE_IT}`,
      label: null
    }
  }
  return { title: UNKNOWN_TITLE, label: null }
}
