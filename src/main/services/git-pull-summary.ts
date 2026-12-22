import type { SimpleGit } from 'simple-git'
import { parsePullDiff, type GitPullSummary } from '@shared/git-pull-summary'

/** The full sha of HEAD, or null on a branch with no commit yet. */
export async function headRevision(git: SimpleGit): Promise<string | null> {
  try {
    const sha = (await git.revparse(['-q', '--verify', 'HEAD'])).trim()
    return sha.length > 0 ? sha : null
  } catch {
    return null
  }
}

const countRevisions = async (git: SimpleGit, range: string): Promise<number> => {
  try {
    const count = Number.parseInt((await git.raw(['rev-list', '--count', range])).trim(), 10)
    return Number.isFinite(count) && count > 0 ? count : 0
  } catch {
    return 0
  }
}

/**
 * What the pull that just ended changed, given the HEAD it started from (`headRevision`
 * taken before it). Null when HEAD did not move ("Already up to date"), and when the
 * repository cannot be read: a pull that worked is never failed for want of its summary.
 *
 * The files are the difference between the two commits, which holds for a fast-forward, a
 * merge and a rebase alike: in each, what changed between the tree before and the tree after
 * is what came from the remote. The commits are counted up to FETCH_HEAD, the tip the pull
 * fetched, so that neither the merge commit a pull makes nor the local commits a rebase
 * rewrites are counted as pulled.
 */
export async function summarizePull(
  git: SimpleGit,
  before: string | null
): Promise<GitPullSummary | null> {
  try {
    if (!before) return null
    const after = await headRevision(git)
    if (!after || after === before) return null

    const [nameStatus, numstat] = await Promise.all([
      git.raw(['diff', '--name-status', '--no-renames', '-z', before, after]),
      git.raw(['diff', '--numstat', '--no-renames', '-z', before, after])
    ])
    const commits =
      (await countRevisions(git, `${before}..FETCH_HEAD`)) ||
      (await countRevisions(git, `${before}..${after}`))

    return { from: before, to: after, commits, ...parsePullDiff(nameStatus, numstat) }
  } catch {
    return null
  }
}
