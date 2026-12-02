import { useEffect } from 'react'
import { notificationsApi } from '@/api/notifications-api'
import { useNotificationInboxStore } from '@/stores/useNotificationInboxStore'
import { useWorktreeStatusStore } from '@/stores/useWorktreeStatusStore'
import { useSessionStore } from '@/stores/useSessionStore'
import { useProjectStore } from '@/stores/useProjectStore'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { buildInboxNotification, inboxKindForTransition } from '@/lib/notification-inbox-events'
import { playNotificationSound, soundGroupForKind } from '@/lib/notification-sounds'
import { visibleSessionId } from '@/lib/visible-session'
import { useKanbanStore } from '@/stores/useKanbanStore'
import { useAppViewStore } from '@/stores/useAppViewStore'
import { useFileViewerStore } from '@/stores/useFileViewerStore'
import { useDataProjectStore } from '@/stores/useDataProjectStore'

/**
 * Keeps the notification inbox in sync and feeds it: loads the persisted inbox, reloads when
 * any client changes it, and records an entry whenever an agent finishes or needs the user.
 *
 * Entries come from session-status transitions (the one place every agent kind reports to), so
 * they are recorded whether or not the window is focused — except for the session the user is
 * looking at right now, which they already saw.
 *
 * A chat in a connection records its entry under the connection (titled with the connection's
 * name), and the inbox keeps one entry per connection: the newest replaces the older ones.
 *
 * Seeing a session counts as reading it: whenever a session is on screen in the focused window
 * (opened from the inbox, the sidebar, a tab or a board), its unread entries are marked read,
 * and so are those of the connection or worktree it is in: entering a connection or worktree
 * reads its entries, whichever of its chats is open.
 * Read entries are dropped an hour later (READ_NOTIFICATION_TTL_MS).
 *
 * The same events play the notification sounds. The two are separate settings, both off by
 * default: the inbox (Settings → General) and the sounds (Settings → Notifications).
 */
export function useNotificationInbox(): void {
  const inboxEnabled = useSettingsStore((s) => s.showNotificationsInbox)
  const soundEnabled = useSettingsStore((s) => s.notificationSoundEnabled)
  useEffect(() => {
    if (!inboxEnabled && !soundEnabled) return
    let offChanged = (): void => {}
    if (inboxEnabled) {
      void useNotificationInboxStore.getState().load()
      offChanged = notificationsApi.onChanged(() => {
        void useNotificationInboxStore.getState().load()
      })
    }

    const offStatus = useWorktreeStatusStore.subscribe((state, prev) => {
      if (state.sessionStatuses === prev.sessionStatuses) return
      for (const [sessionId, entry] of Object.entries(state.sessionStatuses)) {
        const before = prev.sessionStatuses[sessionId]
        if (before === entry) continue
        const kind = inboxKindForTransition(before?.status ?? null, entry?.status ?? null)
        if (!kind || !entry) continue

        const sessions = useSessionStore.getState()
        // A failed turn is not "completed", and a session about to send its next queued
        // follow-up is not done yet (same rule as the native notification).
        if (kind === 'session_completed') {
          // The Claude SDK keeps its error apart and then reports a plain "completed".
          if (entry.apiError || state.sessionApiErrors[sessionId] !== undefined) continue
          if ((sessions.pendingFollowUpMessages.get(sessionId)?.length ?? 0) > 0) continue
        }
        // The user is looking right at it.
        if (document.hasFocus() && visibleSessionId() === sessionId) continue

        const session = sessions.getSessionById(sessionId)
        if (!session) continue
        const project = useProjectStore.getState().projects.find((p) => p.id === session.project_id)
        const connection = session.connection_id
          ? useConnectionStore.getState().connections.find((c) => c.id === session.connection_id)
          : undefined

        if (inboxEnabled) {
          void notificationsApi
            .create(
              buildInboxNotification(kind, {
                projectName:
                  connection?.custom_name?.trim() || connection?.name || project?.name || 'Hive',
                connectionId: session.connection_id ?? null,
                sessionName: session.name?.trim() || 'Untitled',
                projectId: session.project_id,
                worktreeId: session.worktree_id,
                sessionId
              })
            )
            .catch(() => {})
        }

        const settings = useSettingsStore.getState()
        if (soundEnabled) {
          const group = soundGroupForKind(kind)
          playNotificationSound(
            group === 'attention'
              ? settings.notificationSoundAttention
              : settings.notificationSoundDone,
            settings.notificationSoundVolume,
            group
          )
        }
      }
    })

    return () => {
      offChanged()
      offStatus()
    }
  }, [inboxEnabled, soundEnabled])

  useEffect(() => {
    if (!inboxEnabled) return
    const markVisibleRead = (): void => {
      if (!document.hasFocus()) return
      const sessionId = visibleSessionId()
      if (!sessionId) return
      const session = useSessionStore.getState().getSessionById(sessionId)
      void useNotificationInboxStore.getState().markScopeRead({
        sessionId,
        connectionId: session?.connection_id ?? null,
        worktreeId: session?.worktree_id ?? null
      })
    }
    // Everything that can change what the main pane shows, plus the inbox itself (an entry
    // loaded for the session already on screen).
    const unsubscribes = [
      useSessionStore.subscribe(markVisibleRead),
      useKanbanStore.subscribe(markVisibleRead),
      useAppViewStore.subscribe(markVisibleRead),
      useFileViewerStore.subscribe(markVisibleRead),
      useDataProjectStore.subscribe(markVisibleRead),
      useNotificationInboxStore.subscribe(markVisibleRead)
    ]
    window.addEventListener('focus', markVisibleRead)
    markVisibleRead()

    const expiry = setInterval(() => useNotificationInboxStore.getState().dropExpired(), 60_000)
    return () => {
      for (const unsubscribe of unsubscribes) unsubscribe()
      window.removeEventListener('focus', markVisibleRead)
      clearInterval(expiry)
    }
  }, [inboxEnabled])
}
