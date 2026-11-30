import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { DatabaseService } from '../../db/database'
import { getAutoPullSetting } from '../worktree-ops'

const execFileAsync = promisify(execFile)
const FETCH_TIMEOUT_MS = 60_000

/**
 * The commit-ish a run's fresh worktree starts from. Passing an explicit ref makes worktree
 * creation cut a clean worktree instead of duplicating a checkout of the branch (which would
 * copy its uncommitted files), but it also skips the auto-pull. So, when auto-pull is on, fetch
 * the branch here and start from `origin/<branch>`; with no remote, a failed fetch or auto-pull
 * off, start from the local branch.
 */
export async function freshBaseRef(
  db: DatabaseService,
  projectPath: string,
  branch: string
): Promise<string> {
  if (!getAutoPullSetting(db)) return branch
  try {
    await execFileAsync('git', ['fetch', 'origin', branch], {
      cwd: projectPath,
      timeout: FETCH_TIMEOUT_MS
    })
    await execFileAsync(
      'git',
      ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`],
      {
        cwd: projectPath
      }
    )
    return `origin/${branch}`
  } catch {
    return branch
  }
}
