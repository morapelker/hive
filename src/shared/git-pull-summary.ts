/**
 * What a pull brought into a worktree: the commits it added and the files they changed.
 *
 * Read from the repository after the pull (the commit HEAD was at before it, against the one
 * it is at now), never from what `git pull` printed: git scales the `+++---` bar of its
 * diffstat down, so the per-file counts cannot be read back from it, and a pull that rebases
 * prints no file list at all.
 */

export type GitPullFileStatus = 'A' | 'M' | 'D'

export interface GitPullFile {
  /** Path from the worktree root, with forward slashes. */
  path: string
  status: GitPullFileStatus
  additions: number
  deletions: number
  /** Git counts no lines for a binary file: `additions` and `deletions` are 0. */
  binary: boolean
}

export interface GitPullSummary {
  /** HEAD before the pull (full sha): what the pulled files are compared with. */
  from: string
  /** HEAD after the pull (full sha). */
  to: string
  /** Commits the pull fetched that the worktree did not have. */
  commits: number
  /** Every file the pull changed, including those past the cap of `files`. */
  fileCount: number
  insertions: number
  deletions: number
  /** The changed files in path order, at most `MAX_PULL_SUMMARY_FILES` of them. */
  files: GitPullFile[]
}

/** A pull of thousands of files is told by its totals; the list stops here. */
export const MAX_PULL_SUMMARY_FILES = 300

const toStatus = (code: string): GitPullFileStatus => {
  const letter = code.charAt(0)
  // Anything else git may report between two commits (T: type change) is a changed file.
  return letter === 'A' || letter === 'D' ? letter : 'M'
}

const toCount = (value: string): number => {
  const count = Number.parseInt(value, 10)
  return Number.isFinite(count) && count > 0 ? count : 0
}

/**
 * Reads `git diff --name-status --no-renames -z` and `git diff --numstat --no-renames -z` of
 * the same two commits. NUL-terminated on purpose: with `-z` git writes a path as it is,
 * where a newline-terminated listing quotes and escapes anything outside ASCII.
 */
export function parsePullDiff(
  nameStatus: string,
  numstat: string
): Pick<GitPullSummary, 'fileCount' | 'insertions' | 'deletions' | 'files'> {
  const files = new Map<string, GitPullFile>()

  // status NUL path NUL, repeated
  const statusFields = nameStatus.split('\0')
  for (let i = 0; i + 1 < statusFields.length; i += 2) {
    const path = statusFields[i + 1]
    if (!statusFields[i] || !path) continue
    files.set(path, {
      path,
      status: toStatus(statusFields[i]),
      additions: 0,
      deletions: 0,
      binary: false
    })
  }

  // added TAB deleted TAB path NUL, repeated; a binary file has "-" for both counts
  let insertions = 0
  let deletions = 0
  for (const record of numstat.split('\0')) {
    if (!record) continue
    const [added, deleted, ...pathParts] = record.split('\t')
    const path = pathParts.join('\t')
    if (!path) continue
    const file =
      files.get(path) ??
      ({ path, status: 'M', additions: 0, deletions: 0, binary: false } satisfies GitPullFile)
    file.binary = added === '-' && deleted === '-'
    file.additions = toCount(added)
    file.deletions = toCount(deleted)
    files.set(path, file)
    insertions += file.additions
    deletions += file.deletions
  }

  const all = [...files.values()]
  return {
    fileCount: all.length,
    insertions,
    deletions,
    files: all.slice(0, MAX_PULL_SUMMARY_FILES)
  }
}
