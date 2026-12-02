/**
 * The project the right sidebar is showing (Changes, Files, Diffs, the terminal), by name: the
 * pinned board's top row says it (BoardTopRow).
 *
 * The pinned board holds the tickets of many projects, and the right sidebar stays on whatever
 * was selected before the board was opened or since: a worktree (cmd+click or middle-click on a
 * card selects the ticket's without leaving the board) or a connection. So nothing on the board
 * says whose changes the sidebar lists. The answer follows RightSidebar's own rule: the selected
 * worktree's project, and with no worktree selected the connection project the selected
 * connection is an instance of. A connection that was not saved as a project has no project to
 * name, as on its own board (board-pin-project), and with nothing selected the sidebar is empty.
 */
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useProjectStore } from '@/stores/useProjectStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'

/**
 * The name of the project the right sidebar is showing, or null when it shows none. `enabled`
 * off reads nothing: only the pinned board asks.
 */
export function useSidebarProjectName(enabled: boolean): string | null {
  const selectedWorktreeId = useWorktreeStore((state) =>
    enabled ? state.selectedWorktreeId : null
  )
  const worktreeProjectId = useWorktreeStore((state): string | null => {
    if (!selectedWorktreeId) return null
    for (const [projectId, worktrees] of state.worktreesByProject) {
      if (worktrees.some((worktree) => worktree.id === selectedWorktreeId)) return projectId
    }
    return null
  })
  // A selected worktree wins over a selected connection, as it does in the sidebar itself
  const connectionProjectId = useConnectionStore((state): string | null => {
    if (!enabled || selectedWorktreeId || !state.selectedConnectionId) return null
    const connection = state.connections.find((c) => c.id === state.selectedConnectionId)
    return connection?.saved_project_id ?? null
  })
  const projectId = worktreeProjectId ?? connectionProjectId
  return useProjectStore((state): string | null => {
    if (!projectId) return null
    return state.projects.find((project) => project.id === projectId)?.name ?? null
  })
}
