import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitPullSummary } from '@shared/git-pull-summary'
import { PULLED_CHANGES_AUTO_HIDE_MS } from '@/lib/pulled-changes'
import { resetPulledChangesForTests, usePulledChangesStore } from '../usePulledChangesStore'
import { useSettingsStore } from '../useSettingsStore'

const WORKTREE = '/repo/main'
const OTHER = '/repo/feature'

const summary = (overrides: Partial<GitPullSummary> = {}): GitPullSummary => ({
  from: 'a'.repeat(40),
  to: 'b'.repeat(40),
  commits: 2,
  fileCount: 1,
  insertions: 3,
  deletions: 1,
  files: [{ path: 'src/a.ts', status: 'M', additions: 3, deletions: 1, binary: false }],
  ...overrides
})

const store = (): ReturnType<typeof usePulledChangesStore.getState> =>
  usePulledChangesStore.getState()
const pulled = (path = WORKTREE): ReturnType<typeof store>['byWorktree'][string] | undefined =>
  store().byWorktree[path]

describe('usePulledChangesStore', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-29T10:00:00Z'))
    useSettingsStore.setState({ pulledChangesDisplay: 'auto-hide' })
    resetPulledChangesForTests()
  })

  afterEach(() => {
    resetPulledChangesForTests()
    vi.useRealTimers()
  })

  describe('with the setting on "List for 10 seconds" (the default)', () => {
    it('lists the files of a pull, then folds them into one line after ten seconds', () => {
      store().record(WORKTREE, summary())

      expect(pulled()).toMatchObject({
        view: 'list',
        autoHide: true,
        pulledAt: Date.now(),
        hidesAt: Date.now() + PULLED_CHANGES_AUTO_HIDE_MS
      })

      vi.advanceTimersByTime(PULLED_CHANGES_AUTO_HIDE_MS - 1)
      expect(pulled()?.view).toBe('list')

      vi.advanceTimersByTime(1)
      expect(pulled()).toMatchObject({ view: 'line', hidesAt: null })
      // The line stays: nothing takes it away but the user
      vi.advanceTimersByTime(60 * 60 * 1000)
      expect(pulled()?.view).toBe('line')
    })

    it('opened again from the line, the list stays until it is dismissed', () => {
      store().record(WORKTREE, summary())
      vi.advanceTimersByTime(PULLED_CHANGES_AUTO_HIDE_MS)

      store().expand(WORKTREE)

      expect(pulled()).toMatchObject({ view: 'list', autoHide: false, hidesAt: null })
      vi.advanceTimersByTime(PULLED_CHANGES_AUTO_HIDE_MS * 10)
      expect(pulled()?.view).toBe('list')

      store().dismiss(WORKTREE)
      expect(pulled()).toBeUndefined()
    })

    it('dismissed from the line, the pull is forgotten', () => {
      store().record(WORKTREE, summary())
      vi.advanceTimersByTime(PULLED_CHANGES_AUTO_HIDE_MS)

      store().dismiss(WORKTREE)

      expect(pulled()).toBeUndefined()
    })

    it('dismissed while listed, nothing comes back when the ten seconds are up', () => {
      store().record(WORKTREE, summary())

      store().dismiss(WORKTREE)
      vi.advanceTimersByTime(PULLED_CHANGES_AUTO_HIDE_MS * 2)

      expect(pulled()).toBeUndefined()
    })

    it('does not fold the list under the pointer, and starts over when the pointer leaves', () => {
      store().record(WORKTREE, summary())
      vi.advanceTimersByTime(PULLED_CHANGES_AUTO_HIDE_MS - 1000)

      store().holdOpen(WORKTREE)
      expect(pulled()?.hidesAt).toBeNull()
      vi.advanceTimersByTime(PULLED_CHANGES_AUTO_HIDE_MS * 3)
      expect(pulled()?.view).toBe('list')

      store().release(WORKTREE)
      expect(pulled()?.hidesAt).toBe(Date.now() + PULLED_CHANGES_AUTO_HIDE_MS)
      vi.advanceTimersByTime(PULLED_CHANGES_AUTO_HIDE_MS - 1)
      expect(pulled()?.view).toBe('list')
      vi.advanceTimersByTime(1)
      expect(pulled()?.view).toBe('line')
    })

    it('folded by the user, the line opens the list for good', () => {
      store().record(WORKTREE, summary())

      store().collapse(WORKTREE)
      expect(pulled()).toMatchObject({ view: 'line', hidesAt: null })

      store().expand(WORKTREE)
      store().release(WORKTREE)
      vi.advanceTimersByTime(PULLED_CHANGES_AUTO_HIDE_MS * 2)
      expect(pulled()).toMatchObject({ view: 'list', autoHide: false })
    })

    it('a new pull replaces the last one and gets its own ten seconds', () => {
      store().record(WORKTREE, summary({ to: 'c'.repeat(40) }))
      vi.advanceTimersByTime(PULLED_CHANGES_AUTO_HIDE_MS - 1000)

      store().record(WORKTREE, summary({ to: 'd'.repeat(40), fileCount: 9 }))

      vi.advanceTimersByTime(1000)
      expect(pulled()).toMatchObject({
        view: 'list',
        summary: { to: 'd'.repeat(40), fileCount: 9 }
      })
      vi.advanceTimersByTime(PULLED_CHANGES_AUTO_HIDE_MS - 1000)
      expect(pulled()?.view).toBe('line')
    })

    it('a new pull after the user opened the list hides itself again', () => {
      store().record(WORKTREE, summary())
      store().collapse(WORKTREE)
      store().expand(WORKTREE)

      store().record(WORKTREE, summary({ to: 'e'.repeat(40) }))

      expect(pulled()?.autoHide).toBe(true)
      vi.advanceTimersByTime(PULLED_CHANGES_AUTO_HIDE_MS)
      expect(pulled()?.view).toBe('line')
    })

    it('keeps each worktree to itself', () => {
      store().record(WORKTREE, summary())
      vi.advanceTimersByTime(4000)
      store().record(OTHER, summary({ fileCount: 5 }))

      vi.advanceTimersByTime(PULLED_CHANGES_AUTO_HIDE_MS - 4000)
      expect(pulled(WORKTREE)?.view).toBe('line')
      expect(pulled(OTHER)?.view).toBe('list')

      store().dismiss(WORKTREE)
      expect(pulled(WORKTREE)).toBeUndefined()
      expect(pulled(OTHER)?.summary.fileCount).toBe(5)
    })

    it('leaves the list up when the setting is changed to keep it before the time is up', () => {
      store().record(WORKTREE, summary())

      useSettingsStore.setState({ pulledChangesDisplay: 'keep' })
      vi.advanceTimersByTime(PULLED_CHANGES_AUTO_HIDE_MS)

      expect(pulled()).toMatchObject({ view: 'list', hidesAt: null })
    })
  })

  describe('with the setting on "List until dismissed"', () => {
    beforeEach(() => {
      useSettingsStore.setState({ pulledChangesDisplay: 'keep' })
    })

    it('lists the files and never folds them by itself', () => {
      store().record(WORKTREE, summary())

      expect(pulled()).toMatchObject({ view: 'list', autoHide: false, hidesAt: null })
      vi.advanceTimersByTime(PULLED_CHANGES_AUTO_HIDE_MS * 100)
      expect(pulled()?.view).toBe('list')
    })

    it('is not set counting by the pointer passing over it', () => {
      store().record(WORKTREE, summary())

      store().holdOpen(WORKTREE)
      store().release(WORKTREE)
      vi.advanceTimersByTime(PULLED_CHANGES_AUTO_HIDE_MS * 2)

      expect(pulled()).toMatchObject({ view: 'list', hidesAt: null })
    })

    it('goes when dismissed', () => {
      store().record(WORKTREE, summary())
      store().dismiss(WORKTREE)
      expect(pulled()).toBeUndefined()
    })
  })

  describe('with the setting on "Toast only"', () => {
    it('remembers nothing of a pull', () => {
      useSettingsStore.setState({ pulledChangesDisplay: 'off' })

      store().record(WORKTREE, summary())

      expect(store().byWorktree).toEqual({})
    })
  })

  it('remembers nothing of a pull that changed no file', () => {
    store().record(WORKTREE, summary({ fileCount: 0, files: [], insertions: 0, deletions: 0 }))
    expect(pulled()).toBeUndefined()
  })

  it('takes a setting it does not know for the default', () => {
    useSettingsStore.setState({ pulledChangesDisplay: 'whatever' as never })

    store().record(WORKTREE, summary())

    expect(pulled()).toMatchObject({ view: 'list', autoHide: true })
  })

  it('ignores a worktree it has nothing for', () => {
    expect(() => {
      store().collapse(OTHER)
      store().expand(OTHER)
      store().holdOpen(OTHER)
      store().release(OTHER)
      store().dismiss(OTHER)
    }).not.toThrow()
    expect(store().byWorktree).toEqual({})
  })
})
