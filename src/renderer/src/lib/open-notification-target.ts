import type { AppNotification } from '@shared/notification-inbox'
import { leaveBoardViews } from '@/lib/board-navigation'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useProjectStore } from '@/stores/useProjectStore'
import { useSessionStore } from '@/stores/useSessionStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'

/**
 * Open the session an inbox notification is about. The session is looked up live so
 * connection sessions work, and so a notification whose session or worktree was deleted
 * does nothing instead of selecting a ghost.
 *
 * @returns whether a target was found and opened.
 */
export function openNotificationTarget(
  notification: Pick<AppNotification, 'project_id' | 'worktree_id' | 'session_id'>
): boolean {
  const sessionId = notification.session_id
  const sessions = useSessionStore.getState()

  if (sessionId) {
    for (const [worktreeId, list] of sessions.sessionsByWorktree) {
      const session = list.find((s) => s.id === sessionId)
      if (!session) continue
      leaveBoardViews()
      useProjectStore.getState().selectProject(session.project_id)
      useWorktreeStore.getState().selectWorktree(worktreeId)
      sessions.setActiveWorktree(worktreeId)
      sessions.setActiveSession(sessionId)
      return true
    }
    for (const [connectionId, list] of sessions.sessionsByConnection) {
      if (!list.some((s) => s.id === sessionId)) continue
      leaveBoardViews()
      useConnectionStore.getState().selectConnection(connectionId)
      sessions.setActiveConnection(connectionId)
      sessions.setActiveSession(sessionId)
      return true
    }
  }

  // The session is not loaded (yet): fall back to the worktree it lived in.
  if (notification.project_id && notification.worktree_id) {
    const worktrees = useWorktreeStore.getState().worktreesByProject.get(notification.project_id)
    if (worktrees?.some((w) => w.id === notification.worktree_id)) {
      leaveBoardViews()
      useProjectStore.getState().selectProject(notification.project_id)
      useWorktreeStore.getState().selectWorktree(notification.worktree_id)
      sessions.setActiveWorktree(notification.worktree_id)
      if (sessionId) sessions.setActiveSession(sessionId)
      return true
    }
  }
  return false
}
