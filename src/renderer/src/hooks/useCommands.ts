import { useEffect, useMemo, useCallback, useState } from 'react'
import {
  useProjectStore,
  useWorktreeStore,
  useSessionStore,
  useThemeStore,
  useSessionHistoryStore,
  useLayoutStore,
  useSettingsStore,
  useKanbanStore,
  useConnectionStore
} from '@/stores'

import { useFileViewerStore } from '@/stores/useFileViewerStore'
import { BOARD_TAB_ID } from '@/stores/useSessionStore'
import { useGitStore } from '@/stores/useGitStore'
import { useDocumentFlowStore } from '@/stores/useDocumentFlowStore'
import { usePrdFlowStore } from '@/stores/usePrdFlowStore'
import { useShortcutStore } from '@/stores/useShortcutStore'
import { toggleAppViewExclusive } from '@/lib/board-navigation'
import { revealActiveWorkspace } from '@/lib/reveal-active-workspace'
import { useProjectSwitcherStore } from '@/stores/useProjectSwitcherStore'
import { leaveDataProjectThen, useDataProjectStore } from '@/stores/useDataProjectStore'
import { describeDataProjectTarget } from '@/components/data-projects/data-project-ui'
import { useCommandPaletteStore, type Command } from '@/stores/useCommandPaletteStore'
import { commandRegistry, fuzzySearch } from '@/lib/command-registry'
import { isForceBoardMode } from '@/api/hive-enterprise/client'
import { THEME_PRESETS, getThemeById } from '@/lib/themes'
import { toast } from '@/lib/toast'
import { toastPullSuccess } from '@/lib/pull-feedback'
import { revealLabel, fileManagerName } from '@/lib/platform'
import { systemApi } from '@/api/system-api'
import { worktreeApi } from '@/api/worktree-api'
import { projectApi } from '@/api/project-api'
import { settingsApi } from '@/api/settings-api'
import {
  getRunnableShellCommands,
  runShellCommandFromMenu
} from '@/components/shell-commands/ShellCommandMenuItems'

/**
 * Hook that registers all available commands and returns filtered commands
 * based on the current search query and context.
 */
export function useCommands() {
  // Get store state and actions
  const { projects, selectedProjectId } = useProjectStore()
  const { worktreesByProject, selectWorktree, getWorktreesForProject } = useWorktreeStore()
  const {
    activeWorktreeId: storeWorktreeId,
    activeSessionId: storeSessionId,
    createSession,
    closeSession,
    setActiveSession,
    getSessionsForWorktree
  } = useSessionStore()
  // A data project on screen keeps the last worktree's session in useSessionStore, hidden: the
  // palette's session, worktree and git commands act on what is shown, so they see none then.
  const dataProjectOpen = useDataProjectStore((s) => s.selectedDataProjectId !== null)
  const activeWorktreeId = dataProjectOpen ? null : storeWorktreeId
  const activeSessionId = dataProjectOpen ? null : storeSessionId
  const { themeId, setTheme, previewTheme, cancelPreview } = useThemeStore()
  const { togglePanel: toggleSessionHistory } = useSessionHistoryStore()
  const { stageAll, unstageAll, refreshStatuses, push, pull, isPushing, isPulling } = useGitStore()
  const { toggleLeftSidebar, toggleRightSidebar } = useLayoutStore()
  const { toggleBoardView } = useKanbanStore()
  const { getDisplayString } = useShortcutStore()
  const selectedConnectionId = useConnectionStore((s) => s.selectedConnectionId)
  const connections = useConnectionStore((s) => s.connections)
  // Data projects (database connections): "Switch to database ▸" and "Add database connection".
  const dataProjects = useDataProjectStore((s) => s.projects)
  const {
    searchQuery,
    recentCommandIds,
    close: closeCommandPalette,
    addRecentCommand,
    pushCommandLevel
  } = useCommandPaletteStore()

  // Track whether the app is running in packaged mode (not dev)
  const [isPackaged, setIsPackaged] = useState(false)
  useEffect(() => {
    systemApi.isPackaged().then(setIsPackaged).catch(console.error)
  }, [])

  // Get the currently selected worktree path
  const getActiveWorktreePath = useCallback(() => {
    if (!activeWorktreeId) return null
    for (const worktrees of worktreesByProject.values()) {
      const worktree = worktrees.find((w) => w.id === activeWorktreeId)
      if (worktree) return worktree.path
    }
    return null
  }, [activeWorktreeId, worktreesByProject])

  // Register all commands on mount
  useEffect(() => {
    // A document run belongs to a project of any kind (a connection project cuts one
    // integration branch per member). From a connection instance it is the instance's
    // connection project; an ad-hoc connection has none.
    const selectedProject = projects.find((p) => p.id === selectedProjectId)
    const selectedConnection = selectedConnectionId
      ? connections.find((c) => c.id === selectedConnectionId)
      : undefined
    const documentFlowProjectId =
      selectedProject?.id ?? selectedConnection?.saved_project_id ?? null
    // "New PRD → orchestrator ticket…" is for what is on screen. Selecting a connection row
    // leaves the git project that was selected before it selected, and the main pane shows
    // the connection then: the connection decides, and an ad-hoc one has no project.
    const prdFlowProjectId = selectedConnectionId
      ? (selectedConnection?.saved_project_id ?? null)
      : (selectedProject?.id ?? null)

    const dataProjectChildren = (): Command[] =>
      dataProjects.map((project) => ({
        id: `nav:database:${project.id}`,
        label: project.name,
        description: describeDataProjectTarget(project),
        category: 'navigation' as const,
        icon: 'Database',
        keywords: [project.engine, project.environment],
        action: () => {
          useDataProjectStore.getState().select(project.id)
          closeCommandPalette()
        }
      }))

    const commands: Command[] = [
      // =====================
      // NAVIGATION COMMANDS
      // =====================
      {
        id: 'nav:session-history',
        label: 'Open Session History',
        description: 'Search and browse past sessions',
        category: 'navigation',
        icon: 'History',
        shortcut: getDisplayString('nav:session-history'),
        keywords: ['history', 'search', 'past', 'sessions'],
        action: () => {
          closeCommandPalette()
          toggleSessionHistory()
        }
      },
      {
        id: 'connection:recent',
        label: 'Recent Connections',
        description: 'Create a connection from recent or selected projects',
        category: 'navigation',
        icon: 'Link',
        shortcut: getDisplayString('connection:recent'),
        keywords: ['connection', 'connect', 'recent', 'create', 'new'],
        action: () => {
          closeCommandPalette()
          useConnectionStore.getState().setRecentConnectionsDialogOpen(true)
        }
      },
      {
        // Opens the "Go to project" switcher (every project on this Mac, ranked as you type)
        // instead of a nested list, so it also works with the sidebar collapsed.
        id: 'nav:switch-project',
        label: 'Switch to Project',
        description: 'Go to any project by name',
        category: 'navigation',
        icon: 'Folder',
        shortcut: getDisplayString('nav:go-to-project'),
        keywords: ['project', 'switch', 'change', 'go to', 'open', 'find'],
        action: () => {
          closeCommandPalette()
          useProjectSwitcherStore.getState().toggle()
        },
        isVisible: () => projects.length + dataProjects.length > 0
      },
      {
        id: 'nav:switch-worktree',
        label: 'Switch to Worktree',
        description: 'Navigate to a different worktree',
        category: 'navigation',
        icon: 'GitBranch',
        keywords: ['worktree', 'branch', 'switch'],
        hasChildren: true,
        action: () => {
          if (!selectedProjectId) {
            toast.error('Please select a project first')
            return
          }
          const worktrees = getWorktreesForProject(selectedProjectId)
          const children = worktrees.map((worktree) => ({
            id: `nav:worktree:${worktree.id}`,
            label: worktree.name,
            description: worktree.branch_name,
            category: 'navigation' as const,
            icon: 'GitBranch',
            action: () => {
              selectWorktree(worktree.id)
              closeCommandPalette()
              toast.success(`Switched to ${worktree.name}`)
            }
          }))
          pushCommandLevel(children, {
            id: 'nav:switch-worktree',
            label: 'Switch to Worktree',
            category: 'navigation',
            action: () => {}
          })
        },
        isVisible: () => selectedProjectId !== null
      },
      {
        id: 'nav:switch-session',
        label: 'Switch to Session',
        description: 'Navigate to a different session tab',
        category: 'navigation',
        icon: 'MessageSquare',
        keywords: ['session', 'tab', 'switch'],
        hasChildren: true,
        action: () => {
          if (!activeWorktreeId) {
            toast.error('Please select a worktree first')
            return
          }
          const sessions = getSessionsForWorktree(activeWorktreeId)
          const children = sessions.map((session) => ({
            id: `nav:session:${session.id}`,
            label: session.name || 'Untitled Session',
            description: `Created ${new Date(session.created_at).toLocaleString()}`,
            category: 'navigation' as const,
            icon: 'MessageSquare',
            action: () => {
              setActiveSession(session.id)
              closeCommandPalette()
            }
          }))
          pushCommandLevel(children, {
            id: 'nav:switch-session',
            label: 'Switch to Session',
            category: 'navigation',
            action: () => {}
          })
        },
        isVisible: () => activeWorktreeId !== null
      },

      // =====================
      // BOARD COMMANDS
      // =====================
      {
        id: 'kanban:toggle',
        label: 'Open Board',
        description: 'Toggle the board view',
        category: 'navigation',
        icon: 'KanbanIcon',
        keywords: ['kanban', 'board', 'tickets', 'todo'],
        action: () => {
          const boardMode = useSettingsStore.getState().boardMode
          if (boardMode === 'sticky-tab') {
            useFileViewerStore.getState().clearActiveViews()
            useSessionStore.getState().setActiveSession(BOARD_TAB_ID)
          } else {
            const { isBoardViewActive } = useKanbanStore.getState()
            const fileStore = useFileViewerStore.getState()
            if (!isBoardViewActive) {
              // Opening the board replaces an open data project: staged table edits ask first.
              leaveDataProjectThen(() => {
                fileStore.clearActiveViews()
                toggleBoardView()
              })
            } else if (fileStore.hasActiveOverlay()) {
              fileStore.clearActiveViews()
            } else {
              toggleBoardView()
            }
          }
          closeCommandPalette()
        },
        isVisible: () => true
      },
      {
        id: 'nav:reveal-active-workspace',
        label: 'Reveal Active Workspace',
        description: 'Scroll the sidebar to the active worktree or connection',
        category: 'navigation',
        icon: 'LocateFixed',
        shortcut: getDisplayString('nav:reveal-active-workspace'),
        keywords: ['reveal', 'locate', 'scroll', 'active', 'workspace', 'worktree', 'sidebar'],
        action: () => {
          void revealActiveWorkspace()
          closeCommandPalette()
        },
        isVisible: () => useSettingsStore.getState().showRevealWorkspace
      },
      {
        id: 'nav:open-agents',
        label: 'Open Agents Dashboard',
        description: 'See every agent across projects: running, needs attention, done',
        category: 'navigation',
        icon: 'Activity',
        keywords: ['agents', 'dashboard', 'activity', 'running', 'status'],
        action: () => {
          toggleAppViewExclusive('agents')
          closeCommandPalette()
        },
        isVisible: () => useSettingsStore.getState().showAgentsBoard
      },
      {
        id: 'kanban:toggle-pinned',
        label: 'Toggle Pinned Board',
        description: 'Show or hide the pinned board',
        category: 'navigation',
        icon: 'KanbanIcon',
        shortcut: getDisplayString('nav:toggle-pinned-board'),
        keywords: ['kanban', 'board', 'pinned', 'pinboard', 'toggle'],
        action: () => {
          // The board replaces an open data project: staged table edits ask first.
          leaveDataProjectThen(() => {
            const kanban = useKanbanStore.getState()
            if (!kanban.isPinnedBoardActive) {
              useFileViewerStore.getState().clearActiveViews()
            }
            kanban.togglePinnedBoard()
          })
          closeCommandPalette()
        },
        isVisible: () => true
      },

      // =====================
      // DOCUMENT FLOW COMMANDS
      // =====================
      {
        id: 'action:implement-document',
        label: 'Implement document…',
        description: 'Turn a spec document into tickets and run them into one integration branch',
        category: 'action',
        icon: 'FileText',
        keywords: ['document', 'spec', 'implement', 'tickets', 'extract', 'integration'],
        action: () => {
          if (!documentFlowProjectId) return
          useDocumentFlowStore.getState().openWizard(documentFlowProjectId)
          closeCommandPalette()
        },
        isEnabled: () => documentFlowProjectId !== null
      },
      {
        id: 'action:orchestrate-tickets',
        label: 'Orchestrate tickets…',
        description:
          'Run tickets you already created, with their dependencies, into one integration branch',
        category: 'action',
        icon: 'KanbanIcon',
        keywords: ['orchestrator', 'orchestrate', 'tickets', 'merge', 'integration', 'board'],
        action: () => {
          if (!documentFlowProjectId) return
          useDocumentFlowStore
            .getState()
            .openWizard(documentFlowProjectId, null, { source: 'tickets' })
          closeCommandPalette()
        },
        isEnabled: () => documentFlowProjectId !== null
      },
      {
        id: 'action:prd-flow',
        label: 'New PRD → orchestrator ticket…',
        description:
          'Describe what to build: a session writes the PRD and the tasks document, which becomes an orchestrator ticket',
        category: 'action',
        icon: 'FileText',
        keywords: ['prd', 'tasks', 'orchestrator', 'document', 'spec', 'plan', 'ticket'],
        action: () => {
          if (!prdFlowProjectId) return
          usePrdFlowStore.getState().openDialog(prdFlowProjectId)
          closeCommandPalette()
        },
        isEnabled: () => prdFlowProjectId !== null
      },
      {
        id: 'action:document-runs',
        label: 'Document runs',
        description: 'Show the document runs of the current project',
        category: 'action',
        icon: 'History',
        keywords: ['document', 'runs', 'spec', 'integration', 'report', 'dashboard'],
        action: () => {
          if (!documentFlowProjectId) return
          // The wizard's first step lists the project's runs below the document picker.
          useDocumentFlowStore.getState().openWizard(documentFlowProjectId, null)
          closeCommandPalette()
        },
        isEnabled: () => documentFlowProjectId !== null
      },

      // =====================
      // ACTION COMMANDS
      // =====================
      {
        id: 'action:new-session',
        label: 'New Session',
        description: 'Create a new chat session',
        category: 'action',
        icon: 'Plus',
        shortcut: getDisplayString('session:new'),
        keywords: ['new', 'create', 'session', 'chat'],
        action: async () => {
          // Org "Force board mode" policy: guard at execution too — the
          // palette's command list is memoized, so a policy that flips on
          // mid-session can leave a stale, still-selectable entry behind.
          if (isForceBoardMode(useSettingsStore.getState())) {
            toast.error('Your organization requires sessions to be started from a board ticket')
            closeCommandPalette()
            return
          }
          if (!activeWorktreeId || !selectedProjectId) {
            toast.error('Please select a worktree first')
            return
          }
          const result = await createSession(activeWorktreeId, selectedProjectId)
          if (result.success) {
            toast.success('New session created')
          } else {
            toast.error(result.error || 'Failed to create session')
          }
          closeCommandPalette()
        },
        isEnabled: () => activeWorktreeId !== null && selectedProjectId !== null,
        // Org "Force board mode" policy: sessions may only be started from a
        // board ticket.
        isVisible: () => !isForceBoardMode(useSettingsStore.getState())
      },
      {
        id: 'action:run-shell-command',
        label: 'Run Shell Command',
        description: "Run one of the project's shell commands",
        category: 'action',
        icon: 'Terminal',
        keywords: ['run', 'shell', 'command', 'script'],
        hasChildren: true,
        action: () => {
          // Re-read at execution: the palette's command list is memoized, so the
          // commands captured when it was built can be stale.
          const projectId = selectedProjectId
          const shellCommands = getRunnableShellCommands(
            useProjectStore.getState().projects.find((p) => p.id === projectId)
          )
          if (!projectId || shellCommands.length === 0) {
            toast.error('This project has no shell commands')
            return
          }
          // Run in the active worktree when it belongs to this project, else in the base
          const worktreeId = getWorktreesForProject(projectId).some(
            (worktree) => worktree.id === activeWorktreeId
          )
            ? activeWorktreeId
            : undefined
          const children = shellCommands.map((command) => ({
            id: `action:shell-command:${command.id}`,
            label: command.name,
            category: 'action' as const,
            icon: 'Terminal',
            action: () => {
              closeCommandPalette()
              void runShellCommandFromMenu({
                projectId,
                commandId: command.id,
                commandName: command.name,
                worktreeId
              })
            }
          }))
          pushCommandLevel(children, {
            id: 'action:run-shell-command',
            label: 'Run Shell Command',
            category: 'action',
            action: () => {}
          })
        },
        isVisible: () =>
          selectedProjectId !== null &&
          getRunnableShellCommands(projects.find((p) => p.id === selectedProjectId)).length > 0
      },
      {
        id: 'action:close-session',
        label: 'Close Session',
        description: 'Close the current session tab',
        category: 'action',
        icon: 'X',
        keywords: ['close', 'session', 'tab'],
        action: async () => {
          // Re-checked at execution: the registered list can predate opening a data project.
          if (!activeSessionId || useDataProjectStore.getState().selectedDataProjectId) return
          const result = await closeSession(activeSessionId)
          if (result.success) {
            toast.success('Session closed')
          } else {
            toast.error(result.error || 'Failed to close session')
          }
          closeCommandPalette()
        },
        isEnabled: () => activeSessionId !== null
      },
      {
        id: 'action:new-worktree',
        label: 'New Worktree',
        description: 'Create a new worktree for the current project',
        category: 'action',
        icon: 'GitBranch',
        shortcut: getDisplayString('nav:new-worktree'),
        keywords: ['new', 'create', 'worktree', 'branch'],
        action: () => {
          // This will trigger the worktree creation dialog
          // For now, we just show a message
          toast.info('Use the + button in the sidebar to create a new worktree')
          closeCommandPalette()
        },
        isEnabled: () => selectedProjectId !== null
      },
      {
        id: 'action:add-project',
        label: 'Add Project',
        description: 'Add a new project to Hive',
        category: 'action',
        icon: 'FolderPlus',
        keywords: ['add', 'new', 'project', 'import'],
        action: async () => {
          closeCommandPalette()
          // Trigger the add project dialog
          const selectedPath = await projectApi.openDirectoryDialog()
          if (selectedPath) {
            const addResult = await useProjectStore.getState().addProject(selectedPath)
            if (addResult.success) {
              toast.success('Project added successfully')
            } else {
              toast.error(addResult.error || 'Failed to add project')
            }
          }
        }
      },
      {
        id: 'action:add-database',
        label: 'Add database connection',
        description: 'MySQL, MariaDB, PostgreSQL, SQLite, ClickHouse or MongoDB',
        category: 'action',
        icon: 'Database',
        keywords: [
          'database',
          'db',
          'sql',
          'mysql',
          'mariadb',
          'postgres',
          'sqlite',
          'clickhouse',
          'mongodb',
          'connection',
          'add'
        ],
        action: () => {
          closeCommandPalette()
          useDataProjectStore.getState().openWizard({ mode: 'create' })
        }
      },
      {
        id: 'nav:switch-database',
        label: 'Switch to database',
        description: 'Open a database connection',
        category: 'navigation',
        icon: 'Database',
        keywords: ['database', 'db', 'sql', 'query', 'connection', 'switch'],
        hasChildren: true,
        getChildren: () => dataProjectChildren(),
        action: () => {
          pushCommandLevel(dataProjectChildren(), {
            id: 'nav:switch-database',
            label: 'Switch to database',
            category: 'navigation',
            action: () => {}
          })
        },
        isVisible: () => dataProjects.length > 0
      },
      {
        id: 'action:open-in-editor',
        label: 'Open in Editor',
        description: 'Open the current worktree in your code editor',
        category: 'action',
        icon: 'Code',
        keywords: ['editor', 'vscode', 'cursor', 'code'],
        action: async () => {
          const worktreePath = getActiveWorktreePath()
          if (!worktreePath) {
            toast.error('Please select a worktree first')
            return
          }
          try {
            await worktreeApi.openInEditor(worktreePath)
            toast.success('Opened in editor')
          } catch {
            toast.error('Failed to open in editor')
          }
          closeCommandPalette()
        },
        isEnabled: () => activeWorktreeId !== null
      },
      {
        id: 'action:open-in-terminal',
        label: 'Open in Terminal',
        description: 'Open the current worktree in terminal',
        category: 'action',
        icon: 'Terminal',
        keywords: ['terminal', 'shell', 'console', 'cmd'],
        action: async () => {
          const worktreePath = getActiveWorktreePath()
          if (!worktreePath) {
            toast.error('Please select a worktree first')
            return
          }
          try {
            const { defaultTerminal, customTerminalCommand } = useSettingsStore.getState()
            const result = await settingsApi.openWithTerminal(
              worktreePath,
              defaultTerminal,
              defaultTerminal === 'custom' ? customTerminalCommand : undefined
            )
            if (!result.success) throw new Error(result.error ?? 'Failed to open in terminal')
            toast.success('Opened in terminal')
          } catch {
            toast.error('Failed to open in terminal')
          }
          closeCommandPalette()
        },
        isEnabled: () => activeWorktreeId !== null
      },
      {
        id: 'action:reveal-in-finder',
        label: revealLabel(true),
        description: `Show the current worktree in ${fileManagerName()}`,
        category: 'action',
        icon: 'FolderOpen',
        keywords: ['finder', 'explorer', 'reveal', 'show'],
        action: async () => {
          const worktreePath = getActiveWorktreePath()
          if (!worktreePath) {
            toast.error('Please select a worktree first')
            return
          }
          try {
            await projectApi.showInFolder(worktreePath)
          } catch {
            toast.error(`Failed to reveal in ${fileManagerName()}`)
          }
          closeCommandPalette()
        },
        isEnabled: () => activeWorktreeId !== null
      },

      // =====================
      // GIT COMMANDS
      // =====================
      {
        id: 'git:stage-all',
        label: 'Stage All Changes',
        description: 'Stage all modified and untracked files',
        category: 'git',
        icon: 'Plus',
        keywords: ['stage', 'add', 'all', 'git'],
        action: async () => {
          const worktreePath = getActiveWorktreePath()
          if (!worktreePath) {
            toast.error('Please select a worktree first')
            return
          }
          const success = await stageAll(worktreePath)
          if (success) {
            toast.success('All changes staged')
          } else {
            toast.error('Failed to stage changes')
          }
          closeCommandPalette()
        },
        isEnabled: () => activeWorktreeId !== null
      },
      {
        id: 'git:unstage-all',
        label: 'Unstage All Changes',
        description: 'Unstage all staged files',
        category: 'git',
        icon: 'Minus',
        keywords: ['unstage', 'reset', 'all', 'git'],
        action: async () => {
          const worktreePath = getActiveWorktreePath()
          if (!worktreePath) {
            toast.error('Please select a worktree first')
            return
          }
          const success = await unstageAll(worktreePath)
          if (success) {
            toast.success('All changes unstaged')
          } else {
            toast.error('Failed to unstage changes')
          }
          closeCommandPalette()
        },
        isEnabled: () => activeWorktreeId !== null
      },
      {
        id: 'git:commit',
        label: 'Commit Changes',
        description: 'Focus the commit form',
        category: 'git',
        icon: 'Check',
        shortcut: getDisplayString('git:commit'),
        keywords: ['commit', 'save', 'git'],
        action: () => {
          // Focus commit form - emit event or trigger UI state
          toast.info('Use the commit form in the git panel')
          closeCommandPalette()
        },
        isEnabled: () => activeWorktreeId !== null
      },
      {
        id: 'git:push',
        label: 'Push to Remote',
        description: 'Push commits to the remote repository',
        category: 'git',
        icon: 'Upload',
        shortcut: getDisplayString('git:push'),
        keywords: ['push', 'upload', 'remote', 'git'],
        action: async () => {
          const worktreePath = getActiveWorktreePath()
          if (!worktreePath) {
            toast.error('Please select a worktree first')
            return
          }
          const result = await push(worktreePath)
          if (result.success) {
            toast.success('Pushed successfully')
          } else {
            toast.error(result.error || 'Failed to push')
          }
          closeCommandPalette()
        },
        isEnabled: () => activeWorktreeId !== null && !isPushing
      },
      {
        id: 'git:pull',
        label: 'Pull from Remote',
        description: 'Pull commits from the remote repository',
        category: 'git',
        icon: 'Download',
        shortcut: getDisplayString('git:pull'),
        keywords: ['pull', 'download', 'fetch', 'remote', 'git'],
        action: async () => {
          const worktreePath = getActiveWorktreePath()
          if (!worktreePath) {
            toast.error('Please select a worktree first')
            return
          }
          const result = await pull(worktreePath)
          if (result.success) {
            toastPullSuccess(result)
          } else if (!result.cancelled) {
            toast.error(result.error || 'Failed to pull')
          }
          closeCommandPalette()
        },
        isEnabled: () => activeWorktreeId !== null && !isPulling
      },
      {
        id: 'git:refresh',
        label: 'Refresh Git Status',
        description: 'Refresh the git status for the current worktree',
        category: 'git',
        icon: 'RefreshCw',
        keywords: ['refresh', 'reload', 'status', 'git'],
        action: async () => {
          const worktreePath = getActiveWorktreePath()
          if (!worktreePath) {
            toast.error('Please select a worktree first')
            return
          }
          await refreshStatuses(worktreePath)
          toast.success('Git status refreshed')
          closeCommandPalette()
        },
        isEnabled: () => activeWorktreeId !== null
      },

      // =====================
      // SIDEBAR COMMANDS
      // =====================
      {
        id: 'sidebar:toggle-left',
        label: 'Toggle Left Sidebar',
        description: 'Show or hide the left sidebar',
        category: 'action',
        icon: 'PanelLeft',
        shortcut: getDisplayString('sidebar:toggle-left'),
        keywords: ['sidebar', 'left', 'toggle', 'hide', 'show'],
        action: () => {
          toggleLeftSidebar()
          closeCommandPalette()
        }
      },
      {
        id: 'sidebar:toggle-right',
        label: 'Toggle Right Sidebar',
        description: 'Show or hide the right sidebar',
        category: 'action',
        icon: 'PanelRight',
        shortcut: getDisplayString('sidebar:toggle-right'),
        keywords: ['sidebar', 'right', 'toggle', 'hide', 'show', 'git', 'files'],
        action: () => {
          toggleRightSidebar()
          closeCommandPalette()
        }
      },

      // =====================
      // SETTINGS COMMANDS
      // =====================
      {
        id: 'settings:open',
        label: 'Open Settings',
        description: 'Open the settings panel',
        category: 'settings',
        icon: 'Settings',
        shortcut: getDisplayString('settings:open'),
        keywords: ['settings', 'preferences', 'config'],
        action: () => {
          closeCommandPalette()
          window.dispatchEvent(new CustomEvent('hive:open-settings'))
        }
      },
      {
        id: 'settings:theme',
        label: 'Switch Theme',
        description: `Current: ${getThemeById(themeId)?.name ?? themeId}`,
        category: 'settings',
        icon: 'Palette',
        keywords: ['theme', 'dark', 'light', 'mode', 'appearance', 'color', 'toggle'],
        hasChildren: true,
        action: () => {
          const children = THEME_PRESETS.map((p) => ({
            id: `settings:theme:${p.id}`,
            label: p.name,
            description: `${p.type} theme`,
            category: 'settings' as const,
            icon: p.type === 'dark' ? 'Moon' : 'Sun',
            onHighlight: () => previewTheme(p.id),
            action: () => {
              setTheme(p.id)
              toast.success(`Switched to ${p.name}`)
              closeCommandPalette()
            }
          }))
          pushCommandLevel(
            children,
            {
              id: 'settings:theme',
              label: 'Switch Theme',
              category: 'settings',
              action: () => {}
            },
            () => cancelPreview()
          )
        }
      }
    ]

    // Register all commands
    commandRegistry.registerMany(commands)

    return () => {
      // Unregister all commands on unmount
      commands.forEach((cmd) => commandRegistry.unregister(cmd.id))
    }
  }, [
    projects,
    selectedProjectId,
    selectedConnectionId,
    connections,
    selectWorktree,
    getWorktreesForProject,
    activeWorktreeId,
    activeSessionId,
    createSession,
    closeSession,
    setActiveSession,
    getSessionsForWorktree,
    themeId,
    setTheme,
    previewTheme,
    cancelPreview,
    toggleSessionHistory,
    stageAll,
    unstageAll,
    refreshStatuses,
    push,
    pull,
    isPushing,
    isPulling,
    toggleLeftSidebar,
    toggleRightSidebar,
    getDisplayString,
    getActiveWorktreePath,
    closeCommandPalette,
    pushCommandLevel,
    isPackaged,
    toggleBoardView,
    dataProjects
  ])

  // Handle custom command execution events
  useEffect(() => {
    const handler = async (e: Event): Promise<void> => {
      const event = e as CustomEvent<{
        projectId: string
        worktreeId: string
        commandId: string
        commandName: string
        renderedPrompt: string
      }>

      const { projectId, worktreeId, renderedPrompt } = event.detail

      // Find the project
      const project = projects.find((p) => p.id === projectId)
      if (!project) {
        toast.error('Project not found')
        return
      }

      // Get worktrees for the project
      const worktrees = getWorktreesForProject(projectId)

      if (worktrees.length === 0) {
        toast.error('No worktrees found for this project')
        return
      }

      // Find the specific worktree that was clicked
      const worktree = worktrees.find((w) => w.id === worktreeId)
      if (!worktree) {
        toast.error('Worktree not found')
        return
      }

      // Select the worktree
      selectWorktree(worktree.id)

      // Get or create a session for this worktree
      const existingSessions = getSessionsForWorktree(worktree.id)
      let targetSessionId: string

      if (existingSessions.length > 0) {
        // Use the active session or the first one
        targetSessionId =
          storeSessionId && existingSessions.find((s) => s.id === storeSessionId)
            ? storeSessionId
            : existingSessions[0].id
      } else {
        // Create a new session
        const result = await createSession(worktree.id, projectId)
        if (!result.success || !result.session) {
          toast.error('Failed to create session')
          return
        }
        targetSessionId = result.session.id
      }

      // Set the active session
      setActiveSession(targetSessionId)

      // Wait for SessionView to mount and register its event listener.
      // Use requestAnimationFrame twice to ensure React has completed all renders
      // and effects have been registered. This is more reliable than setTimeout.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const sendEvent = new CustomEvent('hive:send-prompt-to-session', {
            detail: {
              sessionId: targetSessionId,
              prompt: renderedPrompt
            }
          })
          window.dispatchEvent(sendEvent)
        })
      })
    }

    window.addEventListener('hive:execute-custom-command', handler)
    return () => window.removeEventListener('hive:execute-custom-command', handler)
  }, [
    projects,
    getWorktreesForProject,
    selectWorktree,
    getSessionsForWorktree,
    storeSessionId,
    createSession,
    setActiveSession
  ])

  // Get filtered commands based on search query
  const filteredCommands = useMemo(() => {
    const allCommands = commandRegistry.getVisible()
    if (!searchQuery.trim()) return allCommands
    return fuzzySearch(searchQuery, allCommands)
  }, [searchQuery])

  // Get recent commands
  const recentCommands = useMemo(() => {
    return recentCommandIds
      .map((id) => commandRegistry.get(id))
      .filter((cmd): cmd is Command => cmd !== undefined && (!cmd.isVisible || cmd.isVisible()))
  }, [recentCommandIds])

  // Execute a command and track it
  const executeCommand = useCallback(
    async (command: Command) => {
      addRecentCommand(command.id)
      await command.action()
    },
    [addRecentCommand]
  )

  return {
    filteredCommands,
    recentCommands,
    executeCommand,
    searchQuery
  }
}
