import { copyTextToClipboard } from '@/lib/clipboard'
import { findBaseInstanceConnection } from '@/lib/connection-project'
import { toast } from '@/lib/toast'
import { useWorktreeStore } from '@/stores/useWorktreeStore'
import type { SwitcherItem } from './useSwitcherProjects'

/** A database has no directory: only git and connection projects have a base path. */
export function hasSwitcherBasePath(project: Pick<SwitcherItem, 'kind'>): boolean {
  return project.kind !== 'data'
}

/**
 * Where a project's base is on disk, in full (the row shows it with `~` for the home
 * directory): a git project's default "(no-worktree)" worktree, a connection project's base
 * instance. What "Enter" opens the project on.
 *
 * The default worktree is created at the project's own path and a connection project's
 * directory links the same members as its base instance, so the project's path stands in
 * while the worktrees or the connections are not in the stores yet. null for a database.
 */
export function switcherBasePath(project: SwitcherItem): string | null {
  if (project.kind === 'data') return null
  const base =
    project.kind === 'connection'
      ? findBaseInstanceConnection(project.id)?.path
      : useWorktreeStore.getState().getDefaultWorktree(project.id)?.path
  return base || project.source.path || null
}

/**
 * "Copy base path" of the "Go to project" switcher (Cmd+P on the highlighted row, or a row's
 * copy button): the base path goes to the clipboard and a toast says so. Never opens, selects
 * or navigates.
 *
 * Resolves to whether the path was copied.
 */
export async function copySwitcherBasePath(project: SwitcherItem): Promise<boolean> {
  const path = switcherBasePath(project)
  if (!path) return false
  if (!(await copyTextToClipboard(path))) {
    toast.error('Failed to copy to clipboard')
    return false
  }
  toast.success('Path copied to clipboard', { description: path })
  return true
}
