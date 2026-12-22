import { Link as LinkIcon } from 'lucide-react'
import { cn, parseColorQuad } from '@/lib/utils'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { ticketPillClass } from './pill'

const MAX_TOOLTIP_ROWS = 8

interface TicketConnectionTagProps {
  /** The connection the ticket's session runs in. */
  connectionId: string
}

/**
 * Tag of a ticket whose session runs in a connection, on every board: the connection's color
 * dot (the one its sidebar row and session tabs carry), then the names of the projects it
 * connects ("api + web"), as the sidebar names a connection. Hovering names the connection and
 * lists each project with the branch the connection has it on. Renders nothing for a
 * connection the store does not know (deleted, or not loaded yet).
 */
export function TicketConnectionTag({
  connectionId
}: TicketConnectionTagProps): React.JSX.Element | null {
  // The store keeps a connection's object until that connection changes: a stable reference
  const connection = useConnectionStore(
    (state) => state.connections.find((c) => c.id === connectionId) ?? null
  )
  if (!connection) return null

  const members = connection.members ?? []
  const projectNames = [...new Set(members.map((m) => m.project_name))].join(' + ')
  const label = projectNames || connection.custom_name || connection.name || 'Connection'
  const shownMembers = members.slice(0, MAX_TOOLTIP_ROWS)
  const hiddenMembers = members.length - shownMembers.length

  return (
    // Its own provider, at the app's delay: the card is also rendered without the app's root
    // around it (its tests).
    <TooltipProvider delayDuration={350}>
      {/* Read-only legend: it never takes the pointer, so a click on it cannot bubble (through
          the React portal) into the ticket card the tag sits in. */}
      <Tooltip disableHoverableContent>
        <TooltipTrigger asChild>
          <span
            data-testid="kanban-ticket-connection"
            data-connection-id={connection.id}
            className={cn(ticketPillClass, 'max-w-[200px] cursor-help')}
          >
            {connection.color ? (
              <span
                data-testid="kanban-ticket-connection-dot"
                className="h-2.5 w-2.5 rounded-full shrink-0"
                style={{ backgroundColor: parseColorQuad(connection.color)[1] }}
                aria-hidden="true"
              />
            ) : (
              <LinkIcon className="h-2.5 w-2.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            )}
            <span className="truncate">{label}</span>
          </span>
        </TooltipTrigger>
        <TooltipContent
          className="pointer-events-none max-w-xs"
          data-testid="kanban-ticket-connection-tooltip"
        >
          <div className="flex flex-col gap-1 py-0.5 text-left">
            <span className="text-background/70">
              {connection.custom_name
                ? `Runs in the connection ${connection.custom_name}`
                : 'Runs in a connection'}
            </span>
            {shownMembers.map((member) => (
              <span key={member.id} className="flex min-w-0 items-baseline gap-1.5">
                <span className="min-w-0 truncate">{member.project_name}</span>
                {member.worktree_branch && (
                  <span className="min-w-0 truncate text-background/70">
                    {member.worktree_branch}
                  </span>
                )}
              </span>
            ))}
            {hiddenMembers > 0 && (
              <span className="text-background/70">and {hiddenMembers} more</span>
            )}
          </div>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
