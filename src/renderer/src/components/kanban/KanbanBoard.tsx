import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { LayoutGroup, motion } from 'motion/react'
import { Pin } from 'lucide-react'
import {
  byTransitionDesc,
  isTransitionSortOn,
  parseTicketKey,
  ticketKey,
  useKanbanStore
} from '@/stores/useKanbanStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { usePinnedStore } from '@/stores/usePinnedStore'
import { useProjectStore } from '@/stores/useProjectStore'
import { useBoardChatStore } from '@/stores/useBoardChatStore'
import { useSessionStore } from '@/stores/useSessionStore'
import { useFavoriteTicketsStore } from '@/stores/useFavoriteTicketsStore'
import { useTicketLabelsStore } from '@/stores/useTicketLabelsStore'
import {
  liftTicketsNeedingAnswer,
  ticketNeedsAnswer,
  useSessionsNeedingAnswer
} from '@/components/kanban/needs-answer-first'
import { KanbanColumn } from '@/components/kanban/KanbanColumn'
import { KanbanTicketModal } from '@/components/kanban/KanbanTicketModal'
import { BoardChatLauncher } from '@/components/kanban/BoardChatLauncher'
import { BoardSearchBar } from '@/components/kanban/BoardSearchBar'
import { BoardTopRow } from '@/components/kanban/BoardTopRow'
import { FavoriteTicketsPane } from '@/components/kanban/FavoriteTicketsPane'
import { MergeOnDoneDialog } from './MergeOnDoneDialog'
import { UnpinOnDoneDialog } from './UnpinOnDoneDialog'
import { RunMergedChildrenDialog } from './RunMergedChildrenDialog'
import { RenameTicketDialog } from './RenameTicketModal'
import { TicketLabelDialog } from './TicketLabelDialog'
import { ManageTicketLabelsDialog } from './ManageTicketLabelsDialog'
import { cn } from '@/lib/utils'
import { toast } from '@/lib/toast'
import { useMarkdownKanbanWatcher } from '@/hooks/useMarkdownKanbanWatcher'
import { cardOccurrenceKeys } from '@/components/kanban/kanban-card-identity'
import { normalizeSearchText, ticketMatchesQuery } from '@/lib/board-search'
import { nestedRunChildIds } from '@/lib/document-flow/run-children'
import { isDocumentRunTicket } from '@shared/document-flow/run-ticket'
import type { KanbanTicket, KanbanTicketColumn } from '../../../../main/db/types'

const COLUMNS: KanbanTicketColumn[] = ['todo', 'in_progress', 'review', 'done']
const COLUMNS_WITH_MERGED: KanbanTicketColumn[] = ['todo', 'in_progress', 'review', 'merged', 'done']

interface KanbanBoardProps {
  projectId?: string
  projectPath?: string
  connectionId?: string
  isPinnedMode?: boolean
}

export function KanbanBoard({ projectId, connectionId, isPinnedMode }: KanbanBoardProps) {
  const loadTickets = useKanbanStore((state) => state.loadTickets)
  const loadTicketsForProjectInAggregate = useKanbanStore((state) => state.loadTicketsForProjectInAggregate)
  const loadTicketsForConnection = useKanbanStore((state) => state.loadTicketsForConnection)
  const loadTicketsForPinnedProjects = useKanbanStore((state) => state.loadTicketsForPinnedProjects)
  const getTicketsByColumn = useKanbanStore((state) => state.getTicketsByColumn)
  const getTicketsByColumnForConnection = useKanbanStore((state) => state.getTicketsByColumnForConnection)
  const getTicketsByColumnForPinned = useKanbanStore((state) => state.getTicketsByColumnForPinned)
  const getArchivedTicketsByColumn = useKanbanStore((state) => state.getArchivedTicketsByColumn)
  const getInvalidPlaceholdersForProject = useKanbanStore((state) => state.getInvalidPlaceholdersForProject)
  const getInvalidPlaceholdersForConnection = useKanbanStore((state) => state.getInvalidPlaceholdersForConnection)
  const getInvalidPlaceholdersForPinned = useKanbanStore((state) => state.getInvalidPlaceholdersForPinned)
  const getConnectionProjectIds = useKanbanStore((state) => state.getConnectionProjectIds)
  const getPinnedProjectIdsArray = useKanbanStore((state) => state.getPinnedProjectIdsArray)
  const pinnedProjectIds = usePinnedStore((state) => state.pinnedProjectIds)
  const boardChatStatus = useBoardChatStore((state) => {
    if (!projectId) return 'idle'
    const key = `project:${projectId}`
    if (state.activeScopeKey === key) return state.status
    return state.snapshots[key]?.status ?? 'idle'
  })
  const showMergedColumn = useSettingsStore((state) => state.showMergedColumn)
  const boardAssistantEnabled = useSettingsStore((state) => state.boardAssistantEnabled)
  const isFavoritesPaneOpen = useFavoriteTicketsStore((state) => state.isPaneOpen)
  const boardAssistantByProject = useSessionStore((state) => state.boardAssistantByProject)
  const createBoardAssistantSession = useSessionStore((s) => s.createBoardAssistantSession)
  const focusBoardAssistantSession = useSessionStore((s) => s.focusBoardAssistantSession)

  // Dependency mode subscriptions
  const dependencyMode = useKanbanStore((state) => state.dependencyMode)
  const exitDependencyMode = useKanbanStore((state) => state.exitDependencyMode)
  const addDependency = useKanbanStore((state) => state.addDependency)
  const removeDependency = useKanbanStore((state) => state.removeDependency)
  const dependencyMap = useKanbanStore((state) => state.dependencyMap)
  const hoveredBlockedTicketKey = useKanbanStore((state) => state.hoveredBlockedTicketKey)
  const markdownDiagnostics = useKanbanStore((state) => state.markdownDiagnostics)

  // Subscribe to the multi-project archive toggle ('' key used by pinned/connection boards)
  const showArchivedAll = useKanbanStore(
    useCallback((s) => s.showArchivedByProject[''] ?? false, [])
  )

  // ── Board search (Cmd+F) ──────────────────────────────────────────
  const boardSearch = useKanbanStore((state) => state.boardSearch)
  // Archive visibility for THIS board's Done column ('' key on pinned/connection boards)
  const showArchivedForBoard = useKanbanStore(
    useCallback((s) => s.showArchivedByProject[projectId ?? ''] ?? false, [projectId])
  )
  const deferredQuery = useDeferredValue(boardSearch.query)
  const normQuery = useMemo(() => normalizeSearchText(deferredQuery.trim()), [deferredQuery])
  const searchActive = boardSearch.open && normQuery.length > 0
  const searchDescriptions = boardSearch.searchDescriptions
  const searchInputRef = useRef<HTMLInputElement>(null)
  const filterBoardTickets = useCallback(
    (list: KanbanTicket[]): KanbanTicket[] =>
      searchActive
        ? list.filter((t) => ticketMatchesQuery(t, normQuery, searchDescriptions) !== null)
        : list,
    [searchActive, normQuery, searchDescriptions]
  )

  // Derived: source ticket title for dependency mode overlay
  const sourceTicketTitle = useKanbanStore(
    useCallback((state) => {
      if (!dependencyMode?.sourceTicketId) return ''
      const sourceProjectId = dependencyMode.sourceProjectId ?? projectId ?? ''
      for (const [, projectTickets] of state.tickets) {
        const found = projectTickets.find(
          (t) => t.id === dependencyMode.sourceTicketId && t.project_id === sourceProjectId
        )
        if (found) return found.title
      }
      return ''
    }, [dependencyMode?.sourceProjectId, dependencyMode?.sourceTicketId, projectId])
  )

  // Ref for board container (SVG line rendering)
  const boardRef = useRef<HTMLDivElement>(null)

  // SVG dependency line state
  const [svgPaths, setSvgPaths] = useState<Array<{ key: string; d: string }>>([])
  const [svgSize, setSvgSize] = useState({ width: 0, height: 0 })

  const allTickets = useKanbanStore((state) => state.tickets)
  // Re-render (and re-run the column getters) when a per-column sort toggle flips
  const transitionSortByColumn = useKanbanStore((state) => state.transitionSortByColumn)

  const isConnectionMode = !!connectionId
  // Board of a saved-connection project (projects.kind === 'connection'):
  // behaves like a normal single-project board, minus git-repo affordances.
  const isConnectionProjectBoard = useProjectStore(
    useCallback(
      (state) =>
        !!projectId && state.projects.find((p) => p.id === projectId)?.kind === 'connection',
      [projectId]
    )
  )
  const connectionProjectIds = isConnectionMode && connectionId ? getConnectionProjectIds(connectionId) : []
  const pinnedProjectIdsArray = isPinnedMode ? getPinnedProjectIdsArray() : []
  const watchedProjectIds = isPinnedMode
    ? pinnedProjectIdsArray
    : isConnectionMode
      ? connectionProjectIds
      : projectId
        ? [projectId]
        : []
  const reloadWatchedProject = useCallback(
    (changedProjectId: string) => {
      if (isPinnedMode || isConnectionMode) {
        return loadTicketsForProjectInAggregate(changedProjectId)
      }
      return loadTickets(changedProjectId)
    },
    [isPinnedMode, isConnectionMode, loadTickets, loadTicketsForProjectInAggregate]
  )

  useMarkdownKanbanWatcher(watchedProjectIds, reloadWatchedProject)

  useEffect(() => {
    if (isPinnedMode) {
      loadTicketsForPinnedProjects()
    } else if (isConnectionMode) {
      loadTicketsForConnection(connectionId)
    } else if (projectId) {
      loadTickets(projectId)
    }
  }, [projectId, connectionId, isConnectionMode, isPinnedMode, pinnedProjectIds, showArchivedAll, loadTickets, loadTicketsForConnection, loadTicketsForPinnedProjects])

  // The saved-label catalog (one per Mac, shared by every board): loaded with the board so a
  // card's Labels menu opens with it in hand. A label dialog left open closes with the board
  // rather than popping up again the next time a board mounts.
  useEffect(() => {
    useTicketLabelsStore.getState().ensureLoaded().catch(() => undefined)
    return () => useTicketLabelsStore.getState().closeDialog()
  }, [])

  // ESC key handler for dependency mode
  useEffect(() => {
    if (!dependencyMode?.active) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') exitDependencyMode()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [dependencyMode?.active, exitDependencyMode])

  // Cmd+F opens board search — capture phase; KanbanBoard only mounts when the
  // board is the main-pane content, so no "focused" check needed (RunTab pattern).
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (!((e.metaKey || e.ctrlKey) && e.key === 'f')) return
      const target = e.target as HTMLElement
      if (target.closest?.('.xterm')) return // terminal owns its own Cmd+F find
      if (useKanbanStore.getState().selectedTicketId !== null) return // ticket modal open
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return
      if (
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable) &&
        target.getAttribute('data-testid') !== 'board-search-input'
      ) {
        return
      }
      e.preventDefault()
      e.stopPropagation()
      useKanbanStore.getState().openBoardSearch()
      // Re-invoke while open = refocus + select-all (never toggles closed)
      requestAnimationFrame(() => {
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
      })
    }
    document.addEventListener('keydown', handleKeyDown, true)
    return () => document.removeEventListener('keydown', handleKeyDown, true)
  }, [])

  // Escape anywhere on the board closes search (input-focused Esc is handled
  // by the input itself; Radix dialogs and dependency mode take precedence)
  useEffect(() => {
    if (!boardSearch.open) return
    const handleKeyDown = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return
      if (useKanbanStore.getState().dependencyMode?.active) return
      useKanbanStore.getState().closeBoardSearch()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [boardSearch.open])

  // Search is per-board-view: clear when switching boards or unmounting
  useEffect(() => {
    return () => useKanbanStore.getState().closeBoardSearch()
  }, [projectId, connectionId, isPinnedMode])

  // Click handler for toggling dependencies during dependency mode
  const handleBoardClick = useCallback((e: React.MouseEvent) => {
    if (!dependencyMode?.active || !dependencyMode.sourceTicketId) return
    const sourceProjectId = dependencyMode.sourceProjectId ?? projectId
    if (!sourceProjectId) return
    const sourceKey = ticketKey(sourceProjectId, dependencyMode.sourceTicketId)

    // Find the closest ticket card element
    const ticketEl = (e.target as HTMLElement).closest('[data-ticket-id]')
    if (!ticketEl) return

    const targetTicketKey =
      ticketEl.getAttribute('data-ticket-key') ??
      (ticketEl.getAttribute('data-ticket-id')
        ? ticketKey(sourceProjectId, ticketEl.getAttribute('data-ticket-id')!)
        : null)
    if (!targetTicketKey || targetTicketKey === sourceKey) return
    const targetRef = parseTicketKey(targetTicketKey)
    const sourceRef = { projectId: sourceProjectId, ticketId: dependencyMode.sourceTicketId }

    // Same-project check: only allow dependencies within the same project
    const sourceTicket = (() => {
      return (
        useKanbanStore
          .getState()
          .tickets.get(sourceProjectId)
          ?.find((t) => t.id === dependencyMode.sourceTicketId) ?? null
      )
    })()

    const targetTicket = (() => {
      return (
        useKanbanStore
          .getState()
          .tickets.get(targetRef.projectId)
          ?.find((t) => t.id === targetRef.ticketId) ?? null
      )
    })()

    if (!sourceTicket || !targetTicket || sourceTicket.project_id !== targetTicket.project_id) {
      return // Different projects — ignore click
    }

    e.stopPropagation()
    e.preventDefault()

    // Toggle: if already a dep, remove; otherwise add
    const existingBlockers = dependencyMap.get(sourceKey)
    if (existingBlockers?.has(targetTicketKey)) {
      removeDependency(sourceRef, targetRef)
    } else {
      addDependency(sourceRef, targetRef).then(result => {
        if (!result.success && result.error) {
          toast.error(result.error)
        }
      })
    }
  }, [dependencyMode, dependencyMap, addDependency, removeDependency, projectId])

  // Compute SVG bezier paths between dependent tickets
  const computePaths = useCallback(() => {
    if (!boardRef.current) return

    const sourceProjectId = dependencyMode?.sourceProjectId ?? projectId
    const activeTicketKey =
      hoveredBlockedTicketKey ||
      (dependencyMode?.active && dependencyMode.sourceTicketId && sourceProjectId
        ? ticketKey(sourceProjectId, dependencyMode.sourceTicketId)
        : null)
    if (!activeTicketKey) {
      setSvgPaths([])
      return
    }

    const boardRect = boardRef.current.getBoundingClientRect()
    setSvgSize({ width: boardRect.width, height: boardRect.height })

    // Get blocker IDs for this ticket
    const blockerKeys = dependencyMap.get(activeTicketKey)
    if (!blockerKeys?.size) {
      setSvgPaths([])
      return
    }

    const sourceEl = boardRef.current.querySelector(`[data-ticket-key="${activeTicketKey}"]`)
    if (!sourceEl) {
      setSvgPaths([])
      return
    }

    const sourceRect = sourceEl.getBoundingClientRect()
    const sourceCx = sourceRect.left + sourceRect.width / 2 - boardRect.left
    const sy = sourceRect.top + sourceRect.height / 2 - boardRect.top

    const paths: Array<{ key: string; d: string }> = []

    for (const blockerKey of blockerKeys) {
      const targetEl = boardRef.current.querySelector(`[data-ticket-key="${blockerKey}"]`)
      if (!targetEl) continue

      const targetRect = targetEl.getBoundingClientRect()
      const targetCx = targetRect.left + targetRect.width / 2 - boardRect.left
      const ty = targetRect.top + targetRect.height / 2 - boardRect.top

      let sx: number, tx: number, d: string

      // Treat tickets as same-column when their centers are within half a card-width
      const SAME_COLUMN_THRESHOLD_PX = 50
      if (Math.abs(sourceCx - targetCx) < SAME_COLUMN_THRESHOLD_PX) {
        // Same-column case: both endpoints exit from the left edge, arc leftward
        sx = sourceRect.left - boardRect.left
        tx = targetRect.left - boardRect.left
        // Arc depth: at least 40px, scaling to 40% of vertical distance
        const offset = Math.max(40, Math.abs(ty - sy) * 0.4)
        d = `M ${sx},${sy} C ${sx - offset},${sy} ${tx - offset},${ty} ${tx},${ty}`
      } else {
        // Use the closest side: if target is to the right, exit from source's right → target's left
        sx = targetCx > sourceCx
          ? sourceRect.right - boardRect.left
          : sourceRect.left - boardRect.left
        tx = targetCx > sourceCx
          ? targetRect.left - boardRect.left
          : targetRect.right - boardRect.left

        // Cubic bezier with horizontal-aware control points
        const cx = (sx + tx) / 2
        d = `M ${sx},${sy} C ${cx},${sy} ${cx},${ty} ${tx},${ty}`
      }

      paths.push({ key: `${activeTicketKey}-${blockerKey}`, d })
    }

    setSvgPaths(paths)
  }, [hoveredBlockedTicketKey, dependencyMode, dependencyMap, projectId])

  // Recompute paths when relevant state changes
  useEffect(() => {
    computePaths()
  }, [computePaths])

  // Recompute on scroll
  useEffect(() => {
    const el = boardRef.current
    if (!el) return
    const handler = () => computePaths()
    el.addEventListener('scroll', handler)
    return () => el.removeEventListener('scroll', handler)
  }, [computePaths])

  // Recompute when the board resizes (window resize, favorites pane toggle).
  // Columns animate their width for ~200ms after the resize, so recompute
  // again once they settle.
  useEffect(() => {
    const el = boardRef.current
    if (!el) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const observer = new ResizeObserver(() => {
      computePaths()
      clearTimeout(timer)
      timer = setTimeout(() => computePaths(), 250)
    })
    observer.observe(el)
    return () => {
      observer.disconnect()
      clearTimeout(timer)
    }
  }, [computePaths])

  // Archived merged tickets surface in Done's archive section too (the Merged
  // column has no archive UI of its own). Search-filtered like active tickets;
  // when the archive toggle is off these lists aren't rendered (or even
  // fetched), so the search domain always equals the rendered domain.
  const archivedDoneFor = (pid: string): ReturnType<typeof getArchivedTicketsByColumn> =>
    filterBoardTickets(
      [...getArchivedTicketsByColumn(pid, 'done'), ...getArchivedTicketsByColumn(pid, 'merged')].sort(
        (a, b) => (b.archived_at ?? '').localeCompare(a.archived_at ?? '')
      )
    )

  // The tickets of an "Implement document" run fold into the run's card (a setting): their
  // own cards leave the columns. A board search lays them out again so every match is a card.
  const nestRunTickets = useSettingsStore((state) => state.nestDocumentRunTickets)
  const nestedChildIds = new Set<string>()
  if (nestRunTickets && !searchActive) {
    for (const pid of watchedProjectIds) {
      for (const id of nestedRunChildIds(allTickets.get(pid) ?? [])) nestedChildIds.add(id)
    }
  }
  const withoutNestedChildren = <T extends { id: string }>(list: T[]): T[] =>
    nestedChildIds.size === 0 ? list : list.filter((t) => !nestedChildIds.has(t.id))

  // "Sort order" (a setting, on by default): a sorted In Progress column lists the tickets that
  // wait on an answer from the user first, above the orchestrators too. Only the order shown
  // changes, so a ticket is back in its place as soon as it was answered. A run's card stands
  // in for the tickets folded into it: it is lifted while one of them waits.
  const sortNeedsAnswerFirst = useSettingsStore((state) => state.sortNeedsAnswerFirst)
  // The store keys the pinned and connection boards' toggles under '', see transitionSortKey
  const liftsNeedsAnswer =
    sortNeedsAnswerFirst &&
    isTransitionSortOn(
      transitionSortByColumn,
      isPinnedMode || isConnectionMode ? '' : (projectId ?? ''),
      'in_progress'
    )
  const sessionsNeedingAnswer = useSessionsNeedingAnswer(liftsNeedsAnswer)
  const needsAnswer = (ticket: KanbanTicket): boolean =>
    ticketNeedsAnswer(ticket, sessionsNeedingAnswer) ||
    (nestedChildIds.size > 0 &&
      isDocumentRunTicket(ticket) &&
      (allTickets.get(ticket.project_id) ?? []).some(
        (child) =>
          child.parent_ticket_id === ticket.id &&
          nestedChildIds.has(child.id) &&
          ticketNeedsAnswer(child, sessionsNeedingAnswer)
      ))

  const ticketsFor = (column: KanbanTicketColumn): KanbanTicket[] => {
    const listed = withoutNestedChildren(
      isPinnedMode
        ? getTicketsByColumnForPinned(column)
        : isConnectionMode
          ? getTicketsByColumnForConnection(connectionId, column)
          : projectId
            ? getTicketsByColumn(projectId, column)
            : []
    )
    return filterBoardTickets(
      column === 'in_progress' && liftsNeedsAnswer
        ? liftTicketsNeedingAnswer(listed, needsAnswer)
        : listed
    )
  }

  // Aggregate archived tickets across all connection member projects for the done column
  const connectionArchivedDoneTickets = isConnectionMode
    ? connectionProjectIds.flatMap(archivedDoneFor)
    : undefined

  const pinnedArchivedDoneTickets = isPinnedMode
    ? pinnedProjectIdsArray.flatMap(archivedDoneFor)
    : undefined

  const archivedDoneTicketsForBoard = isPinnedMode
    ? pinnedArchivedDoneTickets
    : isConnectionMode
      ? connectionArchivedDoneTickets
      : projectId
        ? archivedDoneFor(projectId)
        : undefined

  const matchCount = searchActive
    ? (showMergedColumn ? COLUMNS_WITH_MERGED : COLUMNS).reduce(
        (n, c) => n + ticketsFor(c).length,
        0
      ) +
      (showMergedColumn ? 0 : ticketsFor('merged').length) +
      (showArchivedForBoard ? (archivedDoneTicketsForBoard?.length ?? 0) : 0)
    : 0

  const invalidPlaceholders = isPinnedMode
    ? getInvalidPlaceholdersForPinned()
    : isConnectionMode && connectionId
      ? getInvalidPlaceholdersForConnection(connectionId)
      : projectId
        ? getInvalidPlaceholdersForProject(projectId)
        : []

  return (
    <LayoutGroup>
      <div className="relative flex min-h-0 flex-1 flex-col">
        {dependencyMode?.active && (
          <>
            {/* Dark overlay */}
            <div className="fixed inset-0 bg-black/40 z-30 pointer-events-none" />
            {/* Floating instruction bar — no-drag overrides Electron header drag region */}
            <div
              className="fixed top-4 left-1/2 -translate-x-1/2 z-50 rounded-[11px] border border-black/14 dark:border-white/14 bg-[rgba(255,255,255,0.82)] dark:bg-[rgba(0,0,0,0.72)] backdrop-blur-2xl shadow-[0_16px_36px_rgba(0,0,0,0.24),inset_0_1px_0_rgba(255,255,255,0.04)] px-3 py-2 flex items-center gap-3"
              style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
            >
              <span className="text-[12px]">
                Selecting dependencies for: <strong>{sourceTicketTitle}</strong> — click tickets to toggle
              </span>
              <button
                onClick={(e) => {
                  e.stopPropagation()
                  exitDependencyMode()
                }}
                className="h-7 px-2.5 text-[12px] font-medium rounded-md bg-primary text-primary-foreground hover:bg-primary/90"
              >
                Done
              </button>
            </div>
          </>
        )}
        <BoardTopRow
          projectId={projectId}
          connectionId={connectionId}
          isPinnedMode={isPinnedMode}
          pinnedProjectCount={pinnedProjectIdsArray.length}
        />
        {boardSearch.open && <BoardSearchBar inputRef={searchInputRef} matchCount={matchCount} />}
        {/* Columns row + optional favorites pane */}
        <div className="flex flex-1 min-h-0">
        {isPinnedMode && pinnedProjectIdsArray.length === 0 ? (
          <div className="flex-1 flex items-center justify-center text-muted-foreground">
            <div className="text-center">
              <Pin className="h-8 w-8 mx-auto mb-3 opacity-50" />
              <p className="text-sm">Pin a project to see its tickets here.</p>
            </div>
          </div>
        ) : (
          <motion.div
            ref={boardRef}
            layoutScroll
            data-testid="kanban-board"
            className="flex flex-1 min-h-0 gap-3 overflow-x-auto px-4 pt-2.5 pb-4"
            onClick={handleBoardClick}
          >
            {(() => {
              const occurrenceCounts = new Map<string, number>()
              return (showMergedColumn ? COLUMNS_WITH_MERGED : COLUMNS).map((column) => {
                let tickets = ticketsFor(column)

                // When the Merged column is hidden, fold merged tickets into
                // Done so they never disappear from the board
                if (column === 'done' && !showMergedColumn) {
                  const mergedTickets = ticketsFor('merged')
                  if (mergedTickets.length > 0) {
                    tickets = [...tickets, ...mergedTickets].sort(byTransitionDesc)
                  }
                }

                const archivedTickets = column === 'done' ? archivedDoneTicketsForBoard : undefined

                const activeCardIdentityKeys = cardOccurrenceKeys(
                  tickets,
                  markdownDiagnostics,
                  occurrenceCounts
                )
                const archivedCardIdentityKeys = archivedTickets
                  ? cardOccurrenceKeys(archivedTickets, markdownDiagnostics, occurrenceCounts)
                  : undefined

                return (
                  <KanbanColumn
                    key={column}
                    column={column}
                    tickets={tickets}
                    archivedTickets={archivedTickets}
                    activeCardIdentityKeys={activeCardIdentityKeys}
                    archivedCardIdentityKeys={archivedCardIdentityKeys}
                    invalidPlaceholders={column === 'todo' ? invalidPlaceholders : undefined}
                    projectId={projectId ?? ''}
                    connectionId={connectionId}
                    isPinnedMode={isPinnedMode}
                  />
                )
              })
            })()}
            <KanbanTicketModal />
            <RenameTicketDialog />
            {/* The label dialogs the cards' Labels menus open. MainPane mounts one board at a
                time, so each renders once. */}
            <TicketLabelDialog />
            <ManageTicketLabelsDialog />
            <MergeOnDoneDialog />
            <UnpinOnDoneDialog />
            <RunMergedChildrenDialog />
            {/* SVG dependency lines */}
            {svgPaths.length > 0 && (
              <svg
                className="absolute inset-0 pointer-events-none z-25"
                width={svgSize.width}
                height={svgSize.height}
                style={{ overflow: 'visible' }}
              >
                {svgPaths.map(({ key, d }) => (
                  <path
                    key={key}
                    d={d}
                    stroke="rgb(245, 158, 11)"
                    strokeWidth="2"
                    fill="none"
                    strokeDasharray="6 3"
                    opacity="0.7"
                  />
                ))}
              </svg>
            )}
          </motion.div>
        )}
        {isFavoritesPaneOpen && <FavoriteTicketsPane />}
        </div>
        {boardAssistantEnabled && (
          <div
            className={cn(
              'pointer-events-none absolute inset-x-0 bottom-0 z-20 flex justify-end p-4',
              // Keep the launcher clear of the favorites pane
              isFavoritesPaneOpen && 'pr-[19.5rem]'
            )}
          >
            <BoardChatLauncher
              disabled={Boolean(isPinnedMode) || !projectId || isConnectionProjectBoard}
              disabledReason={
                isPinnedMode
                  ? 'Board Assistant is not available on pinned multi-project boards yet.'
                  : !projectId
                    ? 'No project selected.'
                    : isConnectionProjectBoard
                      ? 'Board Assistant is not available on connection project boards yet.'
                      : undefined
              }
              onClick={() => {
                if (!projectId) return
                const existing = boardAssistantByProject.get(projectId)
                if (existing) {
                  focusBoardAssistantSession(projectId)
                } else {
                  void createBoardAssistantSession(projectId)
                }
              }}
              status={boardChatStatus}
            />
          </div>
        )}
      </div>
    </LayoutGroup>
  )
}
