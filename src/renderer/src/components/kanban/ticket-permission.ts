/** The session statuses that stop a ticket until the user allows or denies something. */
export type TicketPermissionKind = 'permission' | 'command_approval'

/** The permission kind a session status stands for, or null for any other status. */
export function ticketPermissionKindOf(
  status: string | null | undefined
): TicketPermissionKind | null {
  return status === 'permission' || status === 'command_approval' ? status : null
}
