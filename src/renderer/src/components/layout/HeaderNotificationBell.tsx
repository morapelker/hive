import { Bell, CheckCheck, Circle, CircleDot, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { formatRelativeTime } from '@/lib/format-utils'
import { openNotificationTarget } from '@/lib/open-notification-target'
import { AgentStateDot } from '@/components/sidebar'
import type { AgentDotState } from '@/components/sidebar'
import { selectUnreadCount, useNotificationInboxStore } from '@/stores/useNotificationInboxStore'
import type { AppNotification, NotificationKind } from '@shared/notification-inbox'

function kindToDot(kind: NotificationKind): AgentDotState {
  switch (kind) {
    case 'session_completed':
      return 'done'
    case 'question':
    case 'permission':
    case 'command_approval':
    case 'plan_ready':
      return 'question'
    default:
      return 'idle'
  }
}

function formatBadge(count: number): string {
  return count > 99 ? '99+' : String(count)
}

function NotificationRow({
  notification,
  onOpen
}: {
  notification: AppNotification
  onOpen: (notification: AppNotification) => void
}): React.JSX.Element {
  const setRead = useNotificationInboxStore((s) => s.setRead)
  const remove = useNotificationInboxStore((s) => s.remove)
  const unread = notification.read_at === null

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          className={cn(
            'group relative flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-accent/60',
            unread ? 'bg-primary/10' : 'opacity-60 hover:opacity-100'
          )}
          data-testid={`notification-row-${notification.id}`}
          data-unread={unread ? 'true' : 'false'}
        >
          {unread && (
            <span
              className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-primary"
              aria-hidden
              data-testid={`notification-unread-marker-${notification.id}`}
            />
          )}
          <button
            type="button"
            className="flex min-w-0 flex-1 items-start gap-2 text-left"
            onClick={() => onOpen(notification)}
          >
            <span className="mt-0.5 shrink-0">
              <AgentStateDot state={kindToDot(notification.kind)} size="md" />
            </span>
            <span className="min-w-0 flex-1">
              <span
                className={cn(
                  'block truncate text-[13px]',
                  unread ? 'font-semibold text-foreground' : 'text-muted-foreground'
                )}
              >
                {notification.title}
              </span>
              <span className="block truncate text-[12px] text-muted-foreground">
                {notification.body}
              </span>
            </span>
            <span
              className={cn(
                'shrink-0 pt-0.5 text-[11px]',
                unread ? 'font-medium text-primary' : 'text-muted-foreground'
              )}
            >
              {formatRelativeTime(Date.parse(notification.created_at))}
            </span>
          </button>
          <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
            <Button
              variant="ghost"
              size="icon-xs"
              title={unread ? 'Mark as read' : 'Mark as unread'}
              onClick={() => void setRead(notification.id, unread)}
              data-testid={`notification-toggle-read-${notification.id}`}
            >
              {unread ? <Circle className="size-3.5" /> : <CircleDot className="size-3.5" />}
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              title="Delete"
              onClick={() => void remove(notification.id)}
              data-testid={`notification-delete-${notification.id}`}
            >
              <Trash2 className="size-3.5" />
            </Button>
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent data-testid={`notification-menu-${notification.id}`}>
        <ContextMenuItem onSelect={() => onOpen(notification)}>Open</ContextMenuItem>
        <ContextMenuItem
          onSelect={() => void setRead(notification.id, unread)}
          data-testid={`notification-menu-toggle-${notification.id}`}
        >
          {unread ? 'Mark as read' : 'Mark as unread'}
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void remove(notification.id)}>Delete</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

/**
 * Persistent notification bell: the badge stays until the entries are read, even after the
 * native notification is gone. Entries can be marked unread again to come back to them.
 */
export function HeaderNotificationBell(): React.JSX.Element {
  const items = useNotificationInboxStore((s) => s.items)
  const panelOpen = useNotificationInboxStore((s) => s.panelOpen)
  const setPanelOpen = useNotificationInboxStore((s) => s.setPanelOpen)
  const setRead = useNotificationInboxStore((s) => s.setRead)
  const markAllRead = useNotificationInboxStore((s) => s.markAllRead)
  const clear = useNotificationInboxStore((s) => s.clear)
  const unreadCount = useNotificationInboxStore(selectUnreadCount)

  const handleOpen = async (notification: AppNotification): Promise<void> => {
    if (notification.read_at === null) void setRead(notification.id, true)
    const opened = await openNotificationTarget(notification).catch(() => false)
    if (opened) {
      setPanelOpen(false)
    } else {
      toast.info('That session is no longer available')
    }
  }

  return (
    <Popover open={panelOpen} onOpenChange={setPanelOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className={cn(
            'size-6 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground',
            panelOpen && 'bg-accent text-foreground'
          )}
          title={unreadCount > 0 ? `Notifications (${unreadCount} unread)` : 'Notifications'}
          aria-label="Notifications"
          data-testid="notification-bell"
        >
          <span className="relative inline-flex">
            <Bell className="h-4 w-4" />
            {unreadCount > 0 && (
              <span
                className="absolute -right-2 -top-2 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-red-500 px-1 text-[9px] font-semibold leading-none text-white"
                data-testid="notification-bell-badge"
              >
                {formatBadge(unreadCount)}
              </span>
            )}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 p-0" data-testid="notification-panel">
        <div className="flex items-center justify-between border-b border-border px-3 py-2">
          <span className="text-[13px] font-semibold">Notifications</span>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              className="h-6 gap-1 px-2 text-[12px] text-muted-foreground"
              disabled={unreadCount === 0}
              onClick={() => void markAllRead()}
              data-testid="notification-mark-all-read"
            >
              <CheckCheck className="size-3.5" />
              Mark all read
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-[12px] text-muted-foreground"
              disabled={items.length === 0}
              onClick={() => void clear()}
              data-testid="notification-clear"
            >
              Clear
            </Button>
          </div>
        </div>
        <div className="max-h-96 overflow-y-auto p-1">
          {items.length === 0 ? (
            <div
              className="px-3 py-8 text-center text-[12px] text-muted-foreground"
              data-testid="notification-empty"
            >
              You&apos;re all caught up
            </div>
          ) : (
            items.map((notification) => (
              <NotificationRow
                key={notification.id}
                notification={notification}
                onOpen={(notification) => void handleOpen(notification)}
              />
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
