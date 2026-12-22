// src/shared/lib/ticket-shortcut-tag.ts

/**
 * The tag of the follow-up shortcut last sent to a ticket's session: the shortcut's title on its
 * colour, drawn on the kanban card the way the shortcut's button is drawn in the ticket's dialog
 * ("Production"). It says what the ticket was last told to do, from the click until another
 * prompt goes to that session — so it is still there when the work is done and the ticket waits
 * in Review.
 *
 * A snapshot: it keeps the title and colour the shortcut had when it was sent, whatever happens
 * to the shortcut afterwards. Display-only, like a ticket's labels: it MUST NOT reach any LLM
 * prompt, the markdown card file (agents read it) or the autocomplete corpus.
 *
 * Stored as JSON in kanban_tickets.shortcut_tag and, on a markdown board, in
 * markdown_kanban_card_state.shortcut_tag. Shared by the main process, the server child and the
 * renderer, so this file must stay free of node- and DOM-only imports.
 */

import { isTicketLabelColorToken } from './ticket-labels'

/** Longest title kept, in characters: generous, the shortcut's own limit is shorter. */
export const TICKET_SHORTCUT_TAG_TITLE_MAX = 64

export interface TicketShortcutTag {
  /** The shortcut's title as typed (normalised). */
  title: string
  /** A TicketLabelColor; an unknown token (from a newer build) is kept and drawn as gray. */
  color: string
  /**
   * True from the send until the ticket next changes column: the turn the shortcut started is
   * still running, so a prompt its session reports is the shortcut's own (the send is reported
   * more than once: by the dialog, by the delivery and, for a CLI session, by the CLI's own
   * prompt hook). Once the ticket has moved (to Review when the turn ends, or anywhere by
   * hand), the next prompt is another one and takes the tag away.
   */
  in_flight: boolean
}

function normalizeTitle(value: string): string {
  return Array.from(value.replace(/\s+/g, ' ').trim())
    .slice(0, TICKET_SHORTCUT_TAG_TITLE_MAX)
    .join('')
}

/**
 * Tolerant reader: accepts the stored JSON string, an already-parsed object, null or anything
 * else, and never throws. Null when there is no usable tag. Used on read AND on write.
 */
export function parseTicketShortcutTag(value: unknown): TicketShortcutTag | null {
  let parsed: unknown = value
  if (typeof value === 'string') {
    if (value.trim() === '') return null
    try {
      parsed = JSON.parse(value)
    } catch {
      return null
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const { title, color, in_flight } = parsed as Record<string, unknown>
  if (typeof title !== 'string') return null
  const normalized = normalizeTitle(title)
  if (normalized.length === 0) return null
  return {
    title: normalized,
    color: isTicketLabelColorToken(color) ? color : 'gray',
    in_flight: in_flight === true
  }
}

/** The tag of a shortcut that is being sent now. */
export function makeTicketShortcutTag(shortcut: {
  title: string
  color: string
}): TicketShortcutTag | null {
  return parseTicketShortcutTag({ title: shortcut.title, color: shortcut.color, in_flight: true })
}

/** The tag of a ticket; null for none. */
export function ticketShortcutTagOf(ticket: {
  shortcut_tag?: TicketShortcutTag | null
}): TicketShortcutTag | null {
  return ticket.shortcut_tag ?? null
}

/**
 * A ticket's tag after the ticket changed column: the shortcut's own turn is behind it. Returns
 * the same value when there is nothing to change, so callers can skip the write.
 */
export function settleTicketShortcutTag<T extends TicketShortcutTag | null | undefined>(
  tag: T
): T | TicketShortcutTag {
  return tag && tag.in_flight ? { ...tag, in_flight: false } : tag
}

/**
 * Whether a prompt that went to the ticket's session takes the ticket's tag away: true for any
 * prompt but the shortcut's own. The shortcut's own is one that arrives while its turn still
 * runs, which is while the tag is in flight on a ticket that is In Progress and not paused (a
 * paused session waits to be woken: what the person sends it then is another prompt).
 */
export function isTicketShortcutTagEndedByPrompt(ticket: {
  column: string
  awaiting_completion?: boolean
  shortcut_tag?: TicketShortcutTag | null
}): boolean {
  const tag = ticket.shortcut_tag
  if (!tag) return false
  return !(tag.in_flight && ticket.column === 'in_progress' && !ticket.awaiting_completion)
}
