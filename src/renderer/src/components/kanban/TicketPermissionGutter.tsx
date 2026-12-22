import { ShieldAlert, SquareTerminal } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import type { TicketPermissionKind } from './ticket-permission'

const KIND = {
  permission: { Icon: ShieldAlert, heading: 'Permission needed' },
  command_approval: { Icon: SquareTerminal, heading: 'Command needs approval' }
} as const

interface TicketPermissionGutterProps {
  kind: TicketPermissionKind
  /** What is being asked ("edit · src/a.ts", "Bash · rm -rf dist"), when the app knows it. */
  detail?: string | null
  className?: string
}

/**
 * The amber gutter down the right edge of a ticket card whose session waits for the user to
 * allow something: a shield for a permission, a terminal prompt for a command approval.
 * It lies over the card's right border, so the card needs `relative` and 22px more padding
 * on the right. A click falls through to the card, which opens the ticket to answer.
 */
export function TicketPermissionGutter({
  kind,
  detail,
  className
}: TicketPermissionGutterProps): React.JSX.Element {
  const { Icon, heading } = KIND[kind]
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div
          data-testid="kanban-ticket-permission"
          data-kind={kind}
          role="status"
          aria-label={detail ? `${heading}: ${detail}` : heading}
          className={cn(
            'absolute -top-px -right-px -bottom-px flex w-[22px] items-center justify-center rounded-r-md',
            'border-l border-amber-500/35 bg-amber-500/[0.13] text-amber-700 dark:text-amber-500',
            className
          )}
        >
          <Icon className="ticket-permission-icon h-[13px] w-[13px]" strokeWidth={2.25} aria-hidden />
        </div>
      </TooltipTrigger>
      <TooltipContent side="left" sideOffset={6} className="max-w-[240px]">
        <span className="block">{heading}</span>
        {detail && (
          <span className="block break-all font-mono text-[10.5px] font-normal opacity-70">
            {detail}
          </span>
        )}
      </TooltipContent>
    </Tooltip>
  )
}
