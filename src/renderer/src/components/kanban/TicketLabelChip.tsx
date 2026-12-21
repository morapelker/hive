import { cn } from '@/lib/utils'
import { TICKET_LABEL_CHIP_BASE, ticketLabelChipColorClass } from '@/lib/ticket-label-colors'
import type { TicketLabel } from '@shared/lib/ticket-labels'
import type { TicketShortcutTag } from '@shared/lib/ticket-shortcut-tag'

interface TicketLabelChipProps {
  /** A ticket's label or a catalog entry: only the name and the colour are drawn. */
  label: Pick<TicketLabel, 'name' | 'color'>
  className?: string
  /** Faded: a label the open Labels menu still lists but the ticket no longer carries. */
  dimmed?: boolean
  /** Hover text; the name by default, so a truncated chip can still be read in full. */
  title?: string
}

/**
 * One ticket label as the board draws it: the name in capitals (CSS only — the text stays as
 * typed, so copying it, typeahead and screen readers get the real name) on its colour's tint.
 * The same chip is the card's, the menu row's and the dialogs' live preview, so what you pick
 * is exactly what the card shows. Never interactive on its own.
 */
export function TicketLabelChip({ label, className, dimmed, title }: TicketLabelChipProps) {
  return (
    <span
      data-testid="ticket-label-chip"
      title={title ?? label.name}
      className={cn(
        TICKET_LABEL_CHIP_BASE,
        ticketLabelChipColorClass(label.color),
        dimmed && 'opacity-60',
        className
      )}
    >
      <span className="truncate">{label.name}</span>
    </span>
  )
}

/**
 * Geometry and type of the shortcut tag: the follow-up shortcut's button at the size of a
 * card's chip. The title stays as typed in the button's weight, on the button's rounder
 * corners, which is what tells it from the labels beside it (capitals on square corners).
 */
const TICKET_SHORTCUT_TAG_BASE =
  'inline-flex h-[18px] max-w-full min-w-0 shrink-0 items-center rounded-md border px-1.5 text-[10px] font-medium leading-none whitespace-nowrap select-none'

interface TicketShortcutTagChipProps {
  /** Only the title and the colour are drawn. */
  tag: Pick<TicketShortcutTag, 'title' | 'color'>
  className?: string
}

/**
 * The follow-up shortcut last sent to the ticket's session, drawn as that shortcut's button is
 * in the ticket's dialog: its title on its colour (the button's tints are the label chip's).
 * Display-only, like a label.
 */
export function TicketShortcutTagChip({ tag, className }: TicketShortcutTagChipProps) {
  return (
    <span
      data-testid="ticket-shortcut-tag"
      data-color={tag.color}
      title={`Shortcut sent: ${tag.title}`}
      className={cn(TICKET_SHORTCUT_TAG_BASE, ticketLabelChipColorClass(tag.color), className)}
    >
      <span className="truncate">{tag.title}</span>
    </span>
  )
}

interface TicketLabelRowProps {
  labels: readonly TicketLabel[]
  /**
   * The follow-up shortcut last sent to the ticket's session, when no other prompt went to it
   * since: drawn ahead of the labels, so it sits in the same place on every card.
   */
  shortcutTag?: Pick<TicketShortcutTag, 'title' | 'color'> | null
  className?: string
}

/**
 * The card's label row: every label, in the ticket's order, wrapping onto more lines rather
 * than hiding any behind a "+N". Renders nothing for a ticket without labels (and without a
 * shortcut tag), so the card keeps no empty gap. The chips are display-only: the card stays
 * one click / drag target, and labels change only through the context menu (the path that can
 * undo an accidental removal).
 */
export function TicketLabelRow({ labels, shortcutTag, className }: TicketLabelRowProps) {
  if (labels.length === 0 && !shortcutTag) return null
  return (
    <div
      data-testid="ticket-labels"
      className={cn('mt-1.5 flex flex-wrap items-center gap-1', className)}
    >
      {shortcutTag && <TicketShortcutTagChip tag={shortcutTag} />}
      {labels.map((label) => (
        <TicketLabelChip key={label.id} label={label} />
      ))}
    </div>
  )
}
