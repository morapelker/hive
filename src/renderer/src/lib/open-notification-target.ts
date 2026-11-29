import type { AppNotification } from '@shared/notification-inbox'
import { dbApi } from '@/api/db-api'
import { leaveBoardViews } from '@/lib/board-navigation'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useProjectStore } from '@/stores/useProjectStore'
import { useSessionStore, type Session } from '@/stores/useSessionStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'

type Target = Pick<AppNotification, 'project_id' | 'worktree_id' | 'session_id'>

/** Select a worktree the way the ticket card's "jump to session" does. */
function enterWorktree(projectId: string, worktreeId: string): void {
  leaveBoardViews()
  useProjectStore.getState().selectProject(projectId)
  useWorktreeStore.getState().selectWorktree(worktreeId)
  useSessionStore.getState().setActiveWorktree(worktreeId)
}

function enterConnection(connectionId: string): void {
  leaveBoardViews()
  useConnectionStore.getState().selectConnection(connectionId)
  useSessionStore.getState().setActiveConnection(connectionId)
}

function worktreeExists(projectId: string, worktreeId: string): boolean {
  return !!useWorktreeStore
    .getState()
    .worktreesByProject.get(projectId)
    ?.some((w) => w.id === worktreeId)
}

/** A session this window already has in memory. */
function openLoaded(sessionId: string): boolean {
  const sessions = useSessionStore.getState()
  for (const [worktreeId, list] of sessions.sessionsByWorktree) {
    const session = list.find((s) => s.id === sessionId)
    if (!session) continue
    enterWorktree(session.project_id, worktreeId)
    sessions.setActiveSession(sessionId)
    return true
  }
  for (const [connectionId, list] of sessions.sessionsByConnection) {
    if (!list.some((s) => s.id === sessionId)) continue
    enterConnection(connectionId)
    sessions.setActiveSession(sessionId)
    return true
  }
  return false
}

/**
 * A session known only from the database (after a restart, or in a connection not opened
 * yet): load its scope, or restore its tab when it was closed, then activate it. Loading takes
 * a moment; if the user picks another worktree or connection meanwhile, the session is left
 * unselected rather than pulling them back (or becoming the other scope's active tab).
 */
async function openSaved(saved: Session): Promise<boolean> {
  const sessions = useSessionStore.getState()
  const closed = saved.status === 'completed'
  let stillSelected: () => boolean
  if (saved.worktree_id) {
    const worktreeId = saved.worktree_id
    if (!worktreeExists(saved.project_id, worktreeId)) return false
    enterWorktree(saved.project_id, worktreeId)
    if (closed) {
      const reopened = await sessions.reopenSession(saved.id, worktreeId, { activate: false })
      if (!reopened.success) return false
    } else {
      await sessions.loadSessions(worktreeId, saved.project_id)
    }
    stillSelected = () => useWorktreeStore.getState().selectedWorktreeId === worktreeId
  } else if (saved.connection_id) {
    const connectionId = saved.connection_id
    if (!useConnectionStore.getState().connections.some((c) => c.id === connectionId)) return false
    enterConnection(connectionId)
    if (closed) {
      const reopened = await sessions.reopenConnectionSession(saved.id, connectionId, {
        activate: false
      })
      if (!reopened.success) return false
    } else {
      await sessions.loadConnectionSessions(connectionId)
    }
    stillSelected = () => useConnectionStore.getState().selectedConnectionId === connectionId
  } else {
    return false
  }
  if (stillSelected()) useSessionStore.getState().setActiveSession(saved.id)
  return true
}

/**
 * Open the session an inbox notification is about. Sessions in memory open right away; others
 * are looked up in the database, so entries keep working after a restart. A deleted session,
 * or one whose worktree or connection is gone, does nothing instead of selecting a ghost.
 *
 * @returns whether a target was found and opened.
 */
export async function openNotificationTarget(notification: Target): Promise<boolean> {
  const sessionId = notification.session_id
  if (sessionId) {
    if (openLoaded(sessionId)) return true
    const saved = await dbApi.session.get<Session>(sessionId).catch(() => null)
    return saved ? openSaved(saved) : false
  }
  if (
    notification.project_id &&
    notification.worktree_id &&
    worktreeExists(notification.project_id, notification.worktree_id)
  ) {
    enterWorktree(notification.project_id, notification.worktree_id)
    return true
  }
  return false
}
