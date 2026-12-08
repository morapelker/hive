import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetRendererRpcClientForTests, setRendererRpcClient } from '@/api/rpc-client'

interface StoreWorktree {
  id: string
  is_default: boolean
  github_pr_number: number | null
}

const storeMocks = vi.hoisted(() => ({
  /** project id → its worktrees, as the worktree store holds them. */
  worktreesByProject: new Map<string, StoreWorktree[]>(),
  loadWorktrees: vi.fn(),
  updateWorktreeBranch: vi.fn(),
  projects: [] as { id: string; path: string; name: string }[]
}))

vi.mock('@/stores/useWorktreeStore', () => ({
  useWorktreeStore: {
    getState: vi.fn(() => ({
      worktreesByProject: storeMocks.worktreesByProject,
      loadWorktrees: storeMocks.loadWorktrees,
      updateWorktreeBranch: storeMocks.updateWorktreeBranch
    }))
  }
}))

vi.mock('@/stores/useProjectStore', () => ({
  useProjectStore: {
    getState: vi.fn(() => ({ projects: storeMocks.projects }))
  }
}))

import { planConnectionBranchRename, renameConnectionBranches } from './connection-rename-branches'

const member = (
  n: number,
  branch: string
): {
  worktree_id: string
  worktree_path: string
  worktree_branch: string
  project_id: string
  project_name: string
} => ({
  worktree_id: `worktree-${n}`,
  worktree_path: `/tmp/worktree-${n}`,
  worktree_branch: branch,
  project_id: `project-${n}`,
  project_name: `Project ${n}`
})

const callsTo = (request: ReturnType<typeof vi.fn>, method: string): unknown[] =>
  request.mock.calls.filter(([m]) => m === method).map(([, params]) => params)

describe('connection branch rename', () => {
  let request: ReturnType<typeof vi.fn>
  /** worktree path → what `gitOps.getBranchInfo` answers for it. */
  let branchInfo: Map<string, { name: string; tracking: string | null }>
  /** `${projectPath}:${branch}` of every branch that exists. */
  let existingBranches: Set<string>
  /** worktree path → the branches `gitOps.listBranchesWithStatus` lists for it. */
  let listedBranches: Map<string, { name: string; isRemote: boolean }[]>
  /** worktree id → the error its rename fails with. */
  let renameFailures: Map<string, string>

  const connection = { members: [member(1, 'corgi'), member(2, 'pug')] }

  beforeEach(() => {
    branchInfo = new Map()
    existingBranches = new Set()
    listedBranches = new Map()
    renameFailures = new Map()
    request = vi.fn(async (method: string, params?: unknown): Promise<unknown> => {
      if (method === 'gitOps.getBranchInfo') {
        const { worktreePath } = params as { worktreePath: string }
        const info = branchInfo.get(worktreePath)
        return info
          ? { success: true, branch: { ...info, ahead: 0, behind: 0 } }
          : { success: false, error: 'not a repository' }
      }
      if (method === 'gitOps.listBranchesWithStatus') {
        const { projectPath } = params as { projectPath: string }
        const listed = listedBranches.get(projectPath)
        if (!listed) return { success: false, branches: [], error: 'not a repository' }
        return {
          success: true,
          branches: listed.map((branch) => ({ ...branch, isCheckedOut: false }))
        }
      }
      if (method === 'worktreeOps.branchExists') {
        const { projectPath, branchName } = params as { projectPath: string; branchName: string }
        return existingBranches.has(`${projectPath}:${branchName}`)
      }
      if (method === 'worktreeOps.renameBranch') {
        const { worktreeId } = params as { worktreeId: string }
        const error = renameFailures.get(worktreeId)
        return error ? { success: false, error } : { success: true }
      }
      return null
    })
    setRendererRpcClient({ request, subscribe: vi.fn() })

    storeMocks.projects = [
      { id: 'project-1', path: '/tmp/project-1', name: 'Project 1' },
      { id: 'project-2', path: '/tmp/project-2', name: 'Project 2' }
    ]
    storeMocks.worktreesByProject.clear()
    storeMocks.worktreesByProject.set('project-1', [
      { id: 'worktree-1', is_default: false, github_pr_number: null }
    ])
    storeMocks.worktreesByProject.set('project-2', [
      { id: 'worktree-2', is_default: false, github_pr_number: null }
    ])
    storeMocks.loadWorktrees.mockReset()
    storeMocks.updateWorktreeBranch.mockReset()
  })

  afterEach(() => {
    resetRendererRpcClientForTests()
  })

  describe('renameConnectionBranches', () => {
    it('renames the branch of every member to the one name', async () => {
      const result = await renameConnectionBranches(connection, 'checkout-flow')

      expect(result).toEqual({ ok: true, branch: 'checkout-flow', renamed: 2 })
      expect(callsTo(request, 'worktreeOps.renameBranch')).toEqual([
        {
          worktreeId: 'worktree-1',
          worktreePath: '/tmp/worktree-1',
          oldBranch: 'corgi',
          newBranch: 'checkout-flow'
        },
        {
          worktreeId: 'worktree-2',
          worktreePath: '/tmp/worktree-2',
          oldBranch: 'pug',
          newBranch: 'checkout-flow'
        }
      ])
      expect(storeMocks.updateWorktreeBranch.mock.calls).toEqual([
        ['worktree-1', 'checkout-flow'],
        ['worktree-2', 'checkout-flow']
      ])
    })

    it('cleans the typed name up like the worktree name of a new connection', async () => {
      const result = await renameConnectionBranches(connection, 'Checkout Flow.lock')

      expect(result).toEqual({ ok: true, branch: 'checkout-flow', renamed: 2 })
    })

    it('refuses a name with nothing usable in it, without any RPC call', async () => {
      expect(await renameConnectionBranches(connection, '  ')).toEqual({
        ok: false,
        error: 'Enter a branch name.'
      })
      expect(await renameConnectionBranches(connection, '!!!')).toEqual({
        ok: false,
        error: '"!!!" cannot be used as a branch name.'
      })
      expect(request).not.toHaveBeenCalled()
    })

    it('renames nothing when a project already has a branch of that name', async () => {
      existingBranches.add('/tmp/project-2:checkout-flow')

      const result = await renameConnectionBranches(connection, 'checkout-flow')

      expect(result).toEqual({
        ok: false,
        error: '"Project 2" already has a branch named "checkout-flow".'
      })
      expect(callsTo(request, 'worktreeOps.renameBranch')).toEqual([])
    })

    it('names every project that has the branch', async () => {
      existingBranches.add('/tmp/project-1:checkout-flow')
      existingBranches.add('/tmp/project-2:checkout-flow')

      const result = await renameConnectionBranches(connection, 'checkout-flow')

      expect(result).toEqual({
        ok: false,
        error:
          '"Project 1" already has a branch named "checkout-flow".\n' +
          '"Project 2" already has a branch named "checkout-flow".'
      })
    })

    it('leaves a member alone that is already on the name', async () => {
      const result = await renameConnectionBranches(
        { members: [member(1, 'checkout-flow'), member(2, 'pug')] },
        'checkout-flow'
      )

      expect(result).toEqual({ ok: true, branch: 'checkout-flow', renamed: 1 })
      // Its own branch is not "taken": only the other project is asked
      expect(callsTo(request, 'worktreeOps.branchExists')).toEqual([
        { projectPath: '/tmp/project-2', branchName: 'checkout-flow' }
      ])
      expect(callsTo(request, 'worktreeOps.renameBranch')).toEqual([
        expect.objectContaining({ worktreeId: 'worktree-2', oldBranch: 'pug' })
      ])
    })

    it('does nothing when every member is already on the name', async () => {
      const result = await renameConnectionBranches(
        { members: [member(1, 'checkout-flow'), member(2, 'checkout-flow')] },
        'checkout-flow'
      )

      expect(result).toEqual({ ok: true, branch: 'checkout-flow', renamed: 0 })
      expect(callsTo(request, 'worktreeOps.renameBranch')).toEqual([])
    })

    it('never renames the base branch of a member that joined on it', async () => {
      storeMocks.worktreesByProject.set('project-2', [
        { id: 'worktree-2', is_default: true, github_pr_number: null }
      ])

      const result = await renameConnectionBranches(
        { members: [member(1, 'corgi'), member(2, 'main')] },
        'checkout-flow'
      )

      expect(result).toEqual({ ok: true, branch: 'checkout-flow', renamed: 1 })
      expect(callsTo(request, 'worktreeOps.renameBranch')).toEqual([
        expect.objectContaining({ worktreeId: 'worktree-1' })
      ])
    })

    it('refuses a connection whose members are all on their base branch', async () => {
      storeMocks.worktreesByProject.set('project-1', [
        { id: 'worktree-1', is_default: true, github_pr_number: null }
      ])
      storeMocks.worktreesByProject.set('project-2', [
        { id: 'worktree-2', is_default: true, github_pr_number: null }
      ])

      const result = await renameConnectionBranches(connection, 'checkout-flow')

      expect(result).toEqual({
        ok: false,
        error: 'This connection has no worktrees of its own to rename.'
      })
      expect(callsTo(request, 'worktreeOps.renameBranch')).toEqual([])
    })

    it('refuses two worktrees of one project: they cannot share a branch name', async () => {
      storeMocks.worktreesByProject.set('project-1', [
        { id: 'worktree-1', is_default: false, github_pr_number: null },
        { id: 'worktree-3', is_default: false, github_pr_number: null }
      ])
      const second = { ...member(3, 'beagle'), project_id: 'project-1', project_name: 'Project 1' }

      const result = await renameConnectionBranches(
        { members: [member(1, 'corgi'), second] },
        'checkout-flow'
      )

      expect(result).toEqual({
        ok: false,
        error:
          '"Project 1" has more than one worktree in this connection, and they cannot share one branch name.'
      })
      expect(callsTo(request, 'worktreeOps.renameBranch')).toEqual([])
    })

    it('renames the branch the checkout is really on, not the connection’s stale copy', async () => {
      branchInfo.set('/tmp/worktree-1', { name: 'renamed-in-terminal', tracking: null })

      await renameConnectionBranches(connection, 'checkout-flow')

      expect(callsTo(request, 'worktreeOps.renameBranch')[0]).toEqual(
        expect.objectContaining({ worktreeId: 'worktree-1', oldBranch: 'renamed-in-terminal' })
      )
    })

    it('refuses a member on a detached HEAD before anything is renamed', async () => {
      branchInfo.set('/tmp/worktree-2', { name: 'HEAD', tracking: null })

      const result = await renameConnectionBranches(connection, 'checkout-flow')

      expect(result).toEqual({
        ok: false,
        error: '"Project 2" is not on a branch (detached HEAD), so there is nothing to rename.'
      })
      expect(callsTo(request, 'worktreeOps.renameBranch')).toEqual([])
    })

    it('renames the earlier members back when a later rename fails', async () => {
      renameFailures.set('worktree-2', 'index.lock exists')

      const result = await renameConnectionBranches(connection, 'checkout-flow')

      expect(result).toEqual({
        ok: false,
        error: 'Could not rename the branch in "Project 2": index.lock exists'
      })
      expect(callsTo(request, 'worktreeOps.renameBranch')).toEqual([
        expect.objectContaining({ worktreeId: 'worktree-1', oldBranch: 'corgi' }),
        expect.objectContaining({ worktreeId: 'worktree-2', oldBranch: 'pug' }),
        {
          worktreeId: 'worktree-1',
          worktreePath: '/tmp/worktree-1',
          oldBranch: 'checkout-flow',
          newBranch: 'corgi'
        }
      ])
      expect(storeMocks.updateWorktreeBranch.mock.calls).toEqual([
        ['worktree-1', 'checkout-flow'],
        ['worktree-1', 'corgi']
      ])
    })

    it('says which branch stayed renamed when it could not be renamed back', async () => {
      let renames = 0
      request.mockImplementation(async (method: string): Promise<unknown> => {
        if (method === 'gitOps.getBranchInfo') return { success: false }
        if (method === 'worktreeOps.branchExists') return false
        if (method === 'worktreeOps.renameBranch') {
          renames += 1
          // 1: Project 1 renamed. 2: Project 2 fails. 3: Project 1 cannot be renamed back.
          return renames === 1 ? { success: true } : { success: false, error: 'locked' }
        }
        return null
      })

      const result = await renameConnectionBranches(connection, 'checkout-flow')

      expect(result).toEqual({
        ok: false,
        error:
          'Could not rename the branch in "Project 2": locked\n' +
          'The branch in "Project 1" was already renamed to "checkout-flow" and could not be renamed back.'
      })
    })
  })

  describe('planConnectionBranchRename', () => {
    it('lists the members to rename and the ones kept on their base branch', async () => {
      storeMocks.worktreesByProject.set('project-2', [
        { id: 'worktree-2', is_default: true, github_pr_number: null }
      ])

      const plan = await planConnectionBranchRename({
        members: [member(1, 'corgi'), member(2, 'main')]
      })

      expect(plan).toEqual({
        ok: true,
        targets: [
          {
            worktreeId: 'worktree-1',
            worktreePath: '/tmp/worktree-1',
            projectId: 'project-1',
            projectName: 'Project 1',
            projectPath: '/tmp/project-1',
            branch: 'corgi',
            pushed: false
          }
        ],
        kept: [{ projectName: 'Project 2', branch: 'main' }]
      })
    })

    it('marks a branch pushed when it tracks its own remote branch or has a pull request', async () => {
      // Tracks its own remote branch
      branchInfo.set('/tmp/worktree-1', { name: 'feature/x', tracking: 'origin/feature/x' })
      // Tracks the branch it was cut from: not pushed
      branchInfo.set('/tmp/worktree-2', { name: 'pug', tracking: 'origin/main' })

      const plan = await planConnectionBranchRename(connection)

      expect(plan.ok && plan.targets.map((t) => [t.projectName, t.pushed])).toEqual([
        ['Project 1', true],
        ['Project 2', false]
      ])

      storeMocks.worktreesByProject.set('project-2', [
        { id: 'worktree-2', is_default: false, github_pr_number: 42 }
      ])
      const withPr = await planConnectionBranchRename(connection)
      expect(withPr.ok && withPr.targets[1].pushed).toBe(true)
    })

    it('marks a branch pushed when a remote has it, though the branch tracks nothing', async () => {
      // Pushed with `git push origin feature/x`: no upstream was set
      branchInfo.set('/tmp/worktree-1', { name: 'feature/x', tracking: null })
      listedBranches.set('/tmp/worktree-1', [
        { name: 'feature/x', isRemote: false },
        { name: 'origin/main', isRemote: true },
        { name: 'origin/feature/x', isRemote: true }
      ])
      // The remote has other branches, one of them only starting with the name: not pushed
      branchInfo.set('/tmp/worktree-2', { name: 'pug', tracking: null })
      listedBranches.set('/tmp/worktree-2', [
        { name: 'pug', isRemote: false },
        { name: 'origin/main', isRemote: true },
        { name: 'origin/pug-2', isRemote: true },
        { name: 'origin/team/pug', isRemote: true }
      ])

      const plan = await planConnectionBranchRename(connection)

      expect(plan.ok && plan.targets.map((t) => [t.projectName, t.pushed])).toEqual([
        ['Project 1', true],
        ['Project 2', false]
      ])
    })

    it('does not count a local branch of the name, and not pushed when the branches cannot be listed', async () => {
      // A local branch that only looks like a remote one
      branchInfo.set('/tmp/worktree-1', { name: 'corgi', tracking: null })
      listedBranches.set('/tmp/worktree-1', [
        { name: 'corgi', isRemote: false },
        { name: 'origin/corgi', isRemote: false }
      ])
      // worktree-2: its branches cannot be listed
      branchInfo.set('/tmp/worktree-2', { name: 'pug', tracking: null })

      const plan = await planConnectionBranchRename(connection)

      expect(plan.ok && plan.targets.map((t) => t.pushed)).toEqual([false, false])
    })

    it('loads the worktrees of a project the store does not have yet', async () => {
      storeMocks.worktreesByProject.delete('project-2')
      storeMocks.loadWorktrees.mockImplementation(async (projectId: string) => {
        storeMocks.worktreesByProject.set(projectId, [
          { id: 'worktree-2', is_default: false, github_pr_number: null }
        ])
      })

      const plan = await planConnectionBranchRename(connection)

      expect(storeMocks.loadWorktrees).toHaveBeenCalledWith('project-2', { force: true })
      expect(plan.ok && plan.targets).toHaveLength(2)
    })

    it('fails when a member worktree cannot be found, rather than guess it is renameable', async () => {
      storeMocks.worktreesByProject.delete('project-2')
      storeMocks.loadWorktrees.mockResolvedValue(undefined)

      expect(await planConnectionBranchRename(connection)).toEqual({
        ok: false,
        error: 'The worktree of "Project 2" was not found.'
      })
    })
  })
})
