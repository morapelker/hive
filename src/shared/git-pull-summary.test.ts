import { describe, expect, it } from 'vitest'
import { MAX_PULL_SUMMARY_FILES, parsePullDiff } from './git-pull-summary'

const z = (...fields: string[]): string => fields.join('\0') + '\0'

describe('parsePullDiff', () => {
  it('pairs each file with its status and line counts, and totals them', () => {
    const nameStatus = z('M', 'src/a.ts', 'A', 'src/b.ts', 'D', 'old.txt')
    const numstat = z('12\t3\tsrc/a.ts', '40\t0\tsrc/b.ts', '0\t7\told.txt')

    expect(parsePullDiff(nameStatus, numstat)).toEqual({
      fileCount: 3,
      insertions: 52,
      deletions: 10,
      files: [
        { path: 'src/a.ts', status: 'M', additions: 12, deletions: 3, binary: false },
        { path: 'src/b.ts', status: 'A', additions: 40, deletions: 0, binary: false },
        { path: 'old.txt', status: 'D', additions: 0, deletions: 7, binary: false }
      ]
    })
  })

  it('marks a binary file and counts no lines for it', () => {
    const result = parsePullDiff(z('M', 'icon.png'), z('-\t-\ticon.png'))

    expect(result.files).toEqual([
      { path: 'icon.png', status: 'M', additions: 0, deletions: 0, binary: true }
    ])
    expect(result.insertions).toBe(0)
    expect(result.deletions).toBe(0)
  })

  it('keeps a path with spaces, tabs and non-ASCII letters as git wrote it', () => {
    const path = 'docs/שלום world\tnotes.md'

    const result = parsePullDiff(z('A', path), z(`3\t0\t${path}`))

    expect(result.files).toEqual([{ path, status: 'A', additions: 3, deletions: 0, binary: false }])
  })

  it('takes a type change for a modified file', () => {
    expect(parsePullDiff(z('T', 'link'), z('1\t1\tlink')).files[0].status).toBe('M')
  })

  it('is empty for an empty diff', () => {
    expect(parsePullDiff('', '')).toEqual({ fileCount: 0, insertions: 0, deletions: 0, files: [] })
  })

  it('caps the list but still counts and totals every file', () => {
    const count = MAX_PULL_SUMMARY_FILES + 25
    const paths = Array.from({ length: count }, (_, i) => `f${String(i).padStart(4, '0')}.txt`)
    const nameStatus = z(...paths.flatMap((p) => ['M', p]))
    const numstat = z(...paths.map((p) => `1\t2\t${p}`))

    const result = parsePullDiff(nameStatus, numstat)

    expect(result.files).toHaveLength(MAX_PULL_SUMMARY_FILES)
    expect(result.fileCount).toBe(count)
    expect(result.insertions).toBe(count)
    expect(result.deletions).toBe(count * 2)
  })
})
