// src/renderer/src/lib/followup-shortcuts.ts

/**
 * Follow-up shortcuts: saved prompts shown as coloured buttons at the bottom of a ticket's
 * review dialog. One click sends the prompt to the ticket's agent as a follow-up and closes
 * the dialog ("Production" → "commit and merge to main, then push…").
 *
 * They live in the settings blob (`followupShortcuts`), so they are the same in every project
 * and window of this install. This file stays free of store imports: the settings store reads
 * its types.
 */

import { isTicketLabelColor, type TicketLabelColor } from '@shared/lib/ticket-labels'

export interface FollowupShortcut {
  id: string
  /** What the button says. */
  title: string
  /** The button's colour: the ticket-label palette. */
  color: TicketLabelColor
  /** What is sent to the agent. */
  prompt: string
}

export type FollowupShortcutDraft = Omit<FollowupShortcut, 'id'>

/** Longest title, in characters: it has to fit a button in a 480px sidebar. */
export const FOLLOWUP_SHORTCUT_TITLE_MAX = 28

export const FOLLOWUP_SHORTCUT_PROMPT_MAX = 8000

export const FOLLOWUP_SHORTCUTS_MAX = 30

export const FOLLOWUP_SHORTCUT_DEFAULT_COLOR: TicketLabelColor = 'blue'

/** Trimmed, inner whitespace collapsed to one space, cut to the longest title. */
export function normalizeFollowupShortcutTitle(value: string): string {
  return Array.from(value.replace(/\s+/g, ' ').trim())
    .slice(0, FOLLOWUP_SHORTCUT_TITLE_MAX)
    .join('')
}

/** Trimmed (the lines inside stay as typed) and cut to the longest prompt. */
export function normalizeFollowupShortcutPrompt(value: string): string {
  return value.trim().slice(0, FOLLOWUP_SHORTCUT_PROMPT_MAX)
}

/**
 * The stored list as shortcuts that can be drawn and sent. The blob is whatever the last
 * build (or another one) wrote: an entry without an id, a title or a prompt is dropped, an
 * unknown colour becomes the default, a repeated id keeps its first entry.
 */
export function sanitizeFollowupShortcuts(value: unknown): FollowupShortcut[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const shortcuts: FollowupShortcut[] = []
  for (const entry of value) {
    if (shortcuts.length >= FOLLOWUP_SHORTCUTS_MAX) break
    if (!entry || typeof entry !== 'object') continue
    const { id, title, color, prompt } = entry as Record<string, unknown>
    if (typeof id !== 'string' || id.length === 0 || seen.has(id)) continue
    if (typeof title !== 'string' || typeof prompt !== 'string') continue
    const normalizedTitle = normalizeFollowupShortcutTitle(title)
    const normalizedPrompt = normalizeFollowupShortcutPrompt(prompt)
    if (normalizedTitle.length === 0 || normalizedPrompt.length === 0) continue
    seen.add(id)
    shortcuts.push({
      id,
      title: normalizedTitle,
      color: isTicketLabelColor(color) ? color : FOLLOWUP_SHORTCUT_DEFAULT_COLOR,
      prompt: normalizedPrompt
    })
  }
  return shortcuts
}

/**
 * The colour a new shortcut starts with: the palette colour the saved ones use least (gray
 * last), so the buttons tell apart at a glance without the person picking colours.
 */
export function nextFollowupShortcutColor(
  shortcuts: ReadonlyArray<Pick<FollowupShortcut, 'color'>>
): TicketLabelColor {
  const order: TicketLabelColor[] = [
    'blue',
    'green',
    'purple',
    'orange',
    'teal',
    'pink',
    'red',
    'yellow',
    'gray'
  ]
  let best = order[0]
  let bestCount = Number.POSITIVE_INFINITY
  for (const color of order) {
    const count = shortcuts.filter((s) => s.color === color).length
    if (count < bestCount) {
      best = color
      bestCount = count
    }
  }
  return best
}

/**
 * The button colours, per theme. Every class is a literal so Tailwind sees it. The tints and
 * text tones are the ticket-label chip's (readable in both themes); a button also answers to
 * the pointer, so each has a stronger tint on hover.
 */
const BUTTON_COLOR_CLASS: Record<TicketLabelColor, string> = {
  gray: 'border-neutral-500/35 bg-neutral-500/12 text-neutral-700 hover:bg-neutral-500/22 dark:border-neutral-400/35 dark:bg-neutral-400/16 dark:text-neutral-300 dark:hover:bg-neutral-400/26',
  red: 'border-red-500/35 bg-red-500/12 text-red-700 hover:bg-red-500/22 dark:bg-red-500/16 dark:text-red-400 dark:hover:bg-red-500/26',
  orange:
    'border-orange-500/35 bg-orange-500/12 text-orange-700 hover:bg-orange-500/22 dark:bg-orange-500/16 dark:text-orange-400 dark:hover:bg-orange-500/26',
  yellow:
    'border-yellow-500/55 bg-yellow-400/35 text-yellow-900 hover:bg-yellow-400/50 dark:border-yellow-500/35 dark:bg-yellow-500/16 dark:text-yellow-400 dark:hover:bg-yellow-500/26',
  green:
    'border-green-500/35 bg-green-500/12 text-green-800 hover:bg-green-500/22 dark:bg-green-500/16 dark:text-green-400 dark:hover:bg-green-500/26',
  teal: 'border-teal-500/35 bg-teal-500/12 text-teal-700 hover:bg-teal-500/22 dark:bg-teal-500/16 dark:text-teal-400 dark:hover:bg-teal-500/26',
  blue: 'border-blue-500/35 bg-blue-500/12 text-blue-700 hover:bg-blue-500/22 dark:bg-blue-500/16 dark:text-blue-400 dark:hover:bg-blue-500/26',
  purple:
    'border-purple-500/35 bg-purple-500/12 text-purple-700 hover:bg-purple-500/22 dark:bg-purple-500/16 dark:text-purple-400 dark:hover:bg-purple-500/26',
  pink: 'border-pink-500/35 bg-pink-500/12 text-pink-700 hover:bg-pink-500/22 dark:bg-pink-500/16 dark:text-pink-400 dark:hover:bg-pink-500/26'
}

export function followupShortcutButtonColorClass(color: TicketLabelColor): string {
  return BUTTON_COLOR_CLASS[color]
}
