import { create } from 'zustand'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useFilterStore } from '@/stores/useFilterStore'
import { useLayoutStore } from '@/stores/useLayoutStore'
import { useProjectStore } from '@/stores/useProjectStore'
import { useSpaceStore } from '@/stores/useSpaceStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'
import { CARD_SURFACE_REVEAL, REVEAL_TOP_INSET } from '@/components/sidebar/orca-sidebar'

/**
 * A connection reveal is waiting for: the Connections section keeps its collapsed state
 * itself, so it watches this and expands when the connection is one of its rows.
 */
export const useRevealRequestStore = create<{ connectionId: string | null }>(() => ({
  connectionId: null
}))

const HIGHLIGHT_MS = 1500
const FIND_ATTEMPTS = 12

const nextFrame = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()))

/**
 * The active workspace can appear in several sidebar sections (Pinned, Recent, Projects).
 * Prefer the copy in the project list: that is where the user expects it to be revealed.
 */
function findWorkspaceElement(testId: string): HTMLElement | null {
  const matches = Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${testId}"]`))
  if (matches.length === 0) return null
  return matches.find((el) => el.closest('[data-testid^="worktree-list-"]') !== null) ?? matches[0]
}

function scrollAndHighlight(el: HTMLElement): void {
  const container = el.closest<HTMLElement>('[data-testid="sidebar-scroll-container"]')
  if (container) {
    const containerRect = container.getBoundingClientRect()
    const elRect = el.getBoundingClientRect()
    const elTop = container.scrollTop + (elRect.top - containerRect.top)
    // Center the card, but never tuck it under the sticky section header.
    const centered = elTop - (containerRect.height - elRect.height) / 2
    container.scrollTo({
      top: Math.max(0, Math.min(centered, elTop - REVEAL_TOP_INSET)),
      behavior: 'smooth'
    })
  } else {
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }

  // Restart the glow even when revealing the same card twice in a row.
  el.classList.remove(CARD_SURFACE_REVEAL)
  void el.offsetWidth
  el.classList.add(CARD_SURFACE_REVEAL)
  window.setTimeout(() => el.classList.remove(CARD_SURFACE_REVEAL), HIGHLIGHT_MS)
}

/**
 * Scroll the sidebar to the active workspace (worktree or connection) and flash it.
 * Opens the sidebar, clears any filter hiding the workspace and expands its project first.
 *
 * @returns whether a workspace was found and revealed.
 */
export async function revealActiveWorkspace(): Promise<boolean> {
  const { selectedWorktreeId, worktreesByProject } = useWorktreeStore.getState()
  const { selectedConnectionId } = useConnectionStore.getState()

  let testId: string | null = null
  let projectId: string | null = null
  // Projects the workspace belongs to: it is listed in a space that has any of them.
  let spaceProjectIds: string[] = []

  if (selectedWorktreeId) {
    testId = `worktree-item-${selectedWorktreeId}`
    for (const [pid, worktrees] of worktreesByProject) {
      if (worktrees.some((w) => w.id === selectedWorktreeId)) {
        projectId = pid
        break
      }
    }
    if (projectId) spaceProjectIds = [projectId]
  } else if (selectedConnectionId) {
    testId = `connection-item-${selectedConnectionId}`
    const connection = useConnectionStore
      .getState()
      .connections.find((c) => c.id === selectedConnectionId)
    if (connection?.saved_project_id) {
      // An instance of a saved connection is listed under that project: expand it.
      projectId = connection.saved_project_id
      spaceProjectIds = [projectId]
    } else {
      // An ad-hoc connection is in the Connections section, which may be collapsed.
      useRevealRequestStore.setState({ connectionId: selectedConnectionId })
      spaceProjectIds = connection?.members?.map((m) => m.project_id) ?? []
    }
  }
  if (!testId) return false

  const layout = useLayoutStore.getState()
  if (layout.leftSidebarCollapsed) layout.setLeftSidebarCollapsed(false)

  // A text, language or activity filter may be hiding the card — reveal wins over filtering.
  const filters = useFilterStore.getState()
  if (
    filters.filterQuery ||
    filters.activeLanguages.length > 0 ||
    filters.activeActivityStates.length > 0
  ) {
    filters.clearAll()
  }

  // A space that does not list the workspace hides it: show all projects instead.
  const spaces = useSpaceStore.getState()
  if (
    spaces.activeSpaceId !== null &&
    !spaceProjectIds.some((id) =>
      (spaces.projectSpaceMap[id] ?? []).includes(spaces.activeSpaceId as string)
    )
  ) {
    spaces.setActiveSpace(null)
  }

  if (projectId) {
    const projects = useProjectStore.getState()
    if (!projects.expandedProjectIds.has(projectId)) projects.toggleProjectExpanded(projectId)
  }

  // The sidebar re-renders (expansion, filter clear) before the card exists in the DOM.
  for (let attempt = 0; attempt < FIND_ATTEMPTS; attempt++) {
    await nextFrame()
    const el = findWorkspaceElement(testId)
    if (el) {
      useRevealRequestStore.setState({ connectionId: null })
      scrollAndHighlight(el)
      return true
    }
  }
  useRevealRequestStore.setState({ connectionId: null })
  return false
}
