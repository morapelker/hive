/** How long an entry stays in the inbox after it was read. Unread entries stay until seen. */
export const READ_NOTIFICATION_TTL_MS = 60 * 60 * 1000

/**
 * An unread "completed" entry is dropped this long after it was created: it no longer needs
 * anything from the user. Entries where an agent waits on the user (question, permission, …)
 * stay until read.
 */
export const UNREAD_COMPLETED_TTL_MS = 24 * 60 * 60 * 1000

/** Server event published after any change to the in-app notification inbox. */
export const NOTIFICATIONS_CHANGED_CHANNEL = 'notifications:changed'

/** What happened. `info` is for notices that are not tied to an agent session. */
export type NotificationKind =
  | 'session_completed'
  | 'question'
  | 'permission'
  | 'command_approval'
  | 'plan_ready'
  | 'info'

export interface AppNotification {
  id: string
  kind: NotificationKind
  title: string
  body: string
  project_id: string | null
  worktree_id: string | null
  session_id: string | null
  /** The connection the session is in. The inbox keeps one entry per connection. */
  connection_id: string | null
  created_at: string
  /** ISO timestamp the user read it, or null while unread. */
  read_at: string | null
}

export interface AppNotificationCreate {
  id?: string
  kind: NotificationKind
  title: string
  body: string
  project_id?: string | null
  worktree_id?: string | null
  session_id?: string | null
  /** Set for a chat in a connection: the new entry replaces the connection's older ones. */
  connection_id?: string | null
}

/** What the user is looking at: entering it marks its unread entries read. */
export interface NotificationReadScope {
  sessionId?: string | null
  connectionId?: string | null
  worktreeId?: string | null
}
