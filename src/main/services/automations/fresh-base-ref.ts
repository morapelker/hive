import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const NETWORK_TIMEOUT_MS = 60_000

const git = async (cwd: string, args: string[], timeout?: number): Promise<string> =>
  (await execFileAsync('git', args, { cwd, timeout })).stdout.trim()

const hasRef = async (cwd: string, ref: string): Promise<boolean> => {
  try {
    await git(cwd, ['rev-parse', '--verify', '--quiet', ref])
    return true
  } catch {
    return false
  }
}

/** The branch the remote marks as default (its HEAD), asked live, else as last recorded. */
async function remoteDefaultBranch(cwd: string): Promise<string | null> {
  try {
    const out = await git(cwd, ['ls-remote', '--symref', 'origin', 'HEAD'], NETWORK_TIMEOUT_MS)
    const match = out.match(/^ref: refs\/heads\/(\S+)\s+HEAD/m)
    if (match) return match[1]
  } catch {
    // Offline or no remote: try what the last clone/fetch recorded.
  }
  try {
    const ref = await git(cwd, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'])
    return ref.replace(/^refs\/remotes\/origin\//, '') || null
  } catch {
    return null
  }
}

/**
 * Where a run's fresh worktree starts: the latest version of the repository's default branch.
 *
 * The default branch is the remote's (its HEAD, else `main` / `master`), never whatever is
 * checked out in the project folder, which is often a feature branch. It is fetched now and the
 * worktree is cut from `origin/<branch>`: unattended runs work on the shared code, so this
 * machine's unpushed commits and uncommitted files are left out on purpose (an explicit ref also
 * stops worktree creation from duplicating a checkout). With no remote, or offline with nothing
 * known, the local `main` / `master` is used, and `fallback` as a last resort.
 */
export async function latestDefaultBase(
  projectPath: string,
  fallback: string
): Promise<{ branch: string; ref: string }> {
  const remoteBranch = await remoteDefaultBranch(projectPath)
  const candidates = [remoteBranch, 'main', 'master'].filter((b): b is string => !!b)
  for (const branch of candidates) {
    try {
      // An explicit destination: a single-branch clone's fetch mapping would otherwise not
      // update `origin/<branch>` for any branch but the one it was cloned with.
      await git(
        projectPath,
        ['fetch', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`],
        NETWORK_TIMEOUT_MS
      )
    } catch {
      // Offline, or the remote has no such branch: a ref fetched earlier still counts.
    }
    if (await hasRef(projectPath, `refs/remotes/origin/${branch}`)) {
      return { branch, ref: `origin/${branch}` }
    }
  }
  for (const branch of ['main', 'master']) {
    if (await hasRef(projectPath, `refs/heads/${branch}`)) return { branch, ref: branch }
  }
  return { branch: fallback, ref: fallback }
}
