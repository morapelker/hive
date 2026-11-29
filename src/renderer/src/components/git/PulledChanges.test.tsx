import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitPullFile, GitPullSummary } from '@shared/git-pull-summary'
import { PULLED_CHANGES_AUTO_HIDE_MS } from '@/lib/pulled-changes'
import { useFileViewerStore } from '@/stores/useFileViewerStore'
import { resetPulledChangesForTests, usePulledChangesStore } from '@/stores/usePulledChangesStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { PulledChanges } from './PulledChanges'

const WORKTREE = '/repo/main'
const FROM = 'a5ea6494b3f1' + '0'.repeat(28)

const file = (path: string, overrides: Partial<GitPullFile> = {}): GitPullFile => ({
  path,
  status: 'M',
  additions: 1,
  deletions: 0,
  binary: false,
  ...overrides
})

const summaryOf = (
  files: GitPullFile[],
  overrides: Partial<GitPullSummary> = {}
): GitPullSummary => ({
  from: FROM,
  to: 'b'.repeat(40),
  commits: 7,
  fileCount: files.length,
  insertions: files.reduce((sum, f) => sum + f.additions, 0),
  deletions: files.reduce((sum, f) => sum + f.deletions, 0),
  files,
  ...overrides
})

const THREE_FILES = [
  file('package.json', { additions: 1, deletions: 1 }),
  file('src/lib/effort-border.ts', { status: 'A', additions: 95 }),
  file('src/old/legacy.ts', { status: 'D', additions: 0, deletions: 74 })
]

const pull = (summary: GitPullSummary, worktreePath = WORKTREE): void => {
  act(() => usePulledChangesStore.getState().record(worktreePath, summary))
}

const wait = (ms: number): void => {
  act(() => {
    vi.advanceTimersByTime(ms)
  })
}

const rowPaths = (): string[] =>
  screen
    .queryAllByTestId(/^pulled-file-/)
    .map((row) => row.getAttribute('data-testid')!.replace('pulled-file-', ''))

describe('PulledChanges', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-29T10:00:00Z'))
    useSettingsStore.setState({ pulledChangesDisplay: 'auto-hide' })
    resetPulledChangesForTests()
    useFileViewerStore.setState({ openFiles: new Map(), activeFilePath: null, activeDiff: null })
  })

  afterEach(() => {
    // Unmount first: clearing the store under a mounted list is an update outside act().
    cleanup()
    resetPulledChangesForTests()
    vi.useRealTimers()
  })

  it('shows nothing before any pull', () => {
    const { container } = render(<PulledChanges worktreePath={WORKTREE} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('lists what the pull brought in: the totals, the commits, each file with its lines', () => {
    render(<PulledChanges worktreePath={WORKTREE} />)

    pull(summaryOf(THREE_FILES))

    const list = screen.getByTestId('pulled-changes')
    expect(screen.getByTestId('pulled-changes-count')).toHaveTextContent('3')
    expect(screen.getByTestId('pulled-changes-collapse')).toHaveTextContent('+96')
    expect(screen.getByTestId('pulled-changes-collapse')).toHaveTextContent('−75')
    expect(list).toHaveTextContent('7 commits · just now')
    expect(rowPaths()).toEqual(['package.json', 'src/lib/effort-border.ts', 'src/old/legacy.ts'])

    const added = screen.getByTestId('pulled-file-src/lib/effort-border.ts')
    expect(added).toHaveTextContent('effort-border.ts')
    expect(added).toHaveTextContent('src/lib')
    expect(added).toHaveTextContent('+95')
    expect(added).not.toHaveTextContent('−')
    expect(added.querySelector('[title="Added by the pull"]')).toHaveTextContent('A')

    const deleted = screen.getByTestId('pulled-file-src/old/legacy.ts')
    expect(deleted).toHaveTextContent('−74')
    expect(deleted.querySelector('[title="Deleted by the pull"]')).toHaveTextContent('D')
  })

  it('marks a binary file instead of counting its lines', () => {
    render(<PulledChanges worktreePath={WORKTREE} />)
    pull(summaryOf([file('icon.png', { additions: 0, binary: true })]))

    expect(screen.getByTestId('pulled-file-icon.png')).toHaveTextContent('bin')
  })

  it('shows only the pull of its own worktree', () => {
    render(<PulledChanges worktreePath={WORKTREE} />)
    pull(summaryOf(THREE_FILES), '/repo/other')

    expect(screen.queryByTestId('pulled-changes')).not.toBeInTheDocument()
  })

  it('opens a pulled file as a diff against the commit the pull started from', () => {
    render(<PulledChanges worktreePath={WORKTREE} />)
    pull(summaryOf(THREE_FILES))

    fireEvent.click(screen.getByTestId('pulled-file-src/lib/effort-border.ts'))

    expect(useFileViewerStore.getState().activeDiff).toMatchObject({
      worktreePath: WORKTREE,
      filePath: 'src/lib/effort-border.ts',
      fileName: 'effort-border.ts',
      staged: false,
      isUntracked: false,
      compareBranch: 'a5ea6494b3f1'
    })
  })

  describe('a list too long to show whole', () => {
    const twelve = Array.from({ length: 12 }, (_, i) =>
      file(`src/f${String(i).padStart(2, '0')}.ts`)
    )

    it('shows the first five files of a dozen, and the rest on request', () => {
      render(<PulledChanges worktreePath={WORKTREE} />)
      pull(summaryOf(twelve))

      expect(rowPaths()).toEqual(twelve.slice(0, 5).map((f) => f.path))
      const showAll = screen.getByTestId('pulled-changes-show-all')
      expect(showAll).toHaveTextContent('Show all 12 files')

      fireEvent.click(showAll)

      expect(rowPaths()).toEqual(twelve.map((f) => f.path))
      expect(screen.queryByTestId('pulled-changes-show-all')).not.toBeInTheDocument()
    })

    it('shows six files whole: a "Show all" for one more row is no help', () => {
      render(<PulledChanges worktreePath={WORKTREE} />)
      pull(summaryOf(twelve.slice(0, 6)))

      expect(rowPaths()).toHaveLength(6)
      expect(screen.queryByTestId('pulled-changes-show-all')).not.toBeInTheDocument()
    })

    it('folds a large pull into its folders, closed, the largest first', () => {
      const many = [
        ...Array.from({ length: 15 }, (_, i) =>
          file(`app/components/kanban/K${i}.tsx`, { additions: 2 })
        ),
        ...Array.from({ length: 6 }, (_, i) => file(`app/lib/l${i}.ts`)),
        file('README.md')
      ]
      render(<PulledChanges worktreePath={WORKTREE} />)
      pull(summaryOf(many))

      expect(rowPaths()).toEqual([])
      const kanban = screen.getByTestId('pulled-group-components/kanban')
      expect(kanban).toHaveTextContent('15')
      expect(kanban).toHaveTextContent('+30')
      expect(kanban).toHaveAttribute('aria-expanded', 'false')
      expect(screen.getByTestId('pulled-group-app/lib')).toHaveTextContent('6')
      expect(screen.getByTestId('pulled-group-Top level')).toHaveTextContent('1')

      fireEvent.click(kanban)

      expect(kanban).toHaveAttribute('aria-expanded', 'true')
      expect(rowPaths()).toHaveLength(15)
      expect(rowPaths()[0]).toBe('app/components/kanban/K0.tsx')

      fireEvent.click(kanban)
      expect(rowPaths()).toEqual([])
    })

    it('says how many files a very large pull left out of the list', () => {
      const listed = Array.from({ length: 30 }, (_, i) => file(`src/f${i}.ts`))
      render(<PulledChanges worktreePath={WORKTREE} />)
      pull(summaryOf(listed, { fileCount: 666 }))

      expect(screen.getByTestId('pulled-changes-count')).toHaveTextContent('666')
      expect(screen.getByTestId('pulled-changes-unlisted')).toHaveTextContent(
        'and 636 files more, not listed'
      )
    })
  })

  describe('with the setting on "List for 10 seconds"', () => {
    it('folds the list into one line of totals after ten seconds', () => {
      render(<PulledChanges worktreePath={WORKTREE} />)
      pull(summaryOf(THREE_FILES))
      expect(screen.getByTestId('pulled-changes-timer')).toBeInTheDocument()

      wait(PULLED_CHANGES_AUTO_HIDE_MS - 1)
      expect(screen.getByTestId('pulled-changes')).toBeInTheDocument()

      wait(1)

      expect(screen.queryByTestId('pulled-changes')).not.toBeInTheDocument()
      const line = screen.getByTestId('pulled-changes-line')
      expect(line).toHaveTextContent('Pulled 3 files')
      expect(line).toHaveTextContent('+96')
      expect(line).toHaveTextContent('−75')
      expect(line).toHaveTextContent('just now')
      expect(rowPaths()).toEqual([])
    })

    it('opens the list again from the line, this time to stay', () => {
      render(<PulledChanges worktreePath={WORKTREE} />)
      pull(summaryOf(THREE_FILES))
      wait(PULLED_CHANGES_AUTO_HIDE_MS)

      fireEvent.click(screen.getByTestId('pulled-changes-expand'))

      expect(screen.getByTestId('pulled-changes')).toBeInTheDocument()
      expect(rowPaths()).toHaveLength(3)
      expect(screen.queryByTestId('pulled-changes-timer')).not.toBeInTheDocument()

      wait(PULLED_CHANGES_AUTO_HIDE_MS * 10)
      expect(screen.getByTestId('pulled-changes')).toBeInTheDocument()

      fireEvent.click(screen.getByTestId('pulled-changes-dismiss'))
      expect(screen.queryByTestId('pulled-changes')).not.toBeInTheDocument()
      expect(screen.queryByTestId('pulled-changes-line')).not.toBeInTheDocument()
    })

    it('dismisses the line with its x', () => {
      const { container } = render(<PulledChanges worktreePath={WORKTREE} />)
      pull(summaryOf(THREE_FILES))
      wait(PULLED_CHANGES_AUTO_HIDE_MS)

      fireEvent.click(screen.getByTestId('pulled-changes-dismiss'))

      expect(container).toBeEmptyDOMElement()
    })

    it('dismisses the list with its x before the ten seconds are up', () => {
      const { container } = render(<PulledChanges worktreePath={WORKTREE} />)
      pull(summaryOf(THREE_FILES))

      fireEvent.click(screen.getByTestId('pulled-changes-dismiss'))
      wait(PULLED_CHANGES_AUTO_HIDE_MS * 2)

      expect(container).toBeEmptyDOMElement()
    })

    it('holds the list open while the pointer is over it', () => {
      render(<PulledChanges worktreePath={WORKTREE} />)
      pull(summaryOf(THREE_FILES))
      wait(PULLED_CHANGES_AUTO_HIDE_MS - 500)

      fireEvent.mouseEnter(screen.getByTestId('pulled-changes'))
      expect(screen.queryByTestId('pulled-changes-timer')).not.toBeInTheDocument()
      wait(PULLED_CHANGES_AUTO_HIDE_MS * 3)
      expect(screen.getByTestId('pulled-changes')).toBeInTheDocument()

      fireEvent.mouseLeave(screen.getByTestId('pulled-changes'))
      expect(screen.getByTestId('pulled-changes-timer')).toBeInTheDocument()
      wait(PULLED_CHANGES_AUTO_HIDE_MS - 1)
      expect(screen.getByTestId('pulled-changes')).toBeInTheDocument()
      wait(1)
      expect(screen.getByTestId('pulled-changes-line')).toBeInTheDocument()
    })

    it('folds into the line when its header is clicked', () => {
      render(<PulledChanges worktreePath={WORKTREE} />)
      pull(summaryOf(THREE_FILES))

      fireEvent.click(screen.getByTestId('pulled-changes-collapse'))

      expect(screen.getByTestId('pulled-changes-line')).toBeInTheDocument()
    })

    it('tells the age of the pull on the line as time passes', () => {
      render(<PulledChanges worktreePath={WORKTREE} />)
      pull(summaryOf(THREE_FILES))
      wait(PULLED_CHANGES_AUTO_HIDE_MS)
      expect(screen.getByTestId('pulled-changes-line')).toHaveTextContent('just now')

      wait(5 * 60 * 1000)

      expect(screen.getByTestId('pulled-changes-line')).toHaveTextContent('5m ago')
    })

    it('a new pull opens the list again with the new files', () => {
      render(<PulledChanges worktreePath={WORKTREE} />)
      pull(summaryOf(THREE_FILES))
      wait(PULLED_CHANGES_AUTO_HIDE_MS)

      pull(summaryOf([file('src/new.ts')], { to: 'c'.repeat(40), commits: 1 }))

      expect(screen.getByTestId('pulled-changes')).toHaveTextContent('1 commit · just now')
      expect(rowPaths()).toEqual(['src/new.ts'])
    })
  })

  describe('with the setting on "List until dismissed"', () => {
    beforeEach(() => {
      useSettingsStore.setState({ pulledChangesDisplay: 'keep' })
    })

    it('keeps the list up, with no timer, until its x is pressed', () => {
      render(<PulledChanges worktreePath={WORKTREE} />)
      pull(summaryOf(THREE_FILES))

      expect(screen.queryByTestId('pulled-changes-timer')).not.toBeInTheDocument()
      wait(PULLED_CHANGES_AUTO_HIDE_MS * 50)
      expect(screen.getByTestId('pulled-changes')).toBeInTheDocument()
      expect(rowPaths()).toHaveLength(3)

      fireEvent.click(screen.getByTestId('pulled-changes-dismiss'))
      expect(screen.queryByTestId('pulled-changes')).not.toBeInTheDocument()
      expect(screen.queryByTestId('pulled-changes-line')).not.toBeInTheDocument()
    })
  })

  describe('with the setting on "Toast only"', () => {
    it('shows nothing of a pull', () => {
      useSettingsStore.setState({ pulledChangesDisplay: 'off' })
      const { container } = render(<PulledChanges worktreePath={WORKTREE} />)

      pull(summaryOf(THREE_FILES))

      expect(container).toBeEmptyDOMElement()
    })

    it('hides what an earlier pull left as soon as the setting is turned off', () => {
      const { container } = render(<PulledChanges worktreePath={WORKTREE} />)
      pull(summaryOf(THREE_FILES))
      expect(screen.getByTestId('pulled-changes')).toBeInTheDocument()

      act(() => useSettingsStore.setState({ pulledChangesDisplay: 'off' }))

      expect(container).toBeEmptyDOMElement()
    })
  })
})
