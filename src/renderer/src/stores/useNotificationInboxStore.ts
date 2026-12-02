import { create } from 'zustand'
import { notificationsApi } from '@/api/notifications-api'
import {
  READ_NOTIFICATION_TTL_MS,
  UNREAD_COMPLETED_TTL_MS,
  type AppNotification,
  type NotificationReadScope
} from '@shared/notification-inbox'

/** Inbox rows kept in memory (the server caps history at the same number). */
const INBOX_LIMIT = 500

interface NotificationInboxState {
  items: AppNotification[]
  loaded: boolean
  /** The bell's popover is open. */
  panelOpen: boolean
  load: () => Promise<void>
  setPanelOpen: (open: boolean) => void
  /** Read (`read: true`) or mark unread (`read: false`) one notification. */
  setRead: (id: string, read: boolean) => Promise<void>
  markAllRead: () => Promise<void>
  /** Mark every unread entry about this session read. No request when there is none. */
  markSessionRead: (sessionId: string) => Promise<void>
  /**
   * Mark every unread entry about this session, connection or worktree read (the user entered
   * it). No request when there is none.
   */
  markScopeRead: (scope: NotificationReadScope) => Promise<void>
  /** Delete every entry about this session (the user sent it a new prompt). */
  removeForSession: (sessionId: string) => Promise<void>
  /**
   * Drop entries read more than READ_NOTIFICATION_TTL_MS ago and unread "completed" entries
   * older than UNREAD_COMPLETED_TTL_MS (the server deletes them too).
   */
  dropExpired: (now?: number) => void
  remove: (id: string) => Promise<void>
  clear: () => Promise<void>
}

/** Whether an entry is about something in `scope`. */
export function inScope(item: AppNotification, scope: NotificationReadScope): boolean {
  return (
    (!!scope.sessionId && item.session_id === scope.sessionId) ||
    (!!scope.connectionId && item.connection_id === scope.connectionId) ||
    (!!scope.worktreeId && item.worktree_id === scope.worktreeId)
  )
}

export const selectUnreadCount = (state: Pick<NotificationInboxState, 'items'>): number =>
  state.items.reduce((count, item) => (item.read_at === null ? count + 1 : count), 0)

export const useNotificationInboxStore = create<NotificationInboxState>()((set, get) => ({
  items: [],
  loaded: false,
  panelOpen: false,

  load: async () => {
    try {
      const items = await notificationsApi.list(INBOX_LIMIT)
      set({ items, loaded: true })
    } catch {
      // Keep whatever is shown; the next change event retries.
      set({ loaded: true })
    }
  },

  setPanelOpen: (open) => set({ panelOpen: open }),

  setRead: async (id, read) => {
    const previous = get().items
    const readAt = read ? new Date().toISOString() : null
    // Optimistic: the bell badge must respond instantly.
    set({ items: previous.map((item) => (item.id === id ? { ...item, read_at: readAt } : item)) })
    try {
      await notificationsApi.setRead(id, read)
    } catch {
      set({ items: previous })
    }
  },

  markAllRead: async () => {
    const previous = get().items
    const readAt = new Date().toISOString()
    set({
      items: previous.map((item) => (item.read_at === null ? { ...item, read_at: readAt } : item))
    })
    try {
      await notificationsApi.markAllRead()
    } catch {
      set({ items: previous })
    }
  },

  markSessionRead: async (sessionId) => {
    const previous = get().items
    if (!previous.some((item) => item.session_id === sessionId && item.read_at === null)) return
    const readAt = new Date().toISOString()
    set({
      items: previous.map((item) =>
        item.session_id === sessionId && item.read_at === null ? { ...item, read_at: readAt } : item
      )
    })
    // No rollback on failure: restoring the unread entries would change the inbox, which marks
    // the on-screen session read again right away, in a loop. They come back unread from the
    // server on the next load and get one more try then.
    await notificationsApi.markSessionRead(sessionId).catch(() => {})
  },

  markScopeRead: async (scope) => {
    const previous = get().items
    if (!previous.some((item) => item.read_at === null && inScope(item, scope))) return
    const readAt = new Date().toISOString()
    set({
      items: previous.map((item) =>
        item.read_at === null && inScope(item, scope) ? { ...item, read_at: readAt } : item
      )
    })
    // No rollback on failure, for the same reason as markSessionRead.
    await notificationsApi.markScopeRead(scope).catch(() => {})
  },

  dropExpired: (now = Date.now()) => {
    const items = get().items
    const kept = items.filter((item) =>
      item.read_at === null
        ? item.kind !== 'session_completed' ||
          now - Date.parse(item.created_at) < UNREAD_COMPLETED_TTL_MS
        : now - Date.parse(item.read_at) < READ_NOTIFICATION_TTL_MS
    )
    if (kept.length !== items.length) set({ items: kept })
  },

  removeForSession: async (sessionId) => {
    const previous = get().items
    if (previous.some((item) => item.session_id === sessionId)) {
      set({ items: previous.filter((item) => item.session_id !== sessionId) })
    }
    // Always ask the server, even with nothing on screen: the inbox may not have loaded yet.
    // It announces a change only when it deleted something. No rollback: the entries come back
    // on the next load if this failed.
    await notificationsApi.deleteForSession(sessionId).catch(() => {})
  },

  remove: async (id) => {
    const previous = get().items
    set({ items: previous.filter((item) => item.id !== id) })
    try {
      await notificationsApi.delete(id)
    } catch {
      set({ items: previous })
    }
  },

  clear: async () => {
    const previous = get().items
    set({ items: [] })
    try {
      await notificationsApi.clear()
    } catch {
      set({ items: previous })
    }
  }
}))
