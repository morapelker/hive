/**
 * createConnectionProjectOp — a connection project made straight from git projects: no source
 * connection and no new worktrees, the same project row / symlink directory / AGENTS.md as
 * "Save as Project", and a base instance over the members' default worktrees.
 */
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn()
  })
}))

import { DatabaseService } from '../db/database'
import type { Project, Worktree } from '../db/types'
import {
  createConnectionOp,
  createConnectionProjectOp,
  saveConnectionAsProjectOp
} from './connection-ops'

const tempDirs: string[] = []
const tempHomes: string[] = []
let databaseLoadError: Error | null = null

const canRunDatabaseTests = (): boolean => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Database = require('better-sqlite3')
    const db = new Database(':memory:')
    db.close()
    return true
  } catch (error) {
    databaseLoadError = error as Error
    return false
  }
}

const describeIf = canRunDatabaseTests() ? describe : describe.skip

const makeDb = (): DatabaseService => {
  const dir = mkdtempSync(join(tmpdir(), 'hive-create-project-'))
  tempDirs.push(dir)
  const db = new DatabaseService(join(dir, 'state.sqlite'))
  db.init()
  return db
}

const stubHome = (): string => {
  const tempHome = mkdtempSync(join(tmpdir(), 'hive-create-project-home-'))
  tempHomes.push(tempHome)
  vi.stubEnv('HOME', tempHome)
  return tempHome
}

const symlinkExists = (path: string): boolean => {
  try {
    return lstatSync(path).isSymbolicLink()
  } catch {
    return false
  }
}

const seedProject = (db: DatabaseService, name: string): Project =>
  db.createProject({ name, path: `/tmp/hive-create-project-fixtures/${name}` })

const seedDefaultWorktree = (db: DatabaseService, project: Project, branch = 'main'): Worktree =>
  db.createWorktree({
    project_id: project.id,
    name: branch,
    branch_name: branch,
    path: project.path,
    is_default: true
  })

const connectionProjects = (db: DatabaseService): Project[] =>
  db.getAllProjects().filter((p) => p.kind === 'connection')

const projectDirs = (home: string): string[] => {
  const base = join(home, '.hive', 'connection-projects')
  return existsSync(base) ? readdirSync(base) : []
}

afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  for (const tempHome of tempHomes.splice(0)) rmSync(tempHome, { recursive: true, force: true })
})

describeIf('createConnectionProjectOp', () => {
  if (databaseLoadError) {
    it('skips when better-sqlite3 is not available for this Node runtime', () => {
      expect(databaseLoadError?.message).toBeTruthy()
    })
  }

  it('creates the project, its symlink directory and a base instance, with no other connection or worktree', async () => {
    const home = stubHome()
    const db = makeDb()
    const projectA = seedProject(db, 'proja')
    const projectB = seedProject(db, 'projb')
    const defaultA = seedDefaultWorktree(db, projectA)
    const defaultB = seedDefaultWorktree(db, projectB, 'develop')

    const result = await createConnectionProjectOp(db, [projectA.id, projectB.id], 'Publisher')

    expect(result.success).toBe(true)
    const project = result.project!
    expect(project.kind).toBe('connection')
    expect(project.name).toBe('Publisher')
    expect(JSON.parse(project.member_project_ids ?? '[]')).toEqual([projectA.id, projectB.id])

    // A directory under ~/.hive/connection-projects linking each member ROOT, with instructions
    expect(project.path.startsWith(join(home, '.hive', 'connection-projects'))).toBe(true)
    expect(symlinkExists(join(project.path, 'proja'))).toBe(true)
    expect(symlinkExists(join(project.path, 'projb'))).toBe(true)
    const agentsMd = readFileSync(join(project.path, 'AGENTS.md'), 'utf8')
    expect(agentsMd).toContain('proja')
    expect(agentsMd).toContain('projb')

    // The only connection is the base instance over the default worktrees
    const connections = db.getAllConnections()
    expect(connections).toHaveLength(1)
    expect(connections[0].id).toBe(result.baseConnection?.id)
    expect(connections[0].is_base).toBe(1)
    expect(connections[0].saved_project_id).toBe(project.id)
    expect(connections[0].members.map((m) => m.worktree_id).sort()).toEqual(
      [defaultA.id, defaultB.id].sort()
    )
    // No worktree was cut
    expect(db.getWorktreesByProject(projectA.id)).toHaveLength(1)
    expect(db.getWorktreesByProject(projectB.id)).toHaveLength(1)
    // A base instance is not a user launch: nothing lands in the recent connections
    expect(db.getRecentConnectionHistory()).toEqual([])

    db.close()
  })

  it('names the project after its members when no name is given', async () => {
    stubHome()
    const db = makeDb()
    const projectA = seedProject(db, 'proja')
    const projectB = seedProject(db, 'projb')

    const unnamed = await createConnectionProjectOp(db, [projectA.id, projectB.id])
    expect(unnamed.project?.name).toBe('proja + projb')

    const projectC = seedProject(db, 'projc')
    const blank = await createConnectionProjectOp(db, [projectA.id, projectC.id], '   ')
    expect(blank.project?.name).toBe('proja + projc')

    db.close()
  })

  it('refuses fewer than 2 distinct members, a missing member and a connection project as member', async () => {
    const home = stubHome()
    const db = makeDb()
    const projectA = seedProject(db, 'proja')
    const projectB = seedProject(db, 'projb')
    const projectC = seedProject(db, 'projc')

    expect(await createConnectionProjectOp(db, [projectA.id])).toMatchObject({
      success: false,
      error: 'A connection project needs at least 2 member projects'
    })
    expect(await createConnectionProjectOp(db, [projectA.id, projectA.id])).toMatchObject({
      success: false,
      error: 'A connection project needs at least 2 member projects'
    })
    expect(await createConnectionProjectOp(db, [projectA.id, 'gone'])).toMatchObject({
      success: false,
      error: 'Member project not found'
    })

    const nested = await createConnectionProjectOp(db, [projectA.id, projectB.id])
    expect(nested.success).toBe(true)
    expect(await createConnectionProjectOp(db, [projectC.id, nested.project!.id])).toMatchObject({
      success: false,
      error: 'A connection project cannot be a member of another'
    })

    // The refusals created nothing: one project, one directory
    expect(connectionProjects(db)).toHaveLength(1)
    expect(projectDirs(home)).toHaveLength(1)

    db.close()
  })

  it('refuses a member set a connection project already has, in any order, however it was made', async () => {
    const home = stubHome()
    const db = makeDb()
    const projectA = seedProject(db, 'proja')
    const projectB = seedProject(db, 'projb')
    const projectC = seedProject(db, 'projc')

    const first = await createConnectionProjectOp(db, [projectA.id, projectB.id], 'Stack')
    expect(first.success).toBe(true)
    expect(await createConnectionProjectOp(db, [projectB.id, projectA.id], 'Other')).toEqual({
      success: false,
      error: 'A project with these member projects already exists: "Stack"'
    })

    // One made with "Save as Project" counts as well
    const worktreeB = db.createWorktree({
      project_id: projectB.id,
      name: 'feature',
      branch_name: 'feature',
      path: `${projectB.path}/feature`
    })
    const worktreeC = db.createWorktree({
      project_id: projectC.id,
      name: 'feature',
      branch_name: 'feature',
      path: `${projectC.path}/feature`
    })
    const connection = await createConnectionOp(db, [worktreeB.id, worktreeC.id])
    const saved = await saveConnectionAsProjectOp(db, connection.connection!.id)
    expect(saved.success).toBe(true)
    expect(await createConnectionProjectOp(db, [projectC.id, projectB.id])).toMatchObject({
      success: false,
      error: `A project with these member projects already exists: "${saved.project!.name}"`
    })

    // A different set over the same projects is fine
    const wider = await createConnectionProjectOp(db, [projectA.id, projectB.id, projectC.id])
    expect(wider.success).toBe(true)

    expect(connectionProjects(db)).toHaveLength(3)
    expect(projectDirs(home)).toHaveLength(3)

    db.close()
  })
})
