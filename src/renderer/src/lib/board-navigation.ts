import { useKanbanStore } from '@/stores/useKanbanStore'
import { useAppViewStore, type AppView } from '@/stores/useAppViewStore'

/**
 * Leave every board surface (and top-nav app view) so the main pane shows a session.
 *
 * Every "go to session" action in the app (ticket card, ticket modal, plan rows,
 * conflict-fix, shell commands, notifications, document-flow runs) goes through
 * here. Both closes are idempotent: `togglePinnedBoard` / `toggleBoardView` are
 * async (dynamic import) and tiled-aware, so a toggle queued here races the
 * synchronous close that `selectWorktree` / `selectConnection` already perform
 * and flips the pinned board back ON — which is exactly the "I can only see the
 * session after I toggle the pinboard off" bug.
 */
/**
 * Open (or close, if already open) a top-nav app view. Opening one also closes the boards, so
 * only a single nav row is active and the board does not come back behind the view.
 */
export function toggleAppViewExclusive(view: AppView): void {
  const app = useAppViewStore.getState()
  if (app.activeAppView !== view) {
    const kanban = useKanbanStore.getState()
    kanban.closeBoardView()
    kanban.closePinnedBoard()
  }
  app.toggleAppView(view)
}

export function leaveBoardViews(): void {
  const kanban = useKanbanStore.getState()
  kanban.closeBoardView()
  kanban.closePinnedBoard()
  // Top-nav app views (Agents) are another surface "go to session" leaves.
  useAppViewStore.getState().closeAppView()
}
