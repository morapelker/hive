// "Sort order" (Settings › General): what counts as a ticket that needs an answer from the user,
// and how a column is reordered around those tickets.
import { describe, expect, it } from 'vitest'
import type { KanbanTicket } from '../../../../main/db/types'
import { liftTicketsNeedingAnswer, ticketNeedsAnswer } from './needs-answer-first'

const local = (id: string, sessionId: string | null = `session-${id}`): KanbanTicket =>
  ({ id, project_id: 'lp1', title: id, current_session_id: sessionId }) as KanbanTicket

const sessions = (ids: string[] = []): ReadonlySet<string> => new Set(ids)

describe('ticketNeedsAnswer', () => {
  it('is true for a ticket whose session waits on the user', () => {
    expect(ticketNeedsAnswer(local('a'), sessions(['session-a']))).toBe(true)
  })

  it('is false for a ticket whose session does not', () => {
    expect(ticketNeedsAnswer(local('a'), sessions(['session-b']))).toBe(false)
  })

  it('is false for a ticket with no session', () => {
    expect(ticketNeedsAnswer(local('a', null), sessions(['session-a']))).toBe(false)
  })
})

describe('liftTicketsNeedingAnswer', () => {
  const ids = (list: ReadonlyArray<{ id: string }>): string[] => list.map((t) => t.id)
  const column = [local('a'), local('b'), local('c'), local('d')]
  const waitingOn =
    (...waiting: string[]) =>
    (ticket: KanbanTicket): boolean =>
      waiting.includes(ticket.id)

  it('moves the tickets that need an answer to the top', () => {
    expect(ids(liftTicketsNeedingAnswer(column, waitingOn('c')))).toEqual(['c', 'a', 'b', 'd'])
  })

  it("keeps the column's order within each group", () => {
    expect(ids(liftTicketsNeedingAnswer(column, waitingOn('d', 'b')))).toEqual(['b', 'd', 'a', 'c'])
  })

  it('leaves the order alone when no ticket needs an answer', () => {
    expect(ids(liftTicketsNeedingAnswer(column, waitingOn()))).toEqual(['a', 'b', 'c', 'd'])
  })

  it('leaves the order alone when every ticket needs one', () => {
    expect(ids(liftTicketsNeedingAnswer(column, () => true))).toEqual(['a', 'b', 'c', 'd'])
  })

  it('does not change the list it was given', () => {
    const given = [...column]
    liftTicketsNeedingAnswer(given, waitingOn('d'))
    expect(ids(given)).toEqual(['a', 'b', 'c', 'd'])
  })
})
