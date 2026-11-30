import { useWorktreeStore } from '@/stores/useWorktreeStore'

/** The branch new work in a project starts from: its default worktree's branch, else `main`. */
export function defaultSourceBranch(projectId: string): string {
  const worktrees = useWorktreeStore.getState().worktreesByProject.get(projectId) ?? []
  return worktrees.find((w) => w.is_default)?.branch_name ?? 'main'
}
