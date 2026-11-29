import { useEffect, useRef } from 'react'
import { useAppViewStore } from '@/stores/useAppViewStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useSessionStore } from '@/stores/useSessionStore'
import { useKanbanStore } from '@/stores/useKanbanStore'
import { useDataProjectStore } from '@/stores/useDataProjectStore'
import { useFileViewerStore } from '@/stores/useFileViewerStore'

/**
 * Closes the active top-nav app view (Agents) whenever something else
 * takes the main pane: a different worktree, connection, session or data project, a file, diff
 * or context editor, or a board being OPENED. (Clicking the worktree or connection that is
 * already selected closes it in the click handler: nothing changes here then.) Centralised here so every existing "go to session" path works without knowing
 * about app views.
 *
 * Boards are watched for turning ON only. Opening an app view closes the boards itself (so
 * only one nav row is active), and that must not read as "something took the pane".
 */
export function useCloseAppViewOnNavigation(): void {
  const selectedWorktreeId = useWorktreeStore((s) => s.selectedWorktreeId)
  const selectedConnectionId = useConnectionStore((s) => s.selectedConnectionId)
  const activeSessionId = useSessionStore((s) => s.activeSessionId)
  const isTiledSessionsActive = useSessionStore((s) => s.isTiledSessionsActive)
  const isBoardViewActive = useKanbanStore((s) => s.isBoardViewActive)
  const isPinnedBoardActive = useKanbanStore((s) => s.isPinnedBoardActive)
  const selectedDataProjectId = useDataProjectStore((s) => s.selectedDataProjectId)
  const activeFilePath = useFileViewerStore((s) => s.activeFilePath)
  const activeDiff = useFileViewerStore((s) => s.activeDiff)
  const contextEditorWorktreeId = useFileViewerStore((s) => s.contextEditorWorktreeId)

  const isFirstRun = useRef(true)
  const previousBoards = useRef({ board: isBoardViewActive, pinned: isPinnedBoardActive })

  // Selection changes of any kind.
  useEffect(() => {
    if (isFirstRun.current) {
      isFirstRun.current = false
      return
    }
    useAppViewStore.getState().closeAppView()
  }, [
    selectedWorktreeId,
    selectedConnectionId,
    activeSessionId,
    isTiledSessionsActive,
    selectedDataProjectId
  ])

  // A file, diff or context editor opening (closing one leaves the view as it is).
  useEffect(() => {
    if (activeFilePath || activeDiff || contextEditorWorktreeId) {
      useAppViewStore.getState().closeAppView()
    }
  }, [activeFilePath, activeDiff, contextEditorWorktreeId])

  // A board opening (not closing).
  useEffect(() => {
    const previous = previousBoards.current
    previousBoards.current = { board: isBoardViewActive, pinned: isPinnedBoardActive }
    const opened =
      (isBoardViewActive && !previous.board) || (isPinnedBoardActive && !previous.pinned)
    if (opened) useAppViewStore.getState().closeAppView()
  }, [isBoardViewActive, isPinnedBoardActive])
}
