import { existsSync, statSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { basename, join, resolve } from 'path'
import { Effect, Layer } from 'effect'

import { APP_SETTINGS_DB_KEY } from '@shared/types/settings'
import type { DatabaseService } from '../db/database'
import type { Worktree } from '../db/types'
import { worktreeRepo } from '../effect/db/repos/worktrees'
import { makeDbService } from '../effect/db/layers'
import { getRuntime as getDbRuntime } from '../effect/db/runtime'
import { Db } from '../effect/db/service'
import { type BreedType } from './breed-names'
import { emitGitBranchChanged } from './git-events'
import { readHeadBranch } from './git-head'
import { createGitService, isAutoNamedBranch } from './git-service'
import { createLogger } from './logger'
import { isSameOrAncestorPath, normalizeWorktreePath } from './path-utils'
import { assignPort, releasePort } from './port-registry'
import { scriptRunner } from './script-runner'
import {
  healStaleBaseBranches,
  reconcileWorktreeBranch,
  recordBranchRename,
  worktreeNameForBranch
} from './worktree-branch-reconcile'
import { emitWorktreeBranchRenamed } from './worktree-events'

const log = createLogger({ component: 'WorktreeOps' })

export interface CreateWorktreeParams {
  projectId: string
  projectPath: string
  projectName: string
  /**
   * Overrides the user's auto-pull setting for this one creation. Auto-pull fast-forwards the
   * branch the worktree is cut from (the project checkout's current branch) from origin first.
   * The New Connection dialog passes its "pull latest" switch here.
   */
  autoPull?: boolean
  /**
   * Name the new branch and worktree this instead of picking a breed name (suffixed -2, -3...
   * when it is taken). The New Connection dialog passes its "worktree name" here.
   */
  nameHint?: string
}

export interface DeleteWorktreeParams {
  worktreeId: string
  worktreePath: string
  /** Empty for a detached-HEAD worktree: there is no branch, so archive only removes it. */
  branchName: string
  projectPath: string
  archive: boolean
}

export interface SyncWorktreesParams {
  projectId: string
  projectPath: string
}

/**
 * What only code inside the app can say about a sync. It travels next to the params and is
 * never read from them: the request schema of `worktreeOps.sync` has no such field, so no
 * window can set it.
 */
export interface SyncWorktreesInternalOptions {
  /**
   * The caller is the dev folder move, reconciling the project it has just moved once git's
   * worktree links are repaired. Every other sync of that project stands back until the move
   * is finished (see `isOwedDevFolderMove`).
   */
  readonly forDevFolderMove?: boolean
}

export interface DuplicateWorktreeParams {
  projectId: string
  projectPath: string
  projectName: string
  sourceBranch: string
  sourceWorktreePath: string
  nameHint?: string
}

export interface RenameBranchParams {
  worktreeId: string
  worktreePath: string
  oldBranch: string
  newBranch: string
}

export interface CreateFromBranchParams {
  projectId: string
  projectPath: string
  projectName: string
  branchName: string
  prNumber?: number
  nameHint?: string
  /**
   * Overrides the user's auto-pull setting when set. Auto-pull fast-forwards
   * `branchName` from origin inside whichever checkout holds it before the
   * worktree is cut (git layer `syncBranchWithOrigin`). Remote launch passes
   * false together with `baseRef`: prepare has already fetched, and the
   * shared remote clone's checkouts must not move under other sessions.
   */
  autoPull?: boolean
  /**
   * Commit-ish to base the new worktree on instead of `branchName`. Remote
   * launch passes `origin/<branch>`: the branch may exist only on origin
   * (no local ref on the remote clone), and prepare has already fetched and
   * verified it.
   */
  baseRef?: string
}

export interface WorktreeResult {
  success: boolean
  worktree?: Worktree
  error?: string
  pullInfo?: {
    pulled: boolean
    updated: boolean
  }
}

export interface SimpleResult {
  success: boolean
  error?: string
}

function getImportedWorktreeName(branch: string, worktreePath: string): string {
  return branch || basename(worktreePath)
}

/**
 * Sanity check before auto-importing a path from `git worktree list` into the
 * DB as a Hive worktree. Once imported, the path becomes deletable through
 * the UI, so a bad entry (a home directory, a real project checkout, an
 * ancestor of the project) must never get in. Returns a human-readable
 * refusal reason, or null when the import is safe.
 *
 * A linked worktree always has a `.git` *file* pointing at the parent repo;
 * a `.git` directory means the path is the main working tree of some other
 * repository (the incident case: a stray ~/.git made the home directory look
 * like a worktree) and must never be imported.
 */
export function getWorktreeImportRefusalReason(
  worktreePath: string,
  projectPath: string
): string | null {
  const path = normalizeWorktreePath(worktreePath)
  const project = normalizeWorktreePath(projectPath)
  const home = normalizeWorktreePath(homedir())

  if (isSameOrAncestorPath(path, home)) {
    return 'path is the user home directory or an ancestor of it'
  }
  if (isSameOrAncestorPath(path, project)) {
    return 'path is the project path or an ancestor of it'
  }
  try {
    if (statSync(join(worktreePath, '.git')).isDirectory()) {
      return 'path is a main working tree of another repository (.git is a directory)'
    }
  } catch {
    // No .git entry at all: not a linked worktree checkout on disk.
    return 'path has no .git entry (not a linked worktree)'
  }
  return null
}

/**
 * Where throwaway checkouts live: the OS temp directory and its usual aliases, each both as
 * written and resolved (macOS links /tmp and /var into /private), so a path matches whether
 * or not it still exists to be resolved.
 */
function getTempRoots(): string[] {
  const candidates =
    process.platform === 'win32' ? [tmpdir()] : [tmpdir(), '/tmp', '/var/tmp', '/private/tmp']
  return [...new Set(candidates.flatMap((root) => [resolve(root), normalizeWorktreePath(root)]))]
}

/**
 * True for a detached-HEAD worktree that lives in a temp directory. Those are scratch
 * checkouts made outside the app (`git worktree add --detach /tmp/baseline <sha>`, typically
 * by an agent comparing against a commit), not work anyone wants in the sidebar, so sync
 * leaves them out. A detached worktree anywhere else was put there on purpose and still
 * imports.
 */
export function isScratchDetachedWorktree(branch: string, worktreePath: string): boolean {
  if (branch) return false
  const path = normalizeWorktreePath(worktreePath)
  return getTempRoots().some((root) => root !== path && isSameOrAncestorPath(root, path))
}

export function getBreedType(db: DatabaseService): BreedType {
  try {
    const settingsJson = db.getSetting(APP_SETTINGS_DB_KEY)
    if (settingsJson) {
      const settings = JSON.parse(settingsJson)
      if (settings.breedType === 'cats') return 'cats'
    }
  } catch {
    // Fall back to dogs.
  }
  return 'dogs'
}

export function getAutoPullSetting(db: DatabaseService): boolean {
  try {
    const settingsJson = db.getSetting(APP_SETTINGS_DB_KEY)
    if (settingsJson) {
      const settings = JSON.parse(settingsJson)
      return settings.autoPullBeforeWorktree !== false
    }
  } catch {
    // Default to true if settings can't be read.
  }
  return true
}

const getBreedTypeEffect: Effect.Effect<BreedType, never, Db> = Effect.gen(function* () {
  const db = yield* Db
  const svc = yield* db.raw
  return getBreedType(svc)
})

const getAutoPullEffect: Effect.Effect<boolean, never, Db> = Effect.gen(function* () {
  const db = yield* Db
  const svc = yield* db.raw
  return getAutoPullSetting(svc)
})

const copyContextFromProject = (
  projectId: string,
  targetWorktreeId: string
): Effect.Effect<void, never, Db> =>
  worktreeRepo.getActiveByProject(projectId).pipe(
    Effect.flatMap((existing) => {
      const sourceWithContext = existing.find((w) => w.id !== targetWorktreeId && w.context)
      return sourceWithContext
        ? worktreeRepo.updateContext(targetWorktreeId, sourceWithContext.context)
        : Effect.void
    }),
    Effect.catchAll(() => Effect.void)
  )

const errMessage = (e: unknown): string =>
  e instanceof Error ? e.message : typeof e === 'string' ? e : 'Unknown error'

const toEnvelope = <A>(
  eff: Effect.Effect<A, unknown, Db>,
  onSuccess: (a: A) => WorktreeResult,
  context: string
): Effect.Effect<WorktreeResult, never, Db> =>
  eff.pipe(
    Effect.map(onSuccess),
    Effect.catchAll((e) => {
      log.error(`${context} failed`, e instanceof Error ? e : new Error(errMessage(e)))
      return Effect.succeed({ success: false, error: errMessage(e) })
    })
  )

const toSimpleEnvelope = <A>(
  eff: Effect.Effect<A, unknown, Db>,
  context: string
): Effect.Effect<SimpleResult, never, Db> =>
  eff.pipe(
    Effect.map(() => ({ success: true })),
    Effect.catchAll((e) => {
      log.error(`${context} failed`, e instanceof Error ? e : new Error(errMessage(e)))
      return Effect.succeed({ success: false, error: errMessage(e) })
    })
  )

export const createWorktreeOpEffect = (
  params: CreateWorktreeParams
): Effect.Effect<WorktreeResult, never, Db> =>
  toEnvelope(
    Effect.gen(function* () {
      log.info('Creating worktree', {
        projectName: params.projectName,
        projectId: params.projectId
      })
      const breedType = yield* getBreedTypeEffect
      const autoPullEnabled = yield* getAutoPullEffect

      const db = yield* Db
      const svc = yield* db.raw
      const project = svc.getProject(params.projectId)

      const gitService = createGitService(params.projectPath)
      const result = yield* Effect.tryPromise(() =>
        gitService.createWorktree(params.projectName, breedType, {
          autoPull: params.autoPull ?? autoPullEnabled,
          nameHint: params.nameHint,
          worktreeCreateScript: project?.worktree_create_script ?? null
        })
      )

      if (!result.success || !result.name || !result.path || !result.branchName) {
        log.warn('Worktree creation failed', {
          error: result.error,
          projectName: params.projectName
        })
        return {
          success: false,
          error: result.error || 'Failed to create worktree'
        }
      }

      const createdWorktree = yield* worktreeRepo.create({
        project_id: params.projectId,
        name: result.name,
        branch_name: result.branchName,
        path: result.path,
        base_branch: result.baseBranch
      })

      // A chosen name is kept: never auto-renamed after the first session title.
      const worktree = params.nameHint
        ? ((yield* worktreeRepo.update(createdWorktree.id, { branch_renamed: 1 })) ??
          createdWorktree)
        : createdWorktree

      yield* copyContextFromProject(params.projectId, worktree.id)

      if (project?.auto_assign_port) {
        const port = assignPort(worktree.path)
        log.info('Auto-assigned port to new worktree', {
          worktreeId: worktree.id,
          path: worktree.path,
          port
        })
      }

      log.info('Worktree created successfully', { name: result.name, path: result.path })
      return {
        success: true,
        worktree,
        pullInfo: result.pullInfo
      }
    }),
    (out) => out,
    'createWorktreeOp'
  )

export const deleteWorktreeOpEffect = (
  params: DeleteWorktreeParams
): Effect.Effect<SimpleResult, never, Db> =>
  toSimpleEnvelope(
    Effect.gen(function* () {
      const worktree = yield* worktreeRepo.get(params.worktreeId)
      if (worktree?.is_default) {
        return yield* Effect.fail(new Error('Cannot archive or delete the default worktree'))
      }

      const db = yield* Db
      const svc = yield* db.raw
      const project = worktree?.project_id ? svc.getProject(worktree.project_id) : null
      if (project?.archive_script) {
        const commands = [project.archive_script]
        log.info('Running archive script before worktree deletion', {
          worktreeId: params.worktreeId
        })
        const scriptResult = yield* Effect.tryPromise(() =>
          scriptRunner.runAndWait(commands, params.worktreePath, 30000)
        )
        if (scriptResult.success) {
          log.info('Archive script completed successfully', { output: scriptResult.output })
        } else {
          log.warn('Archive script failed, proceeding with archival anyway', {
            error: scriptResult.error,
            output: scriptResult.output
          })
        }
      }

      const gitService = createGitService(params.projectPath)
      // A detached-HEAD worktree has no branch: archiving it is just removing it.
      // The branch to delete is the one the checkout is on, read before the checkout goes:
      // the caller's name is a copy, and after a rename it names a branch that is gone, so
      // the renamed branch would be left behind.
      const branchName = params.branchName
        ? (readHeadBranch(params.worktreePath, { linkedOnly: true }) ?? params.branchName)
        : ''
      const result =
        params.archive && branchName
          ? yield* Effect.tryPromise(() =>
              gitService.archiveWorktree(params.worktreePath, branchName)
            )
          : yield* Effect.tryPromise(() => gitService.removeWorktree(params.worktreePath))

      if (!result.success) {
        return yield* Effect.fail(new Error(result.error || 'Git operation failed'))
      }

      releasePort(params.worktreePath)
      yield* worktreeRepo.archive(params.worktreeId)
    }),
    'deleteWorktreeOp'
  )

/**
 * Why a directory still recorded as an active worktree can no longer serve as
 * one, or null when it still looks like a linked worktree checkout. Sync uses
 * it to retire rows whose directory outlived its git registration.
 *
 * The incident shape: `git worktree remove --force` deleted the `.git` link
 * and the `.git/worktrees/<id>` registration but failed with "Directory not
 * empty" (a session was still writing into the checkout), so the delete op
 * errored and the row stayed active. Git run inside such a directory walks up
 * to whatever repository contains it — a stray ~/.git in production — and the
 * sidebar then shows that repository's branch and status under this project.
 */
export function getOrphanedWorktreeDirReason(worktreePath: string): string | null {
  let gitEntry
  try {
    gitEntry = statSync(join(worktreePath, '.git'))
  } catch {
    return 'directory has no .git entry (left behind by a partial git worktree remove)'
  }
  if (gitEntry.isDirectory()) {
    return 'directory is a main working tree of another repository (.git is a directory)'
  }
  return null
}

/**
 * Whether a dev folder move of this project still owes its follow-up steps. Between the moment
 * the folders are in their new place and the moment git's worktree links are repaired, git
 * lists the project's worktrees at paths that no longer exist. A sync in that window would
 * archive their rows and `git worktree prune` would drop their registrations for good, so the
 * repair that is still owed would find nothing to repair. The move leaves a note in the
 * database for exactly as long as that holds.
 *
 * A database that cannot answer reads as "no move": a sync that needs the database fails on
 * its own a line later.
 */
function isOwedDevFolderMove(svc: DatabaseService, projectId: string): boolean {
  try {
    if (typeof svc.readPendingDevFolderMove !== 'function') return false
    return svc.readPendingDevFolderMove()?.projectId === projectId
  } catch {
    return false
  }
}

export const syncWorktreesOpEffect = (
  params: SyncWorktreesParams,
  internal: SyncWorktreesInternalOptions = {}
): Effect.Effect<SimpleResult, never, Db> =>
  toSimpleEnvelope(
    Effect.gen(function* () {
      const db = yield* Db
      const svc = yield* db.raw

      // Rows and registrations are left exactly as they are: importing is skipped too, since
      // after a move to another disk git still lists the worktrees of the old copy. Asked
      // before git is set up for the folder: the note also waits while the disk that holds the
      // moved folder is away, and git cannot be set up for a folder that is not there.
      if (internal.forDevFolderMove !== true && isOwedDevFolderMove(svc, params.projectId)) {
        log.info('Leaving worktrees as they are: a dev folder move of the project is unfinished', {
          projectId: params.projectId
        })
        return
      }

      const gitService = createGitService(params.projectPath)
      const normalizedProjectPath = normalizeWorktreePath(params.projectPath)
      const project = svc.getProject(params.projectId)

      const gitWorktrees = yield* Effect.tryPromise(() => gitService.listWorktrees())
      const normalizedGitWorktrees = gitWorktrees.map((worktree) => ({
        ...worktree,
        normalizedPath: normalizeWorktreePath(worktree.path)
      }))
      const gitWorktreePaths = new Set(normalizedGitWorktrees.map((w) => w.normalizedPath))
      const gitMainPathSet = new Set(
        normalizedGitWorktrees.filter((w) => w.isMain).map((w) => w.normalizedPath)
      )

      const dbWorktrees = yield* worktreeRepo.getActiveByProject(params.projectId)
      const dbWorktreePaths = new Set(dbWorktrees.map((w) => normalizeWorktreePath(w.path)))

      for (const gitWorktree of normalizedGitWorktrees) {
        if (
          gitWorktree.isMain ||
          gitWorktree.normalizedPath === normalizedProjectPath ||
          dbWorktreePaths.has(gitWorktree.normalizedPath)
        ) {
          continue
        }
        if (!existsSync(gitWorktree.path)) {
          log.info('Skipping missing git worktree during sync', {
            projectId: params.projectId,
            path: gitWorktree.path,
            branch: gitWorktree.branch
          })
          continue
        }

        if (isScratchDetachedWorktree(gitWorktree.branch, gitWorktree.path)) {
          log.info('Skipping detached scratch worktree in a temp directory during sync', {
            projectId: params.projectId,
            path: gitWorktree.path
          })
          continue
        }

        const refusalReason = getWorktreeImportRefusalReason(gitWorktree.path, params.projectPath)
        if (refusalReason) {
          log.warn('Refusing to import unsafe git worktree path during sync', {
            projectId: params.projectId,
            path: gitWorktree.path,
            branch: gitWorktree.branch,
            reason: refusalReason
          })
          continue
        }

        const importedName = getImportedWorktreeName(gitWorktree.branch, gitWorktree.path)
        log.info('Importing git worktree into database', {
          projectId: params.projectId,
          path: gitWorktree.path,
          branch: gitWorktree.branch,
          name: importedName
        })
        const importedWorktree = yield* worktreeRepo.create({
          project_id: params.projectId,
          name: importedName,
          branch_name: gitWorktree.branch,
          path: gitWorktree.path
        })

        if (project?.auto_assign_port) {
          const port = assignPort(importedWorktree.path)
          log.info('Auto-assigned port to imported worktree', {
            worktreeId: importedWorktree.id,
            path: importedWorktree.path,
            port
          })
        }
      }

      const gitBranchByPath = new Map(
        normalizedGitWorktrees.map((w) => [w.normalizedPath, w.branch])
      )

      for (const dbWorktree of dbWorktrees) {
        const normalizedDbWorktreePath = normalizeWorktreePath(dbWorktree.path)
        if (!dbWorktree.is_default && gitMainPathSet.has(normalizedDbWorktreePath)) {
          yield* worktreeRepo.archive(dbWorktree.id)
          continue
        }

        if (!gitWorktreePaths.has(normalizedDbWorktreePath)) {
          if (!existsSync(dbWorktree.path)) {
            if (dbWorktree.is_default) continue
            yield* worktreeRepo.archive(dbWorktree.id)
            continue
          }
          const orphanReason = dbWorktree.is_default
            ? null
            : getOrphanedWorktreeDirReason(dbWorktree.path)
          if (orphanReason) {
            log.warn('Archiving worktree whose directory is no longer a linked worktree', {
              projectId: params.projectId,
              worktreeId: dbWorktree.id,
              path: dbWorktree.path,
              branch: dbWorktree.branch_name,
              reason: orphanReason
            })
            releasePort(dbWorktree.path)
            yield* worktreeRepo.archive(dbWorktree.id)
            continue
          }
        }

        const gitBranch = gitBranchByPath.get(normalizedDbWorktreePath)
        if (gitBranch === undefined) continue
        if (gitBranch && gitBranch !== dbWorktree.branch_name) {
          // On another branch than recorded (renamed or switched outside the app): the row
          // follows, and a rename takes the worktrees based on the old name with it.
          yield* Effect.tryPromise(() =>
            reconcileWorktreeBranch(svc, dbWorktree, { liveBranch: gitBranch })
          )
        } else if (gitBranch !== dbWorktree.branch_name) {
          // Detached HEAD: the row keeps no branch. Its display name is left alone — a HEAD
          // that is detached for the length of a rebase comes back to the same branch, and a
          // name replaced meanwhile would never follow a branch again.
          log.info('Worktree HEAD is detached, clearing its branch in the DB', {
            worktreeId: dbWorktree.id,
            oldBranch: dbWorktree.branch_name
          })
          yield* worktreeRepo.update(dbWorktree.id, { branch_name: gitBranch })
        } else if (dbWorktree.name !== dbWorktree.branch_name) {
          const isAutoName = isAutoNamedBranch(dbWorktree.name.toLowerCase())
          if (isAutoName) {
            const healedName = getImportedWorktreeName(dbWorktree.branch_name, dbWorktree.path)
            yield* worktreeRepo.update(dbWorktree.id, { name: healedName })
          }
        }
      }

      // Bases that went stale through a rename nobody saw (the app was closed, or the rename
      // predates the app keeping bases in step). Never fails the sync.
      yield* Effect.tryPromise(() =>
        healStaleBaseBranches(svc, params.projectId, params.projectPath)
      ).pipe(
        Effect.catchAll((error) =>
          Effect.sync(() =>
            log.warn('Could not check the base branches of the project', {
              projectId: params.projectId,
              error: error instanceof Error ? error.message : String(error)
            })
          )
        )
      )

      yield* Effect.tryPromise(() => gitService.pruneWorktrees())
    }),
    'syncWorktreesOp'
  )

export const duplicateWorktreeOpEffect = (
  params: DuplicateWorktreeParams
): Effect.Effect<WorktreeResult, never, Db> =>
  toEnvelope(
    Effect.gen(function* () {
      log.info('Duplicating worktree', {
        sourceBranch: params.sourceBranch,
        projectName: params.projectName
      })
      if (!params.sourceBranch) {
        return {
          success: false,
          error: 'Detached HEAD worktrees cannot be duplicated'
        }
      }

      const db = yield* Db
      const svc = yield* db.raw
      const project = svc.getProject(params.projectId)

      const gitService = createGitService(params.projectPath)
      const result = yield* Effect.tryPromise(() =>
        gitService.duplicateWorktree(
          params.sourceBranch,
          params.sourceWorktreePath,
          params.projectName,
          params.nameHint,
          { worktreeCreateScript: project?.worktree_create_script ?? null }
        )
      )

      if (!result.success || !result.name || !result.path || !result.branchName) {
        log.warn('Worktree duplication failed', { error: result.error })
        return {
          success: false,
          error: result.error || 'Failed to duplicate worktree'
        }
      }

      const worktree = yield* worktreeRepo.create({
        project_id: params.projectId,
        name: result.name,
        branch_name: result.branchName,
        path: result.path,
        base_branch: result.baseBranch
      })

      const sourceWorktree = yield* worktreeRepo.getByPath(params.sourceWorktreePath)
      if (sourceWorktree?.context) {
        yield* worktreeRepo.updateContext(worktree.id, sourceWorktree.context)
      }

      if (project?.auto_assign_port) {
        const port = assignPort(worktree.path)
        log.info('Auto-assigned port to duplicated worktree', {
          worktreeId: worktree.id,
          path: worktree.path,
          port
        })
      }

      log.info('Worktree duplicated successfully', { name: result.name, path: result.path })
      return { success: true, worktree }
    }),
    (out) => out,
    'duplicateWorktreeOp'
  )

export const renameWorktreeBranchOpEffect = (
  params: RenameBranchParams
): Effect.Effect<SimpleResult, never, Db> =>
  toSimpleEnvelope(
    Effect.gen(function* () {
      log.info('Renaming worktree branch', {
        worktreePath: params.worktreePath,
        oldBranch: params.oldBranch,
        newBranch: params.newBranch
      })
      const db = yield* Db
      const svc = yield* db.raw

      // The caller's `oldBranch` is the renderer's copy of the name. Bring the row up to date
      // first (a rename made outside the app re-points its dependents here), then rename the
      // branch the checkout is really on: `git branch -m` of a name that is gone only fails.
      const recorded = yield* worktreeRepo.get(params.worktreeId)
      const worktree = recorded
        ? yield* Effect.tryPromise(() => reconcileWorktreeBranch(svc, recorded))
        : null
      const oldBranch =
        readHeadBranch(params.worktreePath, { linkedOnly: !recorded?.is_default }) ??
        params.oldBranch
      if (!oldBranch) {
        return yield* Effect.fail(new Error('Detached HEAD worktrees cannot be renamed'))
      }

      if (oldBranch !== params.newBranch) {
        const gitService = createGitService(params.worktreePath)
        const result = yield* Effect.tryPromise(() =>
          gitService.renameBranch(params.worktreePath, oldBranch, params.newBranch)
        )
        if (!result.success) {
          return yield* Effect.fail(new Error(result.error || 'Rename failed'))
        }
      }

      const name = worktree ? worktreeNameForBranch(worktree, params.newBranch) : undefined
      yield* worktreeRepo.update(params.worktreeId, {
        branch_name: params.newBranch,
        branch_renamed: 1,
        ...(name !== undefined ? { name } : {})
      })
      if (worktree) {
        recordBranchRename(svc, {
          projectId: worktree.project_id,
          worktreeId: worktree.id,
          oldBranch,
          newBranch: params.newBranch
        })
      }

      emitWorktreeBranchRenamed({
        worktreeId: params.worktreeId,
        newBranch: params.newBranch,
        worktreePath: params.worktreePath,
        oldBranch,
        ...(worktree ? { projectId: worktree.project_id } : {})
      })
      emitGitBranchChanged({ worktreePath: params.worktreePath })
    }),
    'renameWorktreeBranchOp'
  )

export const createWorktreeFromBranchOpEffect = (
  params: CreateFromBranchParams
): Effect.Effect<WorktreeResult, never, Db> =>
  toEnvelope(
    Effect.gen(function* () {
      log.info('Creating worktree from branch', {
        projectName: params.projectName,
        branchName: params.branchName
      })
      const breedType = yield* getBreedTypeEffect
      const autoPullEnabled = yield* getAutoPullEffect

      const db = yield* Db
      const svc = yield* db.raw
      const project = svc.getProject(params.projectId)

      const gitService = createGitService(params.projectPath)
      const result = yield* Effect.tryPromise(() =>
        gitService.createWorktreeFromBranch(
          params.projectName,
          params.branchName,
          breedType,
          params.prNumber,
          {
            autoPull: params.autoPull ?? autoPullEnabled,
            nameHint: params.nameHint,
            worktreeCreateScript: project?.worktree_create_script ?? null,
            baseRef: params.baseRef
          }
        )
      )
      if (!result.success || !result.path) {
        return {
          success: false,
          error: result.error || 'Failed to create worktree from branch'
        }
      }

      const worktree = yield* worktreeRepo.create({
        project_id: params.projectId,
        name: result.name || params.branchName,
        branch_name: result.branchName || params.branchName,
        path: result.path,
        base_branch: result.baseBranch
      })

      if (params.nameHint) {
        yield* worktreeRepo.update(worktree.id, { branch_renamed: 1 })
      }

      yield* copyContextFromProject(params.projectId, worktree.id)

      if (project?.auto_assign_port) {
        const port = assignPort(worktree.path)
        log.info('Auto-assigned port to worktree from branch', {
          worktreeId: worktree.id,
          path: worktree.path,
          port
        })
      }

      return { success: true, worktree, pullInfo: result.pullInfo }
    }),
    (out) => out,
    'createWorktreeFromBranchOp'
  )

const runWithOptionalDb = <A>(
  effect: Effect.Effect<A, never, Db>,
  db?: DatabaseService
): Promise<A> => {
  if (!db) return getDbRuntime().runPromise(effect)
  return Effect.runPromise(effect.pipe(Effect.provide(Layer.succeed(Db, makeDbService(db)))))
}

type LegacyOrCurrent<P> = [params: P] | [db: DatabaseService, params: P]

const parseArgs = <P>(args: LegacyOrCurrent<P>): { db?: DatabaseService; params: P } =>
  args.length === 1 ? { params: args[0] } : { db: args[0], params: args[1] }

const hasRawDb = (db: DatabaseService): boolean =>
  typeof (db as unknown as { getRawDb?: unknown }).getRawDb === 'function'

const duplicateWorktreeOpLegacy = async (
  db: DatabaseService,
  params: DuplicateWorktreeParams
): Promise<WorktreeResult> => {
  log.info('Duplicating worktree', {
    sourceBranch: params.sourceBranch,
    projectName: params.projectName
  })

  if (!params.sourceBranch) {
    return {
      success: false,
      error: 'Detached HEAD worktrees cannot be duplicated'
    }
  }

  try {
    const gitService = createGitService(params.projectPath)
    const result = await gitService.duplicateWorktree(
      params.sourceBranch,
      params.sourceWorktreePath,
      params.projectName,
      params.nameHint
    )

    if (!result.success || !result.name || !result.path || !result.branchName) {
      log.warn('Worktree duplication failed', { error: result.error })
      return {
        success: false,
        error: result.error || 'Failed to duplicate worktree'
      }
    }

    const worktree = db.createWorktree({
      project_id: params.projectId,
      name: result.name,
      branch_name: result.branchName,
      path: result.path,
      base_branch: result.baseBranch
    })

    const sourceWorktree = db.getWorktreeByPath(params.sourceWorktreePath)
    if (sourceWorktree?.context) {
      db.updateWorktreeContext(worktree.id, sourceWorktree.context)
    }

    const project = db.getProject(params.projectId)
    if (project?.auto_assign_port) {
      const port = assignPort(worktree.path)
      log.info('Auto-assigned port to duplicated worktree', {
        worktreeId: worktree.id,
        path: worktree.path,
        port
      })
    }

    log.info('Worktree duplicated successfully', { name: result.name, path: result.path })
    return { success: true, worktree }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'
    log.error('Worktree duplication error', error instanceof Error ? error : new Error(message), {
      params
    })
    return {
      success: false,
      error: message
    }
  }
}

export function createWorktreeOp(params: CreateWorktreeParams): Promise<WorktreeResult>
export function createWorktreeOp(
  db: DatabaseService,
  params: CreateWorktreeParams
): Promise<WorktreeResult>
export function createWorktreeOp(
  ...args: LegacyOrCurrent<CreateWorktreeParams>
): Promise<WorktreeResult> {
  const { db, params } = parseArgs(args)
  return runWithOptionalDb(createWorktreeOpEffect(params), db)
}

export function deleteWorktreeOp(params: DeleteWorktreeParams): Promise<SimpleResult>
export function deleteWorktreeOp(
  db: DatabaseService,
  params: DeleteWorktreeParams
): Promise<SimpleResult>
export function deleteWorktreeOp(
  ...args: LegacyOrCurrent<DeleteWorktreeParams>
): Promise<SimpleResult> {
  const { db, params } = parseArgs(args)
  return runWithOptionalDb(deleteWorktreeOpEffect(params), db)
}

export function syncWorktreesOp(params: SyncWorktreesParams): Promise<SimpleResult>
/** For a caller inside the app that has something to say about the sync (see the options). */
export function syncWorktreesOp(
  db: DatabaseService | undefined,
  params: SyncWorktreesParams,
  internal: SyncWorktreesInternalOptions
): Promise<SimpleResult>
// Declared last on purpose: a test double of this function is typed after the last overload.
export function syncWorktreesOp(
  db: DatabaseService,
  params: SyncWorktreesParams
): Promise<SimpleResult>
export function syncWorktreesOp(
  ...args:
    | LegacyOrCurrent<SyncWorktreesParams>
    | [
        db: DatabaseService | undefined,
        params: SyncWorktreesParams,
        internal: SyncWorktreesInternalOptions
      ]
): Promise<SimpleResult> {
  if (args.length === 3) {
    const [db, params, internal] = args
    return runWithOptionalDb(syncWorktreesOpEffect(params, internal), db)
  }
  const { db, params } = parseArgs(args)
  return runWithOptionalDb(syncWorktreesOpEffect(params), db)
}

export function duplicateWorktreeOp(params: DuplicateWorktreeParams): Promise<WorktreeResult>
export function duplicateWorktreeOp(
  db: DatabaseService,
  params: DuplicateWorktreeParams
): Promise<WorktreeResult>
export function duplicateWorktreeOp(
  ...args: LegacyOrCurrent<DuplicateWorktreeParams>
): Promise<WorktreeResult> {
  const { db, params } = parseArgs(args)
  if (db && !hasRawDb(db)) return duplicateWorktreeOpLegacy(db, params)
  return runWithOptionalDb(duplicateWorktreeOpEffect(params), db)
}

export function renameWorktreeBranchOp(params: RenameBranchParams): Promise<SimpleResult>
export function renameWorktreeBranchOp(
  db: DatabaseService,
  params: RenameBranchParams
): Promise<SimpleResult>
export function renameWorktreeBranchOp(
  ...args: LegacyOrCurrent<RenameBranchParams>
): Promise<SimpleResult> {
  const { db, params } = parseArgs(args)
  return runWithOptionalDb(renameWorktreeBranchOpEffect(params), db)
}

export function createWorktreeFromBranchOp(params: CreateFromBranchParams): Promise<WorktreeResult>
export function createWorktreeFromBranchOp(
  db: DatabaseService,
  params: CreateFromBranchParams
): Promise<WorktreeResult>
export function createWorktreeFromBranchOp(
  ...args: LegacyOrCurrent<CreateFromBranchParams>
): Promise<WorktreeResult> {
  const { db, params } = parseArgs(args)
  return runWithOptionalDb(createWorktreeFromBranchOpEffect(params), db)
}
