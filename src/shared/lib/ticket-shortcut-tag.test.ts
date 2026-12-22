import { describe, expect, it } from 'vitest'
import {
  TICKET_SHORTCUT_TAG_TITLE_MAX,
  isTicketShortcutTagEndedByPrompt,
  makeTicketShortcutTag,
  parseTicketShortcutTag,
  settleTicketShortcutTag,
  ticketShortcutTagOf
} from './ticket-shortcut-tag'

describe('parseTicketShortcutTag', () => {
  it('reads the stored JSON and an already-parsed object', () => {
    const tag = { title: 'Production', color: 'green', in_flight: true }
    expect(parseTicketShortcutTag(JSON.stringify(tag))).toEqual(tag)
    expect(parseTicketShortcutTag(tag)).toEqual(tag)
  })

  it('is null for nothing stored and for anything that is not a tag', () => {
    for (const value of [null, undefined, '', '  ', 'not json', '[]', 7, [], {}, { title: 3 }]) {
      expect(parseTicketShortcutTag(value)).toBeNull()
    }
    expect(parseTicketShortcutTag({ title: '   ', color: 'red', in_flight: true })).toBeNull()
  })

  it('normalises the title and cuts it to the longest kept', () => {
    expect(parseTicketShortcutTag({ title: '  Ship \n it  ', color: 'red' })?.title).toBe('Ship it')
    const long = 'x'.repeat(TICKET_SHORTCUT_TAG_TITLE_MAX + 10)
    expect(parseTicketShortcutTag({ title: long, color: 'red' })?.title).toHaveLength(
      TICKET_SHORTCUT_TAG_TITLE_MAX
    )
  })

  it('keeps an unknown colour token, and draws a malformed one as gray', () => {
    expect(parseTicketShortcutTag({ title: 'A', color: 'magenta' })?.color).toBe('magenta')
    expect(parseTicketShortcutTag({ title: 'A', color: 'Not A Token' })?.color).toBe('gray')
    expect(parseTicketShortcutTag({ title: 'A' })?.color).toBe('gray')
  })

  it('is in flight only when the stored value says so', () => {
    expect(parseTicketShortcutTag({ title: 'A', color: 'red' })?.in_flight).toBe(false)
    expect(parseTicketShortcutTag({ title: 'A', color: 'red', in_flight: 1 })?.in_flight).toBe(
      false
    )
    expect(parseTicketShortcutTag({ title: 'A', color: 'red', in_flight: true })?.in_flight).toBe(
      true
    )
  })
})

describe('makeTicketShortcutTag', () => {
  it('is the shortcut as it is sent: its title and colour, in flight', () => {
    expect(makeTicketShortcutTag({ title: 'Production', color: 'green' })).toEqual({
      title: 'Production',
      color: 'green',
      in_flight: true
    })
  })

  it('is null for a shortcut without a title', () => {
    expect(makeTicketShortcutTag({ title: ' ', color: 'green' })).toBeNull()
  })
})

describe('ticketShortcutTagOf', () => {
  it('is null for a ticket without one, also a row that has no such key', () => {
    expect(ticketShortcutTagOf({})).toBeNull()
    expect(ticketShortcutTagOf({ shortcut_tag: null })).toBeNull()
  })
})

describe('settleTicketShortcutTag', () => {
  it('ends the flight and keeps the rest', () => {
    expect(settleTicketShortcutTag({ title: 'A', color: 'red', in_flight: true })).toEqual({
      title: 'A',
      color: 'red',
      in_flight: false
    })
  })

  it('returns the same value when there is nothing to settle', () => {
    const settled = { title: 'A', color: 'red', in_flight: false }
    expect(settleTicketShortcutTag(settled)).toBe(settled)
    expect(settleTicketShortcutTag(null)).toBeNull()
    expect(settleTicketShortcutTag(undefined)).toBeUndefined()
  })
})

describe('isTicketShortcutTagEndedByPrompt', () => {
  const inFlight = { title: 'A', color: 'red', in_flight: true }
  const settled = { title: 'A', color: 'red', in_flight: false }

  it('is false for a ticket without a tag', () => {
    expect(isTicketShortcutTagEndedByPrompt({ column: 'review' })).toBe(false)
    expect(isTicketShortcutTagEndedByPrompt({ column: 'review', shortcut_tag: null })).toBe(false)
  })

  it("keeps the tag for the shortcut's own prompt: in flight, in progress, not paused", () => {
    expect(
      isTicketShortcutTagEndedByPrompt({
        column: 'in_progress',
        awaiting_completion: false,
        shortcut_tag: inFlight
      })
    ).toBe(false)
  })

  it('ends the tag once the ticket has moved since the send', () => {
    for (const column of ['review', 'in_progress', 'merged', 'done', 'todo']) {
      expect(isTicketShortcutTagEndedByPrompt({ column, shortcut_tag: settled })).toBe(true)
    }
  })

  it('ends the tag for a prompt to a paused session', () => {
    expect(
      isTicketShortcutTagEndedByPrompt({
        column: 'in_progress',
        awaiting_completion: true,
        shortcut_tag: inFlight
      })
    ).toBe(true)
  })

  it('ends a tag left in flight on a ticket that is not in progress', () => {
    expect(isTicketShortcutTagEndedByPrompt({ column: 'review', shortcut_tag: inFlight })).toBe(
      true
    )
  })
})
