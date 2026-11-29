import { create } from 'zustand'
import type { GitPullSummary } from '@shared/git-pull-summary'
import { normalizePulledChangesDisplay, PULLED_CHANGES_AUTO_HIDE_MS } from '@/lib/pulled-changes'
import { useSettingsStore } from './useSettingsStore'

/** What the last pull of a worktree brought in, and how the Changes panel is showing it. */
export interface PulledChanges {
  summary: GitPullSummary
  /** When the pull ended (ms since epoch). */
  pulledAt: number
  /** 'list': the files are listed. 'line': one line of totals, which opens the list again. */
  view: 'list' | 'line'
  /**
   * The list folds itself into the line after `PULLED_CHANGES_AUTO_HIDE_MS`. True for a pull
   * made in the 'auto-hide' mode, until the user opens the list themselves: from then on it
   * stays until dismissed.
   */
  autoHide: boolean
  /**
   * When the list folds itself (ms since epoch); null while nothing is counting down: the
   * pointer is over it, the user opened it, or the mode keeps it.
   */
  hidesAt: number | null
}

interface PulledChangesState {
  /** Keyed by worktree path. Kept for the session only: a restart starts clean. */
  byWorktree: Record<string, PulledChanges>
  /** A pull ended with something to show. Replaces what the worktree's last pull left. */
  record: (worktreePath: string, summary: GitPullSummary) => void
  /** Fold the list into the line (the timer, or the user closing it). */
  collapse: (worktreePath: string) => void
  /** Open the list from the line. It no longer hides itself. */
  expand: (worktreePath: string) => void
  /** Forget the pull: neither list nor line. */
  dismiss: (worktreePath: string) => void
  /** The pointer is over the list: it must not fold under it. */
  holdOpen: (worktreePath: string) => void
  /** The pointer left the list: the time before it folds starts over. */
  release: (worktreePath: string) => void
}

const currentDisplay = (): ReturnType<typeof normalizePulledChangesDisplay> =>
  normalizePulledChangesDisplay(useSettingsStore.getState().pulledChangesDisplay)

// Kept out of the store: a timer is not state, and nothing renders from it.
const hideTimers = new Map<string, ReturnType<typeof setTimeout>>()

const cancelHide = (worktreePath: string): void => {
  const timer = hideTimers.get(worktreePath)
  if (timer !== undefined) clearTimeout(timer)
  hideTimers.delete(worktreePath)
}

export const usePulledChangesStore = create<PulledChangesState>()((set, get) => {
  const without = (worktreePath: string): Record<string, PulledChanges> =>
    Object.fromEntries(Object.entries(get().byWorktree).filter(([path]) => path !== worktreePath))

  const update = (worktreePath: string, change: Partial<PulledChanges>): void => {
    const current = get().byWorktree[worktreePath]
    if (!current) return
    set({ byWorktree: { ...get().byWorktree, [worktreePath]: { ...current, ...change } } })
  }

  const scheduleHide = (worktreePath: string): void => {
    cancelHide(worktreePath)
    update(worktreePath, { hidesAt: Date.now() + PULLED_CHANGES_AUTO_HIDE_MS })
    hideTimers.set(
      worktreePath,
      setTimeout(() => {
        hideTimers.delete(worktreePath)
        const current = get().byWorktree[worktreePath]
        // The setting may have changed while the list was up: only 'auto-hide' folds it.
        if (current?.view === 'list' && current.autoHide && currentDisplay() === 'auto-hide') {
          update(worktreePath, { view: 'line', hidesAt: null })
        } else {
          update(worktreePath, { hidesAt: null })
        }
      }, PULLED_CHANGES_AUTO_HIDE_MS)
    )
  }

  return {
    byWorktree: {},

    record: (worktreePath, summary) => {
      const display = currentDisplay()
      if (display === 'off' || summary.fileCount === 0) return
      const autoHide = display === 'auto-hide'
      set({
        byWorktree: {
          ...get().byWorktree,
          [worktreePath]: { summary, pulledAt: Date.now(), view: 'list', autoHide, hidesAt: null }
        }
      })
      if (autoHide) scheduleHide(worktreePath)
      else cancelHide(worktreePath)
    },

    collapse: (worktreePath) => {
      cancelHide(worktreePath)
      update(worktreePath, { view: 'line', hidesAt: null })
    },

    expand: (worktreePath) => {
      cancelHide(worktreePath)
      update(worktreePath, { view: 'list', autoHide: false, hidesAt: null })
    },

    dismiss: (worktreePath) => {
      cancelHide(worktreePath)
      if (get().byWorktree[worktreePath]) set({ byWorktree: without(worktreePath) })
    },

    holdOpen: (worktreePath) => {
      cancelHide(worktreePath)
      if (get().byWorktree[worktreePath]?.hidesAt != null) update(worktreePath, { hidesAt: null })
    },

    release: (worktreePath) => {
      const current = get().byWorktree[worktreePath]
      if (current?.view === 'list' && current.autoHide) scheduleHide(worktreePath)
    }
  }
})

/** Tests only: drop every pull and every pending timer. */
export function resetPulledChangesForTests(): void {
  for (const worktreePath of [...hideTimers.keys()]) cancelHide(worktreePath)
  usePulledChangesStore.setState({ byWorktree: {} })
}
