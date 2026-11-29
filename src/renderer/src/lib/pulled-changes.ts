import type { GitPullFile, GitPullSummary } from '@shared/git-pull-summary'
import type { PulledChangesDisplay } from '@/stores/useSettingsStore'

/** The "After a pull" setting, until the user picks another. */
export const DEFAULT_PULLED_CHANGES_DISPLAY: PulledChangesDisplay = 'auto-hide'

/** How long the list of pulled files stays up in the 'auto-hide' mode. */
export const PULLED_CHANGES_AUTO_HIDE_MS = 10_000

/** A longer list than this shows its first `PULLED_FILES_PREVIEW` files and a "Show all". */
export const PULLED_FILES_INLINE_LIMIT = 6
export const PULLED_FILES_PREVIEW = 5

/** From this many files on, the list is folded into folders. */
export const PULLED_FILES_GROUP_FROM = 21

/** Folders listed by name before the rest are gathered under "Other folders". */
const MAX_NAMED_GROUPS = 7

/**
 * A value that is not one of the three modes (a settings row written before the setting
 * existed, a store mocked without the key) reads as the default.
 */
export function normalizePulledChangesDisplay(value: unknown): PulledChangesDisplay {
  return value === 'off' || value === 'auto-hide' || value === 'keep'
    ? value
    : DEFAULT_PULLED_CHANGES_DISPLAY
}

export const formatCount = (count: number): string => count.toLocaleString('en-US')

const plural = (count: number, noun: string): string =>
  `${formatCount(count)} ${noun}${count === 1 ? '' : 's'}`

export const pulledFilesLabel = (count: number): string => plural(count, 'file')
export const pulledCommitsLabel = (count: number): string => plural(count, 'commit')

/** "+1,103 −63", with only the sides that have lines; empty when a pull changed no lines. */
export function formatLineCounts(insertions: number, deletions: number): string {
  const parts: string[] = []
  if (insertions > 0) parts.push(`+${formatCount(insertions)}`)
  if (deletions > 0) parts.push(`−${formatCount(deletions)}`)
  return parts.join(' ')
}

/** "12 files", or "12 files · +1,103 −63" when lines changed. */
export function describePullTotals(
  summary: Pick<GitPullSummary, 'fileCount' | 'insertions' | 'deletions'>
): string {
  const lines = formatLineCounts(summary.insertions, summary.deletions)
  const files = pulledFilesLabel(summary.fileCount)
  return lines ? `${files} · ${lines}` : files
}

export interface PullOutcome {
  success: boolean
  updated?: boolean
  summary?: GitPullSummary
}

/**
 * The toast of a pull that worked. With the setting off it is the one the app always had.
 * Otherwise it says what came in, or that nothing did. A pull whose answer carries no
 * summary (a Mac on a version that does not report one) keeps the old words unless it
 * said outright that nothing changed.
 */
export function pullSuccessToast(
  outcome: PullOutcome,
  display: PulledChangesDisplay
): { message: string; description?: string } {
  if (display === 'off') return { message: 'Pulled successfully' }
  const { summary } = outcome
  if (summary && summary.commits > 0) {
    return {
      message: `Pulled ${pulledCommitsLabel(summary.commits)}`,
      description: describePullTotals(summary)
    }
  }
  if (summary) return { message: 'Pulled successfully', description: describePullTotals(summary) }
  if (outcome.updated === false) return { message: 'Already up to date' }
  return { message: 'Pulled successfully' }
}

/** One line for a "Pull all": what the repositories that got something got between them. */
export function describePullAllTotals(
  summaries: readonly (GitPullSummary | undefined)[]
): string | undefined {
  const pulled = summaries.filter((s): s is GitPullSummary => !!s && s.fileCount > 0)
  if (pulled.length === 0) return undefined
  const fileCount = pulled.reduce((sum, s) => sum + s.fileCount, 0)
  const insertions = pulled.reduce((sum, s) => sum + s.insertions, 0)
  const deletions = pulled.reduce((sum, s) => sum + s.deletions, 0)
  const lines = formatLineCounts(insertions, deletions)
  const where = `${pulledFilesLabel(fileCount)} in ${plural(pulled.length, 'repo')}`
  return lines ? `${where} · ${lines}` : where
}

export interface PulledFileGroup {
  /** The folder, from the worktree root; '' for files at the root. */
  key: string
  label: string
  /** The gathered tail of small folders: its rows show which folder each file is in. */
  other: boolean
  files: GitPullFile[]
  additions: number
  deletions: number
}

/** "components/kanban" for "apps/x/src/components/kanban": the end of a path says most. */
const folderLabel = (folder: string): string => {
  if (!folder) return 'Top level'
  const segments = folder.split('/')
  return segments.length <= 2 ? folder : segments.slice(-2).join('/')
}

export const folderOf = (path: string): string => {
  const slash = path.lastIndexOf('/')
  return slash < 0 ? '' : path.slice(0, slash)
}

export const fileNameOf = (path: string): string => {
  const slash = path.lastIndexOf('/')
  return slash < 0 ? path : path.slice(slash + 1)
}

/**
 * The files of a large pull by the folder they are in, the folder with the most files first,
 * so the list answers "where did this land" before "which files". Past
 * `MAX_NAMED_GROUPS` folders the rest share one "Other folders" group.
 */
export function groupPulledFiles(files: readonly GitPullFile[]): PulledFileGroup[] {
  const byFolder = new Map<string, PulledFileGroup>()
  for (const file of files) {
    const key = folderOf(file.path)
    let group = byFolder.get(key)
    if (!group) {
      group = { key, label: folderLabel(key), other: false, files: [], additions: 0, deletions: 0 }
      byFolder.set(key, group)
    }
    group.files.push(file)
    group.additions += file.additions
    group.deletions += file.deletions
  }

  // Array.prototype.sort is stable: folders of the same size stay in path order.
  const groups = [...byFolder.values()].sort((a, b) => b.files.length - a.files.length)
  if (groups.length <= MAX_NAMED_GROUPS + 1) return groups

  const rest = groups.slice(MAX_NAMED_GROUPS)
  const other: PulledFileGroup = {
    key: '\0other',
    label: 'Other folders',
    other: true,
    files: rest.flatMap((group) => group.files),
    additions: rest.reduce((sum, group) => sum + group.additions, 0),
    deletions: rest.reduce((sum, group) => sum + group.deletions, 0)
  }
  return [...groups.slice(0, MAX_NAMED_GROUPS), other]
}
