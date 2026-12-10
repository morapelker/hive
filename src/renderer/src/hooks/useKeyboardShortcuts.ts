import { useEffect, useCallback } from 'react'
import {
  useSessionStore,
  useProjectStore,
  useLayoutStore,
  useSessionHistoryStore,
  useCommandPaletteStore,
  useFileSearchStore,
  useSettingsStore,
  useKanbanStore,
  useVimModeStore,
  useConnectionStore,
  useSpaceStore,
  useFilterStore
} from '@/stores'
import { useGitStore } from '@/stores/useGitStore'
import { useShortcutStore } from '@/stores/useShortcutStore'
import { useProjectSwitcherStore } from '@/stores/useProjectSwitcherStore'
import { useWorktreeStore, getOrderedProjectWorktrees } from '@/stores/useWorktreeStore'
import { useScriptStore, fireRunScript, killRunScript } from '@/stores/useScriptStore'
import { useFileViewerStore } from '@/stores/useFileViewerStore'
import { useDocumentFlowStore } from '@/stores/useDocumentFlowStore'
import { usePrdFlowStore } from '@/stores/usePrdFlowStore'
import { useWorktreeStatusStore } from '@/stores/useWorktreeStatusStore'
import { useTerminalTabStore } from '@/stores/useTerminalTabStore'
import { useTerminalStore } from '@/stores/useTerminalStore'
import { eventMatchesBinding, type KeyBinding } from '@/lib/keyboard-shortcuts'
import { canOpenBoardNewTicket, openBoardNewTicket } from '@/lib/board-new-ticket'
import { closeDevFolderMove } from '@/lib/dev-folder/move-projects'
import { useDevFolderMoveStore } from '@/lib/dev-folder/store'
import { isForceBoardMode } from '@/api/hive-enterprise/client'
import { toast } from '@/lib/toast'
import { isBaseInstance } from '@/lib/connection-project'
import { toastPullSuccess } from '@/lib/pull-feedback'
import { getSelectedConnectionGitMembers } from '@/lib/connection-git-view'
import {
  describePullAllBlocker,
  pullAllBlocker,
  pullAllConnectionMembers,
  type ConnectionGitMember
} from '@/lib/connection-push-pull'
import { unwrapEnvelope } from '@/lib/ipc-envelope'
import { systemApi } from '@/api/system-api'
import { opencodeApi } from '@/api/opencode-api'
import { worktreeApi } from '@/api/worktree-api'
import type { MenuActionChannel } from '@shared/menu-events'

/**
 * Marks a dialog or popover where bare Tab / Shift+Tab move focus rather than toggle the active
 * session's mode. `data-tab-navigates` is the generic opt-out; `data-docflow-dialog` is the
 * document-flow dialogs' original one. A portaled popover needs its own attribute, since it is
 * not inside the dialog's element. SessionView's window-level Tab handler checks the same pair.
 */
const TAB_NAVIGATES_SELECTOR = '[data-tab-navigates], [data-docflow-dialog], [data-db-dialog]'
import { useDataProjectStore } from '@/stores/useDataProjectStore'
import { revealActiveWorkspace } from '@/lib/reveal-active-workspace'
import { filterSidebarEntries, mergeSidebarEntries } from '@/lib/project-filter'
import { describeDataProjectTarget } from '@/components/data-projects/data-project-ui'

/**
 * Data projects' database clients: inside their query editor (`[data-db-editor]`, CodeMirror)
 * or result grid (`[data-db-grid]`) every key belongs to the client — Tab accepts a completion,
 * Cmd+[ / Cmd+] indent, the grid moves and copies — so only these app-level shortcuts stay
 * global there: command palette, session history, settings and the Pinned Board toggle. Keyed
 * on the element, not on key names, because users rebind keys. Cmd+T / Cmd+D / Cmd+W never
 * arrive as keydowns in Electron (the main process forwards them): DataProjectView turns them
 * into a new tab and the editor's select-next-occurrence, the workspaces close their tab.
 */
export const DATA_CLIENT_GLOBAL_SHORTCUTS: ReadonlySet<string> = new Set([
  'nav:command-palette',
  'nav:session-history',
  'settings:open',
  'nav:toggle-pinned-board'
])

export function isDataClientTarget(target: EventTarget | null): boolean {
  const element = target as Element | null
  return (
    typeof element?.closest === 'function' &&
    element.closest('[data-db-editor], [data-db-grid]') !== null
  )
}

/**
 * Shortcuts that act on the session, worktree or file tabs behind the main pane. While a data
 * project (database client) owns the pane none of those is on screen — selecting it clears the
 * worktree, but the session store still points at the hidden worktree's session — so they never
 * fire there: Tab / Shift+Tab move focus through the client's forms and dialogs instead of
 * flipping the hidden session's mode (for a CLI session that writes into its PTY), Cmd+T opens a
 * query tab (DataProjectView) instead of a session, and git keys never push or pull a worktree
 * the user cannot see.
 */
export const SESSION_SCOPED_SHORTCUTS: ReadonlySet<string> = new Set([
  'session:new',
  'session:next',
  'session:previous',
  'session:mode-toggle',
  'session:super-plan-toggle',
  'project:run',
  'model:cycle-variant',
  'nav:file-search',
  'git:commit',
  'git:push',
  'git:pull',
  'terminal:next-tab',
  'terminal:prev-tab'
])

/** A data project (database client) owns the main pane: no session, worktree or file is shown. */
const isDataProjectOpen = (): boolean =>
  useDataProjectStore.getState().selectedDataProjectId !== null

/**
 * Check if the terminal panel is currently focused.
 * Returns true if the active element is inside a terminal view (.xterm) or
 * the terminal tab sidebar.
 */
function isTerminalFocused(): boolean {
  const active = document.activeElement
  if (!active) return false
  return (
    active.closest?.('.xterm') !== null ||
    active.closest?.('[data-testid="terminal-view"]') !== null
  )
}

/**
 * Runs or stops the project run script for the currently selected worktree.
 * Extracted so it can be shared between the keyboard shortcut and the menu action.
 */
function handleRunProject(): void {
  const worktreeId = useWorktreeStore.getState().selectedWorktreeId
  if (!worktreeId) {
    toast.error('Please select a worktree first')
    return
  }

  const { worktreesByProject } = useWorktreeStore.getState()
  let runScript: string | null = null
  let worktreePath: string | null = null

  for (const [projectId, wts] of worktreesByProject) {
    const wt = wts.find((w) => w.id === worktreeId)
    if (wt) {
      worktreePath = wt.path
      const proj = useProjectStore.getState().projects.find((p) => p.id === projectId)
      runScript = proj?.run_script ?? null
      break
    }
  }

  if (!runScript) {
    toast.info('No run script configured. Add one in Project Settings.')
    return
  }
  if (!worktreePath) return

  const parseCommands = (script: string): string[] =>
    script
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))

  // Switch to Run tab
  useLayoutStore.getState().setBottomPanelTab('run')

  const scriptState = useScriptStore.getState().getScriptState(worktreeId)

  if (scriptState.runRunning) {
    // Stop current run (Cmd/Ctrl+R acts as a start/stop toggle)
    killRunScript(worktreeId)
  } else {
    // Start fresh
    const commands = parseCommands(runScript)
    fireRunScript(worktreeId, commands, worktreePath)
  }
}

/**
 * Creates a new session for the currently selected worktree.
 * Shared between the keyboard shortcut handler and the main-process IPC listener.
 */
function createNewSession(): void {
  // Org "Force board mode" policy: sessions may only be started from a board
  // ticket, so the shortcut (and the File menu item that forwards to it) is a
  // no-op beyond explaining why.
  if (isForceBoardMode(useSettingsStore.getState())) {
    toast.error('Your organization requires sessions to be started from a board ticket')
    return
  }
  const { selectedWorktreeId, worktreesByProject } = useWorktreeStore.getState()
  if (!selectedWorktreeId) {
    toast.error('Please select a worktree first')
    return
  }
  let projectId: string | null = null
  for (const [pid, worktrees] of worktreesByProject) {
    if (worktrees.find((w) => w.id === selectedWorktreeId)) {
      projectId = pid
      break
    }
  }
  if (!projectId) {
    toast.error('Please select a worktree first')
    return
  }
  useSessionStore
    .getState()
    .createSession(selectedWorktreeId, projectId)
    .then((result) => {
      if (result.success) {
        toast.success('New session created')
      } else {
        toast.error(result.error || 'Failed to create session')
      }
    })
}

/**
 * Toggles the pinned board, mirroring the sidebar "Pinned Board" nav row:
 * clear file/diff overlays before showing the board so it becomes visible.
 * Shared between the keyboard shortcut and the View menu item.
 */
function togglePinnedBoard(): void {
  const kanban = useKanbanStore.getState()
  if (!kanban.isPinnedBoardActive) {
    const fileStore = useFileViewerStore.getState()
    fileStore.setActiveFile(null)
    fileStore.clearActiveDiff()
    fileStore.closeContextEditor()
  }
  kanban.togglePinnedBoard()
}

/**
 * New Ticket (Cmd+N) only acts on a board: one is on screen and offers "New ticket", and
 * nothing is open over it (a ticket, a dialog, the ticket being written).
 *
 * A focused terminal does not turn it off: the terminal panel beside the board takes the focus
 * each time it comes into view (a worktree selected, the panel opened), without the user ever
 * clicking it. It only keeps its own chords: bindings match Ctrl as Cmd, and Ctrl+N without
 * Cmd is the shell's next-history key.
 */
function canStartNewTicket(event: KeyboardEvent): boolean {
  if (!canOpenBoardNewTicket()) return false
  if (isTerminalFocused() && event.ctrlKey && !event.metaKey) return false
  return document.querySelector('[role="dialog"], [role="alertdialog"]') === null
}

/**
 * Cycles to the next/previous session tab in the current worktree or connection.
 * Wraps around at the ends. Shared between session:next and session:previous shortcuts.
 */
function cycleSession(direction: 1 | -1): void {
  const state = useSessionStore.getState()
  const { activeSessionId, activeWorktreeId, activeConnectionId, inlineConnectionSessionId } =
    state

  // Determine scope: connection mode when a connection is active and no worktree is
  const isConnectionMode = !!activeConnectionId && !activeWorktreeId
  const scopeId = isConnectionMode ? activeConnectionId : activeWorktreeId
  if (!scopeId) return

  // Build the visible tab list in display order. In worktree mode, sticky
  // connection tabs (connections containing this worktree) render before the
  // worktree's own session tabs — mirror SessionTabs.
  type Tab = { sessionId: string; inlineConnection: boolean }
  const tabs: Tab[] = []
  if (isConnectionMode) {
    for (const id of state.tabOrderByConnection.get(scopeId) || []) {
      tabs.push({ sessionId: id, inlineConnection: false })
    }
  } else {
    const connections = useConnectionStore
      .getState()
      .connections.filter((c) => c.members.some((m) => m.worktree_id === scopeId))
    for (const connection of connections) {
      for (const id of state.tabOrderByConnection.get(connection.id) || []) {
        tabs.push({ sessionId: id, inlineConnection: true })
      }
    }
    for (const id of state.tabOrderByWorktree.get(scopeId) || []) {
      tabs.push({ sessionId: id, inlineConnection: false })
    }
  }

  // Always leave any file/diff view so the session becomes visible,
  // even when there is only one session tab to "cycle" to.
  useFileViewerStore.getState().setActiveFile(null)

  if (tabs.length === 0) return

  // Current position: an inline connection tab wins over the underlying
  // worktree session it overlays.
  const currentIndex =
    !isConnectionMode && inlineConnectionSessionId
      ? tabs.findIndex((t) => t.inlineConnection && t.sessionId === inlineConnectionSessionId)
      : activeSessionId
        ? tabs.findIndex((t) => !t.inlineConnection && t.sessionId === activeSessionId)
        : -1
  // With a single tab, still select it when it isn't the active session
  // (e.g. cycling away from the Board tab); otherwise nothing to cycle to.
  if (tabs.length === 1 && currentIndex === 0) return

  const nextIndex =
    currentIndex === -1
      ? direction === 1
        ? 0
        : tabs.length - 1
      : (currentIndex + direction + tabs.length) % tabs.length
  const next = tabs[nextIndex]
  if (!next) return

  if (next.inlineConnection) {
    // Sticky connection tab viewed inline in worktree mode. Also clear any
    // Board Assistant focus, which otherwise renders above inline sessions.
    state.clearBoardAssistantFocus()
    state.setInlineConnectionSession(next.sessionId)
  } else {
    state.clearInlineConnectionSession()
    if (isConnectionMode) {
      state.setActiveConnectionSession(next.sessionId)
    } else {
      state.setActiveSession(next.sessionId)
    }
  }
  // Match tab-click behavior: clear only the unread badge, preserving live
  // statuses (working/planning/answering/permission) that still need action
  const statusStore = useWorktreeStatusStore.getState()
  if (statusStore.sessionStatuses[next.sessionId]?.status === 'unread') {
    statusStore.clearSessionStatus(next.sessionId)
  }
}

/**
 * Cycles to the next/previous worktree within the currently selected project.
 * Uses the sidebar display order (custom order, default worktree last) and
 * wraps around at the ends.
 */
function cycleWorktree(direction: 1 | -1): void {
  const wtState = useWorktreeStore.getState()
  const { selectedWorktreeId, worktreesByProject, worktreeOrderByProject } = wtState

  // Resolve project: prefer the explicitly selected (highlighted) project so
  // cycling follows the sidebar selection even when a worktree from another
  // project is still active; fall back to the selected worktree's project.
  let projectId: string | null = useProjectStore.getState().selectedProjectId
  if (!projectId && selectedWorktreeId) {
    for (const [pid, worktrees] of worktreesByProject) {
      if (worktrees.some((w) => w.id === selectedWorktreeId)) {
        projectId = pid
        break
      }
    }
  }
  if (!projectId) return

  const ordered = getOrderedProjectWorktrees(worktreesByProject, worktreeOrderByProject, projectId)
  if (ordered.length === 0) return

  const currentIndex = selectedWorktreeId
    ? ordered.findIndex((w) => w.id === selectedWorktreeId)
    : -1
  const nextIndex =
    currentIndex === -1
      ? direction === 1
        ? 0
        : ordered.length - 1
      : (currentIndex + direction + ordered.length) % ordered.length
  const next = ordered[nextIndex]
  if (!next || next.id === selectedWorktreeId) return

  useProjectStore.getState().selectProject(projectId)
  wtState.selectWorktree(next.id)
  // Match mouse navigation: viewing the worktree clears its unread badge
  useWorktreeStatusStore.getState().clearWorktreeUnread(next.id)
}

/**
 * Cycles to the next/previous item in the sidebar — connections first (as
 * displayed above projects), then projects and data projects (database
 * connections) in their shared sidebar order — as one unified list, wrapping
 * around at the ends. Landing on a connection or a data project selects it;
 * landing on a project selects it and its top worktree so the jump lands
 * somewhere useful.
 */
function cycleProject(direction: 1 | -1): void {
  const projectState = useProjectStore.getState()
  const connectionState = useConnectionStore.getState()
  const dataState = useDataProjectStore.getState()
  const { projects, selectedProjectId } = projectState
  const { connections, selectedConnectionId } = connectionState
  const { selectedDataProjectId } = dataState

  // Respect the active Space, language, and text filters so cycling stays
  // within the visible sidebar list (mirrors ProjectList's filtering)
  const { activeSpaceId, projectSpaceMap } = useSpaceStore.getState()
  const { activeLanguages, filterQuery } = useFilterStore.getState()
  const visibleEntries = filterSidebarEntries(
    mergeSidebarEntries(projects, dataState.projects),
    { filterQuery, activeLanguages, activeSpaceId, projectSpaceMap },
    describeDataProjectTarget
  )

  // Unified sidebar order: connections section first, then projects / data projects
  type SidebarItem = { kind: 'connection' | 'project' | 'data'; id: string }
  const items: SidebarItem[] = [
    ...connections.map((c): SidebarItem => ({ kind: 'connection', id: c.id })),
    ...visibleEntries.map(({ project: row }): SidebarItem => ({
      kind: row.entry.kind,
      id: row.entry.id
    }))
  ]
  if (items.length === 0) return

  // Current position: an explicitly selected connection or data project wins
  // (each clears worktree/project selection); otherwise the selected project.
  const current: SidebarItem | null = selectedConnectionId
    ? { kind: 'connection', id: selectedConnectionId }
    : selectedDataProjectId
      ? { kind: 'data', id: selectedDataProjectId }
      : selectedProjectId
        ? { kind: 'project', id: selectedProjectId }
        : null
  const currentIndex = current
    ? items.findIndex((i) => i.kind === current.kind && i.id === current.id)
    : -1
  const nextIndex =
    currentIndex === -1
      ? direction === 1
        ? 0
        : items.length - 1
      : (currentIndex + direction + items.length) % items.length
  const next = items[nextIndex]
  if (!next || nextIndex === currentIndex) return

  if (next.kind === 'data') {
    // Clears the project, worktree and connection selection itself.
    dataState.select(next.id)
    return
  }

  if (next.kind === 'connection') {
    connectionState.selectConnection(next.id)
    return
  }

  // Landing on a project: clear any connection selection and select the project
  if (selectedConnectionId) connectionState.selectConnection(null)
  projectState.selectProject(next.id)

  // Select the project's top worktree (sidebar order) so the jump is useful
  const wtState = useWorktreeStore.getState()
  const load =
    wtState.worktreesByProject.has(next.id)
      ? Promise.resolve()
      : wtState.loadWorktrees(next.id) ?? Promise.resolve()
  void Promise.resolve(load).then(() => {
    const state = useWorktreeStore.getState()
    // Bail if the user has moved on to another project meanwhile
    if (useProjectStore.getState().selectedProjectId !== next.id) return
    if (useConnectionStore.getState().selectedConnectionId) return
    const ordered = getOrderedProjectWorktrees(
      state.worktreesByProject,
      state.worktreeOrderByProject,
      next.id
    )
    if (ordered[0]) {
      state.selectWorktree(ordered[0].id)
      useWorktreeStatusStore.getState().clearWorktreeUnread(ordered[0].id)
    }
  })
}

/**
 * Go to Project: opens the switcher, or closes it when it is open.
 */
function toggleProjectSwitcher(): void {
  const switcher = useProjectSwitcherStore.getState()
  if (!switcher.isOpen) {
    // One overlay at a time: opened over the command palette or the file search, it
    // replaces them (as they replace it when they open over it).
    if (useCommandPaletteStore.getState().isOpen) useCommandPaletteStore.getState().close()
    if (useFileSearchStore.getState().isOpen) useFileSearchStore.getState().close()
  }
  switcher.toggle()
}

/**
 * Checks whether any modal/dialog is currently open and closes it.
 * Returns `true` if a modal was closed, `false` otherwise.
 *
 * Used as the highest-priority handler for Cmd+W / Ctrl+W so that
 * pressing the shortcut dismisses the topmost overlay instead of
 * closing a file, diff or terminal tab.
 */
function tryCloseOpenModal(): boolean {
  // Command palette (highest z-layer, often overlays other modals)
  if (useCommandPaletteStore.getState().isOpen) {
    useCommandPaletteStore.getState().close()
    return true
  }

  // File search dialog
  if (useFileSearchStore.getState().isOpen) {
    useFileSearchStore.getState().close()
    return true
  }

  // "Go to project" switcher
  if (useProjectSwitcherStore.getState().isOpen) {
    useProjectSwitcherStore.getState().close()
    return true
  }

  // "Move projects" dialog. It is opened from Settings and drawn over it, so it is asked first.
  // While projects are being moved the key closes nothing: not the dialog, and not Settings or
  // a tab behind it.
  const movePhase = useDevFolderMoveStore.getState().phase
  if (movePhase !== 'closed') {
    if (movePhase !== 'running') closeDevFolderMove()
    return true
  }

  // Settings modal
  if (useSettingsStore.getState().isOpen) {
    useSettingsStore.getState().closeSettings()
    return true
  }

  // Document run dashboard and "Implement document" wizard
  const documentFlow = useDocumentFlowStore.getState()
  if (documentFlow.dashboardRunId !== null) {
    // A ticket being written over the dashboard is not thrown away by closing what is under it
    if (!document.querySelector('[data-testid="ticket-create-modal"]')) {
      documentFlow.closeDashboard()
    }
    return true
  }
  if (documentFlow.wizard.open) {
    documentFlow.closeWizard()
    return true
  }

  // "New PRD → orchestrator ticket" form. While its "Start" is in flight the key closes
  // nothing, as Esc does not: not the form, which is about to say whether the flow started,
  // and not a tab behind it.
  if (usePrdFlowStore.getState().dialog.open) {
    if (!document.querySelector('[data-testid="prd-flow-dialog"][data-starting]')) {
      usePrdFlowStore.getState().closeDialog()
    }
    return true
  }

  // Session history panel
  if (useSessionHistoryStore.getState().isOpen) {
    useSessionHistoryStore.getState().closePanel()
    return true
  }

  // Kanban ticket detail modal
  if (useKanbanStore.getState().selectedTicketId !== null) {
    useKanbanStore.getState().setSelectedTicketId(null)
    return true
  }

  // Project settings dialog
  if (useProjectStore.getState().settingsProjectId !== null) {
    useProjectStore.getState().closeProjectSettings()
    return true
  }

  // Vim mode help overlay
  if (useVimModeStore.getState().helpOverlayOpen) {
    useVimModeStore.getState().setHelpOverlayOpen(false)
    return true
  }

  return false
}

/**
 * Centralized keyboard shortcuts hook.
 * Registers a single global keydown listener that dispatches to the
 * correct action based on the shortcut registry and user overrides.
 *
 * Must be called once at the top-level (AppLayout).
 */
export function useKeyboardShortcuts(): void {
  const getEffectiveBinding = useShortcutStore((s) => s.getEffectiveBinding)

  const handleKeyDown = useCallback(
    (event: KeyboardEvent) => {
      // Skip if the user is typing in an input/textarea (except for specific shortcuts)
      const target = event.target as HTMLElement
      const isInputFocused =
        target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable

      // Build a list of shortcut handlers
      // Each entry: [shortcutId, binding, handler, allowInInput]
      const shortcuts = getShortcutHandlers(getEffectiveBinding, isInputFocused)

      // Don't intercept bare-key shortcuts (no modifiers) when the xterm terminal
      // is focused — the terminal needs unmodified keystrokes for shell features
      // like Tab completion. Modified shortcuts (Cmd+T, Cmd+W, etc.) still work.
      // Also skip bare Tab (no ctrl) since the terminal uses it for completion,
      // but allow Ctrl+Tab through for terminal tab cycling.
      const isXtermFocused = target.closest?.('.xterm') !== null

      // Dialogs and popovers laid over the session (the document-flow ones, the ticket label
      // dialogs, the data project dialogs…) opt out with TAB_NAVIGATES_SELECTOR: Tab and Shift+Tab
      // move focus between their fields and must never flip the mode of the session behind them
      // (which, for a CLI session, writes into its PTY).
      const inTabNavigatingSurface = !!target.closest?.(TAB_NAVIGATES_SELECTOR)
      const inDataClient = isDataClientTarget(target)
      const dataProjectOpen = isDataProjectOpen()

      // Ctrl+[ is the Escape equivalent in terminals (and Vim), and Ctrl+] is
      // Vim's "jump to tag/definition". Never intercept them while the
      // terminal is focused, even though meta-modifier bindings also match
      // Ctrl on Windows/Linux.
      if (
        isXtermFocused &&
        event.ctrlKey &&
        !event.metaKey &&
        (event.key === '[' || event.key === ']')
      ) {
        return
      }

      for (const { id, binding, handler, allowInInput, isAvailable } of shortcuts) {
        if (!binding) continue
        if (inDataClient && !DATA_CLIENT_GLOBAL_SHORTCUTS.has(id)) continue
        if (dataProjectOpen && SESSION_SCOPED_SHORTCUTS.has(id)) continue
        if (isInputFocused && !allowInInput) continue
        if (isXtermFocused && binding.modifiers.length === 0) continue
        if (
          (isXtermFocused || inTabNavigatingSurface) &&
          binding.key?.toLowerCase() === 'tab' &&
          !binding.modifiers.includes('ctrl')
        )
          continue

        if (eventMatchesBinding(event, binding)) {
          if (isAvailable && !isAvailable(event)) continue
          event.preventDefault()
          event.stopPropagation()
          handler()
          return
        }
      }
    },
    [getEffectiveBinding]
  )

  useEffect(() => {
    // Use capture phase to intercept Tab key before browser handles focus/tab insertion
    document.addEventListener('keydown', handleKeyDown, true)
    return () => document.removeEventListener('keydown', handleKeyDown, true)
  }, [handleKeyDown])

  // Listen for Cmd+T / Ctrl+T forwarded from the main process via WebSocket
  useEffect(() => {
    const cleanup = systemApi.onNewSessionShortcut(() => {
      // An open data project opens a query tab instead (DataProjectView listens too).
      if (isDataProjectOpen()) return
      if (isTerminalFocused()) {
        const worktreeId = useWorktreeStore.getState().selectedWorktreeId
        if (worktreeId) {
          useTerminalTabStore.getState().createTab(worktreeId)
        }
        return
      }
      createNewSession()
    })

    return cleanup
  }, [])

  // Listen for Cmd+D / Ctrl+D forwarded from the main process via WebSocket
  useEffect(() => {
    const cleanup = systemApi.onFileSearchShortcut(() => {
      // A data project has no files to search: DataProjectView hands the key to its editor
      // (select next occurrence) instead.
      if (isDataProjectOpen()) return
      useFileSearchStore.getState().toggle()
    })

    return cleanup
  }, [])

  // Listen for application menu actions forwarded from the main process via IPC
  useMenuActionListeners()

  // Reactively update menu enabled/disabled state based on active session/worktree
  useMenuStateUpdater()

  // Listen for Cmd+W / Ctrl+W forwarded from the main process via WebSocket
  useEffect(() => {
    const cleanup = systemApi.onCloseSessionShortcut(() => {
      // Priority 0: Close any open modal/dialog
      if (tryCloseOpenModal()) return

      // An open data project: its workspace closes the active query / table tab itself; the
      // hidden worktree's terminal, file and diff tabs are left alone.
      if (isDataProjectOpen()) return

      // Priority 0.5: Close active terminal tab when terminal is focused
      if (isTerminalFocused()) {
        const worktreeId = useWorktreeStore.getState().selectedWorktreeId
        if (worktreeId) {
          const activeTab = useTerminalTabStore.getState().getActiveTab(worktreeId)
          if (activeTab) {
            if (activeTab.status === 'running') {
              window.dispatchEvent(
                new CustomEvent('hive:close-terminal-tab', {
                  detail: { worktreeId, tabId: activeTab.id, tabName: activeTab.name }
                })
              )
            } else {
              useTerminalTabStore.getState().closeTab(worktreeId, activeTab.id)
              useTerminalStore.getState().destroyTerminal(activeTab.id)
            }
          }
        }
        return
      }

      const { activeFilePath, activeDiff } = useFileViewerStore.getState()

      // Priority 1: Close active diff tab
      if (activeFilePath?.startsWith('diff:')) {
        useFileViewerStore.getState().closeDiffTab(activeFilePath)
        return
      }

      // Priority 2: Close active file tab
      if (activeFilePath) {
        useFileViewerStore.getState().requestCloseFile(activeFilePath)
        return
      }

      // Priority 3: Clear active diff view (legacy — diff without tab)
      if (activeDiff) {
        useFileViewerStore.getState().clearActiveDiff()
      }

      // Session tabs are deliberately not closed here — Cmd+W on a session was
      // almost always accidental. Sessions close from the tab's X / context menu.
    })

    return cleanup
  }, [])
}

interface ShortcutHandler {
  id: string
  binding: KeyBinding | null
  handler: () => void
  allowInInput: boolean
  /** When it returns false the shortcut is off: its key is left to the page, not swallowed. */
  isAvailable?: (event: KeyboardEvent) => boolean
}

/**
 * Builds the list of active shortcuts and their handlers.
 * Reads directly from stores (outside React) for fresh state on each keypress.
 */
function getShortcutHandlers(
  getEffectiveBinding: (id: string) => KeyBinding | null,
  _isInputFocused: boolean
): ShortcutHandler[] {
  return [
    // =====================
    // Session shortcuts
    // =====================
    {
      id: 'session:new',
      binding: getEffectiveBinding('session:new'),
      allowInInput: true,
      handler: () => {
        if (isTerminalFocused()) {
          const worktreeId = useWorktreeStore.getState().selectedWorktreeId
          if (worktreeId) {
            useTerminalTabStore.getState().createTab(worktreeId)
          }
          return
        }
        createNewSession()
      }
    },
    {
      id: 'session:close',
      binding: getEffectiveBinding('session:close'),
      allowInInput: true,
      handler: () => {
        // Priority 0: Close any open modal/dialog
        if (tryCloseOpenModal()) return

        // Nothing behind an open data project is closed (see the Cmd+W listener above).
        if (isDataProjectOpen()) return

        // Priority 0.5: Close active terminal tab when terminal is focused
        if (isTerminalFocused()) {
          const worktreeId = useWorktreeStore.getState().selectedWorktreeId
          if (worktreeId) {
            const activeTab = useTerminalTabStore.getState().getActiveTab(worktreeId)
            if (activeTab) {
              if (activeTab.status === 'running') {
                // Dispatch a custom event that TerminalTabSidebar can listen for
                // to show the close confirmation dialog
                window.dispatchEvent(
                  new CustomEvent('hive:close-terminal-tab', {
                    detail: { worktreeId, tabId: activeTab.id, tabName: activeTab.name }
                  })
                )
              } else {
                // Non-running tab: close directly
                useTerminalTabStore.getState().closeTab(worktreeId, activeTab.id)
                // Destroy the PTY
                useTerminalStore.getState().destroyTerminal(activeTab.id)
              }
            }
          }
          return
        }

        const { activeFilePath, activeDiff } = useFileViewerStore.getState()

        // Priority 1: Close active diff tab
        if (activeFilePath?.startsWith('diff:')) {
          useFileViewerStore.getState().closeDiffTab(activeFilePath)
          return
        }

        // Priority 2: Close active file tab
        if (activeFilePath) {
          useFileViewerStore.getState().requestCloseFile(activeFilePath)
          return
        }

        // Priority 3: Clear active diff view (legacy — diff without tab)
        if (activeDiff) {
          useFileViewerStore.getState().clearActiveDiff()
        }

        // Session tabs are deliberately not closed here (see the Cmd+W listener above).
      }
    },
    {
      id: 'session:next',
      binding: getEffectiveBinding('session:next'),
      allowInInput: true,
      handler: () => {
        cycleSession(1)
      }
    },
    {
      id: 'session:previous',
      binding: getEffectiveBinding('session:previous'),
      allowInInput: true,
      handler: () => {
        cycleSession(-1)
      }
    },
    {
      id: 'session:mode-toggle',
      binding: getEffectiveBinding('session:mode-toggle'),
      allowInInput: true, // Tab should work even in inputs
      handler: () => {
        const { activeSessionId } = useSessionStore.getState()
        if (!activeSessionId) return
        useSessionStore.getState().toggleSessionMode(activeSessionId)
      }
    },
    {
      id: 'session:super-plan-toggle',
      binding: getEffectiveBinding('session:super-plan-toggle'),
      allowInInput: true,
      handler: () => {
        const { activeSessionId } = useSessionStore.getState()
        if (!activeSessionId) return
        useSessionStore.getState().toggleSuperPlanShortcut(activeSessionId)
      }
    },
    {
      id: 'project:run',
      binding: getEffectiveBinding('project:run'),
      allowInInput: true,
      handler: handleRunProject
    },

    {
      id: 'model:cycle-variant',
      binding: getEffectiveBinding('model:cycle-variant'),
      allowInInput: true,
      handler: () => {
        window.dispatchEvent(new CustomEvent('hive:cycle-variant'))
      }
    },

    // =====================
    // Navigation shortcuts
    // =====================
    {
      id: 'nav:file-search',
      binding: getEffectiveBinding('nav:file-search'),
      allowInInput: true,
      handler: () => {
        useFileSearchStore.getState().toggle()
      }
    },
    {
      id: 'nav:command-palette',
      binding: getEffectiveBinding('nav:command-palette'),
      allowInInput: true,
      handler: () => {
        useCommandPaletteStore.getState().toggle()
      }
    },
    {
      id: 'nav:toggle-pinned-board',
      binding: getEffectiveBinding('nav:toggle-pinned-board'),
      allowInInput: true,
      handler: togglePinnedBoard
    },
    {
      id: 'nav:session-history',
      binding: getEffectiveBinding('nav:session-history'),
      allowInInput: false,
      handler: () => {
        useSessionHistoryStore.getState().togglePanel()
      }
    },
    {
      id: 'nav:new-worktree',
      binding: getEffectiveBinding('nav:new-worktree'),
      allowInInput: false,
      handler: () => {
        toast.info('Use the + button in the sidebar to create a new worktree')
      }
    },
    {
      id: 'board:new-ticket',
      binding: getEffectiveBinding('board:new-ticket'),
      allowInInput: true,
      isAvailable: canStartNewTicket,
      handler: openBoardNewTicket
    },
    {
      // Works while typing (chat input, the sidebar's filter field) and with the sidebar
      // collapsed, which stays collapsed.
      id: 'nav:go-to-project',
      binding: getEffectiveBinding('nav:go-to-project'),
      allowInInput: true,
      handler: toggleProjectSwitcher
    },

    {
      id: 'nav:reveal-active-workspace',
      binding: getEffectiveBinding('nav:reveal-active-workspace'),
      allowInInput: true,
      handler: () => {
        if (useSettingsStore.getState().showRevealWorkspace) void revealActiveWorkspace()
      }
    },
    {
      id: 'nav:toggle-project-expand',
      binding: getEffectiveBinding('nav:toggle-project-expand'),
      allowInInput: true,
      handler: () => {
        const { selectedProjectId, toggleProjectExpanded } = useProjectStore.getState()
        if (!selectedProjectId) return
        // Ensure the sidebar is visible so the toggle has a visible effect
        const { leftSidebarCollapsed, setLeftSidebarCollapsed } = useLayoutStore.getState()
        if (leftSidebarCollapsed) setLeftSidebarCollapsed(false)
        toggleProjectExpanded(selectedProjectId)
      }
    },
    {
      id: 'nav:next-worktree',
      binding: getEffectiveBinding('nav:next-worktree'),
      allowInInput: true,
      handler: () => {
        cycleWorktree(1)
      }
    },
    {
      id: 'nav:previous-worktree',
      binding: getEffectiveBinding('nav:previous-worktree'),
      allowInInput: true,
      handler: () => {
        cycleWorktree(-1)
      }
    },
    {
      id: 'nav:next-project',
      binding: getEffectiveBinding('nav:next-project'),
      allowInInput: true,
      handler: () => {
        cycleProject(1)
      }
    },
    {
      id: 'nav:previous-project',
      binding: getEffectiveBinding('nav:previous-project'),
      allowInInput: true,
      handler: () => {
        cycleProject(-1)
      }
    },

    // =====================
    // Git shortcuts
    // =====================
    {
      id: 'git:commit',
      binding: getEffectiveBinding('git:commit'),
      allowInInput: false,
      handler: () => {
        // Focus the commit form by dispatching a custom event
        window.dispatchEvent(new CustomEvent('hive:focus-commit'))
        // Also ensure right sidebar is open
        const { rightSidebarCollapsed, setRightSidebarCollapsed } = useLayoutStore.getState()
        if (rightSidebarCollapsed) {
          setRightSidebarCollapsed(false)
        }
      }
    },
    {
      id: 'git:push',
      binding: getEffectiveBinding('git:push'),
      allowInInput: false,
      handler: () => {
        const worktreePath = getActiveWorktreePath()
        if (!worktreePath) {
          toast.error('Please select a worktree first')
          return
        }
        const { isPushing } = useGitStore.getState()
        if (isPushing) return
        useGitStore
          .getState()
          .push(worktreePath)
          .then((result) => {
            if (result.success) {
              toast.success('Pushed successfully')
            } else {
              toast.error(result.error || 'Failed to push')
            }
          })
      }
    },
    {
      id: 'git:pull',
      binding: getEffectiveBinding('git:pull'),
      allowInInput: false,
      handler: () => {
        pullFromRemote()
      }
    },

    // =====================
    // Sidebar shortcuts
    // =====================
    {
      id: 'sidebar:toggle-left',
      binding: getEffectiveBinding('sidebar:toggle-left'),
      allowInInput: false,
      handler: () => {
        useLayoutStore.getState().toggleLeftSidebar()
      }
    },
    {
      id: 'sidebar:toggle-right',
      binding: getEffectiveBinding('sidebar:toggle-right'),
      allowInInput: false,
      handler: () => {
        useLayoutStore.getState().toggleRightSidebar()
      }
    },
    {
      id: 'sidebar:toggle-bottom-terminal',
      binding: getEffectiveBinding('sidebar:toggle-bottom-terminal'),
      allowInInput: true,
      handler: () => {
        const terminalPosition = useSettingsStore.getState().terminalPosition
        if (terminalPosition === 'bottom') {
          useLayoutStore.getState().toggleBottomTerminal()
        } else {
          // In sidebar mode: open right sidebar + switch to terminal tab
          const layout = useLayoutStore.getState()
          if (layout.rightSidebarCollapsed) layout.setRightSidebarCollapsed(false)
          layout.setBottomPanelTab('terminal')
          if (layout.collapsedPanel === 'bottom') layout.toggleBottomPanel()
        }
      }
    },
    {
      id: 'connection:recent',
      binding: getEffectiveBinding('connection:recent'),
      allowInInput: true,
      handler: () => {
        const { recentConnectionsDialogOpen, setRecentConnectionsDialogOpen } =
          useConnectionStore.getState()
        setRecentConnectionsDialogOpen(!recentConnectionsDialogOpen)
      }
    },
    {
      id: 'connection:rename',
      binding: getEffectiveBinding('connection:rename'),
      allowInInput: true,
      handler: () => {
        const { selectedConnectionId, connections, requestConnectionRename } =
          useConnectionStore.getState()
        const connection = connections.find((c) => c.id === selectedConnectionId)
        if (!selectedConnectionId || !connection) {
          toast.info('Select a connection to rename')
          return
        }
        // Same rule as the sidebar menus: a connection project's base instance has no Rename
        if (isBaseInstance(connection)) {
          toast.info("A connection project's base instance can't be renamed")
          return
        }
        // The rename is the sidebar row's own inline edit, so the row has to be on screen
        const layout = useLayoutStore.getState()
        if (layout.leftSidebarCollapsed) layout.setLeftSidebarCollapsed(false)
        // A connection project's instances are listed under that project's row
        if (connection.saved_project_id) {
          const projects = useProjectStore.getState()
          if (!projects.expandedProjectIds.has(connection.saved_project_id)) {
            projects.toggleProjectExpanded(connection.saved_project_id)
          }
        }
        requestConnectionRename(selectedConnectionId)
        // A row claims the request as soon as it renders. If none did (e.g. the connection
        // is filtered out of the sidebar), drop it so it can't fire later by surprise.
        setTimeout(() => {
          const store = useConnectionStore.getState()
          if (store.pendingRenameConnectionId === selectedConnectionId) {
            store.clearConnectionRenameRequest()
            toast.info('The connection is not visible in the sidebar')
          }
        }, 500)
      }
    },

    // =====================
    // Focus shortcuts
    // =====================
    {
      id: 'focus:left-sidebar',
      binding: getEffectiveBinding('focus:left-sidebar'),
      allowInInput: true,
      handler: () => {
        const sidebar = document.querySelector('[data-testid="left-sidebar"]') as HTMLElement
        if (sidebar) {
          // Focus the first focusable element within the sidebar
          const focusable = sidebar.querySelector<HTMLElement>(
            'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
          )
          if (focusable) {
            focusable.focus()
          } else {
            sidebar.focus()
          }
        }
      }
    },
    {
      id: 'focus:main-pane',
      binding: getEffectiveBinding('focus:main-pane'),
      allowInInput: true,
      handler: () => {
        const mainPane = document.querySelector('[data-testid="main-pane"]') as HTMLElement
        if (mainPane) {
          const focusable = mainPane.querySelector<HTMLElement>(
            'textarea, input, button, [href], select, [tabindex]:not([tabindex="-1"])'
          )
          if (focusable) {
            focusable.focus()
          } else {
            mainPane.focus()
          }
        }
      }
    },

    // =====================
    // Terminal tab cycling
    // =====================
    {
      id: 'terminal:next-tab',
      binding: { key: 'Tab', modifiers: ['ctrl'] },
      allowInInput: true,
      handler: () => {
        const worktreeId = useWorktreeStore.getState().selectedWorktreeId
        if (worktreeId) {
          useTerminalTabStore.getState().cycleTab(worktreeId, 'next')
        }
      }
    },
    {
      id: 'terminal:prev-tab',
      binding: { key: 'Tab', modifiers: ['ctrl', 'shift'] },
      allowInInput: true,
      handler: () => {
        const worktreeId = useWorktreeStore.getState().selectedWorktreeId
        if (worktreeId) {
          useTerminalTabStore.getState().cycleTab(worktreeId, 'prev')
        }
      }
    },

    // =====================
    // Settings shortcuts
    // =====================
    {
      id: 'settings:open',
      binding: getEffectiveBinding('settings:open'),
      allowInInput: false,
      handler: () => {
        window.dispatchEvent(new CustomEvent('hive:open-settings'))
      }
    }
  ]
}

/**
 * Get the file path of the currently active worktree.
 */
function getActiveWorktreePath(): string | null {
  // The session store keeps the hidden worktree while a data project is open: not a target.
  if (isDataProjectOpen()) return null
  const { activeWorktreeId } = useSessionStore.getState()
  if (!activeWorktreeId) return null

  const { worktreesByProject } = useWorktreeStore.getState()
  for (const worktrees of worktreesByProject.values()) {
    const worktree = worktrees.find((w) => w.id === activeWorktreeId)
    if (worktree) return worktree.path
  }
  return null
}

/**
 * Where a pull lands: the worktree on screen, otherwise the base checkout of the project
 * selected in the sidebar — a project can be selected with none of its worktrees open, and
 * pulling it means pulling its base branch. A connection on screen has several repositories:
 * its pull is a "Pull all" (getConnectionPullMembers), and a connection project with no
 * instance open has nothing to pull.
 */
function getPullTargetPath(): string | null {
  const worktreePath = getActiveWorktreePath()
  if (worktreePath) return worktreePath
  if (isDataProjectOpen()) return null
  if (useConnectionStore.getState().selectedConnectionId) return null

  const { selectedProjectId, projects } = useProjectStore.getState()
  const project = projects.find((p) => p.id === selectedProjectId)
  if (!project || project.kind === 'connection') return null
  // The base worktree's row when it is loaded; the project's own folder is the same checkout.
  const base = useWorktreeStore.getState().getDefaultWorktree(project.id)
  return base?.path ?? (project.path || null)
}

/**
 * The repositories a pull covers while a connection is on screen: the members its Changes panel
 * lists, the ones its "Pull all" button pulls (the connection's worktrees, the members' base
 * checkouts in the base git view). Null when no connection is on screen.
 */
function getConnectionPullMembers(): readonly ConnectionGitMember[] | null {
  if (isDataProjectOpen()) return null
  if (useWorktreeStore.getState().selectedWorktreeId) return null
  const { selectedConnectionId } = useConnectionStore.getState()
  if (!selectedConnectionId) return null
  return getSelectedConnectionGitMembers() ?? []
}

/**
 * Git pull from the keyboard shortcut or the Git menu: the worktree (or selected project) on
 * screen, or every repository of the connection on screen, as its "Pull all" button does.
 */
function pullFromRemote(): void {
  const connectionMembers = getConnectionPullMembers()
  if (connectionMembers) {
    const blocker = pullAllBlocker(connectionMembers)
    if (blocker) {
      // The button is disabled for the same reason; a key has to say why nothing happened
      const reason = describePullAllBlocker(blocker)
      if (reason) toast.error(reason)
      return
    }
    void pullAllConnectionMembers(connectionMembers)
    return
  }
  const targetPath = getPullTargetPath()
  if (!targetPath) {
    toast.error('Please select a project or worktree first')
    return
  }
  const { isPulling, pull } = useGitStore.getState()
  if (isPulling) return
  void pull(targetPath).then((result) => {
    if (result.success) {
      toastPullSuccess(result)
    } else if (!result.cancelled) {
      toast.error(result.error || 'Failed to pull')
    }
  })
}

/**
 * Listens for menu:* IPC channels sent from the application menu and
 * dispatches them to the appropriate store actions / custom events.
 */
function useMenuActionListeners(): void {
  useEffect(() => {
    const cleanups: (() => void)[] = []

    const on = (channel: MenuActionChannel, handler: () => void): void => {
      cleanups.push(systemApi.onMenuAction(channel, handler))
    }

    on('menu:new-worktree', () => {
      const { selectedProjectId } = useProjectStore.getState()
      if (!selectedProjectId) {
        toast.info('Please select a project first')
        return
      }
      useWorktreeStore.getState().setCreatingForProject(selectedProjectId)
    })

    on('menu:add-project', () => {
      window.dispatchEvent(new CustomEvent('hive:add-project'))
    })

    on('menu:toggle-mode', () => {
      const { activeSessionId } = useSessionStore.getState()
      if (!activeSessionId || isDataProjectOpen()) return
      useSessionStore.getState().toggleSessionMode(activeSessionId)
    })

    on('menu:cycle-model', () => {
      if (isDataProjectOpen()) return
      window.dispatchEvent(new CustomEvent('hive:cycle-variant'))
    })

    on('menu:run-project', () => {
      if (isDataProjectOpen()) return
      handleRunProject()
    })

    on('menu:undo-turn', () => {
      window.dispatchEvent(new CustomEvent('hive:undo-turn'))
    })

    on('menu:redo-turn', () => {
      window.dispatchEvent(new CustomEvent('hive:redo-turn'))
    })

    on('menu:commit', () => {
      window.dispatchEvent(new CustomEvent('hive:focus-commit'))
      const { rightSidebarCollapsed, setRightSidebarCollapsed } = useLayoutStore.getState()
      if (rightSidebarCollapsed) {
        setRightSidebarCollapsed(false)
      }
    })

    on('menu:push', () => {
      const worktreePath = getActiveWorktreePath()
      if (!worktreePath) {
        toast.error('Please select a worktree first')
        return
      }
      useGitStore
        .getState()
        .push(worktreePath)
        .then((result) => {
          if (result.success) {
            toast.success('Pushed successfully')
          } else {
            toast.error(result.error || 'Failed to push')
          }
        })
    })

    on('menu:pull', pullFromRemote)

    on('menu:stage-all', () => {
      const worktreePath = getActiveWorktreePath()
      if (!worktreePath) return
      useGitStore.getState().stageAll(worktreePath)
    })

    on('menu:unstage-all', () => {
      const worktreePath = getActiveWorktreePath()
      if (!worktreePath) return
      useGitStore.getState().unstageAll(worktreePath)
    })

    on('menu:open-in-editor', () => {
      const worktreePath = getActiveWorktreePath()
      if (!worktreePath) return
      worktreeApi.openInEditor(worktreePath).catch(console.error)
    })

    on('menu:open-in-terminal', () => {
      const worktreePath = getActiveWorktreePath()
      if (!worktreePath) return
      worktreeApi.openInTerminal(worktreePath).catch(console.error)
    })

    on('menu:command-palette', () => {
      useCommandPaletteStore.getState().toggle()
    })

    on('menu:toggle-pinned-board', () => {
      togglePinnedBoard()
    })

    on('menu:session-history', () => {
      useSessionHistoryStore.getState().togglePanel()
    })

    on('menu:toggle-left-sidebar', () => {
      useLayoutStore.getState().toggleLeftSidebar()
    })

    on('menu:toggle-right-sidebar', () => {
      useLayoutStore.getState().toggleRightSidebar()
    })

    on('menu:focus-left-sidebar', () => {
      const sidebar = document.querySelector('[data-testid="left-sidebar"]') as HTMLElement
      if (sidebar) {
        const focusable = sidebar.querySelector<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        )
        if (focusable) focusable.focus()
        else sidebar.focus()
      }
    })

    on('menu:focus-main-pane', () => {
      const mainPane = document.querySelector('[data-testid="main-pane"]') as HTMLElement
      if (mainPane) {
        const focusable = mainPane.querySelector<HTMLElement>(
          'textarea, input, button, [href], select, [tabindex]:not([tabindex="-1"])'
        )
        if (focusable) focusable.focus()
        else mainPane.focus()
      }
    })

    return () => {
      for (const cleanup of cleanups) {
        cleanup()
      }
    }
  }, [])
}

/**
 * Reactively updates the application menu enabled/disabled state based on
 * whether a session and worktree are currently active.
 */
function useMenuStateUpdater(): void {
  // The session behind an open data project is not on screen: its menu items are disabled.
  const dataProjectOpen = useDataProjectStore((s) => s.selectedDataProjectId !== null)
  const sessionId = useSessionStore((s) => s.activeSessionId)
  const activeSessionId = dataProjectOpen ? null : sessionId
  const selectedWorktreeId = useWorktreeStore((s) => s.selectedWorktreeId)

  const opencodeSessionId = useSessionStore((state) => {
    if (!activeSessionId) return null
    for (const sessions of state.sessionsByWorktree.values()) {
      const found = sessions.find((s) => s.id === activeSessionId)
      if (found) return found.opencode_session_id
    }
    return null
  })

  useEffect(() => {
    const baseState = {
      hasActiveSession: !!activeSessionId,
      hasActiveWorktree: !!selectedWorktreeId
    }

    if (!activeSessionId || !opencodeSessionId) {
      void systemApi.updateMenuState(baseState).catch(() => {})
      return
    }

    opencodeApi
      .capabilities(opencodeSessionId)
      .then(unwrapEnvelope)
      .then((result) => {
        void systemApi
          .updateMenuState({
            ...baseState,
            canUndo: result.success ? result.capabilities?.supportsUndo : true,
            canRedo: result.success ? result.capabilities?.supportsRedo : true
          })
          .catch(() => {})
      })
      .catch(() => {
        void systemApi.updateMenuState(baseState).catch(() => {})
      })
  }, [activeSessionId, selectedWorktreeId, opencodeSessionId])
}
