import {
  NOTIFICATIONS_CHANGED_CHANNEL,
  type AppNotification,
  type AppNotificationCreate,
  type NotificationReadScope
} from '@shared/notification-inbox'
import { getRendererRpcClient } from './rpc-client'

export const notificationsApi = {
  list: async (limit?: number): Promise<AppNotification[]> =>
    getRendererRpcClient().request<AppNotification[]>(
      'notifications.list',
      limit === undefined ? {} : { limit }
    ),
  unreadCount: async (): Promise<number> =>
    getRendererRpcClient().request<number>('notifications.unreadCount', {}),
  create: async (data: AppNotificationCreate): Promise<AppNotification> =>
    getRendererRpcClient().request<AppNotification>('notifications.create', data),
  setRead: async (id: string, read: boolean): Promise<AppNotification | null> =>
    getRendererRpcClient().request<AppNotification | null>('notifications.setRead', { id, read }),
  markAllRead: async (): Promise<number> =>
    getRendererRpcClient().request<number>('notifications.markAllRead', {}),
  markSessionRead: async (sessionId: string): Promise<number> =>
    getRendererRpcClient().request<number>('notifications.markSessionRead', { sessionId }),
  markScopeRead: async (scope: NotificationReadScope): Promise<number> =>
    getRendererRpcClient().request<number>('notifications.markScopeRead', scope),
  deleteForSession: async (sessionId: string): Promise<number> =>
    getRendererRpcClient().request<number>('notifications.deleteForSession', { sessionId }),
  delete: async (id: string): Promise<boolean> =>
    getRendererRpcClient().request<boolean>('notifications.delete', { id }),
  clear: async (): Promise<number> =>
    getRendererRpcClient().request<number>('notifications.clear', {}),
  /** Fires after any inbox change, from this window or any other client. */
  onChanged: (callback: () => void): (() => void) =>
    getRendererRpcClient().subscribe(NOTIFICATIONS_CHANGED_CHANNEL, () => callback())
}
