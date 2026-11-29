/** How long an entry stays in the inbox after it was read. Unread entries stay until seen. */
export const READ_NOTIFICATION_TTL_MS = 60 * 60 * 1000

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
}
