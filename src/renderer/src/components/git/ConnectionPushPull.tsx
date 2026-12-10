import { useCallback, useMemo } from 'react'
import { ArrowUpCircle, ArrowDownCircle, Loader2 } from 'lucide-react'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { useGitStore } from '@/stores/useGitStore'
import {
  describeMemberFailures,
  pullAllConnectionMembers,
  runOnConnectionMembers,
  setConnectionGitBusy,
  trackedConnectionMembers,
  useConnectionGitBusyStore,
  type ConnectionGitMember
} from '@/lib/connection-push-pull'
import { cn } from '@/lib/utils'

interface ConnectionPushPullProps {
  members: ConnectionGitMember[]
  className?: string
}

/**
 * Push/Pull controls for a connection: runs the operation against every member
 * worktree path (each member's checked-out branch), just like the single-worktree
 * GitPushPull does for a normal project. The pull shortcut starts the same "Pull all"
 * (lib/connection-push-pull.ts), so what is running is read from there.
 */
export function ConnectionPushPull({
  members,
  className
}: ConnectionPushPullProps): React.JSX.Element | null {
  const push = useGitStore((s) => s.push)
  const branchInfoByWorktree = useGitStore((s) => s.branchInfoByWorktree)
  const isPushingAll = useConnectionGitBusyStore((s) => s.push)
  const isPullingAll = useConnectionGitBusyStore((s) => s.pull)

  const { ahead, behind, trackedMembers } = useMemo(() => {
    let ahead = 0
    let behind = 0
    for (const member of members) {
      const info = branchInfoByWorktree.get(member.worktree_path)
      ahead += info?.ahead || 0
      behind += info?.behind || 0
    }
    const trackedMembers = trackedConnectionMembers(members, branchInfoByWorktree)
    return { ahead, behind, trackedMembers }
  }, [members, branchInfoByWorktree])

  const handlePushAll = useCallback(async () => {
    if (members.length === 0) return
    setConnectionGitBusy('push', true)
    try {
      const results = await runOnConnectionMembers(members, (p) => push(p))
      const failures = results.filter((r) => !r.success)
      if (failures.length === 0) {
        toast.success(`Pushed ${results.length} repo${results.length === 1 ? '' : 's'}`)
      } else {
        toast.error(
          `Push failed for ${failures.length} of ${results.length} repo${results.length === 1 ? '' : 's'}`,
          { description: describeMemberFailures(failures) }
        )
      }
    } finally {
      setConnectionGitBusy('push', false)
    }
  }, [members, push])

  const handlePullAll = useCallback(() => pullAllConnectionMembers(members), [members])

  if (members.length === 0) return null

  const isOperating = isPushingAll || isPullingAll

  return (
    <div
      className={cn('flex gap-2 px-2 py-2 border-t border-border', className)}
      data-testid="connection-push-pull"
    >
      <Button
        variant="outline"
        size="sm"
        className="flex-1 h-7 text-xs"
        onClick={handlePushAll}
        disabled={isOperating}
        title={`Push all ${members.length} repos`}
        data-testid="connection-push-button"
      >
        {isPushingAll ? (
          <Loader2 className="h-3 w-3 mr-1 animate-spin" />
        ) : (
          <ArrowUpCircle className="h-3 w-3 mr-1" />
        )}
        Push all
        {ahead > 0 && <span className="ml-1 text-[10px] opacity-75">({ahead})</span>}
      </Button>
      <Button
        variant="outline"
        size="sm"
        className="flex-1 h-7 text-xs"
        onClick={handlePullAll}
        disabled={isOperating || trackedMembers.length === 0}
        title={
          trackedMembers.length === 0
            ? 'No repo has an upstream branch'
            : `Pull all ${trackedMembers.length} repos with an upstream`
        }
        data-testid="connection-pull-button"
      >
        {isPullingAll ? (
          <Loader2 className="h-3 w-3 mr-1 animate-spin" />
        ) : (
          <ArrowDownCircle className="h-3 w-3 mr-1" />
        )}
        Pull all
        {behind > 0 && <span className="ml-1 text-[10px] opacity-75">({behind})</span>}
      </Button>
    </div>
  )
}
