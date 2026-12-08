/**
 * "Rename branches" of a connection: one branch name for the worktree of every member project,
 * given after the fact. The twin of the "worktree name" of a new connection
 * (lib/connection-create): the same name in every project or in none.
 *
 * - A member on its project's base branch (the default "(no-worktree)" worktree) is left alone:
 *   its branch is the project's own (main), not the connection's.
 * - Nothing is renamed when the name cannot be used everywhere: a project that already has a
 *   branch of that name, or two members that are worktrees of one project.
 * - A rename that fails partway is undone in the members already renamed (best effort).
 *
 * Each rename is the worktree's own rename (worktreeOps.renameBranch), so everything that names
 * the old branch follows it as after a rename from the worktree's menu. Only local branches are
 * renamed: a branch that was pushed keeps its old name on the remote, see `pushed`.
 *
 * Never toasts: the caller decides what its UI does with the result.
 */
import { gitApi } from '@/api/git-api'
import { worktreeApi } from '@/api/worktree-api'
import { useProjectStore } from '@/stores/useProjectStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'
import { canonicalizeWorktreeName } from '@shared/types/branch-utils'

export interface ConnectionBranchesInput {
  members: {
    worktree_id: string
    worktree_path: string
    worktree_branch: string
    project_id: string
    project_name: string
  }[]
}

/** A member whose branch the rename applies to. */
export interface ConnectionBranchTarget {
  worktreeId: string
  worktreePath: string
  projectId: string
  projectName: string
  projectPath: string
  /** The branch the worktree is on now. */
  branch: string
  /**
   * The branch is on a remote under its own name, whether the local branch tracks it or not, or
   * has a pull request attached. The rename does not reach either: the remote branch and the
   * pull request keep the old name.
   */
  pushed: boolean
}

export interface ConnectionBranchRenamePlan {
  targets: ConnectionBranchTarget[]
  /** Members on their project's base branch, which the rename leaves alone. */
  kept: { projectName: string; branch: string }[]
}

export type ConnectionBranchRenamePlanResult =
  | ({ ok: true } & ConnectionBranchRenamePlan)
  | { ok: false; error: string }

export type RenameConnectionBranchesResult =
  | {
      ok: true
      /** The name every target is on now. */
      branch: string
      /** How many branches were renamed (a target already on the name is not counted). */
      renamed: number
    }
  | { ok: false; error: string }

/** `origin/feature/x` is the remote branch of `feature/x`: everything after the remote's name. */
function isOwnRemoteBranch(tracking: string | null | undefined, branch: string): boolean {
  if (!tracking) return false
  const slash = tracking.indexOf('/')
  return slash >= 0 && tracking.slice(slash + 1) === branch
}

/**
 * A remote has a branch of this name, going by the repository's remote-tracking refs (what the
 * last fetch or push left: nothing is fetched here). Covers a branch pushed without an upstream
 * (`git push origin feature`), which the branch's own tracking does not show. False when the
 * branches cannot be listed.
 */
async function isOnRemote(worktreePath: string, branch: string): Promise<boolean> {
  try {
    const result = await gitApi.listBranchesWithStatus(worktreePath)
    if (!result?.success) return false
    return result.branches.some((b) => b.isRemote && isOwnRemoteBranch(b.name, branch))
  } catch {
    return false
  }
}

/**
 * Which members a rename would touch and which it would leave alone, with the branch each one
 * is really on. Fails when a member cannot be told apart from a base branch or cannot be
 * renamed at all, so that nothing is renamed on a guess.
 */
export async function planConnectionBranchRename(
  connection: ConnectionBranchesInput
): Promise<ConnectionBranchRenamePlanResult> {
  const projects = useProjectStore.getState().projects
  const targets: ConnectionBranchTarget[] = []
  const kept: ConnectionBranchRenamePlan['kept'] = []

  for (const member of connection.members ?? []) {
    const findWorktree = () =>
      useWorktreeStore
        .getState()
        .worktreesByProject.get(member.project_id)
        ?.find((w) => w.id === member.worktree_id)
    // A project that was never expanded may not have its worktrees in the store yet.
    let worktree = findWorktree()
    if (!worktree) {
      try {
        await useWorktreeStore.getState().loadWorktrees(member.project_id, { force: true })
      } catch {
        // Reported below: the worktree is still unknown.
      }
      worktree = findWorktree()
    }
    if (!worktree) {
      return { ok: false, error: `The worktree of "${member.project_name}" was not found.` }
    }
    if (worktree.is_default) {
      kept.push({ projectName: member.project_name, branch: member.worktree_branch })
      continue
    }
    const project = projects.find((p) => p.id === member.project_id)
    if (!project) {
      return { ok: false, error: `The project "${member.project_name}" was not found.` }
    }

    // The checkout says which branch there is to rename; the connection's copy of the name is
    // what is left when it cannot be read.
    let branch = member.worktree_branch
    let tracking: string | null = null
    try {
      const info = await gitApi.getBranchInfo(member.worktree_path)
      if (info.success && info.branch?.name) {
        branch = info.branch.name
        tracking = info.branch.tracking
      }
    } catch {
      // Keep the connection's copy of the name
    }
    if (!branch || branch === 'HEAD') {
      return {
        ok: false,
        error: `"${member.project_name}" is not on a branch (detached HEAD), so there is nothing to rename.`
      }
    }

    targets.push({
      worktreeId: member.worktree_id,
      worktreePath: member.worktree_path,
      projectId: member.project_id,
      projectName: member.project_name,
      projectPath: project.path,
      branch,
      pushed:
        isOwnRemoteBranch(tracking, branch) ||
        worktree.github_pr_number != null ||
        (await isOnRemote(member.worktree_path, branch))
    })
  }

  return { ok: true, targets, kept }
}

export async function renameConnectionBranches(
  connection: ConnectionBranchesInput,
  requestedName: string
): Promise<RenameConnectionBranchesResult> {
  const name = canonicalizeWorktreeName(requestedName)
  if (!name) {
    return requestedName.trim()
      ? { ok: false, error: `"${requestedName.trim()}" cannot be used as a branch name.` }
      : { ok: false, error: 'Enter a branch name.' }
  }

  const plan = await planConnectionBranchRename(connection)
  if (!plan.ok) return plan
  if (plan.targets.length === 0) {
    return { ok: false, error: 'This connection has no worktrees of its own to rename.' }
  }

  // One repository cannot have two branches of one name.
  const perProject = new Map<string, number>()
  for (const target of plan.targets) {
    perProject.set(target.projectId, (perProject.get(target.projectId) ?? 0) + 1)
  }
  const shared = plan.targets.find((target) => (perProject.get(target.projectId) ?? 0) > 1)
  if (shared) {
    return {
      ok: false,
      error: `"${shared.projectName}" has more than one worktree in this connection, and they cannot share one branch name.`
    }
  }

  const pending = plan.targets.filter((target) => target.branch !== name)
  if (pending.length === 0) {
    return { ok: true, branch: name, renamed: 0 }
  }

  // The name, checked in every project before the first rename: the same name everywhere or
  // nothing.
  const taken = await Promise.all(
    pending.map(async (target) => {
      try {
        return (await worktreeApi.branchExists(target.projectPath, name)) ? target : null
      } catch {
        // Unknown is not taken: the rename below still fails on a name that exists.
        return null
      }
    })
  )
  const failures = taken.flatMap((target) =>
    target ? [`"${target.projectName}" already has a branch named "${name}".`] : []
  )
  if (failures.length > 0) {
    return { ok: false, error: failures.join('\n') }
  }

  const renamed: ConnectionBranchTarget[] = []
  for (const target of pending) {
    let result: Awaited<ReturnType<typeof worktreeApi.renameBranch>>
    try {
      result = await worktreeApi.renameBranch({
        worktreeId: target.worktreeId,
        worktreePath: target.worktreePath,
        oldBranch: target.branch,
        newBranch: name
      })
    } catch (error) {
      result = { success: false, error: error instanceof Error ? error.message : String(error) }
    }
    if (result.success) {
      useWorktreeStore.getState().updateWorktreeBranch(target.worktreeId, name)
      renamed.push(target)
      continue
    }

    // Back to the old names, newest first. A branch that tracked its own remote branch lost
    // that link in the rename and gets it back with its next push.
    const stuck: string[] = []
    for (const done of [...renamed].reverse()) {
      let undone = false
      try {
        const back = await worktreeApi.renameBranch({
          worktreeId: done.worktreeId,
          worktreePath: done.worktreePath,
          oldBranch: name,
          newBranch: done.branch
        })
        undone = back.success
      } catch {
        // Reported below
      }
      if (undone) useWorktreeStore.getState().updateWorktreeBranch(done.worktreeId, done.branch)
      else stuck.push(`"${done.projectName}"`)
    }
    const reason = `Could not rename the branch in "${target.projectName}": ${result.error || 'Unknown error'}`
    return {
      ok: false,
      error:
        stuck.length > 0
          ? `${reason}\nThe branch in ${stuck.join(', ')} was already renamed to "${name}" and could not be renamed back.`
          : reason
    }
  }

  return { ok: true, branch: name, renamed: renamed.length }
}
