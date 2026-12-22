// "Push all" / "Pull all" of a connection's members, for whoever starts it: the buttons under
// the connection's Changes list (ConnectionPushPull) and the pull shortcut / Git menu item.
// What is running is kept here and not in the button, so a pull started from the keyboard spins
// the button and holds it, and the key never starts a second one.
import { create } from 'zustand'
import { describePullAllTotals, normalizePulledChangesDisplay } from '@/lib/pulled-changes'
import { toast } from '@/lib/toast'
import { useGitStore } from '@/stores/useGitStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import type { GitPullSummary } from '@shared/git-pull-summary'

export interface ConnectionGitMember {
  worktree_path: string
  project_name: string
}

export type ConnectionMemberResult = {
  member: ConnectionGitMember
  success: boolean
  error?: string
  /** What a pull brought into this member (pulls only). */
  summary?: GitPullSummary
}

type ConnectionGitOp = 'push' | 'pull'

interface ConnectionGitBusyState {
  /** A "Push all" is running. */
  push: boolean
  /** A "Pull all" is running. */
  pull: boolean
}

export const useConnectionGitBusyStore = create<ConnectionGitBusyState>()(() => ({
  push: false,
  pull: false
}))

export function setConnectionGitBusy(op: ConnectionGitOp, busy: boolean): void {
  useConnectionGitBusyStore.setState({ [op]: busy })
}

/** The members a "Pull all" pulls: those whose branch has an upstream. */
export function trackedConnectionMembers<T extends ConnectionGitMember>(
  members: readonly T[],
  branchInfoByWorktree: ReadonlyMap<string, { tracking?: string | null }>
): T[] {
  return members.filter((member) => !!branchInfoByWorktree.get(member.worktree_path)?.tracking)
}

export function describeMemberFailures(failures: readonly ConnectionMemberResult[]): string {
  return failures
    .map((f) => `${f.member.project_name}: ${f.error || 'unknown error'}`)
    .join('\n')
}

/** Runs `op` on each member in turn; one that fails does not stop the ones after it. */
export async function runOnConnectionMembers(
  targets: readonly ConnectionGitMember[],
  op: (
    worktreePath: string
  ) => Promise<{ success: boolean; error?: string; summary?: GitPullSummary }>
): Promise<ConnectionMemberResult[]> {
  const results: ConnectionMemberResult[] = []
  for (const member of targets) {
    try {
      const result = await op(member.worktree_path)
      results.push({
        member,
        success: result.success,
        error: result.error,
        summary: result.summary
      })
    } catch (error) {
      results.push({
        member,
        success: false,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }
  return results
}

/** Why a "Pull all" of these members cannot start now: what disables the button. */
export type PullAllBlocker = 'no-members' | 'busy' | 'no-upstream'

export function pullAllBlocker(members: readonly ConnectionGitMember[]): PullAllBlocker | null {
  if (members.length === 0) return 'no-members'
  const busy = useConnectionGitBusyStore.getState()
  if (busy.push || busy.pull) return 'busy'
  const { branchInfoByWorktree } = useGitStore.getState()
  if (trackedConnectionMembers(members, branchInfoByWorktree).length === 0) return 'no-upstream'
  return null
}

/**
 * What to tell a user whose key (not the disabled button) asked for a "Pull all" that cannot
 * start. Null while one is running: the spinner already says it.
 */
export function describePullAllBlocker(blocker: PullAllBlocker): string | null {
  switch (blocker) {
    case 'busy':
      return null
    case 'no-members':
      return 'This connection has no repos to pull'
    case 'no-upstream':
      return 'No repo has an upstream branch'
  }
}

/**
 * Pulls every member that has an upstream, one after the other, and says how it went in one
 * toast. Does nothing while pullAllBlocker names a reason.
 */
export async function pullAllConnectionMembers(
  members: readonly ConnectionGitMember[]
): Promise<void> {
  if (pullAllBlocker(members) !== null) return
  const { pull, branchInfoByWorktree } = useGitStore.getState()
  const tracked = trackedConnectionMembers(members, branchInfoByWorktree)
  setConnectionGitBusy('pull', true)
  try {
    const results = await runOnConnectionMembers(tracked, async (p) => {
      const result = await pull(p)
      // Left at the pull-setup dialog: say so, in place of git's page of hints.
      return result.cancelled ? { ...result, error: 'pull setup cancelled' } : result
    })
    const failures = results.filter((r) => !r.success)
    const skipped = members.length - tracked.length
    if (failures.length === 0) {
      // What came in is listed per member in Changes; the toast gives the total, unless
      // the "After a pull" setting keeps to the toast the app always had.
      const display = normalizePulledChangesDisplay(
        useSettingsStore.getState().pulledChangesDisplay
      )
      const totals =
        display === 'off' ? undefined : describePullAllTotals(results.map((r) => r.summary))
      const skippedNote =
        skipped > 0 ? `${skipped} repo${skipped === 1 ? '' : 's'} without upstream skipped` : undefined
      const description = [totals, skippedNote].filter(Boolean).join('\n') || undefined
      toast.success(`Pulled ${results.length} repo${results.length === 1 ? '' : 's'}`, {
        description
      })
    } else {
      toast.error(
        `Pull failed for ${failures.length} of ${results.length} repo${results.length === 1 ? '' : 's'}`,
        { description: describeMemberFailures(failures) }
      )
    }
  } finally {
    setConnectionGitBusy('pull', false)
  }
}
