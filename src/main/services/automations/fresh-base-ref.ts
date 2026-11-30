import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const FETCH_TIMEOUT_MS = 60_000

/**
 * The commit-ish a run's fresh worktree starts from: the latest `origin/<branch>`, fetched now.
 * Unattended runs work on the shared code, never on this machine's state: an explicit ref makes
 * worktree creation cut a clean worktree (instead of duplicating a checkout of the branch with
 * its uncommitted files), and local unpushed commits are left out on purpose. With no remote or
 * a failed fetch, the local branch keeps the run going.
 */
export async function freshBaseRef(projectPath: string, branch: string): Promise<string> {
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
