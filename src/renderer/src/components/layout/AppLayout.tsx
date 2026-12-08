import { useCallback, useEffect, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { Header } from './Header'
import { DesktopWindowEscapeChrome } from './DesktopWindowEscapeChrome'
import { LeftSidebar } from './LeftSidebar'
import { MainPane } from './MainPane'
import { RightSidebar } from './RightSidebar'
import { Toaster } from '@/components/ui/sonner'
import { LoginBanner } from './LoginBanner'
import { SessionHistory } from '@/components/sessions/SessionHistory'
import { CommandPalette } from '@/components/command-palette'
import { SettingsModal } from '@/components/settings'
import { AgentSetupGuard } from '@/components/setup'
import { HelpOverlay } from '@/components/ui/HelpOverlay'
import { FileSearchDialog } from '@/components/file-search'
import { ProjectSwitcher } from '@/components/project-switcher'
import { RecentConnectionsDialogHost } from '@/components/connections/RecentConnectionsDialogHost'
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts'
import { useVimNavigation } from '@/hooks/useVimNavigation'
import { useOpenCodeGlobalListener } from '@/hooks/useOpenCodeGlobalListener'
import { useClaudeCliStatusListener } from '@/hooks/useClaudeCliStatusListener'
import { useShellCommandStatusListener } from '@/hooks/useShellCommandStatusListener'
import { useClaudeLiveUsageListener } from '@/hooks/useClaudeLiveUsageListener'
import { useNotificationNavigation } from '@/hooks/useNotificationNavigation'
import { useAgentStatusPersistence } from '@/hooks/useAgentStatusPersistence'
import { useNotificationInbox } from '@/hooks/useNotificationInbox'
import { useDeepLinkNavigation } from '@/hooks/useDeepLinkNavigation'
import { useWindowFocusRefresh } from '@/hooks/useWindowFocusRefresh'
import { useWorktreeWatcher } from '@/hooks/useWorktreeWatcher'
import { useConnectionWatcher } from '@/hooks/useConnectionWatcher'
import { useAutoUpdate } from '@/hooks/useAutoUpdate'
import { useForceUpdateGuard } from '@/hooks/useForceUpdateGuard'
import { ForceUpdateModal } from '@/components/update/ForceUpdateModal'
import { useKeepAwake } from '@/hooks/useKeepAwake'
import { useSleepWhenIdle } from '@/hooks/useSleepWhenIdle'
import { useAccountScheduleRunner } from '@/hooks/useAccountScheduleRunner'
import { useDocumentFlowRunner } from '@/hooks/useDocumentFlowRunner'
import { usePrdFlowDriver } from '@/hooks/usePrdFlowDriver'
import { usePrdFlowDrafts } from '@/hooks/usePrdFlowDrafts'
import { ErrorBoundary, ErrorFallback } from '@/components/error'
import { CreatePRModal } from '@/components/pr/CreatePRModal'
import { ConnectionPRModal } from '@/components/pr/ConnectionPRModal'
import { PullStrategyDialog } from '@/components/git/PullStrategyDialog'
import { ProjectSettingsDialog } from '@/components/projects/ProjectSettingsDialog'
import {
  DocumentRunDashboard,
  DocumentRunsIndicator,
  ImplementDocumentWizard
} from '@/components/document-flow'
import { TerminalPortalProvider, useTerminalPortal } from '@/contexts/TerminalPortalContext'
import { ClaudeCliSessionPortalProvider } from '@/contexts/ClaudeCliSessionPortalContext'
import { TerminalManager } from '@/components/terminal/TerminalManager'
import { useProjectStore } from '@/stores/useProjectStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useLayoutStore } from '@/stores/useLayoutStore'
import { useGitStore } from '@/stores/useGitStore'
import { useSessionStore } from '@/stores/useSessionStore'
import { useDropZone } from '@/hooks/useDropZone'
import { DropOverlay } from './DropOverlay'
import { toast } from '@/lib/toast'
import { useDropAttachmentStore } from '@/stores'
import { fileApi } from '@/api/file-api'
import { MAX_ATTACHMENTS, isImageMime } from '@/lib/file-attachment-utils'
import type { AttachmentInput } from '@/components/sessions/AttachmentPreview'
import { QuitConfirmationOverlay } from './QuitConfirmationOverlay'
import { DataProjectDialogs } from '@/components/data-projects/wizard/DataProjectDialogs'
import { PrdFlowDialog } from '@/components/prd-flow/PrdFlowDialog'
import { DevFolderMoveHost } from '@/components/settings/dev-folder/DevFolderMoveHost'
import { startRunningSessionsReport } from '@/lib/running-sessions-report'
import { useSignInQueueStore } from '@/stores/useSignInQueueStore'

function GlobalProjectSettings(): React.JSX.Element | null {
  const settingsProjectId = useProjectStore((s) => s.settingsProjectId)
  const closeProjectSettings = useProjectStore((s) => s.closeProjectSettings)
  const project = useProjectStore((s) => s.projects.find((p) => p.id === s.settingsProjectId))

  if (!project) return null

  return (
    <ProjectSettingsDialog
      project={project}
      open={!!settingsProjectId}
      onOpenChange={(open) => {
        if (!open) closeProjectSettings()
      }}
    />
  )
}

function TerminalManagerPortal(): React.JSX.Element {
  const { getTarget, revision } = useTerminalPortal()
  void revision
  const terminalPosition = useSettingsStore((s) => s.terminalPosition)

  // Read layout state for visibility computation
  const rightSidebarCollapsed = useLayoutStore((s) => s.rightSidebarCollapsed)
  const bottomPanelTab = useLayoutStore((s) => s.bottomPanelTab)
  const collapsedPanel = useLayoutStore((s) => s.collapsedPanel)
  const bottomTerminalExpanded = useLayoutStore((s) => s.bottomTerminalExpanded)

  const selectedWorktreeId = useWorktreeStore((s) => s.selectedWorktreeId)
  const selectedConnectionId = useConnectionStore((s) => s.selectedConnectionId)
  const isConnectionMode = !!selectedConnectionId && !selectedWorktreeId
  const effectiveBottomPanelTab = isConnectionMode ? 'terminal' : bottomPanelTab

  const worktreesByProject = useWorktreeStore((s) => s.worktreesByProject)
  const selectedConnection = useConnectionStore((s) =>
    s.selectedConnectionId ? s.connections.find((c) => c.id === s.selectedConnectionId) : null
  )

  const selectedWorktreePath = useMemo(() => {
    if (isConnectionMode && selectedConnection?.path) {
      return selectedConnection.path
    }
    if (!selectedWorktreeId) return null
    for (const [, worktrees] of worktreesByProject) {
      const worktree = worktrees.find((w) => w.id === selectedWorktreeId)
      if (worktree) return worktree.path
    }
    return null
  }, [selectedWorktreeId, worktreesByProject, isConnectionMode, selectedConnection?.path])

  // Compute visibility based on position
  const isVisible =
    terminalPosition === 'bottom'
      ? bottomTerminalExpanded
      : !rightSidebarCollapsed &&
        effectiveBottomPanelTab === 'terminal' &&
        collapsedPanel !== 'bottom'

  const target = getTarget(terminalPosition)
  const portalReady = target !== null

  const terminalManager = (
    <TerminalManager
      selectedWorktreeId={selectedWorktreeId}
      worktreePath={selectedWorktreePath}
      isVisible={isVisible}
      portalReady={portalReady}
    />
  )

  if (target) {
    return createPortal(terminalManager, target)
  }

  // Fallback: keep mounted but hidden until portal target is available
  return <div className="hidden">{terminalManager}</div>
}

interface AppLayoutProps {
  children?: React.ReactNode
}

export function AppLayout({ children }: AppLayoutProps): React.JSX.Element {
  // Register all keyboard shortcuts centrally
  useKeyboardShortcuts()
  // Vim-style modal navigation (hjkl, panel shortcuts, file tab cycling)
  useVimNavigation()
  // Global listener for background session events (AI finishes while viewing another project)
  useOpenCodeGlobalListener()
  useClaudeCliStatusListener()
  // Run-state changes of shell-command sessions (ticket moves, error badge, strip)
  useShellCommandStatusListener()
  // Per-response Claude usage from the local API proxy (real-time usage bars)
  useClaudeLiveUsageListener()
  // Navigate to session when native notification is clicked
  useNotificationNavigation()
  // Save agent statuses so the Agents board can show them after a restart
  useAgentStatusPersistence()
  // In-app notification inbox (when turned on): load it, keep it live, record agent events
  useNotificationInbox()
  // Open a worktree or connection from a hive:// link (e.g. Raycast)
  useDeepLinkNavigation()
  // Refresh git statuses when window regains focus
  useWindowFocusRefresh()
  // Watch active worktree for filesystem + .git changes (main-process watcher)
  useWorktreeWatcher()
  // Watch connection member worktrees for filesystem + .git changes
  useConnectionWatcher()
  // Auto-update notifications
  useAutoUpdate()
  // Org policy: block usage until the app meets the org's minimum version
  useForceUpdateGuard()
  // Keep the computer awake while any session is actively streaming (opt-in via settings)
  useKeepAwake()
  // One-shot sleep after all sessions have been idle for a continuous minute.
  useSleepWhenIdle()
  // Scheduled account switches + mid-session 5-minute usage refresh
  useAccountScheduleRunner()
  // Keep document runs in sync with the server and drive the launched runs this client owns
  useDocumentFlowRunner()
  // Move the PRD flows of this window along: PRD, tasks document, orchestrator ticket
  usePrdFlowDriver()
  // Forget the PRD flows saved for later whose ticket is no longer a draft's
  usePrdFlowDrafts()

  // Drag-and-drop from Finder
  const activeSessionId = useSessionStore((s) => s.activeSessionId)

  const handleFileDrop = useCallback((files: FileList) => {
    const sessionId = useSessionStore.getState().activeSessionId
    if (!sessionId) {
      toast.warning('Open a session to attach files')
      return
    }

    const allFiles = Array.from(files)

    // Filter out directories (in Electron, directories have type '' and size 0)
    const validFiles = allFiles.filter((f) => {
      if (f.type === '' && f.size === 0) {
        return false
      }
      return true
    })

    if (validFiles.length < allFiles.length) {
      toast.warning('Folders cannot be attached. Drop individual files instead.')
    }

    if (validFiles.length === 0) return

    // Truncate to max
    const filesToProcess =
      validFiles.length > MAX_ATTACHMENTS
        ? (toast.warning(`Maximum ${MAX_ATTACHMENTS} files per drop`),
          validFiles.slice(0, MAX_ATTACHMENTS))
        : validFiles

    // Process files
    const promises = filesToProcess.map((file) => {
      if (isImageMime(file.type)) {
        return new Promise<AttachmentInput>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => {
            resolve({
              kind: 'data' as const,
              name: file.name,
              mime: file.type,
              dataUrl: reader.result as string
            })
          }
          reader.onerror = () => {
            reject(new Error(`Failed to read file: ${file.name}`))
          }
          reader.readAsDataURL(file)
        })
      }
      return Promise.resolve({
        kind: 'path' as const,
        name: file.name,
        mime: file.type || 'application/octet-stream',
        filePath: fileApi.getPathForFile(file)
      } satisfies AttachmentInput)
    })

    Promise.all(promises)
      .then((items) => {
        useDropAttachmentStore.getState().push(items)
      })
      .catch((err) => {
        console.error('Failed to process dropped files:', err)
        toast.error('Failed to read one or more dropped files')
      })
  }, [])

  const { isDragging } = useDropZone({ onDrop: handleFileDrop })

  // Check remote info on worktree selection (for PR feature)
  const selectedWorktreeId = useWorktreeStore((s) => s.selectedWorktreeId)
  const worktreesByProject = useWorktreeStore((s) => s.worktreesByProject)
  const selectedWorktreePath = useMemo(() => {
    if (!selectedWorktreeId) return null
    for (const worktrees of worktreesByProject.values()) {
      const wt = worktrees.find((w) => w.id === selectedWorktreeId)
      if (wt) return wt.path
    }
    return null
  }, [selectedWorktreeId, worktreesByProject])

  useEffect(() => {
    if (!selectedWorktreeId || !selectedWorktreePath) return
    const info = useGitStore.getState().remoteInfo.get(selectedWorktreeId)
    if (!info) {
      useGitStore.getState().checkRemoteInfo(selectedWorktreeId, selectedWorktreePath)
    }
  }, [selectedWorktreeId, selectedWorktreePath])

  // The backend is told which sessions run in this window: a project with one of them is not
  // moved to the dev folder.
  useEffect(() => startRunningSessionsReport(), [])
  // The sign-ins "Refresh sign-ins" queued: followed for Settings › Accounts, and to say how
  // each one ended wherever the person is by then
  useEffect(() => useSignInQueueStore.getState().start(), [])

  const createPRWorktreeId = useGitStore((s) => s.createPRWorktreeId)
  const createPRWorktreePath = useGitStore((s) => s.createPRWorktreePath)
  const connectionPRConnectionId = useGitStore((s) => s.connectionPRConnectionId)

  // Ensure remote info + branch info are loaded for PR modal worktree (may differ from sidebar)
  useEffect(() => {
    if (!createPRWorktreeId || !createPRWorktreePath) return
    const gitState = useGitStore.getState()
    if (!gitState.remoteInfo.get(createPRWorktreeId)) {
      gitState.checkRemoteInfo(createPRWorktreeId, createPRWorktreePath)
    }
    if (!gitState.branchInfoByWorktree.get(createPRWorktreePath)) {
      gitState.loadBranchInfo(createPRWorktreePath)
    }
  }, [createPRWorktreeId, createPRWorktreePath])

  return (
    <TerminalPortalProvider>
      <ClaudeCliSessionPortalProvider>
        <div
          className="h-screen flex flex-col bg-background text-foreground"
          data-testid="app-layout"
        >
          <ErrorBoundary componentName="Header" fallback={<DesktopWindowEscapeChrome muted />}>
            <Header />
          </ErrorBoundary>
          <div className="flex-1 flex min-h-0" data-testid="layout-content">
            <ErrorBoundary
              componentName="LeftSidebar"
              fallback={
                <div
                  className="border-r border-worktree-sidebar-border bg-worktree-sidebar flex items-center justify-center"
                  style={{ width: useLayoutStore.getState().leftSidebarWidth }}
                >
                  <ErrorFallback compact title="Sidebar Error" />
                </div>
              }
            >
              <LeftSidebar />
            </ErrorBoundary>
            <ErrorBoundary componentName="MainPane">
              <MainPane>{children}</MainPane>
            </ErrorBoundary>
            <ErrorBoundary
              componentName="RightSidebar"
              fallback={<div className="border-l border-border bg-sidebar" />}
            >
              <RightSidebar />
            </ErrorBoundary>
          </div>
          <Toaster />
          <LoginBanner />
          {isDragging && <DropOverlay variant={activeSessionId ? 'normal' : 'warning'} />}
          <ErrorBoundary componentName="SessionHistory" fallback={null}>
            <SessionHistory />
          </ErrorBoundary>
          <ErrorBoundary componentName="CommandPalette" fallback={null}>
            <CommandPalette />
          </ErrorBoundary>
          <ErrorBoundary componentName="SettingsModal" fallback={null}>
            <SettingsModal />
          </ErrorBoundary>
          <ErrorBoundary componentName="FileSearchDialog" fallback={null}>
            <FileSearchDialog />
          </ErrorBoundary>
          {/* "Go to project": the sidebar row and the palette's "Switch to Project" open it. */}
          <ErrorBoundary componentName="ProjectSwitcher" fallback={null}>
            <ProjectSwitcher />
          </ErrorBoundary>
          <ErrorBoundary componentName="RecentConnectionsDialog" fallback={null}>
            <RecentConnectionsDialogHost />
          </ErrorBoundary>
          <GlobalProjectSettings />
          {createPRWorktreeId && createPRWorktreePath && (
            <ErrorBoundary componentName="CreatePRModal" fallback={null}>
              <CreatePRModal worktreeId={createPRWorktreeId} worktreePath={createPRWorktreePath} />
            </ErrorBoundary>
          )}
          {connectionPRConnectionId && (
            <ErrorBoundary componentName="ConnectionPRModal" fallback={null}>
              <ConnectionPRModal connectionId={connectionPRConnectionId} />
            </ErrorBoundary>
          )}
          {/* Asked by any pull that git refused for want of a pull strategy. */}
          <ErrorBoundary componentName="PullStrategyDialog" fallback={null}>
            <PullStrategyDialog />
          </ErrorBoundary>
          <ErrorBoundary componentName="ImplementDocumentWizard" fallback={null}>
            <ImplementDocumentWizard />
          </ErrorBoundary>
          {/* Data projects: add/edit wizard, credentials prompt, change-icon dialog */}
          <ErrorBoundary componentName="DataProjectDialogs" fallback={null}>
            <DataProjectDialogs />
          </ErrorBoundary>
          <ErrorBoundary componentName="DocumentRunDashboard" fallback={null}>
            <DocumentRunDashboard />
          </ErrorBoundary>
          <ErrorBoundary componentName="DocumentRunsIndicator" fallback={null}>
            <DocumentRunsIndicator />
          </ErrorBoundary>
          {/* "New PRD → orchestrator ticket…": the form, opened from the To Do column header,
              the command palette or a connection row's menu. */}
          <ErrorBoundary componentName="PrdFlowDialog" fallback={null}>
            <PrdFlowDialog />
          </ErrorBoundary>
          {/* "Move projects" of Settings › General: a run goes on when Settings is closed, so
              its dialog is drawn here and not inside the Settings modal. */}
          <ErrorBoundary componentName="DevFolderMoveHost" fallback={null}>
            <DevFolderMoveHost />
          </ErrorBoundary>
          <AgentSetupGuard />
          <ErrorBoundary componentName="ForceUpdateModal" fallback={null}>
            <ForceUpdateModal />
          </ErrorBoundary>
          <HelpOverlay />
          <QuitConfirmationOverlay />
        </div>
        <TerminalManagerPortal />
      </ClaudeCliSessionPortalProvider>
    </TerminalPortalProvider>
  )
}
