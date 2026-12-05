/**
 * "New connection from projects" — what the New Connection dialog does, as one UI-neutral
 * function: a fresh worktree in every project, their setup scripts, then one connection over
 * those worktrees, with best-effort rollback of the worktrees when any step fails. Asked to
 * pull, it first brings every project's base branch up to date and only then cuts a worktree.
 *
 * A project given with `useBase` joins on its base branch instead: its default
 * "(no-worktree)" worktree, as it is. Nothing is pulled, created, set up or rolled back for it.
 *
 * Shared by useConnectionStore.quickCreateConnection (the dialog, Duplicate, a connection
 * project's "new instance"), the Tedooo agent's `create_connection` plan step and the phone's
 * `connection.create` relay command, so every entry point creates a connection the same way.
 * Never selects and never toasts: the caller decides what its UI does with the result.
 */
import { useConnectionStore } from '@/stores/useConnectionStore'
import { connectionApi } from '@/api/connection-api'
import { gitApi } from '@/api/git-api'
import { worktreeApi } from '@/api/worktree-api'
import type { ConnectionWithMembers } from '@shared/types/connection'
import { canonicalizeWorktreeName } from '@shared/types/branch-utils'

export interface ConnectionProjectInput {
  id: string
  path: string
  name: string
  kind?: 'git' | 'connection' | null
  /**
   * Join the connection on the project's base branch (its default "(no-worktree)" worktree)
   * instead of a new worktree. The "Go to project" switcher's Cmd+Shift+Enter.
   */
  useBase?: boolean
}

export interface CreateConnectionFromProjectsOptions {
  /** Link the connection to a saved connection project (it becomes one of its instances). */
  savedProjectId?: string
  /** Display name (connections.custom_name); null/blank keeps the derived "A + B" name. */
  customName?: string | null
  /**
   * Also save the connection as a connection project, which gives it its own board that
   * tickets can be launched into. Runs the store's saveConnectionAsProject, which selects the
   * new project on the desktop.
   */
  saveAsProject?: boolean
  /**
   * Whether to pull each project's base branch (the branch its new worktree is cut from) from
   * origin first. The New Connection dialog passes its switch.
   *
   * - `true`: every project is pulled (in parallel) before the first worktree is created,
   *   the way the Pull button of its checkout pulls: a base branch with commits of its own is
   *   merged with what comes in, not refused. A pull that fails stops everything there:
   *   nothing is created, and the result names each project and why.
   * - `false`: no pull; the worktrees are cut from the local branches as they are.
   * - left out: the "auto-pull before worktree" setting decides, per worktree and best effort
   *   (a failed pull falls back to the local branch without a word).
   *
   * A `useBase` project is never pulled: no worktree is cut from it, and a branch that cannot
   * be pulled is no reason not to connect it as it is.
   */
  autoPull?: boolean
  /**
   * One branch name for the new worktree of every project, in place of a breed name each. The
   * New Connection dialog passes its "worktree name" field. Null/blank keeps the breed names.
   *
   * The name is used in every project or in none: a project that already has a branch of that
   * name stops everything before anything is pulled or created, and the result names each such
   * project. A `useBase` project gets no worktree, so the name does not concern it.
   */
  worktreeName?: string | null
  /**
   * Told about every step as it starts and ends, so a caller can show what is being done:
   * one `base` step per `useBase` project, then for the others, with `autoPull: true`, one
   * `pull` step each, then one `worktree` step each.
   */
  onProgress?: (progress: ConnectionCreateProgress) => void
}

/**
 * `base`: the project's default worktree, looked up for a `useBase` project. `pull`: the
 * project's base branch from origin. `worktree`: its new worktree.
 */
export type ConnectionCreateStep = 'base' | 'pull' | 'worktree'

export interface ConnectionCreateProgress {
  projectId: string
  step: ConnectionCreateStep
  status: 'running' | 'done' | 'failed'
  /** With `failed`: why. */
  error?: string
}

export type CreateConnectionFromProjectsResult =
  | {
      ok: true
      connectionId: string
      /** custom_name when one was applied, otherwise the derived "A + B" name. */
      connectionName: string
      connectionPath: string
      /** The connection project the connection belongs to, when saved or linked. */
      savedProjectId: string | null
      /**
       * The connection exists, but something asked on top of it did not happen (saving it as a
       * project). Never a reason to create it again.
       */
      warning?: string
    }
  | { ok: false; error: string }

/**
 * How many projects the agent and the phone may connect in one go; each one costs a git
 * worktree. The desktop dialog is not capped, so the helper itself enforces no maximum.
 */
export const CONNECTION_MAX_PROJECTS = 6

/** Insert a freshly-created connection into the store WITHOUT selecting it. */
export function insertConnectionLocally(connection: { id: string; members?: unknown[] }): void {
  useConnectionStore.setState((state) => {
    if (state.connections.some((c) => c.id === connection.id)) return state
    return {
      connections: [
        ...state.connections,
        connection as unknown as (typeof state.connections)[number]
      ]
    }
  })
}

function replaceConnectionLocally(connection: ConnectionWithMembers): void {
  useConnectionStore.setState((state) => ({
    connections: state.connections.map((c) =>
      c.id === connection.id ? (connection as unknown as (typeof state.connections)[number]) : c
    )
  }))
}

/**
 * Distinct, connectable projects in the order given. A connection project has no worktrees
 * of its own, so it can never be a member.
 */
export function connectableProjects<T extends ConnectionProjectInput>(projects: T[]): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const project of projects) {
    if (project.kind === 'connection' || seen.has(project.id)) continue
    seen.add(project.id)
    out.push(project)
  }
  return out
}

/**
 * Why a pull of `branch` from origin did not happen, in a line a person can act on. The cases
 * git answers at length (a branch that may only be fast-forwarded has commits origin lacks,
 * the incoming commits touch files with uncommitted edits, the merge of the two stopped on
 * conflicts) are named; anything else is git's own `fatal:` / `error:` line.
 */
export function describePullFailure(branch: string, gitError: string | undefined): string {
  const text = gitError ?? ''
  if (/not possible to fast-forward|diverg|non-fast-forward/i.test(text)) {
    return `local ${branch} has commits that origin/${branch} does not, so it cannot be fast-forwarded`
  }
  if (/would be overwritten/i.test(text)) {
    return `uncommitted changes on ${branch} conflict with the incoming commits`
  }
  if (/unmerged files|unresolved conflict|not concluded your merge/i.test(text)) {
    return `${branch} has a merge with unresolved conflicts`
  }
  // A pull that merges, stopped halfway: the checkout is left with the conflicts to resolve.
  if (/CONFLICT \(|automatic merge failed/i.test(text)) {
    return `merging origin/${branch} into ${branch} left conflicts to resolve in the project`
  }
  if (/block timeout/i.test(text)) {
    return 'origin stopped responding'
  }
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const line = lines.find((l) => /^(fatal|error):/i.test(l)) ?? lines[0]
  return line ? line.replace(/^(fatal|error):\s*/i, '') : 'git pull failed'
}

/**
 * Pull the branch a new worktree of `project` would be cut from (the project checkout's
 * current branch) from origin, the way the Pull button of that checkout does: it is the same
 * `useGitStore.pull`. So whatever the button gets through, this gets through: commits origin
 * lacks are merged with what comes in instead of being refused, a repository never told how to
 * pull is asked about (or set up without asking, when that was remembered), and what came in
 * is listed in the checkout's Changes panel.
 *
 * The button is off for a branch that tracks nothing, and there is nothing of its own to
 * merge then: such a branch is fast-forwarded when origin has one of its name. A project with
 * nothing to pull (no origin, a branch that was never pushed, a detached HEAD) counts as
 * pulled.
 */
async function pullProjectBaseBranch(
  project: ConnectionProjectInput
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const info = await gitApi.getBranchInfo(project.path)
    if (!info.success || !info.branch) {
      return { ok: false, error: info.error || 'could not read the current branch' }
    }
    const branch = info.branch.name
    if (!branch || branch === 'HEAD') return { ok: true }
    if (!info.branch.tracking) {
      const synced = await gitApi.syncBranchWithOrigin(project.path, branch)
      return synced.success
        ? { ok: true }
        : { ok: false, error: describePullFailure(branch, synced.error) }
    }
    // Dynamic import avoids a store cycle (the git store imports the worktree store).
    const { useGitStore } = await import('@/stores/useGitStore')
    const pulled = await useGitStore.getState().pull(project.path)
    if (pulled.success) return { ok: true }
    // Left at the pull-setup dialog: say so, in place of git's page of hints.
    if (pulled.cancelled) return { ok: false, error: 'pull setup cancelled' }
    return { ok: false, error: describePullFailure(branch, pulled.error) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export async function createConnectionFromProjects(
  input: ConnectionProjectInput[],
  opts: CreateConnectionFromProjectsOptions = {}
): Promise<CreateConnectionFromProjectsResult> {
  const projects = connectableProjects(input)
  if (projects.length < 2) {
    return { ok: false, error: 'A connection needs at least 2 different projects.' }
  }
  const worktreeName = canonicalizeWorktreeName(opts.worktreeName ?? '')
  if (opts.worktreeName?.trim() && !worktreeName) {
    return { ok: false, error: `"${opts.worktreeName.trim()}" cannot be used as a worktree name.` }
  }

  // Dynamic import avoids a store cycle; fireSetupScript is a module-level export.
  const { useWorktreeStore, fireSetupScript } = await import('@/stores/useWorktreeStore')

  const created: {
    project: ConnectionProjectInput
    worktree: { id: string; path: string; branch_name: string }
  }[] = []
  // The connection's worktrees in the order the projects were given: the new ones and the
  // default worktrees of the `useBase` projects.
  const memberWorktreeIds: string[] = []

  // Best-effort rollback of every already-created worktree (per-item try/catch). A worktree
  // that was given the shared name takes its branch with it: left behind, the branch would
  // make the name look taken and every retry would be refused. Each of these branches was
  // created by this attempt, so none that existed before is deleted.
  const rollback = async (): Promise<void> => {
    for (const { project, worktree } of created) {
      try {
        const deleteResult = await worktreeApi.delete({
          worktreeId: worktree.id,
          worktreePath: worktree.path,
          branchName: worktree.branch_name,
          projectPath: project.path,
          archive: Boolean(worktreeName)
        })
        if (deleteResult.success) {
          useWorktreeStore.getState().removeWorktreeFromProject(project.id, worktree.id)
        }
      } catch {
        // Ignore rollback failures — this is a best-effort cleanup.
      }
    }
  }

  const report = (
    project: ConnectionProjectInput,
    step: ConnectionCreateStep,
    status: ConnectionCreateProgress['status'],
    error?: string
  ): void => {
    opts.onProgress?.({ projectId: project.id, step, status, ...(error ? { error } : {}) })
  }

  // The default worktree of every `useBase` project, before anything is pulled or created: one
  // that cannot be found is found out while there is still nothing to roll back. A project
  // that was never expanded may not have its worktrees in the store yet.
  const baseWorktreeIds = new Map<string, string>()
  for (const project of projects) {
    if (!project.useBase) continue
    report(project, 'base', 'running')
    let base = useWorktreeStore.getState().getDefaultWorktree(project.id)
    if (!base) {
      try {
        await useWorktreeStore.getState().loadWorktrees(project.id, { force: true })
      } catch {
        // Reported below: there is still no base to connect.
      }
      base = useWorktreeStore.getState().getDefaultWorktree(project.id)
    }
    if (!base) {
      const error = 'its base worktree was not found'
      report(project, 'base', 'failed', error)
      return { ok: false, error: `Could not use the base branch of "${project.name}": ${error}` }
    }
    baseWorktreeIds.set(project.id, base.id)
    report(project, 'base', 'done')
  }
  const worktreeProjects = projects.filter((project) => !baseWorktreeIds.has(project.id))

  // The shared worktree name, checked in every project before anything is pulled or created:
  // the create itself would suffix a name that is taken, and the worktrees would no longer
  // share one.
  if (worktreeName) {
    const taken = await Promise.all(
      worktreeProjects.map(async (project) => {
        try {
          return (await worktreeApi.branchExists(project.path, worktreeName)) ? project : null
        } catch {
          // Unknown is not taken: the create below still refuses a name it cannot use as given.
          return null
        }
      })
    )
    const failures = taken.flatMap((project) =>
      project ? [`"${project.name}" already has a branch named "${worktreeName}".`] : []
    )
    if (failures.length > 0) {
      return { ok: false, error: failures.join('\n') }
    }
  }

  // Every pull before the first worktree: a branch that cannot be brought up to date is found
  // out while there is still nothing to roll back. The projects are separate repositories, so
  // they pull side by side, and each one is waited for even after another has failed, so that
  // the caller hears about all of them at once.
  if (opts.autoPull === true) {
    const pulls = await Promise.all(
      worktreeProjects.map(async (project) => {
        report(project, 'pull', 'running')
        const pulled = await pullProjectBaseBranch(project)
        if (pulled.ok) report(project, 'pull', 'done')
        else report(project, 'pull', 'failed', pulled.error)
        return { project, pulled }
      })
    )
    const failures = pulls.flatMap(({ project, pulled }) =>
      pulled.ok ? [] : [`Could not pull "${project.name}": ${pulled.error}`]
    )
    if (failures.length > 0) {
      return { ok: false, error: failures.join('\n') }
    }
  }

  for (const project of projects) {
    const baseWorktreeId = baseWorktreeIds.get(project.id)
    if (baseWorktreeId) {
      memberWorktreeIds.push(baseWorktreeId)
      continue
    }
    report(project, 'worktree', 'running')
    let result: Awaited<ReturnType<typeof worktreeApi.create>>
    try {
      result = await worktreeApi.create({
        projectId: project.id,
        projectPath: project.path,
        projectName: project.name,
        // An explicit answer was acted on above (pulled, or told not to), so the create itself
        // never pulls; left out, the setting decides inside it.
        ...(opts.autoPull === undefined ? {} : { autoPull: false }),
        ...(worktreeName ? { nameHint: worktreeName } : {})
      })
    } catch (error) {
      result = { success: false, error: error instanceof Error ? error.message : String(error) }
    }
    if (!result.success || !result.worktree) {
      report(project, 'worktree', 'failed', result.error ?? 'Unknown error')
      await rollback()
      return {
        ok: false,
        error: `Failed to create worktree in "${project.name}": ${result.error ?? 'Unknown error'}`
      }
    }
    // Insert WITHOUT selecting — deliberately NOT the createWorktree action, which selects
    // the new worktree and closes open file tabs.
    useWorktreeStore.getState().addWorktreeToProject(project.id, result.worktree)
    created.push({ project, worktree: result.worktree })
    // The create suffixes a name it finds taken (a leftover folder is one the check above
    // cannot see). A worktree under another name is not the one that was asked for.
    if (worktreeName && result.worktree.branch_name !== worktreeName) {
      const error = `the name "${worktreeName}" is already taken there`
      report(project, 'worktree', 'failed', error)
      await rollback()
      return { ok: false, error: `Failed to create worktree in "${project.name}": ${error}` }
    }
    memberWorktreeIds.push(result.worktree.id)
    report(project, 'worktree', 'done')
  }

  // Only fire setup scripts once every worktree has been created successfully — the
  // per-project create loop above can still fail partway through and roll back (delete)
  // earlier directories, and we don't want setup scripts racing that deletion.
  for (const { project, worktree } of created) {
    fireSetupScript(project.id, worktree.id, worktree.path)
  }

  let createResult: Awaited<ReturnType<typeof connectionApi.create>>
  try {
    createResult = await connectionApi.create(
      memberWorktreeIds,
      opts.savedProjectId ? { savedProjectId: opts.savedProjectId } : undefined
    )
  } catch (error) {
    createResult = {
      success: false,
      error: error instanceof Error ? error.message : String(error)
    }
  }
  if (!createResult.success || !createResult.connection) {
    await rollback()
    return {
      ok: false,
      error: `Failed to create connection: ${createResult.error || 'Unknown error'}`
    }
  }
  let connection = createResult.connection
  // connectionOps.create silently skips worktrees it cannot find; a connection missing a
  // member is not the one that was asked for.
  if ((connection.members?.length ?? 0) !== memberWorktreeIds.length) {
    try {
      await connectionApi.delete(connection.id)
    } catch {
      // Best-effort cleanup only
    }
    await rollback()
    return { ok: false, error: 'The connection is missing some of its worktrees.' }
  }
  insertConnectionLocally(connection)

  // The display name is a rename after the fact (connections.name stays the derived one). A
  // failed rename is not worth undoing a working connection; the derived name is returned.
  const customName = opts.customName?.trim()
  if (customName) {
    try {
      const renamed = await connectionApi.rename(connection.id, customName)
      if (renamed.success && renamed.connection) {
        connection = renamed.connection
        replaceConnectionLocally(connection)
      }
    } catch {
      // Keep the derived name
    }
  }

  // The connection and its worktrees exist from here on, so a failed save is reported as a
  // warning on a successful result: a caller that saw a failure would retry and create them all
  // a second time.
  let savedProjectId: string | null = connection.saved_project_id ?? opts.savedProjectId ?? null
  let warning: string | undefined
  if (opts.saveAsProject && !savedProjectId) {
    savedProjectId = await useConnectionStore.getState().saveConnectionAsProject(connection.id)
    if (!savedProjectId) {
      warning = 'The connection was created, but saving it as a project failed.'
    }
  }

  return {
    ok: true,
    connectionId: connection.id,
    connectionName: connection.custom_name || connection.name,
    connectionPath: connection.path,
    savedProjectId,
    ...(warning ? { warning } : {})
  }
}
