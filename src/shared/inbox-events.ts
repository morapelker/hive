import type { AppNotificationCreate, NotificationKind } from './notification-inbox'
import type { SessionStatusType } from './types/session-status'

/**
 * Which inbox entry a change of an agent session's status produces, and what it says. Shared
 * by the desktop window (which records entries for sessions on this computer) and by a Hive
 * server running on its own (which records them for its sessions when no window is watching).
 */

export interface InboxEventContext {
  /** The entry's title: the project's name, or the connection's for a chat in a connection. */
  projectName: string
  sessionName: string
  projectId: string | null
  worktreeId: string | null
  sessionId: string
  connectionId?: string | null
}

const WORKING_STATUSES: ReadonlySet<SessionStatusType> = new Set(['working', 'planning'])

/**
 * Which inbox entry (if any) a session status change produces.
 *
 * - "Done" only counts when the session was actually busy before: a status replayed on startup
 *   or a session that merely became unread must not notify.
 * - Blocking states (question / permission / command approval / plan ready) always count.
 * - Nothing is produced when the status did not change.
 */
export function inboxKindForTransition(
  previous: SessionStatusType | null,
  next: SessionStatusType | null
): NotificationKind | null {
  if (next === null || next === previous) return null
  switch (next) {
    case 'completed':
      return previous !== null && WORKING_STATUSES.has(previous) ? 'session_completed' : null
    case 'answering':
      return 'question'
    case 'permission':
      return 'permission'
    case 'command_approval':
      return 'command_approval'
    case 'plan_ready':
      return 'plan_ready'
    default:
      return null
  }
}

export function inboxBody(kind: NotificationKind, sessionName: string): string {
  switch (kind) {
    case 'session_completed':
      return `"${sessionName}" completed`
    case 'question':
      return `"${sessionName}" needs your answer`
    case 'permission':
      return `"${sessionName}" needs your permission`
    case 'command_approval':
      return `"${sessionName}" needs command approval`
    case 'plan_ready':
      return `"${sessionName}" has a plan ready`
    case 'info':
      return sessionName
  }
}

export function buildInboxNotification(
  kind: NotificationKind,
  context: InboxEventContext
): AppNotificationCreate {
  return {
    kind,
    title: context.projectName,
    body: inboxBody(kind, context.sessionName),
    project_id: context.projectId,
    worktree_id: context.worktreeId,
    session_id: context.sessionId,
    connection_id: context.connectionId ?? null
  }
}
