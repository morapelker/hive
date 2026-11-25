// The "Sort order" setting (Settings › General, on by default): an In Progress column sorted by
// latest transition lists the tickets that wait on an answer from the user first, above every
// other ticket — the orchestrators included. Nothing is stored: a ticket is lifted while its
// session waits and falls back to where the column's sort puts it once it was answered.
import { useMemo } from 'react'
import type { KanbanTicket } from '../../../../main/db/types'
import { NEEDS_YOU_STATUSES } from '@/components/document-flow/useTicketSessionState'
import { useQuestionStore } from '@/stores/useQuestionStore'
import { useWorktreeStatusStore } from '@/stores/useWorktreeStatusStore'

const SEPARATOR = '\n'

/**
 * Whether the ticket's session waits on an answer from the user: a pending question, or a
 * status that waits on them (a question, a permission, a command approval). `sessions` holds the
 * ids of the sessions that wait right now.
 */
export function ticketNeedsAnswer(
  ticket: KanbanTicket,
  sessions: ReadonlySet<string>
): boolean {
  const sessionId = ticket.current_session_id
  return !!sessionId && sessions.has(sessionId)
}

/**
 * Moves the tickets that need an answer to the top of a column. The order within each group is
 * the column's own, so a ticket returns to its place once it no longer needs one.
 */
export function liftTicketsNeedingAnswer<T>(
  tickets: ReadonlyArray<T>,
  needsAnswer: (ticket: T) => boolean
): T[] {
  const lifted: T[] = []
  const rest: T[] = []
  for (const ticket of tickets) (needsAnswer(ticket) ? lifted : rest).push(ticket)
  return [...lifted, ...rest]
}

const toSet = (joined: string): ReadonlySet<string> =>
  new Set(joined ? joined.split(SEPARATOR) : [])

/**
 * The sessions that wait on an answer, from the stores the cards read. Each selector returns
 * one sorted string, so the board re-renders when a session starts or stops waiting and not on
 * every other status change. Off (`enabled` false) it reads nothing.
 */
export function useSessionsNeedingAnswer(enabled: boolean): ReadonlySet<string> {
  const withQuestion = useQuestionStore((state) => {
    if (!enabled) return ''
    const ids: string[] = []
    for (const [sessionId, questions] of state.pendingBySession) {
      if (questions.length > 0) ids.push(sessionId)
    }
    return ids.sort().join(SEPARATOR)
  })
  const withStatus = useWorktreeStatusStore((state) => {
    if (!enabled) return ''
    const ids: string[] = []
    for (const sessionId of Object.keys(state.sessionStatuses)) {
      const status = state.sessionStatuses[sessionId]?.status
      if (status && NEEDS_YOU_STATUSES.has(status)) ids.push(sessionId)
    }
    return ids.sort().join(SEPARATOR)
  })
  return useMemo(
    () => new Set([...toSet(withQuestion), ...toSet(withStatus)]),
    [withQuestion, withStatus]
  )
}
