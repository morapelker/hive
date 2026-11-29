import { useMemo } from 'react'
import { useFilterStore } from '@/stores/useFilterStore'
import { useWorktreeStatusStore } from '@/stores/useWorktreeStatusStore'
import { useSessionStore } from '@/stores/useSessionStore'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { statusToActivityState } from '@/lib/activity-state'

/**
 * Predicate for the sidebar "View activity" filter. Returns `null` when no activity state is
 * selected (nothing to filter), else a function telling whether a worktree's aggregated agent
 * state is one of the selected ones.
 *
 * The result changes identity whenever an input of `getWorktreeStatus` changes, so consumers
 * re-filter live as agents start, block and finish.
 */
export function useWorktreeActivityMatcher(): ((worktreeId: string) => boolean) | null {
  const activeStates = useFilterStore((s) => s.activeActivityStates)
  const sessionStatuses = useWorktreeStatusStore((s) => s.sessionStatuses)
  const sessionsByWorktree = useSessionStore((s) => s.sessionsByWorktree)
  const connections = useConnectionStore((s) => s.connections)

  return useMemo(() => {
    if (activeStates.length === 0) return null
    return (worktreeId: string): boolean => {
      const status = useWorktreeStatusStore.getState().getWorktreeStatus(worktreeId)
      return activeStates.includes(statusToActivityState(status))
    }
    // The extra deps are not read here, but they are what `getWorktreeStatus` derives from.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeStates, sessionStatuses, sessionsByWorktree, connections])
}

/**
 * The same filter for connections (by their aggregated agent state). A saved connection
 * project lists connection instances rather than worktrees, so it is matched through these.
 */
export function useConnectionActivityMatcher(): ((connectionId: string) => boolean) | null {
  const activeStates = useFilterStore((s) => s.activeActivityStates)
  const sessionStatuses = useWorktreeStatusStore((s) => s.sessionStatuses)
  const sessionsByConnection = useSessionStore((s) => s.sessionsByConnection)
  const connections = useConnectionStore((s) => s.connections)

  return useMemo(() => {
    if (activeStates.length === 0) return null
    return (connectionId: string): boolean => {
      const status = useWorktreeStatusStore.getState().getConnectionStatus(connectionId)
      return activeStates.includes(statusToActivityState(status))
    }
  }, [activeStates, sessionStatuses, sessionsByConnection, connections])
}
