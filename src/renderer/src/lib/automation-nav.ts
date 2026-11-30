import type { AutomationRun } from '@shared/automations/types'
import { openNotificationTarget } from '@/lib/open-notification-target'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useSessionStore } from '@/stores/useSessionStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'

/**
 * Open the worktree (or connection) and session of an automation run. Runs are created in the
 * main process, so the renderer's stores may not know that worktree, connection or session yet:
 * load them first.
 *
 * @returns false when the run never got as far as a session (or it was deleted since).
 */
export async function openAutomationRun(projectId: string, run: AutomationRun): Promise<boolean> {
  if (!run.session_id) return false
  if (run.connection_id) {
    await useConnectionStore.getState().loadConnections()
    const connection = useConnectionStore
      .getState()
      .connections.find((c) => c.id === run.connection_id)
    if (!connection) return false
    // A per-run connection brought new worktrees with it: show them in the sidebar too.
    for (const memberProjectId of new Set(connection.members.map((m) => m.project_id))) {
      void useWorktreeStore.getState().loadWorktrees(memberProjectId, { force: true })
    }
    await useSessionStore.getState().loadConnectionSessions(run.connection_id)
    return openNotificationTarget({
      project_id: projectId,
      worktree_id: null,
      session_id: run.session_id
    })
  }
  if (!run.worktree_id) return false
  await useWorktreeStore.getState().loadWorktrees(projectId, { force: true })
  await useSessionStore.getState().loadSessions(run.worktree_id, projectId)
  return openNotificationTarget({
    project_id: projectId,
    worktree_id: run.worktree_id,
    session_id: run.session_id
  })
}
