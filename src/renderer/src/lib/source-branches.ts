import { useWorktreeStore } from '@/stores/useWorktreeStore'

/** The branch new work in a project starts from: its default worktree's branch, else `main`. */
export function defaultSourceBranch(projectId: string): string {
  const worktrees = useWorktreeStore.getState().worktreesByProject.get(projectId) ?? []
  return worktrees.find((w) => w.is_default)?.branch_name ?? 'main'
}

/**
 * Branches to offer as a starting point: the default first, then main / master, then the rest
 * (the repository's branches when known, plus the branches of the project's worktrees).
 */
export function knownSourceBranches(projectId: string, gitBranches: string[] = []): string[] {
  const worktrees = useWorktreeStore.getState().worktreesByProject.get(projectId) ?? []
  const fromWorktrees = worktrees.map((w) => w.branch_name).filter(Boolean)
  const all = new Set([...gitBranches, ...fromWorktrees])
  const trunk = ['main', 'master', 'origin/main', 'origin/master'].filter((b) => all.has(b))
  return Array.from(new Set([defaultSourceBranch(projectId), ...trunk, ...all]))
}
