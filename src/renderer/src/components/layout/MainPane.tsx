import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  lazy,
  Suspense
} from 'react'
import { createPortal } from 'react-dom'
import { Loader2 } from 'lucide-react'
import { SessionTabs, SessionView } from '@/components/sessions'
import { SessionTerminalView } from '@/components/sessions/SessionTerminalView'
import { FileViewer } from '@/components/file-viewer'
import { ImageDiffView } from '@/components/diff'
import { isImageFile } from '@shared/types/file-utils'
import {
  isTerminalBacked,
  isAgentCli,
  isShellCommandSession,
  usesSessionTerminalPortal
} from '@shared/types/agent-sdk'
import { useWorktreeStore } from '@/stores/useWorktreeStore'
import { useSessionStore, BOARD_TAB_ID } from '@/stores/useSessionStore'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useFileViewerStore } from '@/stores/useFileViewerStore'
import { useKanbanStore } from '@/stores/useKanbanStore'
import { useAppViewStore } from '@/stores/useAppViewStore'
import { useCloseAppViewOnNavigation } from '@/hooks/useCloseAppViewOnNavigation'
import { AgentsDashboard } from '@/components/agents/AgentsDashboard'
import { AutomationsView } from '@/components/automations/AutomationsView'
import { useProjectStore } from '@/stores/useProjectStore'
import { usePinnedStore } from '@/stores/usePinnedStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { isForceBoardMode } from '@/api/hive-enterprise/client'
import { useClaudeCliSessionPortal } from '@/contexts/ClaudeCliSessionPortalContext'
import { KanbanBoard } from '@/components/kanban/KanbanBoard'
import { KanbanIcon } from '@/components/kanban/KanbanIcon'
import { BoardAssistantView } from '@/components/kanban/BoardAssistantView'
import { TiledSessionsView } from '@/components/sessions/TiledSessionsView'
import { PRNotificationStack } from '@/components/pr/PRNotificationStack'
import { MainPaneTerminalPanel } from './MainPaneTerminalPanel'
import { useDataProjectStore } from '@/stores/useDataProjectStore'

const MonacoDiffView = lazy(() => import('@/components/diff/MonacoDiffView'))
// Database client of a data project: its own chunk (CodeMirror, grid, dialects).
const DataProjectView = lazy(() => import('@/components/data-projects/DataProjectView'))
const WorktreeContextEditor = lazy(() =>
  import('@/components/worktrees/WorktreeContextEditor').then((m) => ({
    default: m.WorktreeContextEditor
  }))
)
interface MainPaneProps {
  children?: React.ReactNode
}

function isStatefulTerminalSession(agentSdk: string | null): boolean {
  return isTerminalBacked(agentSdk)
}

function ClaudeCliSessionPortal({
  sessionId,
  isActive
}: {
  sessionId: string
  isActive: boolean
}): React.JSX.Element {
  const { getTarget, revision } = useClaudeCliSessionPortal()
  void revision
  const hostRef = useRef<HTMLDivElement | null>(null)
  if (!hostRef.current && typeof document !== 'undefined') {
    const host = document.createElement('div')
    host.className = 'flex-1 flex flex-col min-h-0'
    hostRef.current = host
  }

  const [localTarget, setLocalTarget] = useState<HTMLDivElement | null>(null)
  const modalTarget = getTarget(sessionId)
  const targetParent = modalTarget ?? localTarget

  useLayoutEffect(() => {
    const host = hostRef.current
    if (!host || !targetParent) return
    if (host.parentElement !== targetParent) {
      targetParent.appendChild(host)
    }
  }, [targetParent])

  useEffect(() => {
    const host = hostRef.current
    return () => {
      host?.remove()
    }
  }, [])

  const sessionView = (
    <SessionView sessionId={sessionId} isVisible={modalTarget ? true : isActive} />
  )

  return (
    <>
      <div ref={setLocalTarget} className="flex-1 flex flex-col min-h-0" />
      {hostRef.current && targetParent
        ? createPortal(sessionView, hostRef.current, sessionId)
        : null}
    </>
  )
}

export function MainPane({ children }: MainPaneProps): React.JSX.Element {
  const selectedWorktreeId = useWorktreeStore((state) => state.selectedWorktreeId)
  const selectedConnectionId = useConnectionStore((state) => state.selectedConnectionId)
  // An open data project (database client) owns the pane, in front of every board.
  const selectedDataProjectId = useDataProjectStore((state) => state.selectedDataProjectId)
  const activeSessionId = useSessionStore((state) => state.activeSessionId)
  const isLoading = useSessionStore((state) => state.isLoading)
  const inlineConnectionSessionId = useSessionStore((state) => state.inlineConnectionSessionId)
  const activeFilePath = useFileViewerStore((state) => state.activeFilePath)
  const activeDiff = useFileViewerStore((state) => state.activeDiff)
  const contextEditorWorktreeId = useFileViewerStore((state) => state.contextEditorWorktreeId)
  const closedTerminalSessionIds = useSessionStore((state) => state.closedTerminalSessionIds)
  const activePinnedSessionId = useSessionStore((state) => state.activePinnedSessionId)
  const activeBoardAssistantProjectId = useSessionStore((state) => state.activeBoardAssistantProjectId)
  const tiledSessionsTab = useSessionStore((state) => state.tiledSessionsTab)
  const isTiledSessionsActive = useSessionStore((state) => state.isTiledSessionsActive)
  const activeAppView = useAppViewStore((state) => state.activeAppView)
  useCloseAppViewOnNavigation()
  const isBoardViewActive = useKanbanStore((state) => state.isBoardViewActive)
  const isPinnedBoardActive = useKanbanStore((state) => state.isPinnedBoardActive)
  const connectionsLoaded = useConnectionStore((state) => state.loaded)
  const pinnedStoreLoaded = usePinnedStore((state) => state.loaded)
  const boardMode = useSettingsStore((s) => s.boardMode)
  const forceBoardMode = useSettingsStore(isForceBoardMode)
  const terminalPosition = useSettingsStore((s) => s.terminalPosition)
  const selectedProjectId = useProjectStore((state) => state.selectedProjectId)
  const selectedProjectPath = useProjectStore((state) =>
    state.projects.find((p) => p.id === state.selectedProjectId)?.path ?? ''
  )
  // Connection projects (saved connections) are board-first: selecting one
  // shows its own kanban board instead of the welcome screen.
  const selectedProjectKind = useProjectStore(
    (state) => state.projects.find((p) => p.id === state.selectedProjectId)?.kind ?? 'git'
  )
  // When the selected connection is an INSTANCE of a saved-connection project,
  // its board is the saved project's own board (not the member aggregate).
  const selectedConnectionSavedProjectId = useConnectionStore(
    (state) =>
      state.connections.find((c) => c.id === state.selectedConnectionId)?.saved_project_id ?? null
  )
  const savedBoardProjectExists = useProjectStore(
    (state) =>
      !!selectedConnectionSavedProjectId &&
      state.projects.some((p) => p.id === selectedConnectionSavedProjectId)
  )
  const connectionBoardProjectId =
    selectedConnectionSavedProjectId && savedBoardProjectExists
      ? selectedConnectionSavedProjectId
      : null

  // Subscribe to session maps so terminal list stays reactive
  const sessionsByWorktree = useSessionStore((state) => state.sessionsByWorktree)
  const sessionsByConnection = useSessionStore((state) => state.sessionsByConnection)
  const sessionMountRequests = useSessionStore((state) => state.sessionMountRequests)
  const pendingMessages = useSessionStore((state) => state.pendingMessages)
  // Reactive agent_sdk of the two sessions that can own the main pane. "Go to
  // session" from a board can activate a session of a worktree whose sessions
  // are still loading, so the record lands after activeSessionId was set —
  // these selectors re-run then (getAgentSdk below is a non-reactive getter).
  const activeSessionAgentSdk = useSessionStore((state) =>
    activeSessionId ? (state.getSessionById(activeSessionId)?.agent_sdk ?? null) : null
  )
  const inlineConnectionSessionAgentSdk = useSessionStore((state) =>
    inlineConnectionSessionId
      ? (state.getSessionById(inlineConnectionSessionId)?.agent_sdk ?? null)
      : null
  )

  // Look up the agent_sdk for a given session ID
  const getAgentSdk = useCallback((sid: string | null): string | null => {
    if (!sid) return null
    return useSessionStore.getState().getSessionById(sid)?.agent_sdk ?? null
  }, [])

  // What to mount for a session: 'shell-command' for shell-command sessions (which are
  // stored as the terminal SDK and must never mount the plain terminal view), else its SDK.
  const getSessionMountKind = useCallback((sid: string | null): string | null => {
    if (!sid) return null
    const session = useSessionStore.getState().getSessionById(sid)
    if (!session) return null
    return isShellCommandSession(session) ? 'shell-command' : session.agent_sdk
  }, [])

  // Collect the terminal-type sessions in the current scope that are activated.
  // Mounting a stateful terminal view spawns its agent process, so merely
  // having a tab must NOT admit a session here — selecting the tab, opening
  // its ticket modal, pinning it, or queueing a prompt for it does. Once
  // admitted, mountedTerminalSessionIds below keeps it alive across tab
  // switches until the tab is explicitly closed.
  const terminalSessions = useMemo(() => {
    const terminals = new Set<string>()

    const isActivated = (sessionId: string): boolean =>
      sessionId === activeSessionId ||
      sessionId === inlineConnectionSessionId ||
      sessionId === activePinnedSessionId ||
      (sessionMountRequests.get(sessionId) ?? 0) > 0 ||
      pendingMessages.has(sessionId)

    if (selectedWorktreeId) {
      const sessions = sessionsByWorktree.get(selectedWorktreeId) || []
      for (const s of sessions) {
        if (isStatefulTerminalSession(s.agent_sdk) && isActivated(s.id)) terminals.add(s.id)
      }
    }

    if (selectedConnectionId) {
      const sessions = sessionsByConnection.get(selectedConnectionId) || []
      for (const s of sessions) {
        if (isStatefulTerminalSession(s.agent_sdk) && isActivated(s.id)) terminals.add(s.id)
      }
    }

    // Inline sticky-tab sessions belong to a connection that may not be
    // selected, so admit them independently of the scope scans above.
    if (
      inlineConnectionSessionId &&
      isStatefulTerminalSession(getAgentSdk(inlineConnectionSessionId))
    ) {
      terminals.add(inlineConnectionSessionId)
    }

    for (const [sessionId, count] of sessionMountRequests.entries()) {
      if (
        count > 0 &&
        usesSessionTerminalPortal(useSessionStore.getState().getSessionById(sessionId))
      ) {
        terminals.add(sessionId)
      }
    }

    return Array.from(terminals)
  }, [
    selectedWorktreeId,
    selectedConnectionId,
    activeSessionId,
    inlineConnectionSessionId,
    activePinnedSessionId,
    sessionsByWorktree,
    sessionsByConnection,
    sessionMountRequests,
    pendingMessages,
    getAgentSdk
  ])

  // Keep terminal views mounted once discovered so transient session-map churn
  // does not reset terminal UI state.
  const [mountedTerminalSessionIds, setMountedTerminalSessionIds] = useState<string[]>(() =>
    Array.from(new Set(terminalSessions))
  )
  const mountedTerminalAgentSdkBySessionId = useRef(new Map<string, string>())

  useEffect(() => {
    setMountedTerminalSessionIds((current) => {
      const merged = [...current]
      let changed = false

      for (const sessionId of terminalSessions) {
        const kind = getSessionMountKind(sessionId)
        if (kind) {
          mountedTerminalAgentSdkBySessionId.current.set(sessionId, kind)
        }
        if (!merged.includes(sessionId)) {
          merged.push(sessionId)
          changed = true
        }
      }

      return changed ? merged : current
    })
  }, [terminalSessions, getSessionMountKind])

  // Prune terminals that were explicitly closed (tab close).
  // This is the ONLY path that removes from mountedTerminalSessionIds.
  useEffect(() => {
    if (closedTerminalSessionIds.size === 0) return

    setMountedTerminalSessionIds((current) => {
      const filtered = current.filter((id) => !closedTerminalSessionIds.has(id))
      for (const id of closedTerminalSessionIds) {
        mountedTerminalAgentSdkBySessionId.current.delete(id)
      }
      return filtered.length === current.length ? current : filtered
    })

    // Acknowledge so the signal set doesn't grow forever
    useSessionStore.getState().acknowledgeClosedTerminals(closedTerminalSessionIds)
  }, [closedTerminalSessionIds])

  // Mirror the mounted set into the session store — the tiled-sessions
  // snapshot uses it to decide whether a terminal-backed session is already
  // running (tiling a non-mounted terminal session would spawn its process).
  useEffect(() => {
    useSessionStore.getState().setMountedTerminalMirror(mountedTerminalSessionIds)
  }, [mountedTerminalSessionIds])

  // Determine which terminal session is currently visible (if any).
  // A terminal is visible when it's the active session AND no diff/file/loading overlay is on top.
  const visibleTerminalId = useMemo(() => {
    // Note: ghostty overlay suppression must NOT hide the terminal container
    // here. Collapsing it zeroes out any overlay anchored inside the session
    // view (e.g. the handoff picker popover, which itself pushes suppression),
    // teleporting the overlay to the viewport corner. TerminalView hides the
    // native ghostty surface via effectiveVisible instead.

    // When the board, pinned board, or board assistant is occupying the main
    // pane, hide all stateful terminal sessions — otherwise the always-mounted
    // terminal would render as flex-1 alongside the board and split the pane.
    if (
      activeAppView ||
      selectedDataProjectId ||
      isBoardViewActive ||
      isPinnedBoardActive ||
      activeBoardAssistantProjectId ||
      isTiledSessionsActive
    ) {
      return null
    }

    // Inline connection terminal takes priority
    if (inlineConnectionSessionId && isStatefulTerminalSession(inlineConnectionSessionAgentSdk)) {
      if (!activeDiff && !(activeFilePath && !activeFilePath.startsWith('diff:'))) {
        return inlineConnectionSessionId
      }
    }

    // Regular active session
    if (activeSessionId && isStatefulTerminalSession(activeSessionAgentSdk)) {
      if (!activeDiff && !(activeFilePath && !activeFilePath.startsWith('diff:'))) {
        if (!inlineConnectionSessionId) {
          return activeSessionId
        }
      }
    }

    return null
  }, [
    activeSessionId,
    activeSessionAgentSdk,
    inlineConnectionSessionId,
    inlineConnectionSessionAgentSdk,
    activeDiff,
    activeFilePath,
    activeAppView,
    selectedDataProjectId,
    isBoardViewActive,
    isPinnedBoardActive,
    activeBoardAssistantProjectId,
    isTiledSessionsActive
  ])

  const handleCloseDiff = useCallback(() => {
    const filePath = useFileViewerStore.getState().activeFilePath
    if (filePath?.startsWith('diff:')) {
      useFileViewerStore.getState().closeDiffTab(filePath)
    } else {
      useFileViewerStore.getState().clearActiveDiff()
    }
  }, [])

  // Determine what to show in the main content area
  const renderContent = () => {
    if (children) {
      return children
    }

    // Top-nav app views own the pane until something else is selected (see
    // useCloseAppViewOnNavigation).
    if (activeAppView === 'agents') return <AgentsDashboard />
    if (activeAppView === 'automations') return <AutomationsView />

    // Data project (database client): before every board branch, so it shows even while the
    // Pinned Board is on (useDataProjectStore.select puts the board "behind" it).
    if (selectedDataProjectId) {
      return (
        <Suspense
          fallback={
            <div className="flex-1 flex items-center justify-center">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          }
        >
          <DataProjectView key={selectedDataProjectId} projectId={selectedDataProjectId} />
        </Suspense>
      )
    }

    // Board assistant tab is active — render BoardAssistantView in main pane
    if (activeBoardAssistantProjectId && !activeFilePath && !activeDiff && !contextEditorWorktreeId) {
      return <BoardAssistantView key={activeBoardAssistantProjectId} projectId={activeBoardAssistantProjectId} />
    }

    // Tiled in-progress sessions tab is active — render the grid.
    // Placed above the board branches: the board's persisted active flags stay
    // true while the tiled tab temporarily takes the pane.
    if (isTiledSessionsActive && tiledSessionsTab && !activeFilePath && !activeDiff && !contextEditorWorktreeId) {
      return <TiledSessionsView tab={tiledSessionsTab} />
    }

    // Sticky-tab board mode: render board when BOARD_TAB_ID is the active session
    if (boardMode === 'sticky-tab' && activeSessionId === BOARD_TAB_ID && !inlineConnectionSessionId && !activeFilePath && !activeDiff && !contextEditorWorktreeId) {
      // Pinned board takes priority when active
      if (isPinnedBoardActive && pinnedStoreLoaded) {
        return <KanbanBoard isPinnedMode={true} />
      }
      // Worktree mode: show project board
      if (selectedProjectId && !selectedConnectionId) {
        return <KanbanBoard projectId={selectedProjectId} projectPath={selectedProjectPath} />
      }
      // Connection mode: show connection board (instances of a saved-connection
      // project show the saved project's own board instead of the aggregate)
      if (selectedConnectionId && connectionsLoaded) {
        if (connectionBoardProjectId) {
          return <KanbanBoard projectId={connectionBoardProjectId} />
        }
        return <KanbanBoard connectionId={selectedConnectionId} />
      }
      // No project selected: empty state
      return (
        <div className="flex-1 flex items-center justify-center text-muted-foreground">
          <div className="text-center">
            <KanbanIcon className="h-8 w-8 mx-auto mb-3 opacity-50" />
            <p className="text-sm">Select a project to view its board</p>
          </div>
        </div>
      )
    }

    // Pinned session takes priority over board when active
    if (isBoardViewActive && activePinnedSessionId && !activeFilePath && !activeDiff && !contextEditorWorktreeId) {
      return <SessionView key={activePinnedSessionId} sessionId={activePinnedSessionId} />
    }

    // Pinned projects board view (independent of project/connection selection)
    // Wait for pinned store to load so we don't flash an empty state on startup.
    if (isPinnedBoardActive && pinnedStoreLoaded && !activeFilePath && !activeDiff && !contextEditorWorktreeId) {
      return <KanbanBoard isPinnedMode={true} />
    }

    // Board view — project-level (works with or without worktree selected)
    if (isBoardViewActive && selectedProjectId && !selectedConnectionId && !activeFilePath && !activeDiff && !contextEditorWorktreeId) {
      return <KanbanBoard projectId={selectedProjectId} projectPath={selectedProjectPath} />
    }

    // Board view — connection-level (saved-project instances show the saved board)
    if (isBoardViewActive && selectedConnectionId && connectionsLoaded && !activeFilePath && !activeDiff && !contextEditorWorktreeId) {
      if (connectionBoardProjectId) {
        return <KanbanBoard projectId={connectionBoardProjectId} />
      }
      return <KanbanBoard connectionId={selectedConnectionId} />
    }

    // Board view — no project selected yet (empty state)
    if (isBoardViewActive && !activeFilePath && !activeDiff && !contextEditorWorktreeId) {
      return (
        <div className="flex-1 flex items-center justify-center text-muted-foreground">
          <div className="text-center">
            <KanbanIcon className="h-8 w-8 mx-auto mb-3 opacity-50" />
            <p className="text-sm">Select a project to view its board</p>
          </div>
        </div>
      )
    }

    // Connection project selected with no worktree/connection: board-first —
    // its own kanban board IS the main content (there are no sessions to show).
    if (
      !selectedWorktreeId &&
      !selectedConnectionId &&
      selectedProjectId &&
      selectedProjectKind === 'connection' &&
      !activeFilePath &&
      !activeDiff &&
      !contextEditorWorktreeId
    ) {
      return <KanbanBoard projectId={selectedProjectId} />
    }

    // No worktree or connection selected - show welcome message
    if (!selectedWorktreeId && !selectedConnectionId) {
      return (
        <div className="flex-1 flex items-center justify-center text-muted-foreground">
          <div className="text-center">
            <p className="text-lg font-medium">Welcome to Hive</p>
            <p className="text-sm mt-2">Select a project or worktree to get started.</p>
          </div>
        </div>
      )
    }

    // Loading sessions (including auto-start)
    if (isLoading) {
      return (
        <div className="flex-1 flex items-center justify-center" data-testid="session-loading">
          <div className="text-center">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground mx-auto" />
            <p className="text-sm text-muted-foreground mt-2">Loading sessions...</p>
          </div>
        </div>
      )
    }

    // Diff viewer is active
    if (activeDiff) {
      // Image files get their own viewer (binary diffs don't work in text editors)
      if (isImageFile(activeDiff.filePath)) {
        return (
          <ImageDiffView
            worktreePath={activeDiff.worktreePath}
            filePath={activeDiff.filePath}
            fileName={activeDiff.fileName}
            staged={activeDiff.staged}
            isUntracked={activeDiff.isUntracked}
            isNewFile={activeDiff.isNewFile}
            compareBranch={activeDiff.compareBranch}
            onClose={handleCloseDiff}
          />
        )
      }
      // All text diffs (including new/untracked files) use Monaco DiffEditor.
      // For new files the original side is empty, so Monaco shows the full file
      // as additions with proper syntax highlighting for all languages.
      return (
        <Suspense
          fallback={
            <div className="flex-1 flex items-center justify-center">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            </div>
          }
        >
          <MonacoDiffView
            key={`${activeDiff.worktreePath}|${activeDiff.filePath}|${activeDiff.compareBranch ?? ''}|${activeDiff.staged}|${activeDiff.prReviewWorktreeId ?? ''}`}
            worktreePath={activeDiff.worktreePath}
            filePath={activeDiff.filePath}
            fileName={activeDiff.fileName}
            staged={activeDiff.staged}
            isUntracked={activeDiff.isUntracked}
            isNewFile={activeDiff.isNewFile}
            compareBranch={activeDiff.compareBranch}
            scrollToLine={activeDiff.scrollToLine}
            scrollTrigger={activeDiff.scrollTrigger}
            prReviewWorktreeId={activeDiff.prReviewWorktreeId}
            onClose={handleCloseDiff}
          />
        </Suspense>
      )
    }

    // Context editor is active
    if (contextEditorWorktreeId && activeFilePath?.startsWith('context:')) {
      return (
        <Suspense
          fallback={
            <div className="flex-1 flex items-center justify-center">
              <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
            </div>
          }
        >
          <WorktreeContextEditor worktreeId={contextEditorWorktreeId} />
        </Suspense>
      )
    }

    // File viewer tab is active - render FileViewer (skip diff tab keys)
    if (activeFilePath && !activeFilePath.startsWith('diff:')) {
      return <FileViewer key={activeFilePath} filePath={activeFilePath} />
    }

    // Inline connection session view (sticky tab clicked in worktree mode)
    if (inlineConnectionSessionId) {
      // Terminal sessions are handled by the always-mounted section below
      if (isStatefulTerminalSession(inlineConnectionSessionAgentSdk)) {
        return null
      }
      return <SessionView key={inlineConnectionSessionId} sessionId={inlineConnectionSessionId} />
    }

    // Worktree or connection selected but no session - show create session prompt
    if (!activeSessionId) {
      return (
        <div className="flex-1 flex items-center justify-center text-muted-foreground">
          <div className="text-center">
            <p className="text-lg font-medium">No active session</p>
            <p className="text-sm mt-2">
              {forceBoardMode
                ? 'Your organization requires sessions to be started from a board ticket.'
                : 'Click the + button above to create a new session.'}
            </p>
          </div>
        </div>
      )
    }

    // Session is active - dispatch based on agent SDK
    // Terminal sessions are handled by the always-mounted section below
    if (isStatefulTerminalSession(activeSessionAgentSdk)) {
      return null
    }
    return <SessionView key={activeSessionId} sessionId={activeSessionId} />
  }

  return (
    <main
      className="relative flex-1 flex flex-col min-w-0 bg-background overflow-hidden"
      data-testid="main-pane"
    >
      <PRNotificationStack />
      {!selectedDataProjectId &&
        !activeAppView &&
        (selectedWorktreeId || selectedConnectionId || tiledSessionsTab != null) && <SessionTabs />}
      <div className="flex-1 flex flex-col min-h-0">
        {renderContent()}
        {/* Always-mounted terminal sessions — kept alive to preserve PTY state across tab switches */}
        {mountedTerminalSessionIds.map((sessionId) => {
          const isActive = visibleTerminalId === sessionId
          const kind =
            getSessionMountKind(sessionId) ??
            mountedTerminalAgentSdkBySessionId.current.get(sessionId)
          return (
            <div key={sessionId} className={isActive ? 'flex-1 flex flex-col min-h-0' : 'hidden'}>
              {kind === 'shell-command' || isAgentCli(kind) ? (
                <ClaudeCliSessionPortal sessionId={sessionId} isActive={isActive} />
              ) : kind === 'terminal' ? (
                <SessionTerminalView sessionId={sessionId} isVisible={isActive} />
              ) : (
                <SessionView sessionId={sessionId} isVisible={isActive} />
              )}
            </div>
          )
        })}
      </div>
      {terminalPosition === 'bottom' && <MainPaneTerminalPanel />}
    </main>
  )
}
