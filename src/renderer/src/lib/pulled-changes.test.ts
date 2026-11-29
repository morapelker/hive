import { describe, expect, it } from 'vitest'
import type { GitPullFile, GitPullSummary } from '@shared/git-pull-summary'
import {
  DEFAULT_PULLED_CHANGES_DISPLAY,
  describePullAllTotals,
  describePullTotals,
  formatLineCounts,
  groupPulledFiles,
  normalizePulledChangesDisplay,
  pullSuccessToast
} from './pulled-changes'

const file = (path: string, additions = 1, deletions = 0): GitPullFile => ({
  path,
  status: 'M',
  additions,
  deletions,
  binary: false
})

const summary = (overrides: Partial<GitPullSummary> = {}): GitPullSummary => ({
  from: 'a'.repeat(40),
  to: 'b'.repeat(40),
  commits: 7,
  fileCount: 12,
  insertions: 1103,
  deletions: 63,
  files: [],
  ...overrides
})

describe('normalizePulledChangesDisplay', () => {
  it('keeps each of the three modes', () => {
    expect(normalizePulledChangesDisplay('off')).toBe('off')
    expect(normalizePulledChangesDisplay('auto-hide')).toBe('auto-hide')
    expect(normalizePulledChangesDisplay('keep')).toBe('keep')
  })

  it('reads anything else as the default, which lists the files for a while', () => {
    expect(DEFAULT_PULLED_CHANGES_DISPLAY).toBe('auto-hide')
    expect(normalizePulledChangesDisplay(undefined)).toBe('auto-hide')
    expect(normalizePulledChangesDisplay('always')).toBe('auto-hide')
    expect(normalizePulledChangesDisplay(true)).toBe('auto-hide')
  })
})

describe('line counts and totals', () => {
  it('writes only the sides that have lines', () => {
    expect(formatLineCounts(1103, 63)).toBe('+1,103 −63')
    expect(formatLineCounts(5, 0)).toBe('+5')
    expect(formatLineCounts(0, 9)).toBe('−9')
    expect(formatLineCounts(0, 0)).toBe('')
  })

  it('describes a pull by its files and lines', () => {
    expect(describePullTotals(summary())).toBe('12 files · +1,103 −63')
    expect(describePullTotals(summary({ fileCount: 1, insertions: 0, deletions: 0 }))).toBe(
      '1 file'
    )
  })

  it('adds up a Pull all over the repositories that got something', () => {
    expect(
      describePullAllTotals([
        summary({ fileCount: 6, insertions: 146, deletions: 93 }),
        undefined,
        summary({ fileCount: 2, insertions: 45, deletions: 2 })
      ])
    ).toBe('8 files in 2 repos · +191 −95')
    expect(describePullAllTotals([summary({ fileCount: 1, insertions: 0, deletions: 0 })])).toBe(
      '1 file in 1 repo'
    )
  })

  it('has nothing to say of a Pull all that brought nothing', () => {
    expect(describePullAllTotals([undefined, undefined])).toBeUndefined()
    expect(describePullAllTotals([])).toBeUndefined()
  })
})

describe('pullSuccessToast', () => {
  it("is the app's old toast when the setting is off, whatever came in", () => {
    expect(pullSuccessToast({ success: true, updated: true, summary: summary() }, 'off')).toEqual({
      message: 'Pulled successfully'
    })
    expect(pullSuccessToast({ success: true, updated: false }, 'off')).toEqual({
      message: 'Pulled successfully'
    })
  })

  it('says what came in, in both listing modes', () => {
    for (const display of ['auto-hide', 'keep'] as const) {
      expect(
        pullSuccessToast({ success: true, updated: true, summary: summary() }, display)
      ).toEqual({ message: 'Pulled 7 commits', description: '12 files · +1,103 −63' })
    }
    expect(
      pullSuccessToast({ success: true, summary: summary({ commits: 1, fileCount: 1 }) }, 'keep')
        .message
    ).toBe('Pulled 1 commit')
  })

  it('says so when there was nothing to pull', () => {
    expect(pullSuccessToast({ success: true, updated: false }, 'auto-hide')).toEqual({
      message: 'Already up to date'
    })
  })

  it('keeps the old words for an answer that carries no summary and no verdict', () => {
    expect(pullSuccessToast({ success: true, updated: true }, 'auto-hide')).toEqual({
      message: 'Pulled successfully'
    })
    expect(pullSuccessToast({ success: true }, 'keep')).toEqual({ message: 'Pulled successfully' })
  })
})

describe('groupPulledFiles', () => {
  it('groups by folder, the folder with the most files first', () => {
    const groups = groupPulledFiles([
      file('README.md'),
      file('src/lib/a.ts', 3, 1),
      file('src/lib/b.ts', 2, 0),
      file('src/components/kanban/Card.tsx', 10, 4),
      file('src/components/kanban/Column.tsx'),
      file('src/components/kanban/Board.tsx')
    ])

    expect(groups.map((g) => [g.label, g.files.length])).toEqual([
      ['components/kanban', 3],
      ['src/lib', 2],
      ['Top level', 1]
    ])
    expect(groups[0]).toMatchObject({
      key: 'src/components/kanban',
      other: false,
      additions: 12,
      deletions: 4
    })
    expect(groups[1]).toMatchObject({ additions: 5, deletions: 1 })
  })

  it('keeps folders of the same size in path order', () => {
    const groups = groupPulledFiles([file('b/x.ts'), file('a/x.ts'), file('c/x.ts')])
    expect(groups.map((g) => g.key)).toEqual(['b', 'a', 'c'])
  })

  it('gathers the long tail of folders under one group', () => {
    const files = [
      ...Array.from({ length: 4 }, (_, i) => file(`big/f${i}.ts`, 2, 1)),
      ...Array.from({ length: 12 }, (_, i) =>
        file(`small${String(i).padStart(2, '0')}/only.ts`, 1, 1)
      )
    ]

    const groups = groupPulledFiles(files)

    expect(groups).toHaveLength(8)
    expect(groups[0].key).toBe('big')
    const other = groups[groups.length - 1]
    expect(other).toMatchObject({ label: 'Other folders', other: true, additions: 6, deletions: 6 })
    expect(other.files).toHaveLength(6)
    // Every file is in exactly one group
    expect(groups.reduce((sum, g) => sum + g.files.length, 0)).toBe(files.length)
  })

  it('names up to eight folders without an "Other" group', () => {
    const groups = groupPulledFiles(Array.from({ length: 8 }, (_, i) => file(`d${i}/x.ts`)))
    expect(groups).toHaveLength(8)
    expect(groups.some((g) => g.other)).toBe(false)
  })

  it('is empty for no files', () => {
    expect(groupPulledFiles([])).toEqual([])
  })
})
