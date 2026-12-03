import { Effect } from 'effect'
import { mkdirSync, mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { Db } from '../../src/main/effect/db/service'
import { APP_SETTINGS_DB_KEY } from '../../src/shared/types/settings'
import { makeTestDbLayer } from '../utils/db-effect-test-utils'
import { canRunDatabaseTests, createTestDatabase } from '../utils/db-test-utils'
import { expectExitSuccess, runEffect } from '../utils/effect-test-utils'

const gitServiceMocks = vi.hoisted(() => ({
  createWorktree: vi.fn(async () => ({
    success: true,
    name: 'fake-wt',
    path: '/tmp/fake-wt',
    branchName: 'feat/fake',
    baseBranch: 'main',
    pullInfo: { pulled: false, updated: false }
  })),
  archiveWorktree: vi.fn(async () => ({ success: true })),
  removeWorktree: vi.fn(async () => ({ success: true })),
  listWorktrees: vi.fn(async () => [] as Array<{ path: string; branch: string; isMain: boolean }>),
  pruneWorktrees: vi.fn(async () => undefined),
  duplicateWorktree: vi.fn(async () => ({
    success: true,
    name: 'dup',
    path: '/tmp/dup',
    branchName: 'feat/dup',
    baseBranch: 'main'
  })),
  renameBranch: vi.fn(async () => ({ success: true })),
  createWorktreeFromBranch: vi.fn(async () => ({
    success: true,
    name: 'fb',
    path: '/tmp/fb',
    branchName: 'feat/fb',
    baseBranch: 'main',
    pullInfo: { pulled: false, updated: false }
  }))
}))

vi.mock('../../src/main/services/git-service', () => ({
  createGitService: vi.fn(() => gitServiceMocks),
  isAutoNamedBranch: vi.fn(() => false)
}))

const eventMocks = vi.hoisted(() => ({
  emitWorktreeBranchRenamed: vi.fn(),
  emitGitBranchChanged: vi.fn()
}))

vi.mock('../../src/main/services/worktree-events', () => ({
  emitWorktreeBranchRenamed: eventMocks.emitWorktreeBranchRenamed
}))

vi.mock('../../src/main/services/git-events', () => ({
  emitGitBranchChanged: eventMocks.emitGitBranchChanged
}))

import {
  createWorktreeOpEffect,
  deleteWorktreeOpEffect,
  renameWorktreeBranchOpEffect,
  syncWorktreesOpEffect
} from '../../src/main/services/worktree-ops'

const describeIf = canRunDatabaseTests() ? describe : describe.skip

describeIf('Session 7: worktree-ops Effect orchestrators', () => {
  let testDb: ReturnType<typeof createTestDatabase>
  let projectId: string

  beforeEach(() => {
    testDb = createTestDatabase()
    const p = testDb.db.createProject({ name: 'p', path: '/tmp/p' })
    projectId = p.id
    vi.clearAllMocks()
  })

  afterEach(() => {
    testDb.cleanup()
  })

  const run = <A, E>(eff: Effect.Effect<A, E, Db>) =>
    runEffect(eff.pipe(Effect.provide(makeTestDbLayer(testDb.db))))

  test('createWorktreeOpEffect inserts a row and returns success', async () => {
    const result = expectExitSuccess(
      await run(createWorktreeOpEffect({ projectId, projectPath: '/tmp/p', projectName: 'p' }))
    )
    expect(result.success).toBe(true)
    expect(result.worktree?.path).toBe('/tmp/fake-wt')
    expect(testDb.db.getWorktreesByProject(projectId)).toHaveLength(1)
  })

  test('createWorktreeOpEffect lets an autoPull override win over the setting', async () => {
    const params = { projectId, projectPath: '/tmp/p', projectName: 'p' }
    const autoPullOf = (call: number): unknown =>
      (gitServiceMocks.createWorktree.mock.calls[call] as unknown[])[2]

    // No override: the setting decides, and it defaults to on.
    expectExitSuccess(await run(createWorktreeOpEffect(params)))
    expect(autoPullOf(0)).toMatchObject({ autoPull: true })

    expectExitSuccess(await run(createWorktreeOpEffect({ ...params, autoPull: false })))
    expect(autoPullOf(1)).toMatchObject({ autoPull: false })

    // With the setting off, an explicit true still pulls.
    testDb.db.setSetting(APP_SETTINGS_DB_KEY, JSON.stringify({ autoPullBeforeWorktree: false }))
    expectExitSuccess(await run(createWorktreeOpEffect(params)))
    expect(autoPullOf(2)).toMatchObject({ autoPull: false })

    expectExitSuccess(await run(createWorktreeOpEffect({ ...params, autoPull: true })))
    expect(autoPullOf(3)).toMatchObject({ autoPull: true })
  })

  test('createWorktreeOpEffect hands a nameHint to git and keeps the name from auto-rename', async () => {
    const params = { projectId, projectPath: '/tmp/p', projectName: 'p' }

    const named = expectExitSuccess(
      await run(createWorktreeOpEffect({ ...params, nameHint: 'checkout-flow' }))
    )
    expect((gitServiceMocks.createWorktree.mock.calls[0] as unknown[])[2]).toMatchObject({
      nameHint: 'checkout-flow'
    })
    expect(named.worktree?.branch_renamed).toBe(1)
    expect(testDb.db.getWorktree(named.worktree!.id)?.branch_renamed).toBe(1)

    // Without one, the breed name stays open to the auto-rename.
    const unnamed = expectExitSuccess(await run(createWorktreeOpEffect(params)))
    expect((gitServiceMocks.createWorktree.mock.calls[1] as unknown[])[2]).toMatchObject({
      nameHint: undefined
    })
    expect(unnamed.worktree?.branch_renamed).toBe(0)
  })

  test('deleteWorktreeOpEffect archives the worktree row', async () => {
    const wt = testDb.db.createWorktree({
      project_id: projectId,
      name: 'old',
      branch_name: 'b',
      path: '/tmp/old'
    })

    const result = expectExitSuccess(
      await run(
        deleteWorktreeOpEffect({
          worktreeId: wt.id,
          worktreePath: wt.path,
          branchName: wt.branch_name,
          projectPath: '/tmp/p',
          archive: true
        })
      )
    )

    expect(result.success).toBe(true)
    const after = testDb.db.getWorktree(wt.id)
    expect(after?.status).toBe('archived')
  })

  test('renameWorktreeBranchOpEffect emits rename + branch-changed events on success', async () => {
    const wt = testDb.db.createWorktree({
      project_id: projectId,
      name: 'feature-old',
      branch_name: 'feature-old',
      path: '/tmp/feature-old'
    })

    const result = expectExitSuccess(
      await run(
        renameWorktreeBranchOpEffect({
          worktreeId: wt.id,
          worktreePath: wt.path,
          oldBranch: 'feature-old',
          newBranch: 'feature-new'
        })
      )
    )

    expect(result.success).toBe(true)
    expect(testDb.db.getWorktree(wt.id)?.branch_name).toBe('feature-new')
    expect(eventMocks.emitWorktreeBranchRenamed).toHaveBeenCalledWith({
      worktreeId: wt.id,
      newBranch: 'feature-new',
      worktreePath: wt.path
    })
    expect(eventMocks.emitGitBranchChanged).toHaveBeenCalledWith({ worktreePath: wt.path })
  })

  test('renameWorktreeBranchOpEffect emits no events when the git rename fails', async () => {
    const wt = testDb.db.createWorktree({
      project_id: projectId,
      name: 'feature-old',
      branch_name: 'feature-old',
      path: '/tmp/feature-old'
    })
    gitServiceMocks.renameBranch.mockResolvedValueOnce({
      success: false,
      error: 'branch exists'
    } as never)

    const result = expectExitSuccess(
      await run(
        renameWorktreeBranchOpEffect({
          worktreeId: wt.id,
          worktreePath: wt.path,
          oldBranch: 'feature-old',
          newBranch: 'feature-new'
        })
      )
    )

    expect(result.success).toBe(false)
    expect(testDb.db.getWorktree(wt.id)?.branch_name).toBe('feature-old')
    expect(eventMocks.emitWorktreeBranchRenamed).not.toHaveBeenCalled()
    expect(eventMocks.emitGitBranchChanged).not.toHaveBeenCalled()
  })

  test('syncWorktreesOpEffect does not import the main checkout as an app worktree', async () => {
    const baseDir = mkdtempSync(join(tmpdir(), 'hive-main-sync-'))
    const configuredProjectPath = join(baseDir, 'configured-project-path')
    const gitMainPath = join(baseDir, 'git-main-checkout')
    mkdirSync(configuredProjectPath)
    mkdirSync(gitMainPath)
    gitServiceMocks.listWorktrees.mockResolvedValueOnce([
      { path: gitMainPath, branch: 'main', isMain: true }
    ])

    const result = expectExitSuccess(
      await run(
        syncWorktreesOpEffect({
          projectId,
          projectPath: configuredProjectPath
        })
      )
    )

    expect(result.success).toBe(true)
    expect(testDb.db.getWorktreesByProject(projectId)).toHaveLength(0)
  })
})
