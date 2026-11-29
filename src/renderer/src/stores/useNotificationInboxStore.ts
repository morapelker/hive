import { create } from 'zustand'
import { notificationsApi } from '@/api/notifications-api'
import type { AppNotification } from '@shared/notification-inbox'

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
  remove: (id: string) => Promise<void>
  clear: () => Promise<void>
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
