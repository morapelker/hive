import { BOARD_TAB_ID, useSessionStore } from '@/stores/useSessionStore'
import { useKanbanStore } from '@/stores/useKanbanStore'
import { useAppViewStore } from '@/stores/useAppViewStore'
import { useDataProjectStore } from '@/stores/useDataProjectStore'
import { useFileViewerStore } from '@/stores/useFileViewerStore'

/**
 * The agent session the main pane is showing right now, or null when it shows something else
 * (a board, the Agents view, a file, a diff, a data project, …). Follows the order `MainPane`
 * picks its view in. `activeSessionId` alone is not enough: it stays set behind a board.
 *
 * Tiled sessions show several at once: null there, so none of them counts as "looked at".
 */
export function visibleSessionId(): string | null {
  if (useAppViewStore.getState().activeAppView) return null
  if (useDataProjectStore.getState().selectedDataProjectId) return null

  const files = useFileViewerStore.getState()
  if (files.activeDiff || files.activeFilePath || files.contextEditorWorktreeId) return null

  const sessions = useSessionStore.getState()
  if (sessions.isTiledSessionsActive) return null

  const kanban = useKanbanStore.getState()
  if (
    kanban.isBoardViewActive ||
    kanban.isPinnedBoardActive ||
    sessions.activeSessionId === BOARD_TAB_ID
  ) {
    // A board shows a session only when one is opened on top of it.
    return sessions.activePinnedSessionId
  }

  return sessions.inlineConnectionSessionId ?? sessions.activeSessionId
}
