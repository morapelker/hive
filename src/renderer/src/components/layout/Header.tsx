import { useEffect, useState, useMemo, useRef } from 'react'
import { isMac, isWindows } from '@/lib/platform'
import { WindowChromeControls } from '@/components/layout/WindowChromeControls'
import { scheduleTitleBarOverlaySync, windowsCaptionPaddingRight } from '@/lib/desktop-chrome'
import {
  PanelRightClose,
  PanelRightOpen,
  History,
  Settings,
  AlertTriangle,
  Loader2,
  GitPullRequest,
  GitMerge,
  Archive,
  ChevronDown,
  Coffee,
  FileSearch,
  X,
  ExternalLink,
  Copy,
  Hammer,
  Map,
  Check,
  MoonStar
} from 'lucide-react'
import { KanbanIcon } from '@/components/kanban/KanbanIcon'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem
} from '@/components/ui/dropdown-menu'
import { Popover, PopoverTrigger, PopoverContent, PopoverAnchor } from '@/components/ui/popover'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuCheckboxItem,
  ContextMenuSeparator
} from '@/components/ui/context-menu'
import { cn } from '@/lib/utils'
import { useLayoutStore } from '@/stores/useLayoutStore'
import { useSessionHistoryStore } from '@/stores/useSessionHistoryStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { REVIEW_PROMPT_LABELS, type ReviewPromptType } from '@/constants/reviewPrompts'
import { useProjectStore } from '@/stores/useProjectStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useGitStore } from '@/stores/useGitStore'
import { useSleepWhenIdleStore } from '@/stores/useSleepWhenIdleStore'
import { useVimModeStore } from '@/stores/useVimModeStore'
import { useKanbanStore } from '@/stores/useKanbanStore'
import { useTipStore } from '@/stores/useTipStore'
import { Tip } from '@/components/ui/Tip'
import { useFileViewerStore } from '@/stores/useFileViewerStore'
import { QuickActions } from './QuickActions'
import { HeaderTelegramToggle } from './HeaderTelegramToggle'
import { HeaderDiscordToggle } from './HeaderDiscordToggle'
import { HeaderVoiceToggle } from './HeaderVoiceToggle'
import { HeaderSessionProfiler } from './HeaderSessionProfiler'
import { HeaderNotificationBell } from './HeaderNotificationBell'
import { useLifecycleActions } from '@/hooks/useLifecycleActions'
import { usePinAndActivateSession } from '@/hooks/usePinAndActivateSession'
import { useConflictFixFlow } from '@/hooks/useConflictFixFlow'
import { useInProgressSessionCount } from '@/hooks/useInProgressSessionCount'
import hiveLogo from '@/assets/icon.png'
import { selectSelectedDataProject, useDataProjectStore } from '@/stores/useDataProjectStore'
import { DataProjectHeaderLabel } from '@/components/data-projects/DataProjectItem'

// Orca titlebar icon button — 24px in the 36px bar
const tbIconBtn = 'size-6 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground'

export function Header(): React.JSX.Element {
  const { rightSidebarCollapsed, toggleRightSidebar, leftSidebarWidth, leftSidebarCollapsed } =
    useLayoutStore()
  const { openPanel: openSessionHistory } = useSessionHistoryStore()
  const openSettings = useSettingsStore((s) => s.openSettings)
  const showNotificationsInbox = useSettingsStore((s) => s.showNotificationsInbox)
  const selectedProjectId = useProjectStore((s) => s.selectedProjectId)
  const projects = useProjectStore((s) => s.projects)
  // An open data project (database client): its own label, and none of the git/worktree
  // controls, quick actions, board toggle or right-sidebar toggle (they act on worktrees).
  const selectedDataProject = useDataProjectStore(selectSelectedDataProject)
  const { selectedWorktreeId, worktreesByProject } = useWorktreeStore()
  const selectedWorktreePath = useMemo(() => {
    if (!selectedWorktreeId) return null
    for (const worktrees of worktreesByProject.values()) {
      const wt = worktrees.find((w) => w.id === selectedWorktreeId)
      if (wt) return wt.path
    }
    return null
  }, [selectedWorktreeId, worktreesByProject])
  // Lifecycle actions hook — PR/Review/Merge/Archive logic
  const lifecycle = useLifecycleActions(selectedWorktreeId)
  const { pinAndActivate, lifecycleLoading } = usePinAndActivateSession()

  const vimMode = useVimModeStore((s) => s.mode)
  const vimModeEnabled = useSettingsStore((s) => s.vimModeEnabled)
  const mergeConflictMode = useSettingsStore((s) => s.mergeConflictMode)
  const boardMode = useSettingsStore((s) => s.boardMode)
  const currentReviewPromptType = useSettingsStore((s) => s.reviewPromptType)
  const updateSetting = useSettingsStore((s) => s.updateSetting)
  const keepAwakeEnabled = useSettingsStore((s) => s.keepAwakeEnabled)
  // Same in-progress definition as useKeepAwake, so the mug lights up exactly
  // while the powerSaveBlocker is held.
  const streamingCount = useInProgressSessionCount()
  const sleepWhenIdleArmed = useSleepWhenIdleStore((s) => s.armed)
  const toggleSleepWhenIdle = useSleepWhenIdleStore((s) => s.toggle)
  const mugIsOn = keepAwakeEnabled && streamingCount > 0
  const showVimHints = vimModeEnabled && vimMode === 'normal'
  const isBoardViewActive = useKanbanStore((s) => s.isBoardViewActive)
  const toggleBoardView = useKanbanStore((s) => s.toggleBoardView)
  const kanbanIconSeen = useTipStore((s) => s.isTipSeen('kanban-icon'))
  const hatchFirstPetSeen = useTipStore((s) => s.isTipSeen('hatch-first-pet'))
  const nonDefaultProviderChosen = useTipStore((s) => s.nonDefaultProviderChosen)
  const petEnabled = useSettingsStore((s) => s.pet.enabled)
  const {
    isRunning: isFixConflictsRunning,
    isFinalizing: isFixConflictsFinalizing,
    startFixFlow
  } = useConflictFixFlow(selectedWorktreeId)

  const showHatchTip = !hatchFirstPetSeen && !petEnabled
  const settingsTipId = showHatchTip ? 'hatch-first-pet' : 'settings-default-provider'
  const settingsTipEnabled = showHatchTip ? true : nonDefaultProviderChosen

  // Track first-time kanban exit for the kanban-reenter tip
  const [justExitedKanban, setJustExitedKanban] = useState(false)
  const prevBoardActive = useRef(isBoardViewActive)
  useEffect(() => {
    if (prevBoardActive.current && !isBoardViewActive) {
      setJustExitedKanban(true)
    }
    prevBoardActive.current = isBoardViewActive
  }, [isBoardViewActive])

  const hasProjects = projects.length > 0

  const selectedProject = projects.find((p) => p.id === selectedProjectId)
  const selectedWorktree = (() => {
    if (!selectedWorktreeId) return null
    for (const worktrees of worktreesByProject.values()) {
      const wt = worktrees.find((w) => w.id === selectedWorktreeId)
      if (wt) return wt
    }
    return null
  })()

  // Connection mode detection
  const selectedConnectionId = useConnectionStore((s) => s.selectedConnectionId)
  const selectedConnection = useConnectionStore((s) =>
    s.selectedConnectionId ? s.connections.find((c) => c.id === s.selectedConnectionId) : null
  )
  const isConnectionMode = !!selectedConnectionId && !selectedWorktreeId

  // Pre-warm remote-forge detection for connection members so the PR button
  // can appear as soon as a connection is selected
  useEffect(() => {
    if (!isConnectionMode || !selectedConnection) return
    for (const member of selectedConnection.members) {
      if (!useGitStore.getState().remoteInfo.has(member.worktree_id)) {
        void useGitStore.getState().checkRemoteInfo(member.worktree_id, member.worktree_path)
      }
    }
  }, [isConnectionMode, selectedConnection])

  const connectionHasPRMember = useGitStore((s) =>
    isConnectionMode && selectedConnection
      ? selectedConnection.members.some((m) => s.remoteInfo.get(m.worktree_id)?.supportsPR)
      : false
  )

  const hasConflicts = useGitStore(
    (state) =>
      (selectedWorktree?.path ? state.conflictsByWorktree[selectedWorktree.path] : false) ?? false
  )

  // Keep isOperating in Header (used for button disable state)
  const isOperating = useGitStore((state) => state.isPushing || state.isPulling)

  // Destructure lifecycle state for template use
  const {
    attachedPR, hasAttachedPR, prLiveState, supportsPR,
    isMergingPR, isArchiving: isArchivingWorktree, branchInfo, remoteBranches,
    prTargetBranch, reviewTargetBranch, isCleanTree
  } = lifecycle

  // PR picker popover state (UI-specific to Header)
  const [prPickerOpen, setPrPickerOpen] = useState(false)
  const [prList, setPrList] = useState<
    Array<{ number: number; title: string; author: string; headRefName: string }>
  >([])
  const [prListLoading, setPrListLoading] = useState(false)

  // Fetch PR list + live state when picker opens
  useEffect(() => {
    if (!prPickerOpen) return
    setPrListLoading(true)

    const fetchPRs = lifecycle.loadPRList().then((list) => {
      setPrList(list)
    })

    const fetchState = lifecycle.hasAttachedPR
      ? lifecycle.loadPRState()
      : Promise.resolve()

    Promise.all([fetchPRs, fetchState]).finally(() => setPrListLoading(false))
  }, [prPickerOpen, lifecycle.hasAttachedPR])

  // Thin wrappers for actions that also manage UI-local state (prPickerOpen)
  const handleSelectPR = (pr: { number: number }) => {
    lifecycle.attachPR(pr.number)
    setPrPickerOpen(false)
  }

  const handleDetachPR = () => {
    lifecycle.detachPR()
    setPrPickerOpen(false)
  }

  const isFixConflictsLoading = isFixConflictsRunning || isFixConflictsFinalizing

  const showFixConflictsButton = hasConflicts || isFixConflictsLoading

  useEffect(() => {
    scheduleTitleBarOverlaySync()
  }, [])

  return (
    <header
      className="h-9 min-h-9 flex items-stretch flex-shrink-0 select-none"
      style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
      data-testid="header"
    >
      {/* Left segment — continues the lifted worktree-sidebar surface */}
      {!leftSidebarCollapsed && (
        <div
          className={cn(
            'flex-shrink-0 flex items-center bg-worktree-sidebar shadow-[inset_0_-1px_0_var(--border)]',
            isMac() ? 'pl-[78px]' : 'pl-3'
          )}
          style={{ width: leftSidebarWidth }}
        >
          <img
            src={hiveLogo}
            alt="Hive"
            className="h-4 w-4 shrink-0 rounded opacity-75"
            draggable={false}
          />
          <span className="ml-1.5 text-[12px] font-semibold text-muted-foreground truncate">
            Hive
          </span>
        </div>
      )}
      {/* Main segment */}
      <div className="flex-1 min-w-0 flex items-center bg-card border-b border-border px-2.5">
      {/* Spacer for macOS traffic lights when the left segment is hidden */}
      {isMac() && leftSidebarCollapsed && <div className="w-[70px] flex-shrink-0" />}
      <div className="flex items-center gap-2 flex-1 min-w-0">
        {selectedDataProject ? (
          <DataProjectHeaderLabel project={selectedDataProject} />
        ) : isConnectionMode && selectedConnection ? (
          <span
            className="text-[12px] font-medium text-foreground truncate"
            data-testid="header-connection-info"
          >
            {selectedConnection.name}
            <span className="text-muted-foreground font-normal">
              {' '}
              ({selectedConnection.members.map((m) => m.project_name).join(' + ')})
            </span>
          </span>
        ) : selectedProject ? (
          <span
            className="text-[12px] font-medium text-foreground truncate"
            data-testid="header-project-info"
          >
            {selectedProject.name}
            {selectedWorktree?.branch_name && selectedWorktree.name !== '(no-worktree)' && (
              <span className="text-muted-foreground font-normal">
                {' '}
                ({selectedWorktree.branch_name})
              </span>
            )}
          </span>
        ) : (
          <span className="text-[12px] font-medium">Hive</span>
        )}
        {keepAwakeEnabled && (
          <ContextMenu>
            <ContextMenuTrigger asChild disabled={!mugIsOn}>
              <span
                className="inline-flex shrink-0"
                style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
              >
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span
                      className={cn(
                        'shrink-0',
                        streamingCount > 0 ? 'text-amber-500' : 'text-muted-foreground',
                        sleepWhenIdleArmed && 'text-blue-400'
                      )}
                      data-testid="keep-awake-indicator"
                    >
                      <Coffee className="h-4 w-4" />
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" sideOffset={8}>
                    {sleepWhenIdleArmed
                      ? 'Will sleep when all sessions have been idle for 1 minute.'
                      : 'Prevents your computer from sleeping while a session is running'}
                  </TooltipContent>
                </Tooltip>
              </span>
            </ContextMenuTrigger>
            {mugIsOn && (
              <ContextMenuContent>
                <ContextMenuCheckboxItem
                  checked={sleepWhenIdleArmed}
                  onCheckedChange={toggleSleepWhenIdle}
                >
                  <MoonStar className="h-4 w-4 mr-2" />
                  Sleep when idle
                </ContextMenuCheckboxItem>
              </ContextMenuContent>
            )}
          </ContextMenu>
        )}
        {vimModeEnabled && (
          <span
            className={cn(
              'text-[10px] font-mono px-1.5 py-0.5 rounded-md border select-none',
              vimMode === 'normal'
                ? 'text-muted-foreground bg-secondary/60 border-border'
                : 'text-foreground bg-secondary border-border'
            )}
            data-testid="vim-mode-pill"
          >
            {vimMode === 'normal' ? 'NORMAL' : 'INSERT'}
          </span>
        )}
      </div>
      {/* Center: Quick Actions (hidden while a data project owns the main pane) */}
      <div
        className={cn(selectedDataProject && 'hidden')}
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      >
        <QuickActions />
      </div>
      {!isConnectionMode && showFixConflictsButton && (
        <div style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
          {mergeConflictMode === 'always-ask' ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="sm"
                  variant="destructive"
                  className="h-6 px-2 text-[12px] font-semibold rounded-md"
                  disabled={isFixConflictsLoading}
                  data-testid="fix-conflicts-button"
                >
                  {isFixConflictsLoading ? (
                    <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
                  ) : (
                    <AlertTriangle className="h-3.5 w-3.5 mr-1" />
                  )}
                  {isFixConflictsLoading ? 'Fixing conflicts...' : 'Fix conflicts'}
                  {!isFixConflictsLoading && <ChevronDown className="h-3 w-3 ml-1" />}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => startFixFlow('build')}>
                  <Hammer className="h-4 w-4 mr-2" />
                  Fix in Build mode
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => startFixFlow('plan')}>
                  <Map className="h-4 w-4 mr-2" />
                  Fix in Plan mode
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <Button
              size="sm"
              variant="destructive"
              className="h-6 px-2 text-[12px] font-semibold rounded-md"
              onClick={() => startFixFlow()}
              disabled={isFixConflictsLoading}
              data-testid="fix-conflicts-button"
            >
              {isFixConflictsLoading ? (
                <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
              ) : (
                <AlertTriangle className="h-3.5 w-3.5 mr-1" />
              )}
              {isFixConflictsLoading ? 'Fixing conflicts...' : 'Fix conflicts'}
            </Button>
          )}
        </div>
      )}
      <div className="flex-1" />
      <div
        className="flex items-center gap-1"
        style={
          {
            WebkitAppRegion: 'no-drag',
            ...(isWindows() ? { paddingRight: windowsCaptionPaddingRight } : {})
          } as React.CSSProperties
        }
      >
        {/* Connection PR button — creates one PR per connected project with changes */}
        {isConnectionMode && connectionHasPRMember && (
          <Button
            size="sm"
            variant="outline"
            className="h-6 px-2 text-[12px] font-medium rounded-md"
            onClick={() => {
              if (selectedConnectionId) {
                useGitStore.getState().setConnectionPRModalOpen(true, selectedConnectionId)
              }
            }}
            title="Create pull requests for the connected projects"
            data-testid="connection-pr-button"
          >
            <GitPullRequest className="h-3.5 w-3.5 mr-1" />
            PR
          </Button>
        )}
        {!isConnectionMode &&
          supportsPR &&
          hasAttachedPR &&
          prLiveState?.state === 'MERGED' &&
          !lifecycle.isDefault && (
            <Button
              size="sm"
              variant="destructive"
              className="h-6 px-2 text-[12px] font-medium rounded-md"
              onClick={() => lifecycle.archiveWorktree()}
              disabled={isArchivingWorktree}
              title="Archive worktree"
              data-testid="pr-archive-button"
            >
              {isArchivingWorktree ? (
                <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
              ) : (
                <Archive className="h-3.5 w-3.5 mr-1" />
              )}
              {isArchivingWorktree ? (
                'Archiving...'
              ) : showVimHints ? (
                <span>
                  <span className="text-foreground font-bold underline underline-offset-2 decoration-ring">A</span>rchive
                </span>
              ) : (
                'Archive'
              )}
            </Button>
          )}
        {!isConnectionMode &&
          supportsPR &&
          hasAttachedPR &&
          prLiveState?.state !== 'MERGED' &&
          prLiveState?.state !== 'CLOSED' &&
          isCleanTree && (
            <Button
              size="sm"
              variant="outline"
              className="h-6 px-2 text-[12px] font-medium rounded-md bg-emerald-600/10 border-emerald-600/30 text-emerald-500 hover:bg-emerald-600/20"
              onClick={() => lifecycle.mergePR()}
              disabled={isMergingPR}
              title="Merge Pull Request"
              data-testid="pr-merge-button"
            >
              {isMergingPR ? (
                <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
              ) : (
                <GitMerge className="h-3.5 w-3.5 mr-1" />
              )}
              {isMergingPR ? (
                'Merging...'
              ) : showVimHints ? (
                <span>
                  <span className="text-foreground font-bold underline underline-offset-2 decoration-ring">M</span>erge PR
                </span>
              ) : (
                'Merge PR'
              )}
            </Button>
          )}
        {!isConnectionMode && selectedWorktree && (
          <>
            <div className="flex items-center">
              <Button
                size="sm"
                variant="outline"
                className="h-6 px-2 text-[12px] font-medium rounded-md rounded-r-none border-r-0"
                onClick={() => pinAndActivate(() => lifecycle.createCodeReview())}
                disabled={isOperating || lifecycleLoading}
                title="Review branch changes with AI"
                data-testid="review-button"
              >
                {lifecycleLoading ? (
                  <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
                ) : (
                  <FileSearch className="h-3.5 w-3.5 mr-1" />
                )}
                {showVimHints ? (
                  <span>
                    <span className="text-foreground font-bold underline underline-offset-2 decoration-ring">R</span>eview
                  </span>
                ) : (
                  'Review'
                )}
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-6 px-1 rounded-md rounded-l-none"
                    disabled={isOperating || lifecycleLoading}
                    data-testid="review-prompt-type-trigger"
                  >
                    <ChevronDown className="h-3 w-3" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {(Object.keys(REVIEW_PROMPT_LABELS) as ReviewPromptType[]).map((type) => (
                    <DropdownMenuItem
                      key={type}
                      onClick={() => {
                        updateSetting('reviewPromptType', type)
                        pinAndActivate(() => lifecycle.createCodeReview())
                      }}
                      data-testid={`review-prompt-${type}`}
                    >
                      {currentReviewPromptType === type && (
                        <Check className="h-3.5 w-3.5 mr-2" />
                      )}
                      {currentReviewPromptType !== type && (
                        <span className="w-3.5 mr-2" />
                      )}
                      {REVIEW_PROMPT_LABELS[type]}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-[12px] text-muted-foreground rounded-md"
                  data-testid="review-target-branch-trigger"
                >
                  vs {reviewTargetBranch || branchInfo?.tracking || 'origin/main'}
                  <ChevronDown className="h-3 w-3 ml-1" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="max-h-60 overflow-y-auto">
                {remoteBranches.length === 0 ? (
                  <DropdownMenuItem disabled>No remote branches</DropdownMenuItem>
                ) : (
                  remoteBranches.map((branch) => (
                    <DropdownMenuItem
                      key={branch.name}
                      onClick={() => lifecycle.setReviewTargetBranch(branch.name)}
                      data-testid={`review-target-branch-${branch.name}`}
                    >
                      {branch.name}
                    </DropdownMenuItem>
                  ))
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )}
        {/* PR Badge with Popover Picker — shown when a PR is attached */}
        {!isConnectionMode && supportsPR && hasAttachedPR && (
          <ContextMenu>
            <Popover open={prPickerOpen} onOpenChange={setPrPickerOpen}>
              <ContextMenuTrigger asChild>
                <PopoverTrigger asChild>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-6 px-2 text-[12px] font-medium rounded-md"
                    title={`PR #${attachedPR!.number} (right-click for options)`}
                    data-testid="pr-badge"
                  >
                    <GitPullRequest className="h-3.5 w-3.5 mr-1" />
                    PR #{attachedPR!.number}
                    {prLiveState?.state === 'MERGED' && (
                      <span className="text-muted-foreground ml-1">· merged</span>
                    )}
                    {prLiveState?.state === 'CLOSED' && (
                      <span className="text-muted-foreground ml-1">· closed</span>
                    )}
                  </Button>
                </PopoverTrigger>
              </ContextMenuTrigger>
              <PopoverContent align="end" className="w-80 p-1">
                {/* Attached PR header */}
                <div className="px-2 py-1.5">
                  <div className="text-[11px] font-medium text-muted-foreground">
                    Attached: #{attachedPR!.number}
                  </div>
                  {prLiveState?.title && (
                    <div className="text-[13px] truncate">
                      {prLiveState.title}
                      {prLiveState.state && (
                        <span className="text-muted-foreground ml-1 text-[11px]">
                          ({prLiveState.state.toLowerCase()})
                        </span>
                      )}
                    </div>
                  )}
                </div>
                <div className="h-px bg-border my-1" />
                {/* PR list */}
                <div className="max-h-48 overflow-y-auto">
                  {prListLoading ? (
                    <div className="px-2 py-4 text-center text-[11px] text-muted-foreground">
                      <Loader2 className="h-3.5 w-3.5 animate-spin inline mr-1" />
                      Loading PRs...
                    </div>
                  ) : prList.length === 0 ? (
                    <div className="px-2 py-4 text-center text-[11px] text-muted-foreground">
                      No open PRs found
                    </div>
                  ) : (
                    prList.map((pr) => (
                      <button
                        key={pr.number}
                        className={cn(
                          'w-full text-left rounded-md px-2 py-1.5 text-[13px] hover:bg-black/6 dark:hover:bg-white/8 cursor-pointer',
                          'flex items-center gap-2',
                          pr.number === attachedPR!.number && 'bg-accent/50'
                        )}
                        onClick={() => handleSelectPR(pr)}
                        data-testid={`pr-picker-item-${pr.number}`}
                      >
                        <span className={cn(
                          'text-[11px] font-mono shrink-0',
                          pr.number === attachedPR!.number && 'text-foreground font-semibold'
                        )}>
                          {pr.number === attachedPR!.number ? '●' : ' '} #{pr.number}
                        </span>
                        <span className="truncate">{pr.title}</span>
                      </button>
                    ))
                  )}
                </div>
                {/* Detach action */}
                <div className="h-px bg-border my-1" />
                <button
                  className="w-full text-left rounded-md px-2 py-1.5 text-[13px] text-destructive hover:bg-destructive/10 cursor-pointer flex items-center gap-1"
                  onClick={handleDetachPR}
                  data-testid="pr-detach-button"
                >
                  <X className="h-3.5 w-3.5" />
                  Detach PR
                </button>
              </PopoverContent>
            </Popover>
            <ContextMenuContent>
              <ContextMenuItem onClick={lifecycle.openPRInBrowser}>
                <ExternalLink className="h-4 w-4 mr-2" />
                Open PR in Browser
              </ContextMenuItem>
              <ContextMenuItem onClick={lifecycle.copyPRUrl}>
                <Copy className="h-4 w-4 mr-2" />
                Copy PR URL
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem
                onClick={handleDetachPR}
                className="text-destructive focus:text-destructive focus:bg-destructive/10"
              >
                <X className="h-4 w-4 mr-2" />
                Detach PR
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        )}
        {/* Create PR button — shown when no PR attached */}
        {!isConnectionMode && supportsPR && !hasAttachedPR && (
          <Popover open={prPickerOpen} onOpenChange={setPrPickerOpen}>
            <PopoverAnchor asChild>
              <Button
                size="sm"
                variant="outline"
                className="h-6 px-2 text-[12px] font-medium rounded-md"
                onClick={() => {
                  if (selectedWorktreeId && selectedWorktreePath) {
                    useGitStore.getState().setCreatePRModalOpen(true, {
                      worktreeId: selectedWorktreeId,
                      worktreePath: selectedWorktreePath,
                    })
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setPrPickerOpen(true)
                }}
                disabled={isOperating || lifecycleLoading}
                title="Create Pull Request (right-click to attach existing)"
                data-testid="pr-button"
              >
                {lifecycleLoading ? (
                  <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
                ) : (
                  <GitPullRequest className="h-3.5 w-3.5 mr-1" />
                )}
                {showVimHints ? (
                  <span>
                    <span className="text-foreground font-bold underline underline-offset-2 decoration-ring">P</span>R
                  </span>
                ) : (
                  'PR'
                )}
              </Button>
            </PopoverAnchor>
            <PopoverContent align="end" className="w-80 p-1">
              <div className="px-2 py-1.5">
                <div className="text-[11px] font-medium text-muted-foreground">
                  Attach existing PR
                </div>
              </div>
              <div className="h-px bg-border my-1" />
              <div className="max-h-48 overflow-y-auto">
                {prListLoading ? (
                  <div className="px-2 py-4 text-center text-[11px] text-muted-foreground">
                    <Loader2 className="h-3.5 w-3.5 animate-spin inline mr-1" />
                    Loading PRs...
                  </div>
                ) : prList.length === 0 ? (
                  <div className="px-2 py-4 text-center text-[11px] text-muted-foreground">
                    No open PRs found
                  </div>
                ) : (
                  prList.map((pr) => (
                    <button
                      key={pr.number}
                      className={cn(
                        'w-full text-left rounded-md px-2 py-1.5 text-[13px] hover:bg-black/6 dark:hover:bg-white/8 cursor-pointer',
                        'flex items-center gap-2'
                      )}
                      onClick={() => handleSelectPR(pr)}
                      data-testid={`pr-picker-item-${pr.number}`}
                    >
                      <span className="text-[11px] font-mono shrink-0">
                        #{pr.number}
                      </span>
                      <span className="truncate">{pr.title}</span>
                    </button>
                  ))
                )}
              </div>
            </PopoverContent>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-[12px] text-muted-foreground rounded-md"
                  data-testid="pr-target-branch-trigger"
                >
                  → {prTargetBranch || branchInfo?.tracking || 'origin/main'}
                  <ChevronDown className="h-3 w-3 ml-1" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="max-h-60 overflow-y-auto">
                {remoteBranches.length === 0 ? (
                  <DropdownMenuItem disabled>No remote branches</DropdownMenuItem>
                ) : (
                  remoteBranches.map((branch) => (
                    <DropdownMenuItem
                      key={branch.name}
                      onClick={() => lifecycle.setPrTargetBranch(branch.name)}
                      data-testid={`pr-target-branch-${branch.name}`}
                    >
                      {branch.name}
                    </DropdownMenuItem>
                  ))
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </Popover>
        )}
        <HeaderSessionProfiler />
        <HeaderVoiceToggle />
        {boardMode === 'toggle' && !selectedDataProject && (
          <Tip
            tipId={kanbanIconSeen ? 'kanban-reenter' : 'kanban-icon'}
            enabled={kanbanIconSeen ? justExitedKanban : hasProjects}
          >
            <Button
              variant="ghost"
              size="icon"
              onClick={() => {
                const fileStore = useFileViewerStore.getState()
                if (!isBoardViewActive) {
                  fileStore.clearActiveViews()
                  toggleBoardView()
                } else if (fileStore.hasActiveOverlay()) {
                  fileStore.clearActiveViews()
                } else {
                  toggleBoardView()
                }
              }}
              title={isBoardViewActive ? 'Close Board' : 'Open Board'}
              data-testid="kanban-board-toggle"
              className={cn(
                tbIconBtn,
                isBoardViewActive && 'bg-accent text-accent-foreground'
              )}
            >
              <KanbanIcon className="h-4 w-4" />
            </Button>
          </Tip>
        )}
        <Button
          variant="ghost"
          size="icon"
          className={tbIconBtn}
          onClick={openSessionHistory}
          title="Session History (⌘K)"
          data-testid="session-history-toggle"
        >
          <History className="h-4 w-4" />
        </Button>
        {showNotificationsInbox && <HeaderNotificationBell />}
        <HeaderTelegramToggle />
        <HeaderDiscordToggle />
        <Tip tipId={settingsTipId} enabled={settingsTipEnabled}>
          <Button
            variant="ghost"
            size="icon"
            className={tbIconBtn}
            onClick={() => openSettings()}
            title="Settings (⌘,)"
            data-testid="settings-toggle"
          >
            <Settings className="h-4 w-4" />
          </Button>
        </Tip>
        <Button
          onClick={toggleRightSidebar}
          variant="ghost"
          size="icon"
          className={cn(tbIconBtn, selectedDataProject && 'hidden')}
          title={rightSidebarCollapsed ? 'Show sidebar' : 'Hide sidebar'}
          data-testid="right-sidebar-toggle"
        >
          {rightSidebarCollapsed ? (
            <PanelRightOpen className="h-4 w-4" />
          ) : (
            <PanelRightClose className="h-4 w-4" />
          )}
        </Button>
        <WindowChromeControls />
      </div>
      </div>
    </header>
  )
}
