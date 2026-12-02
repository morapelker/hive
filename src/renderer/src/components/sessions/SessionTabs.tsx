import {
  Fragment,
  memo,
  useEffect,
  useRef,
  useState,
  useCallback,
  useMemo,
  type KeyboardEvent
} from 'react'
import { isShellCommandSession, type AgentSdk } from '@shared/types/agent-sdk'
import {
  Plus,
  X,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  FileCode,
  FileText,
  GitCompareArrows,
  Loader2,
  AlertCircle,
  Check,
  TerminalSquare,
  SquareTerminal,
  Download,
  Github,
  ClipboardList,
  Upload,
  FileJson,
  FileSearch,
  GitPullRequest,
  RadioTower,
  Star,
  LayoutGrid,
  Workflow
} from 'lucide-react'
import { KanbanIcon } from '@/components/kanban/KanbanIcon'
import { useSessionStore, BOARD_TAB_ID } from '@/stores/useSessionStore'
import { useShallow } from 'zustand/react/shallow'
import { isWindows } from '@/lib/platform'
import { TAB_ACTIVE_SURFACE_CLASS, TAB_UNDERLINE_CLASS } from '@/lib/tab-styles'
import {
  useFileViewerStore,
  diffTabAbsolutePath,
  type FileViewerTab,
  type DiffTab,
  type ContextTab
} from '@/stores/useFileViewerStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'
import { useProjectStore } from '@/stores/useProjectStore'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { isForceBoardMode, whenHiveOrgPolicySettled } from '@/api/hive-enterprise/client'
import { useWorktreeStatusStore } from '@/stores/useWorktreeStatusStore'
import { useKanbanStore } from '@/stores/useKanbanStore'
import { useFavoriteTicketsStore } from '@/stores/useFavoriteTicketsStore'
import { useDocumentFlowStore } from '@/stores/useDocumentFlowStore'
import { TicketCreateModal } from '@/components/kanban/TicketCreateModal'
import { ImportTicketsModal } from '@/components/kanban/ImportTicketsModal'
import { JiraImportModal } from '@/components/kanban/JiraImportModal'
import { HiveImportModal } from '@/components/kanban/HiveImportModal'
import { useVimModeStore } from '@/stores/useVimModeStore'
import { useHintStore } from '@/stores/useHintStore'
import { cn, parseColorQuad } from '@/lib/utils'
import { toast } from '@/lib/toast'
import { copyTextToClipboard } from '@/lib/clipboard'
import { assignSessionHints } from '@/lib/hint-utils'
import { HintBadge } from '@/components/ui/HintBadge'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator
} from '@/components/ui/dropdown-menu'
import { Tip } from '@/components/ui/Tip'
import { useTipStore } from '@/stores/useTipStore'
import { opencodeApi } from '@/api/opencode-api'
import { kanbanApi } from '@/api/kanban-api'
import { unwrapEnvelope } from '@/lib/ipc-envelope'
import { getRendererRpcClient } from '@/api/rpc-client'
import { systemApi } from '@/api/system-api'

const TRANSCRIPT_CACHE_KEY_PREFIX = 'hive:session-transcript:'

/** Shared orca tab recipe — single source for every tab variant on the 32px strip */
function tabClass(isActive: boolean, ...extra: Array<string | false | null | undefined>): string {
  return cn(
    'group relative flex items-center gap-1.5 h-full px-2.5 text-[12px] tracking-[0.01em] cursor-pointer select-none whitespace-nowrap',
    'min-w-[88px] w-[180px] max-w-[200px] border-r border-border transition-colors',
    isActive
      ? cn(TAB_ACTIVE_SURFACE_CLASS, 'text-foreground')
      : 'bg-card text-muted-foreground hover:text-foreground',
    ...extra
  )
}

/** Orca `.tab-plus` strip affordance (create / scroll buttons on the tab bar) */
const TAB_STRIP_BUTTON_CLASS =
  'flex items-center justify-center h-full shrink-0 text-muted-foreground hover:text-foreground hover:bg-[color-mix(in_srgb,var(--foreground)_4%,var(--card))] transition-colors'

function clearTranscriptCache(sessionId: string): void {
  try {
    window.sessionStorage.removeItem(`${TRANSCRIPT_CACHE_KEY_PREFIX}${sessionId}`)
  } catch {
    // Non-fatal cache clear failure
  }
}

interface SessionTabProps {
  sessionId: string
  name: string
  isActive: boolean
  agentSdk: AgentSdk
  onClick: () => void
  onClose: (e: React.MouseEvent) => void
  onMiddleClick: (e: React.MouseEvent) => void
  onRename: (newName: string) => void
  onDragStart: (e: React.DragEvent) => void
  onDragOver: (e: React.DragEvent) => void
  onDrop: (e: React.DragEvent) => void
  onDragEnd: () => void
  isDragging: boolean
  isDragOver: boolean
  worktreeId: string | null
  onCloseOthers?: () => void
  onCloseToRight?: () => void
  onRefreshFromFile?: () => void
  onTeleport?: () => void
  canTeleport?: boolean
  hintCode?: string
}

const SessionTab = memo(function SessionTab({
  sessionId,
  name,
  isActive,
  agentSdk,
  onClick,
  onClose,
  onMiddleClick,
  onRename,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  isDragging,
  isDragOver,
  worktreeId: _worktreeId,
  onCloseOthers,
  onCloseToRight,
  onRefreshFromFile,
  onTeleport,
  canTeleport,
  hintCode
}: SessionTabProps): React.JSX.Element {
  const [isEditing, setIsEditing] = useState(false)
  const [editName, setEditName] = useState(name)
  const inputRef = useRef<HTMLInputElement>(null)

  const vimMode = useVimModeStore((s) => s.mode)
  const vimModeEnabled = useSettingsStore((s) => s.vimModeEnabled)
  const hintMode = useHintStore((s) => s.mode)
  const hintPendingChar = useHintStore((s) => s.pendingChar)
  const hintActionMode = useHintStore((s) => s.actionMode)

  const sessionStatus = useWorktreeStatusStore(
    (state) => state.sessionStatuses[sessionId]?.status ?? null
  )
  const isSessionBusy = sessionStatus === 'working' || sessionStatus === 'planning'
  const isShellCommand = useSessionStore((s) => isShellCommandSession(s.getSessionById(sessionId)))

  // Focus and select input text when entering edit mode
  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus()
      inputRef.current.select()
    }
  }, [isEditing])

  const handleDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    setEditName(name)
    setIsEditing(true)
  }

  const handleSave = () => {
    const trimmed = editName.trim()
    if (trimmed && trimmed !== name) {
      onRename(trimmed)
    }
    setIsEditing(false)
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      handleSave()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      setEditName(name)
      setIsEditing(false)
    }
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          data-testid={`session-tab-${sessionId}`}
          draggable={!isEditing}
          onDragStart={onDragStart}
          onDragOver={onDragOver}
          onDrop={onDrop}
          onDragEnd={onDragEnd}
          onClick={isEditing ? undefined : onClick}
          onDoubleClick={handleDoubleClick}
          onMouseDown={(e) => {
            // Middle click to close
            if (e.button === 1) {
              onMiddleClick(e)
            }
          }}
          className={tabClass(isActive, isDragging && 'opacity-50', isDragOver && 'bg-accent')}
        >
          {isShellCommand ? (
            isSessionBusy ? (
              <Loader2
                className="h-3 w-3 animate-spin flex-shrink-0 text-yellow-500"
                data-testid={`tab-spinner-${sessionId}`}
              />
            ) : (
              <SquareTerminal
                className="h-3 w-3 text-emerald-500 flex-shrink-0"
                data-testid={`tab-shell-command-${sessionId}`}
              />
            )
          ) : agentSdk === 'terminal' ? (
            <TerminalSquare
              className="h-3 w-3 text-emerald-500 flex-shrink-0"
              data-testid={`tab-terminal-${sessionId}`}
            />
          ) : (
            <>
              {(sessionStatus === 'working' || sessionStatus === 'planning') && (
                <Loader2
                  className={cn(
                    'h-3 w-3 animate-spin flex-shrink-0',
                    sessionStatus === 'planning' ? 'text-blue-400' : 'text-yellow-500'
                  )}
                  data-testid={`tab-spinner-${sessionId}`}
                />
              )}
              {(sessionStatus === 'answering' || sessionStatus === 'permission') && (
                <AlertCircle
                  className="h-3 w-3 text-amber-500 flex-shrink-0"
                  data-testid={`tab-${sessionStatus === 'permission' ? 'permission' : 'answering'}-${sessionId}`}
                />
              )}
              {sessionStatus === 'completed' && (
                <Check
                  className="h-3 w-3 text-emerald-500 flex-shrink-0"
                  data-testid={`tab-completed-${sessionId}`}
                />
              )}
              {sessionStatus === 'unread' && !isActive && (
                <span
                  className="w-[7px] h-[7px] rounded-full bg-blue-400 flex-shrink-0"
                  data-testid={`tab-unread-${sessionId}`}
                />
              )}
            </>
          )}
          {isEditing ? (
            <input
              ref={inputRef}
              type="text"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              onBlur={handleSave}
              onKeyDown={handleKeyDown}
              className="flex-1 min-w-0 bg-transparent border border-input rounded-md px-1 py-0 text-[12px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:border-ring"
              data-testid={`rename-input-${sessionId}`}
            />
          ) : (
            <span className="truncate flex-1">{name || 'Untitled'}</span>
          )}
          {hintCode && vimModeEnabled && vimMode === 'normal' && (
            <HintBadge
              code={hintCode}
              mode={hintMode}
              pendingChar={hintPendingChar}
              actionMode={hintActionMode}
            />
          )}
          <button
            onClick={onClose}
            className={cn(
              'p-0.5 rounded hover:bg-accent transition-opacity',
              isActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
            )}
            data-testid={`close-tab-${sessionId}`}
          >
            <X className="h-3 w-3" />
          </button>
          {isActive && <div className={TAB_UNDERLINE_CLASS} />}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={(e) => onClose(e as unknown as React.MouseEvent)}>
          Close
        </ContextMenuItem>
        {onCloseOthers && <ContextMenuItem onSelect={onCloseOthers}>Close Others</ContextMenuItem>}
        {onCloseToRight && (
          <ContextMenuItem onSelect={onCloseToRight}>Close Others to the Right</ContextMenuItem>
        )}
        {agentSdk === 'codex' && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem disabled={isSessionBusy} onSelect={() => onRefreshFromFile?.()}>
              <FileSearch className="h-4 w-4 mr-2" />
              Refresh from file
            </ContextMenuItem>
          </>
        )}
        {canTeleport && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem disabled={isSessionBusy} onSelect={() => onTeleport?.()}>
              <RadioTower className="h-4 w-4 mr-2" />
              Teleport session
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
})

interface FileTabProps {
  filePath: string
  name: string
  isActive: boolean
  onClick: () => void
  onClose: (e: React.MouseEvent) => void
  onCloseOthers: () => void
  onCloseToRight: () => void
  relativePath: string
}

function FileTab({
  filePath,
  name,
  isActive,
  onClick,
  onClose,
  onCloseOthers,
  onCloseToRight,
  relativePath
}: FileTabProps): React.JSX.Element {
  const isDirty = useFileViewerStore((s) => s.dirtyFiles.has(filePath))

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          data-testid={`file-tab-${name}`}
          onClick={onClick}
          onMouseDown={(e) => {
            if (e.button === 1) {
              e.preventDefault()
              onClose(e)
            }
          }}
          className={tabClass(isActive)}
          title={filePath}
        >
          <FileCode className="h-3.5 w-3.5 flex-shrink-0 text-blue-400" />
          <span className="truncate flex-1">{name}</span>
          {isDirty ? (
            <>
              <span
                className="w-2 h-2 rounded-full bg-current group-hover:hidden"
                data-testid={`dirty-indicator-${name}`}
              />
              <button
                onClick={onClose}
                className="hidden group-hover:block p-0.5 rounded hover:bg-accent"
                data-testid={`close-file-tab-${name}`}
              >
                <X className="h-3 w-3" />
              </button>
            </>
          ) : (
            <button
              onClick={onClose}
              className={cn(
                'p-0.5 rounded hover:bg-accent transition-opacity',
                isActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
              )}
              data-testid={`close-file-tab-${name}`}
            >
              <X className="h-3 w-3" />
            </button>
          )}
          {isActive && <div className={TAB_UNDERLINE_CLASS} />}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={(e) => onClose(e as unknown as React.MouseEvent)}>
          Close
          <ContextMenuShortcut>&#8984;W</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem onSelect={onCloseOthers}>Close Others</ContextMenuItem>
        <ContextMenuItem onSelect={onCloseToRight}>Close Others to the Right</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => copyToClipboard(relativePath)}>
          Copy Relative Path
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => copyToClipboard(filePath)}>
          Copy Absolute Path
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

function copyToClipboard(text: string) {
  void copyTextToClipboard(text).then((ok) => {
    if (ok) toast.success('Copied to clipboard')
    else toast.error('Failed to copy')
  })
}

interface DiffTabItemProps {
  tabKey: string
  tab: DiffTab
  isActive: boolean
  onActivate: () => void
  onClose: (e: React.MouseEvent) => void
  onCloseOthers: () => void
  onCloseToRight: () => void
}

function DiffTabItem({
  tabKey,
  tab,
  isActive,
  onActivate,
  onClose,
  onCloseOthers,
  onCloseToRight
}: DiffTabItemProps): React.JSX.Element {
  const absolutePath = diffTabAbsolutePath(tab)

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          data-testid={`diff-tab-${tab.fileName}`}
          onClick={onActivate}
          onMouseDown={(e) => {
            if (e.button === 1) {
              e.preventDefault()
              onClose(e)
            }
          }}
          className={tabClass(isActive)}
          title={`${tab.filePath} (${tab.staged ? 'staged' : 'unstaged'})`}
        >
          <GitCompareArrows className="h-3.5 w-3.5 flex-shrink-0 text-orange-400" />
          <span className="truncate flex-1">{tab.fileName}</span>
          {tab.staged && (
            <span className="text-[10px] text-emerald-500 font-medium shrink-0">S</span>
          )}
          <button
            onClick={onClose}
            className={cn(
              'p-0.5 rounded hover:bg-accent transition-opacity',
              isActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
            )}
            data-testid={`close-diff-tab-${tabKey}`}
          >
            <X className="h-3 w-3" />
          </button>
          {isActive && <div className={TAB_UNDERLINE_CLASS} />}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={(e) => onClose(e as unknown as React.MouseEvent)}>
          Close
          <ContextMenuShortcut>&#8984;W</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem onSelect={onCloseOthers}>Close Others</ContextMenuItem>
        <ContextMenuItem onSelect={onCloseToRight}>Close Others to the Right</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => copyToClipboard(tab.filePath)}>
          Copy Relative Path
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => copyToClipboard(absolutePath)}>
          Copy Absolute Path
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

// Sticky connection session tab — simplified, non-closable, non-draggable
interface ConnectionSessionTabProps {
  sessionId: string
  name: string
  isActive: boolean
  onClick: () => void
  connectionColor: string | null
  connectionName: string
}

const ConnectionSessionTab = memo(function ConnectionSessionTab({
  sessionId,
  name,
  isActive,
  onClick,
  connectionColor,
  connectionName
}: ConnectionSessionTabProps): React.JSX.Element {
  const sessionStatus = useWorktreeStatusStore(
    (state) => state.sessionStatuses[sessionId]?.status ?? null
  )

  // Connection identity is a small color dot; the tab itself stays neutral chrome
  const [, connectionDotColor] = parseColorQuad(connectionColor)

  return (
    <div
      data-testid={`connection-session-tab-${sessionId}`}
      role="tab"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') onClick()
      }}
      title={`${connectionName} — ${name || 'Untitled'}`}
      className={tabClass(isActive)}
    >
      {/* Connection identity dot */}
      <span
        className="w-1.5 h-1.5 rounded-full flex-shrink-0"
        style={{ backgroundColor: connectionDotColor }}
        aria-hidden="true"
      />
      {/* Status indicators */}
      {(sessionStatus === 'working' || sessionStatus === 'planning') && (
        <Loader2
          className={cn(
            'h-3 w-3 animate-spin flex-shrink-0',
            sessionStatus === 'planning' ? 'text-blue-400' : 'text-yellow-500'
          )}
        />
      )}
      {(sessionStatus === 'answering' || sessionStatus === 'permission') && (
        <AlertCircle className="h-3 w-3 text-amber-500 flex-shrink-0" />
      )}
      {sessionStatus === 'completed' && (
        <Check className="h-3 w-3 text-emerald-500 flex-shrink-0" />
      )}
      {sessionStatus === 'unread' && !isActive && (
        <span className="w-[7px] h-[7px] rounded-full bg-blue-400 flex-shrink-0" />
      )}

      <span className="truncate flex-1">{name || 'Untitled'}</span>
      {isActive && <div className={TAB_UNDERLINE_CLASS} />}
    </div>
  )
})

export function SessionTabs(): React.JSX.Element | null {
  const tabsContainerRef = useRef<HTMLDivElement>(null)
  const [showLeftArrow, setShowLeftArrow] = useState(false)
  const [showRightArrow, setShowRightArrow] = useState(false)
  const [draggedTabId, setDraggedTabId] = useState<string | null>(null)
  const [dragOverTabId, setDragOverTabId] = useState<string | null>(null)
  const [isTicketCreateOpen, setIsTicketCreateOpen] = useState(false)
  const [showImport, setShowImport] = useState(false)
  const [showJiraImport, setShowJiraImport] = useState(false)
  const [showHiveImport, setShowHiveImport] = useState(false)
  const [refreshTarget, setRefreshTarget] = useState<{ sessionId: string; name: string } | null>(
    null
  )
  const [hiveImportTickets, setHiveImportTickets] = useState<
    Array<{
      id: string
      title: string
      description?: string | null
      attachments?: unknown[] | null
      column?: string
    }>
  >([])
  const [hiveImportDependencies, setHiveImportDependencies] = useState<
    Array<{ dependentId: string; blockerId: string }>
  >([])

  // Individual selectors for state values
  const activeWorktreeId = useSessionStore((s) => s.activeWorktreeId)
  const activeSessionId = useSessionStore((s) => s.activeSessionId)
  const inlineConnectionSessionId = useSessionStore((s) => s.inlineConnectionSessionId)

  // useShallow: subscribes to these 5 fields only, re-renders when any field reference changes
  const {
    sessionsByWorktree,
    tabOrderByWorktree,
    sessionsByConnection,
    tabOrderByConnection,
    orphanedSessions
  } = useSessionStore(
    useShallow((s) => ({
      sessionsByWorktree: s.sessionsByWorktree,
      tabOrderByWorktree: s.tabOrderByWorktree,
      sessionsByConnection: s.sessionsByConnection,
      tabOrderByConnection: s.tabOrderByConnection,
      orphanedSessions: s.orphanedSessions
    }))
  )

  // Individual selectors for functions (stable by default in zustand, but still avoids full-store subscription)
  const loadSessions = useSessionStore((s) => s.loadSessions)
  const createSession = useSessionStore((s) => s.createSession)
  const closeSession = useSessionStore((s) => s.closeSession)
  const setActiveSession = useSessionStore((s) => s.setActiveSession)
  const reorderTabs = useSessionStore((s) => s.reorderTabs)
  const updateSessionName = useSessionStore((s) => s.updateSessionName)
  const closeOtherSessions = useSessionStore((s) => s.closeOtherSessions)
  const closeSessionsToRight = useSessionStore((s) => s.closeSessionsToRight)
  const loadConnectionSessions = useSessionStore((s) => s.loadConnectionSessions)
  const createConnectionSession = useSessionStore((s) => s.createConnectionSession)
  const setActiveConnectionSession = useSessionStore((s) => s.setActiveConnectionSession)
  const reorderConnectionTabs = useSessionStore((s) => s.reorderConnectionTabs)
  const closeOtherConnectionSessions = useSessionStore((s) => s.closeOtherConnectionSessions)
  const closeConnectionSessionsToRight = useSessionStore((s) => s.closeConnectionSessionsToRight)
  const setInlineConnectionSession = useSessionStore((s) => s.setInlineConnectionSession)
  const clearInlineConnectionSession = useSessionStore((s) => s.clearInlineConnectionSession)
  const loadConnectionSessionsBackground = useSessionStore(
    (s) => s.loadConnectionSessionsBackground
  )
  const closeOrphanedSessions = useSessionStore((s) => s.closeOrphanedSessions)

  const {
    openFiles,
    activeFilePath,
    setActiveFile,
    closeOtherFiles,
    closeFilesToRight,
    requestCloseFile
  } = useFileViewerStore()

  const { selectedWorktreeId } = useWorktreeStore()
  const { projects } = useProjectStore()
  const selectedConnectionId = useConnectionStore((state) => state.selectedConnectionId)
  const connections = useConnectionStore((state) => state.connections)
  const isBoardViewActive = useKanbanStore((state) => state.isBoardViewActive)
  const isFavoritesPaneOpen = useFavoriteTicketsStore((state) => state.isPaneOpen)
  const toggleFavoritesPane = useFavoriteTicketsStore((state) => state.togglePane)
  const pinnedSessionIds = useSessionStore((state) => state.pinnedSessionIds)
  const activePinnedSessionId = useSessionStore((state) => state.activePinnedSessionId)
  const boardMode = useSettingsStore((s) => s.boardMode)

  // Board assistant state
  const boardAssistantEnabled = useSettingsStore((s) => s.boardAssistantEnabled)
  const boardAssistantByProject = useSessionStore((state) => state.boardAssistantByProject)
  const activeBoardAssistantProjectId = useSessionStore(
    (state) => state.activeBoardAssistantProjectId
  )
  const createBoardAssistantSession = useSessionStore((s) => s.createBoardAssistantSession)
  const closeBoardAssistantSession = useSessionStore((s) => s.closeBoardAssistantSession)
  const focusBoardAssistantSession = useSessionStore((s) => s.focusBoardAssistantSession)

  // Tiled in-progress sessions tab state
  const tiledSessionsTab = useSessionStore((state) => state.tiledSessionsTab)
  const isTiledSessionsActive = useSessionStore((state) => state.isTiledSessionsActive)
  const focusTiledSessions = useSessionStore((s) => s.focusTiledSessions)
  const closeTiledSessions = useSessionStore((s) => s.closeTiledSessions)

  // Determine whether we are in connection mode or worktree mode
  const isConnectionMode = !!selectedConnectionId && !selectedWorktreeId

  // When in connection mode with board view, the board's own in-column buttons
  // handle ticket creation and import, so we hide the session tab bar buttons.
  const isConnectionBoardActive = isBoardViewActive && isConnectionMode

  // Get the worktree and project info for the selected worktree
  const selectedWorktree = useWorktreeStore((state) => {
    if (!selectedWorktreeId) return null
    for (const worktrees of state.worktreesByProject.values()) {
      const found = worktrees.find((w) => w.id === selectedWorktreeId)
      if (found) return found
    }
    return null
  })

  const project = selectedWorktree
    ? projects.find((p) => p.id === selectedWorktree.project_id)
    : null

  // Sync active worktree with selected worktree (worktree mode only)
  useEffect(() => {
    if (isConnectionMode) return
    // Don't sync if we're currently viewing an orphaned session
    if (activeSessionId && orphanedSessions.has(activeSessionId)) return
    if (selectedWorktreeId !== activeWorktreeId) {
      useSessionStore.getState().setActiveWorktree(selectedWorktreeId)
    }
  }, [selectedWorktreeId, activeWorktreeId, isConnectionMode, activeSessionId, orphanedSessions])

  // Sync active connection with selected connection (connection mode only)
  useEffect(() => {
    if (!isConnectionMode || !selectedConnectionId) return
    // Don't sync if we're currently viewing an orphaned session
    if (activeSessionId && orphanedSessions.has(activeSessionId)) return
    useSessionStore.getState().setActiveConnection(selectedConnectionId)
  }, [selectedConnectionId, isConnectionMode, activeSessionId, orphanedSessions])

  // Load sessions when worktree changes, then auto-start if the worktree has 0 sessions.
  // Auto-start runs as a direct follow-up to loadSessions (not a separate effect) to
  // eliminate race conditions between the two async operations.
  const autoStartSession = useSettingsStore((state) => state.autoStartSession)
  // Org "Force board mode" policy: sessions may only be started from a board
  // ticket — hides the new-session button and suppresses auto-start.
  const forceBoardMode = useSettingsStore(isForceBoardMode)
  const availableAgentSdks = useSettingsStore((state) => state.availableAgentSdks)
  const defaultAgentSdk = useSettingsStore((state) => state.defaultAgentSdk)
  const rawCustomProviders = useSettingsStore((state) => state.customProviders)
  // Custom providers run their own command through the login shell — they
  // don't depend on stock-claude detection (which can false-negative on GUI
  // launches), only on having a launchable command. Hidden on Windows (no
  // POSIX login shell).
  const customProvidersAvailable = useMemo(
    () => (isWindows() ? [] : (rawCustomProviders ?? []).filter((p) => p.command.trim())),
    [rawCustomProviders]
  )
  const multipleProvidersAvailable =
    [availableAgentSdks?.opencode, availableAgentSdks?.claude, availableAgentSdks?.codex].filter(
      Boolean
    ).length +
      customProvidersAvailable.length >=
    2
  const autoStartedRef = useRef<string | null>(null)

  useEffect(() => {
    if (isConnectionMode) return
    if (!selectedWorktreeId || !project) return

    let cancelled = false

    void (async () => {
      await loadSessions(selectedWorktreeId, project.id)
      if (cancelled) return

      // After sessions are loaded, check if auto-start is needed
      if (!autoStartSession || forceBoardMode) return
      if (autoStartedRef.current === selectedWorktreeId) return

      const sessions = useSessionStore.getState().sessionsByWorktree.get(selectedWorktreeId) || []
      if (sessions.length > 0) return

      // Wait (bounded) for the startup org-policy sync, then re-check with
      // fresh state: a "Force board mode" enabled while the app was closed
      // must suppress this launch's auto-start too, not just the next one.
      await whenHiveOrgPolicySettled()
      if (cancelled) return
      if (isForceBoardMode(useSettingsStore.getState())) return

      autoStartedRef.current = selectedWorktreeId
      await createSession(selectedWorktreeId, project.id, undefined, undefined, {
        autoFocus: false
      })

      // In toggle mode with no prior session, the auto-created session is the only
      // thing to show — focus it. In sticky-tab mode, the board tab is already active.
      const currentActive = useSessionStore.getState().activeSessionId
      if (!currentActive) {
        const sessions = useSessionStore.getState().sessionsByWorktree.get(selectedWorktreeId) || []
        if (sessions.length > 0) {
          useSessionStore.getState().setActiveSession(sessions[0].id)
        }
      }
    })()

    return () => {
      cancelled = true
    }
  }, [
    selectedWorktreeId,
    project,
    loadSessions,
    autoStartSession,
    forceBoardMode,
    createSession,
    isConnectionMode
  ])

  // Load sessions when connection changes (connection mode)
  useEffect(() => {
    if (!isConnectionMode || !selectedConnectionId) return

    let cancelled = false

    void (async () => {
      await loadConnectionSessions(selectedConnectionId)
      if (cancelled) return

      // Auto-start a session if auto-start is enabled and no sessions exist
      if (!autoStartSession || forceBoardMode) return
      if (autoStartedRef.current === selectedConnectionId) return

      const sessions =
        useSessionStore.getState().sessionsByConnection.get(selectedConnectionId) || []
      if (sessions.length > 0) return

      // Same startup-policy wait as the worktree path above.
      await whenHiveOrgPolicySettled()
      if (cancelled) return
      if (isForceBoardMode(useSettingsStore.getState())) return

      autoStartedRef.current = selectedConnectionId
      await createConnectionSession(selectedConnectionId)
    })()

    return () => {
      cancelled = true
    }
  }, [
    selectedConnectionId,
    isConnectionMode,
    loadConnectionSessions,
    autoStartSession,
    forceBoardMode,
    createConnectionSession
  ])

  // Connections that include the currently selected worktree (for sticky tabs)
  const connectionsForWorktree = useMemo(() => {
    if (!selectedWorktreeId || isConnectionMode) return []
    return connections.filter((c) => c.members.some((m) => m.worktree_id === selectedWorktreeId))
  }, [connections, selectedWorktreeId, isConnectionMode])

  // Track which connection IDs have already been background-loaded for the current worktree.
  const loadedConnectionsRef = useRef<Set<string>>(new Set())

  // Reset loaded set when the selected worktree changes
  useEffect(() => {
    loadedConnectionsRef.current.clear()
  }, [selectedWorktreeId])

  // Close orphaned sessions when navigating away (worktree or project change)
  useEffect(() => {
    closeOrphanedSessions()
  }, [selectedWorktreeId, selectedConnectionId, closeOrphanedSessions])

  // Background-load sessions for all connections the selected worktree belongs to.
  // This is non-blocking and does not enter connection mode.
  useEffect(() => {
    if (isConnectionMode || !selectedWorktreeId || connectionsForWorktree.length === 0) return
    for (const connection of connectionsForWorktree) {
      if (!loadedConnectionsRef.current.has(connection.id)) {
        loadedConnectionsRef.current.add(connection.id)
        loadConnectionSessionsBackground(connection.id)
      }
    }
  }, [
    selectedWorktreeId,
    connectionsForWorktree,
    isConnectionMode,
    loadConnectionSessionsBackground
  ])

  // Check for tab overflow and update arrow visibility
  const checkOverflow = useCallback(() => {
    const container = tabsContainerRef.current
    if (!container) return

    setShowLeftArrow(container.scrollLeft > 0)
    setShowRightArrow(container.scrollLeft < container.scrollWidth - container.clientWidth - 1)
  }, [])

  useEffect(() => {
    checkOverflow()
    const container = tabsContainerRef.current
    if (!container) return

    container.addEventListener('scroll', checkOverflow)
    window.addEventListener('resize', checkOverflow)
    return () => {
      container.removeEventListener('scroll', checkOverflow)
      window.removeEventListener('resize', checkOverflow)
    }
  }, [
    checkOverflow,
    sessionsByWorktree,
    tabOrderByWorktree,
    sessionsByConnection,
    tabOrderByConnection,
    openFiles
  ])

  // Scroll functions
  const scrollLeft = () => {
    const container = tabsContainerRef.current
    if (container) {
      container.scrollBy({ left: -150, behavior: 'smooth' })
    }
  }

  const scrollRight = () => {
    const container = tabsContainerRef.current
    if (container) {
      container.scrollBy({ left: 150, behavior: 'smooth' })
    }
  }

  // Handle creating a new session
  const handleCreateSession = async () => {
    if (isConnectionMode && selectedConnectionId) {
      const result = await createConnectionSession(selectedConnectionId)
      if (!result.success) {
        toast.error(result.error || 'Failed to create session')
      }
      return
    }

    if (!selectedWorktreeId || !project) return

    const result = await createSession(selectedWorktreeId, project.id)
    if (!result.success) {
      toast.error(result.error || 'Failed to create session')
    }
  }

  // Handle creating a new session with a specific agent SDK (from context menu)
  const handleCreateSessionWithSdk = async (sdk: AgentSdk, customProviderId?: string) => {
    if (isConnectionMode && selectedConnectionId) {
      const result = await createConnectionSession(selectedConnectionId, sdk)
      if (!result.success) {
        toast.error(result.error || 'Failed to create session')
      }
      // Tip logic for AI providers (not terminal)
      if (sdk !== 'terminal') {
        useTipStore.getState().markTipAsSeen('provider-right-click')
        if (sdk !== defaultAgentSdk) {
          useTipStore.getState().setNonDefaultProviderChosen(true)
        }
      }
      return
    }

    if (!selectedWorktreeId || !project) return

    const result = await createSession(
      selectedWorktreeId,
      project.id,
      sdk,
      undefined,
      customProviderId ? { customProviderId } : undefined
    )
    if (!result.success) {
      toast.error(result.error || 'Failed to create session')
    }
    // Tip logic for AI providers (not terminal)
    if (sdk !== 'terminal') {
      useTipStore.getState().markTipAsSeen('provider-right-click')
      if (sdk !== defaultAgentSdk) {
        useTipStore.getState().setNonDefaultProviderChosen(true)
      }
    }
  }

  // Handle creating or focusing the board assistant tab
  const handleCreateBoardAssistant = async () => {
    if (!project) return
    const existing = boardAssistantByProject.get(project.id)
    if (existing) {
      focusBoardAssistantSession(project.id)
    } else {
      const result = await createBoardAssistantSession(project.id)
      if (!result.success) {
        toast.error(result.error || 'Failed to create board assistant')
      }
    }
  }

  // Handle closing the board assistant tab
  const handleCloseBoardAssistant = async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (!project) return
    const result = await closeBoardAssistantSession(project.id)
    if (!result.success) {
      toast.error(result.error || 'Failed to close board assistant')
    }
  }

  // Handle closing a session
  const handleCloseSession = async (e: React.MouseEvent, sessionId: string) => {
    e.stopPropagation()
    const result = await closeSession(sessionId)
    if (!result.success) {
      toast.error(result.error || 'Failed to close session')
    }
  }

  // Handle renaming a session tab
  const handleRenameSession = async (sessionId: string, newName: string) => {
    const success = await updateSessionName(sessionId, newName)
    if (!success) {
      toast.error('Failed to rename session')
    }
  }

  const handleRefreshFromFile = async (sessionId: string) => {
    const targetSession = allSessions.find((session) => session.id === sessionId)
    const opencodeSessionId = targetSession?.opencode_session_id
    const worktreePath = (() => {
      if (targetSession?.worktree_id) {
        for (const worktrees of useWorktreeStore.getState().worktreesByProject.values()) {
          const worktree = worktrees.find((item) => item.id === targetSession.worktree_id)
          if (worktree?.path) return worktree.path
        }
      }
      return selectedWorktree?.path ?? null
    })()

    setRefreshTarget(null)

    if (!worktreePath || !opencodeSessionId) {
      window.dispatchEvent(
        new CustomEvent('hive:refresh-codex-from-file', { detail: { sessionId } })
      )
      return
    }

    try {
      const refreshed = unwrapEnvelope(
        await opencodeApi.refreshFromThread(worktreePath, opencodeSessionId)
      )
      if (!refreshed.success) {
        toast.error(refreshed.error || 'Refresh from file failed')
        return
      }

      clearTranscriptCache(sessionId)
      window.dispatchEvent(
        new CustomEvent('hive:refresh-codex-from-file', {
          detail: { sessionId, refreshed: true, count: refreshed.count }
        })
      )
      toast.success(`Refreshed transcript from file (${refreshed.count ?? 0} messages)`)
    } catch {
      toast.error('Refresh from file failed')
    }
  }

  const handleTeleportSession = async (sessionId: string) => {
    const toastId = toast.loading('Teleporting session...')
    try {
      const result = await getRendererRpcClient().request<{
        success: boolean
        step?: string
        error?: string
        channelUrl?: string
      }>('teleportOps.start', { sessionId })
      toast.dismiss(toastId)
      if (!result.success) {
        toast.error(
          result.step
            ? `Teleport failed at ${result.step}: ${result.error || 'Unknown error'}`
            : result.error || 'Teleport failed'
        )
        return
      }

      toast.success('Session teleported', {
        action: result.channelUrl
          ? {
              label: 'Open Discord',
              onClick: () => {
                if (result.channelUrl) void systemApi.openInChrome(result.channelUrl)
              }
            }
          : undefined
      })
      if (selectedWorktree?.project_id) {
        await useWorktreeStore
          .getState()
          .loadWorktrees(selectedWorktree.project_id, { force: true })
      }
    } catch (error) {
      toast.dismiss(toastId)
      toast.error(error instanceof Error ? error.message : 'Teleport failed')
    }
  }

  // Handle clicking a session tab - deactivate file tab and clear only unread status
  const handleSessionTabClick = (sessionId: string) => {
    const isAlreadyPresentedSession =
      activeSessionId === sessionId && activeFilePath === null && !inlineConnectionSessionId

    if (isAlreadyPresentedSession) {
      return
    }

    setActiveFile(null)
    clearInlineConnectionSession()
    if (isConnectionMode) {
      setActiveConnectionSession(sessionId)
    } else {
      setActiveSession(sessionId)
    }
    const statusStore = useWorktreeStatusStore.getState()
    if (statusStore.sessionStatuses[sessionId]?.status === 'unread') {
      statusStore.clearSessionStatus(sessionId)
    }
  }

  // Handle clicking a sticky connection session tab (worktree mode): switch to the connection
  // itself with that session open, so the sidebar, header and Changes panel follow the
  // connection instead of still showing the worktree.
  const handleConnectionSessionTabClick = (connectionId: string, sessionId: string) => {
    setActiveFile(null)
    setInlineConnectionSession(null)
    useConnectionStore.getState().selectConnection(connectionId)
    const sessionStore = useSessionStore.getState()
    sessionStore.setActiveConnection(connectionId)
    // setActiveConnection restores the connection's last active tab — claim the clicked one.
    sessionStore.setActiveSession(sessionId)
    const statusStore = useWorktreeStatusStore.getState()
    if (statusStore.sessionStatuses[sessionId]?.status === 'unread') {
      statusStore.clearSessionStatus(sessionId)
    }
  }

  // Handle clicking a file tab - keep session but activate file view
  const handleFileTabClick = (filePath: string) => {
    setActiveFile(filePath)
  }

  // Handle closing a file tab
  const handleCloseFileTab = (e: React.MouseEvent, filePath: string) => {
    e.stopPropagation()
    requestCloseFile(filePath)
  }

  // Handle clicking a diff tab - restore activeDiff for the viewer
  const handleDiffTabClick = (tabKey: string) => {
    useFileViewerStore.getState().activateDiffTab(tabKey)
  }

  // Handle closing a diff tab
  const handleCloseDiffTab = (e: React.MouseEvent, tabKey: string) => {
    e.stopPropagation()
    useFileViewerStore.getState().closeDiffTab(tabKey)
  }

  // Drag and drop handlers
  const handleDragStart = (e: React.DragEvent, sessionId: string) => {
    setDraggedTabId(sessionId)
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', sessionId)
  }

  const handleDragOver = (e: React.DragEvent, sessionId: string) => {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    if (draggedTabId && draggedTabId !== sessionId) {
      setDragOverTabId(sessionId)
    }
  }

  const handleDrop = (e: React.DragEvent, targetSessionId: string) => {
    e.preventDefault()
    if (!draggedTabId || draggedTabId === targetSessionId) {
      return
    }

    if (isConnectionMode && selectedConnectionId) {
      const tabOrder = tabOrderByConnection.get(selectedConnectionId) || []
      const fromIndex = tabOrder.indexOf(draggedTabId)
      const toIndex = tabOrder.indexOf(targetSessionId)

      if (fromIndex !== -1 && toIndex !== -1) {
        reorderConnectionTabs(selectedConnectionId, fromIndex, toIndex)
      }
    } else if (selectedWorktreeId) {
      const tabOrder = tabOrderByWorktree.get(selectedWorktreeId) || []
      const fromIndex = tabOrder.indexOf(draggedTabId)
      const toIndex = tabOrder.indexOf(targetSessionId)

      if (fromIndex !== -1 && toIndex !== -1) {
        reorderTabs(selectedWorktreeId, fromIndex, toIndex)
      }
    }

    setDraggedTabId(null)
    setDragOverTabId(null)
  }

  const handleDragEnd = () => {
    setDraggedTabId(null)
    setDragOverTabId(null)
  }

  // Resolve scope ID for the active context (may be undefined)
  const scopeId = isConnectionMode ? selectedConnectionId : selectedWorktreeId

  // Get sessions in tab order (memoized for stable reference)
  const orderedSessions = useMemo(() => {
    const sessions = scopeId
      ? isConnectionMode
        ? sessionsByConnection.get(scopeId) || []
        : sessionsByWorktree.get(scopeId) || []
      : []
    const tabOrder = scopeId
      ? isConnectionMode
        ? tabOrderByConnection.get(scopeId) || []
        : tabOrderByWorktree.get(scopeId) || []
      : []
    return tabOrder
      .map((id) => sessions.find((s) => s.id === id))
      .filter((s): s is NonNullable<typeof s> => s !== undefined)
  }, [
    scopeId,
    isConnectionMode,
    sessionsByConnection,
    sessionsByWorktree,
    tabOrderByConnection,
    tabOrderByWorktree
  ])

  // Vim/hint state for session tab hints
  const vimMode = useVimModeStore((s) => s.mode)
  const vimModeEnabled = useSettingsStore((s) => s.vimModeEnabled)
  const setSessionHints = useHintStore((s) => s.setSessionHints)
  const clearSessionHints = useHintStore((s) => s.clearSessionHints)

  const sessionHints = useMemo(
    () => assignSessionHints(orderedSessions.map((s) => s.id)),
    [orderedSessions]
  )

  useEffect(() => {
    if (vimModeEnabled && vimMode === 'normal') {
      setSessionHints(sessionHints.sessionHintMap, sessionHints.sessionHintTargetMap)
    } else {
      clearSessionHints()
    }
    return () => {
      clearSessionHints()
    }
  }, [vimModeEnabled, vimMode, sessionHints, setSessionHints, clearSessionHints])

  // Don't render if nothing is selected AND no orphaned sessions AND no tiled
  // tab (a pinned board can open the tiled-sessions tab without a selection)
  if (
    !selectedWorktreeId &&
    !selectedConnectionId &&
    orphanedSessions.size === 0 &&
    !tiledSessionsTab
  ) {
    return null
  }

  // Resolve scopeId (may be undefined if only orphaned sessions exist)
  const resolvedScopeId = scopeId || null

  // Add orphaned sessions to the list (they appear as additional tabs)
  const orphanedSessionsList = Array.from(orphanedSessions.values())
  const allSessions = [...orderedSessions, ...orphanedSessionsList]

  // Get file tabs for the current worktree (only regular file tabs, not diff tabs)
  const fileTabs = Array.from(openFiles.values()).filter(
    (f): f is FileViewerTab => f.type === 'file' && f.worktreeId === selectedWorktreeId
  )

  // Get diff tabs from openFiles
  const diffTabs = Array.from(openFiles.entries()).filter(
    (entry): entry is [string, DiffTab] => entry[1].type === 'diff'
  )

  // Get context tabs from openFiles
  const contextTabs = Array.from(openFiles.entries()).filter(
    (entry): entry is [string, ContextTab] => entry[1].type === 'context'
  )

  // Determine if a file/diff tab is the active one
  const isFileTabActive = activeFilePath !== null

  // Sticky-tab mode: board is visible when its tab is selected and no file is foregrounded
  const isStickyBoardActive =
    boardMode === 'sticky-tab' && activeSessionId === BOARD_TAB_ID && !isFileTabActive

  /** Renders connection tabs + session tabs — shared between sticky-tab and normal mode */
  const renderSessionTabs = () => (
    <>
      {/* Sticky connection session tabs (worktree mode only) */}
      {!isConnectionMode &&
        connectionsForWorktree.map((connection) => {
          const connectionSessions = sessionsByConnection.get(connection.id) || []
          const connectionTabOrder = tabOrderByConnection.get(connection.id) || []
          const orderedConnectionSessions = connectionTabOrder
            .map((id) => connectionSessions.find((s) => s.id === id))
            .filter((s): s is NonNullable<typeof s> => s !== undefined)

          if (orderedConnectionSessions.length === 0) return null

          return (
            <Fragment key={connection.id}>
              {/* Thin visual separator before each connection group */}
              <div className="w-px bg-border self-stretch" aria-hidden="true" />
              {orderedConnectionSessions.map((session) => (
                <ConnectionSessionTab
                  key={session.id}
                  sessionId={session.id}
                  name={session.name || 'Untitled'}
                  isActive={session.id === inlineConnectionSessionId && !isFileTabActive}
                  onClick={() => handleConnectionSessionTabClick(connection.id, session.id)}
                  connectionColor={connection.color}
                  connectionName={connection.name}
                />
              ))}
            </Fragment>
          )
        })}

      {/* Session tabs */}
      {allSessions.map((session) => {
        const isOrphaned = orphanedSessions.has(session.id)
        return (
          <SessionTab
            key={session.id}
            sessionId={session.id}
            name={session.name || 'Untitled'}
            agentSdk={session.agent_sdk}
            isActive={
              session.id === activeSessionId && !isFileTabActive && !inlineConnectionSessionId
            }
            onClick={() => handleSessionTabClick(session.id)}
            onClose={(e) => handleCloseSession(e, session.id)}
            onMiddleClick={(e) => handleCloseSession(e, session.id)}
            onRename={(newName) => handleRenameSession(session.id, newName)}
            onDragStart={(e) => handleDragStart(e, session.id)}
            onDragOver={(e) => handleDragOver(e, session.id)}
            onDrop={(e) => handleDrop(e, session.id)}
            onDragEnd={handleDragEnd}
            isDragging={draggedTabId === session.id}
            isDragOver={dragOverTabId === session.id}
            worktreeId={resolvedScopeId}
            onCloseOthers={
              isOrphaned || !resolvedScopeId
                ? undefined
                : () =>
                    isConnectionMode
                      ? closeOtherConnectionSessions(resolvedScopeId, session.id)
                      : closeOtherSessions(resolvedScopeId, session.id)
            }
            onCloseToRight={
              isOrphaned || !resolvedScopeId
                ? undefined
                : () =>
                    isConnectionMode
                      ? closeConnectionSessionsToRight(resolvedScopeId, session.id)
                      : closeSessionsToRight(resolvedScopeId, session.id)
            }
            onRefreshFromFile={() =>
              setRefreshTarget({ sessionId: session.id, name: session.name || 'Untitled' })
            }
            canTeleport={session.agent_sdk === 'claude-code-cli' && !session.custom_provider_id}
            onTeleport={() => void handleTeleportSession(session.id)}
            hintCode={sessionHints.sessionHintMap.get(session.id)}
          />
        )
      })}

      {/* Board assistant tab */}
      {project && boardAssistantByProject.has(project.id) && (
        <button
          className={tabClass(activeBoardAssistantProjectId === project.id && !isFileTabActive)}
          onClick={() => {
            setActiveFile(null)
            clearInlineConnectionSession()
            focusBoardAssistantSession(project.id)
          }}
          title="Board Assistant"
          data-testid="board-assistant-tab"
        >
          <KanbanIcon className="h-3.5 w-3.5 shrink-0 text-blue-500" />
          <span className="truncate flex-1">Board Assistant</span>
          {/* Active bottom accent */}
          {activeBoardAssistantProjectId === project.id && !isFileTabActive && (
            <div className={TAB_UNDERLINE_CLASS} />
          )}
          {/* Close button */}
          <span
            className="ml-1 shrink-0 rounded-sm p-0.5 opacity-0 group-hover:opacity-100 hover:bg-accent transition-opacity"
            onClick={handleCloseBoardAssistant}
            role="button"
            tabIndex={-1}
          >
            <X className="h-3 w-3" />
          </span>
        </button>
      )}
    </>
  )

  return (
    <div
      className="flex items-center h-8 shrink-0 bg-card border-b border-border"
      data-testid="session-tabs"
    >
      {/* New session / new ticket button - on the left. Force board mode
          removes the session-create button entirely — sessions can only be
          started from a board ticket — but keeps the ticket-create button. */}
      {!forceBoardMode && (boardMode === 'sticky-tab' || !isBoardViewActive) ? (
        /* Session create button with right-click provider menu */
        <Tip tipId="provider-right-click" enabled={multipleProvidersAvailable}>
          <div className="shrink-0 h-full">
            <ContextMenu>
              <ContextMenuTrigger asChild>
                <button
                  onClick={handleCreateSession}
                  className={cn(TAB_STRIP_BUTTON_CLASS, 'w-8')}
                  data-testid="create-session"
                  title="Create new session (right-click for options)"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </ContextMenuTrigger>
              <ContextMenuContent>
                {availableAgentSdks?.opencode && (
                  <ContextMenuItem onSelect={() => handleCreateSessionWithSdk('opencode')}>
                    New OpenCode Session
                  </ContextMenuItem>
                )}
                {availableAgentSdks?.claude && (
                  <ContextMenuItem onSelect={() => handleCreateSessionWithSdk('claude-code')}>
                    New Claude Code Session
                  </ContextMenuItem>
                )}
                {availableAgentSdks?.claude && (
                  <ContextMenuItem onSelect={() => handleCreateSessionWithSdk('claude-code-cli')}>
                    New Claude Code CLI Session
                  </ContextMenuItem>
                )}
                {!isConnectionMode &&
                  customProvidersAvailable.map((provider) => (
                    <ContextMenuItem
                      key={provider.id}
                      onSelect={() => handleCreateSessionWithSdk('claude-code-cli', provider.id)}
                    >
                      New {provider.name || 'Custom Provider'} Session
                    </ContextMenuItem>
                  ))}
                {availableAgentSdks?.codex && (
                  <ContextMenuItem onSelect={() => handleCreateSessionWithSdk('codex')}>
                    New Codex Session
                  </ContextMenuItem>
                )}
                {availableAgentSdks?.codex && (
                  <ContextMenuItem onSelect={() => handleCreateSessionWithSdk('codex-cli')}>
                    New Codex CLI Session
                  </ContextMenuItem>
                )}
                {(availableAgentSdks?.opencode ||
                  availableAgentSdks?.claude ||
                  availableAgentSdks?.codex) && <ContextMenuSeparator />}
                <ContextMenuItem onSelect={() => handleCreateSessionWithSdk('terminal')}>
                  <TerminalSquare className="h-4 w-4 mr-2 text-emerald-500" />
                  New Terminal
                </ContextMenuItem>
                {boardAssistantEnabled && (
                  <>
                    <ContextMenuSeparator />
                    <ContextMenuItem onSelect={handleCreateBoardAssistant}>
                      <KanbanIcon className="h-4 w-4 mr-2 text-blue-500" />
                      New Board Assistant
                    </ContextMenuItem>
                  </>
                )}
              </ContextMenuContent>
            </ContextMenu>
          </div>
        </Tip>
      ) : isBoardViewActive && !isConnectionBoardActive ? (
        /* Toggle mode kanban: plus button opens the ticket creation modal (hidden in connection board — board has its own) */
        <button
          onClick={() => setIsTicketCreateOpen(true)}
          className={cn(TAB_STRIP_BUTTON_CLASS, 'w-8')}
          data-testid="kanban-add-ticket-btn"
          title="Create new ticket"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      ) : null}

      {/* Left scroll arrow */}
      {showLeftArrow && (
        <button
          onClick={scrollLeft}
          className={cn(TAB_STRIP_BUTTON_CLASS, 'w-6')}
          data-testid="scroll-left"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
        </button>
      )}

      {/* Tabs container */}
      <div
        ref={tabsContainerRef}
        className="flex-1 h-full flex overflow-x-auto scrollbar-hide"
        style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' }}
        data-testid="session-tabs-scroll-container"
      >
        {boardMode === 'sticky-tab' ? (
          <>
            {/* Sticky board tab — permanent, no close button, not draggable */}
            <div
              data-testid="sticky-board-tab"
              role="tab"
              tabIndex={0}
              onClick={() => {
                useFileViewerStore.getState().clearActiveViews()
                clearInlineConnectionSession()
                useSessionStore.getState().setActiveSession(BOARD_TAB_ID)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  useFileViewerStore.getState().clearActiveViews()
                  clearInlineConnectionSession()
                  useSessionStore.getState().setActiveSession(BOARD_TAB_ID)
                }
              }}
              className={tabClass(
                activeSessionId === BOARD_TAB_ID && !isFileTabActive && !inlineConnectionSessionId
              )}
            >
              <KanbanIcon className="h-3.5 w-3.5 flex-shrink-0 text-blue-400" />
              <span className="truncate flex-1">Board</span>
              {activeSessionId === BOARD_TAB_ID &&
                !isFileTabActive &&
                !inlineConnectionSessionId && <div className={TAB_UNDERLINE_CLASS} />}
            </div>
            {/* Normal session tabs alongside the sticky board tab */}
            {renderSessionTabs()}
          </>
        ) : isBoardViewActive ? (
          <>
            {/* Toggle mode: Kanban board tab */}
            <div
              data-testid="kanban-board-tab"
              onClick={() => {
                useFileViewerStore.getState().clearActiveViews()
                useSessionStore.getState().setActivePinnedSession(null)
                useSessionStore.getState().deactivateTiledSessions()
              }}
              className={tabClass(!isFileTabActive && !activePinnedSessionId)}
            >
              <KanbanIcon className="h-3.5 w-3.5 flex-shrink-0 text-blue-400" />
              <span className="truncate flex-1">Board</span>
              {!isFileTabActive && !activePinnedSessionId && (
                <div className={TAB_UNDERLINE_CLASS} />
              )}
            </div>
            {/* Pinned session tabs */}
            {Array.from(pinnedSessionIds).map((sessionId) => {
              let session: { id: string; name: string | null; mode?: string } | null = null
              for (const sessions of sessionsByWorktree.values()) {
                const found = sessions.find((s) => s.id === sessionId)
                if (found) {
                  session = found
                  break
                }
              }
              if (!session) return null

              const isActive = activePinnedSessionId === sessionId && !isFileTabActive
              const isReview = session.name?.toLowerCase().includes('review')
              const Icon = isReview ? FileSearch : GitPullRequest

              return (
                <div
                  key={sessionId}
                  data-testid={`pinned-session-tab-${sessionId}`}
                  onClick={() => {
                    useFileViewerStore.getState().clearActiveViews()
                    useSessionStore.getState().setActivePinnedSession(sessionId)
                  }}
                  className={tabClass(isActive)}
                >
                  <Icon className="h-3.5 w-3.5 flex-shrink-0 text-blue-400" />
                  <span className="truncate flex-1">{session.name || 'Session'}</span>
                  <button
                    onClick={(e) => {
                      e.stopPropagation()
                      useSessionStore.getState().unpinSessionFromBoard(sessionId)
                    }}
                    className="opacity-0 group-hover:opacity-100 hover:text-foreground transition-opacity ml-1"
                  >
                    <X className="h-3 w-3" />
                  </button>
                  {isActive && <div className={TAB_UNDERLINE_CLASS} />}
                </div>
              )
            })}
          </>
        ) : /* Normal mode (toggle, board not active): empty state OR session tabs */
        orderedSessions.length === 0 &&
          !(
            !isConnectionMode &&
            connectionsForWorktree.some((c) => (sessionsByConnection.get(c.id) || []).length > 0)
          ) ? (
          <div
            className="flex items-center h-full px-3 text-[12px] text-muted-foreground"
            data-testid="no-sessions"
          >
            No sessions yet. Click + to create one.
          </div>
        ) : (
          renderSessionTabs()
        )}

        {/* Tiled in-progress sessions tab — shared across both modes */}
        {tiledSessionsTab && (
          <button
            className={tabClass(isTiledSessionsActive && !isFileTabActive)}
            onClick={() => {
              useFileViewerStore.getState().clearActiveViews()
              clearInlineConnectionSession()
              focusTiledSessions()
            }}
            title={`In Progress — ${tiledSessionsTab.scopeLabel}`}
            data-testid="tiled-sessions-tab"
          >
            <LayoutGrid className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
            <span className="truncate flex-1">In Progress · {tiledSessionsTab.scopeLabel}</span>
            {isTiledSessionsActive && !isFileTabActive && <div className={TAB_UNDERLINE_CLASS} />}
            {/* Close button */}
            <span
              className="ml-1 shrink-0 rounded-sm p-0.5 opacity-0 group-hover:opacity-100 hover:bg-accent transition-opacity"
              onClick={(e) => {
                e.stopPropagation()
                closeTiledSessions()
              }}
              role="button"
              tabIndex={-1}
              data-testid="tiled-sessions-tab-close"
            >
              <X className="h-3 w-3" />
            </span>
          </button>
        )}

        {/* File viewer tabs — always rendered, shared across both modes */}
        {fileTabs.map((file) => {
          const worktreePath = selectedWorktree?.path || ''
          const relativePath =
            worktreePath && file.path.startsWith(worktreePath)
              ? file.path.slice(worktreePath.length + 1)
              : file.name
          return (
            <FileTab
              key={file.path}
              filePath={file.path}
              name={file.name}
              isActive={isFileTabActive && activeFilePath === file.path}
              onClick={() => handleFileTabClick(file.path)}
              onClose={(e) => handleCloseFileTab(e, file.path)}
              onCloseOthers={() => closeOtherFiles(file.path)}
              onCloseToRight={() => closeFilesToRight(file.path)}
              relativePath={relativePath}
            />
          )
        })}
        {/* Diff viewer tabs */}
        {diffTabs.map(([key, tab]) => (
          <DiffTabItem
            key={key}
            tabKey={key}
            tab={tab}
            isActive={isFileTabActive && activeFilePath === key}
            onActivate={() => handleDiffTabClick(key)}
            onClose={(e) => handleCloseDiffTab(e, key)}
            onCloseOthers={() => closeOtherFiles(key)}
            onCloseToRight={() => closeFilesToRight(key)}
          />
        ))}
        {/* Context editor tabs */}
        {contextTabs.map(([key, tab]) => (
          <div
            key={key}
            data-testid={`context-tab-${tab.worktreeId}`}
            onClick={() => {
              useFileViewerStore.getState().activateContextEditor(tab.worktreeId)
            }}
            onMouseDown={(e) => {
              if (e.button === 1) {
                e.preventDefault()
                useFileViewerStore.getState().closeContextEditor()
              }
            }}
            className={tabClass(isFileTabActive && activeFilePath === key)}
            title="Worktree Context"
          >
            <FileText className="h-3.5 w-3.5 flex-shrink-0 text-emerald-400" />
            <span className="truncate flex-1">Context</span>
            <button
              onClick={(e) => {
                e.stopPropagation()
                useFileViewerStore.getState().closeContextEditor()
              }}
              className={cn(
                'p-0.5 rounded hover:bg-accent transition-opacity',
                isFileTabActive && activeFilePath === key
                  ? 'opacity-100'
                  : 'opacity-0 group-hover:opacity-100'
              )}
            >
              <X className="h-3 w-3" />
            </button>
            {isFileTabActive && activeFilePath === key && <div className={TAB_UNDERLINE_CLASS} />}
          </div>
        ))}
      </div>

      {/* Right scroll arrow */}
      {showRightArrow && (
        <button
          onClick={scrollRight}
          className={cn(TAB_STRIP_BUTTON_CLASS, 'w-6')}
          data-testid="scroll-right"
        >
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      )}

      {/* Favorites pane toggle — kanban mode, sits on the tab bar line. Unlike
          Import it also shows on connection boards: favorites are global and
          the pane renders there, so its toggle must stay reachable */}
      {(isBoardViewActive || isStickyBoardActive) && (
        <button
          className={cn(
            'relative flex items-center gap-1.5 h-full px-2.5 text-[11px] tracking-[0.01em] text-muted-foreground hover:text-foreground hover:bg-[color-mix(in_srgb,var(--foreground)_4%,var(--card))] transition-colors shrink-0 cursor-pointer select-none',
            isFavoritesPaneOpen && 'text-foreground'
          )}
          data-testid="kanban-favorites-btn"
          title={isFavoritesPaneOpen ? 'Hide favorite tickets' : 'Show favorite tickets'}
          onClick={toggleFavoritesPane}
        >
          <Star className="h-3.5 w-3.5" />
          Favorites
          {isFavoritesPaneOpen && <div className={TAB_UNDERLINE_CLASS} />}
        </button>
      )}

      {/* Import dropdown — kanban mode, sits on the tab bar line (hidden in connection board — board has its own) */}
      {(isBoardViewActive || isStickyBoardActive) && !isConnectionMode && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              className="flex items-center gap-1.5 h-full px-2.5 text-[11px] tracking-[0.01em] text-muted-foreground hover:text-foreground hover:bg-[color-mix(in_srgb,var(--foreground)_4%,var(--card))] transition-colors shrink-0 cursor-pointer select-none"
              data-testid="kanban-import-btn"
              title="Import tickets"
            >
              <Download className="h-3.5 w-3.5" />
              Import
              <ChevronDown className="h-3 w-3 opacity-50" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={() => setShowImport(true)}>
              <Github className="h-4 w-4 mr-2" />
              Import from GitHub
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setShowJiraImport(true)}>
              <ClipboardList className="h-4 w-4 mr-2" />
              Import from Jira
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={async () => {
                const result = await kanbanApi.board.openImportFile<{
                  tickets: typeof hiveImportTickets
                  dependencies?: typeof hiveImportDependencies
                  projectName?: string | null
                }>()
                if (result) {
                  setHiveImportTickets(result.tickets)
                  setHiveImportDependencies(result.dependencies ?? [])
                  setShowHiveImport(true)
                }
              }}
            >
              <FileJson className="h-4 w-4 mr-2" />
              Import from Hive JSON
            </DropdownMenuItem>
            <DropdownMenuItem
              data-testid="docflow-import-menu-item"
              disabled={!project}
              onClick={() => {
                if (project) useDocumentFlowStore.getState().openWizard(project.id)
              }}
            >
              <FileText className="h-4 w-4 mr-2" />
              Implement document…
            </DropdownMenuItem>
            <DropdownMenuItem
              data-testid="docflow-orchestrate-import-menu-item"
              disabled={!project}
              onClick={() => {
                if (project) {
                  useDocumentFlowStore
                    .getState()
                    .openWizard(project.id, null, { source: 'tickets' })
                }
              }}
            >
              <Workflow className="h-4 w-4 mr-2" />
              Orchestrate tickets…
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={async () => {
                if (!project) return
                const result = await kanbanApi.board.export<{
                  success: boolean
                  ticketCount: number
                  path?: string
                  error?: string
                }>(project.id, project.name)
                if (result.success) {
                  toast.success(`Exported ${result.ticketCount} tickets`)
                }
              }}
            >
              <Upload className="h-4 w-4 mr-2" />
              Export Board
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      {/* Ticket creation modal — kanban mode */}
      {(isBoardViewActive || isStickyBoardActive) && project && (
        <>
          <TicketCreateModal
            open={isTicketCreateOpen}
            onOpenChange={setIsTicketCreateOpen}
            projectId={project.id}
            connectionId={isConnectionMode ? (selectedConnectionId ?? undefined) : undefined}
          />
          <ImportTicketsModal
            open={showImport}
            onOpenChange={setShowImport}
            projectId={project.id}
            projectPath={project.path}
            connectionId={isConnectionMode ? (selectedConnectionId ?? undefined) : undefined}
          />
          <JiraImportModal
            open={showJiraImport}
            onOpenChange={setShowJiraImport}
            projectId={project.id}
          />
          <HiveImportModal
            open={showHiveImport}
            onOpenChange={(open) => {
              setShowHiveImport(open)
              if (!open) {
                setHiveImportTickets([])
                setHiveImportDependencies([])
              }
            }}
            projectId={project.id}
            tickets={hiveImportTickets}
            dependencies={hiveImportDependencies}
          />
        </>
      )}
      <AlertDialog
        open={refreshTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRefreshTarget(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Refresh from file?</AlertDialogTitle>
            <AlertDialogDescription>
              This will rebuild the visible Codex transcript from the thread file and replace the
              stored transcript for {refreshTarget?.name ?? 'this session'}.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setRefreshTarget(null)}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (refreshTarget) handleRefreshFromFile(refreshTarget.sessionId)
              }}
            >
              Refresh
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
