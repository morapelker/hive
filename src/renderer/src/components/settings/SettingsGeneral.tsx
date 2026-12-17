import { useEffect, useState } from 'react'
import { useThemeStore } from '@/stores/useThemeStore'
import { DEFAULT_THEME_ID } from '@/lib/themes'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { RotateCcw } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useShortcutStore } from '@/stores/useShortcutStore'
import { toast } from '@/lib/toast'
import type { UsageProvider } from '@shared/types/usage'
import claudeIcon from '@/assets/model-icons/claude.svg'
import openaiIcon from '@/assets/model-icons/openai.svg'
import { isAgentSdkAvailable } from '@/lib/agent-sdk-availability'
import { isForceBoardMode } from '@/api/hive-enterprise/client'
import { resolveAutoPinMode } from '@/lib/auto-pin'
import {
  effortBorderLegend,
  isDefaultEffort,
  normalizeEffortBorderDisplay,
  resolveDefaultEffort
} from '@/lib/effort-border'
import { ticketPillClass } from '@/components/kanban/pill'
import { normalizePulledChangesDisplay } from '@/lib/pulled-changes'
import type {
  AutoPinMode,
  EffortBorderDisplay,
  PulledChangesDisplay,
  TicketKeyDisplay
} from '@/stores/useSettingsStore'
import { SettingsDevFolder } from './SettingsDevFolder'

const TICKET_KEY_DISPLAY_OPTIONS: { value: TicketKeyDisplay; label: string; testId: string }[] =
  [
    { value: 'always', label: 'Always', testId: 'ticket-key-display-always' },
    {
      value: 'orchestrator',
      label: 'Orchestrator tickets only',
      testId: 'ticket-key-display-orchestrator'
    },
    { value: 'never', label: 'Never', testId: 'ticket-key-display-never' }
  ]

const EFFORT_BORDER_DISPLAY_OPTIONS: {
  value: EffortBorderDisplay
  label: string
  testId: string
}[] = [
  { value: 'none', label: 'Off', testId: 'effort-border-display-none' },
  { value: 'ultracode', label: 'Ultracode only', testId: 'effort-border-display-ultracode' },
  { value: 'all', label: 'All effort levels', testId: 'effort-border-display-all' }
]

const PULLED_CHANGES_DISPLAY_OPTIONS: {
  value: PulledChangesDisplay
  label: string
  testId: string
}[] = [
  { value: 'off', label: 'Toast only', testId: 'pulled-changes-display-off' },
  { value: 'auto-hide', label: 'List for 10 seconds', testId: 'pulled-changes-display-auto-hide' },
  { value: 'keep', label: 'List until dismissed', testId: 'pulled-changes-display-keep' }
]

const AUTO_PIN_MODE_OPTIONS: { value: AutoPinMode; label: string; testId: string }[] = [
  { value: 'off', label: 'Off', testId: 'auto-pin-mode-off' },
  { value: 'root-branch', label: 'Root branch', testId: 'auto-pin-mode-root-branch' },
  { value: 'current-branch', label: 'Current branch', testId: 'auto-pin-mode-current-branch' }
]

/** The setup script of every project that has none of its own (saved explicitly). */
function DefaultSetupScriptSetting(): React.JSX.Element {
  const saved = useSettingsStore((s) => s.defaultSetupScript) ?? ''
  const updateSetting = useSettingsStore((s) => s.updateSetting)
  const [draft, setDraft] = useState(saved)

  useEffect(() => {
    setDraft(saved)
  }, [saved])

  const dirty = draft.trim() !== saved

  const handleSave = async (): Promise<void> => {
    await updateSetting('defaultSetupScript', draft.trim())
    toast.success(draft.trim() ? 'Default setup script saved' : 'Default setup script cleared')
  }

  return (
    <div className="space-y-1.5">
      <label htmlFor="default-setup-script" className="text-sm font-medium">
        Default setup script
      </label>
      <p className="text-xs text-muted-foreground">
        Runs when a new worktree is initialized in any project that has no setup script of its
        own. Each line is a separate command. A project can change it, or clear it to run
        nothing, in its Project Settings.
      </p>
      <Textarea
        id="default-setup-script"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        placeholder={'pnpm install'}
        rows={4}
        className="font-mono text-sm resize-y"
        data-testid="default-setup-script-input"
      />
      <div className="flex justify-end">
        <Button
          size="sm"
          onClick={() => void handleSave()}
          disabled={!dirty}
          data-testid="default-setup-script-save"
        >
          Save
        </Button>
      </div>
    </div>
  )
}

export function SettingsGeneral(): React.JSX.Element {
  const { setTheme } = useThemeStore()
  const {
    autoStartSession,
    autoPullBeforeWorktree,
    autoPullOnTicketMove,
    autoConfigurePullStrategy,
    pulledChangesDisplay: storedPulledChangesDisplay,
    warnBeforeQuitting,
    boardMode,
    followUpTriggerColumn,
    automaticallyCreateTicket,
    showMergedColumn,
    nestDocumentRunTickets,
    sortNeedsAnswerFirst,
    cleanFinishedTicketWorktrees,
    boardAssistantEnabled,
    vimModeEnabled,
    ticketAutocompleteEnabled,
    keepAwakeEnabled,
    mergeConflictMode,
    tipsEnabled,
    breedType,
    showModelIcons,
    showAgentsBoard,
    showActivityFilter,
    showRevealWorkspace,
    showNotificationsInbox,
    showAutomations,
    showRecentProjects,
    ticketKeyDisplay,
    effortBorderDisplay: storedEffortBorderDisplay,
    showModelProvider,
    usageIndicatorMode,
    usageIndicatorProviders,
    ignoreFableForAutoSwitch,
    defaultAgentSdk,
    availableAgentSdks,
    stripAtMentions,
    updateSetting,
    resetToDefaults,
    setActiveSection
  } = useSettingsStore()
  const { resetToDefaults: resetShortcuts } = useShortcutStore()
  const effortBorderDisplay = normalizeEffortBorderDisplay(storedEffortBorderDisplay)
  const pulledChangesDisplay = normalizePulledChangesDisplay(storedPulledChangesDisplay)
  const effortBorderLevels = effortBorderLegend(effortBorderDisplay)
  // The legend marks the build-mode default; a ticket is compared with its own mode's default.
  const defaultEffort = useSettingsStore((s) => resolveDefaultEffort(s))
  // Org "Force board mode" policy overrides auto-start (off) and auto-pin
  // (Root branch); both controls are locked while it is active.
  const forceBoardMode = useSettingsStore(isForceBoardMode)
  const autoPinMode = useSettingsStore(resolveAutoPinMode)

  const handleResetAll = (): void => {
    resetToDefaults()
    resetShortcuts()
    setTheme(DEFAULT_THEME_ID)
    toast.success('All settings reset to defaults')
  }

  const toggleProvider = (provider: UsageProvider): void => {
    const current = usageIndicatorProviders
    const updated = current.includes(provider)
      ? current.filter((p) => p !== provider)
      : [...current, provider]
    updateSetting('usageIndicatorProviders', updated)
  }

  const opencodeAvailable = isAgentSdkAvailable('opencode', availableAgentSdks)
  const claudeAvailable = isAgentSdkAvailable('claude-code', availableAgentSdks)
  const claudeCliAvailable = isAgentSdkAvailable('claude-code-cli', availableAgentSdks)
  const codexAvailable = isAgentSdkAvailable('codex', availableAgentSdks)
  const codexCliAvailable = isAgentSdkAvailable('codex-cli', availableAgentSdks)

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-base font-medium mb-1">General</h3>
        <p className="text-sm text-muted-foreground">Basic application settings</p>
      </div>

      {/* Dev folder: draws nothing until the server answered with one */}
      <SettingsDevFolder />

      {/* Warn before quitting */}
      <div className="flex items-center justify-between gap-4">
        <div>
          <label className="text-sm font-medium">Warn before quitting (⌘Q)</label>
          <p className="text-xs text-muted-foreground">
            Show a confirmation when you press ⌘Q. Press ⌘Q a second time within 2 seconds to quit.
          </p>
        </div>
        <button
          role="switch"
          aria-checked={warnBeforeQuitting}
          onClick={() => updateSetting('warnBeforeQuitting', !warnBeforeQuitting)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            warnBeforeQuitting ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="warn-before-quitting-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              warnBeforeQuitting ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      {/* Auto-start session */}
      <div className="flex items-center justify-between">
        <div>
          <label className="text-sm font-medium">Auto-start session</label>
          <p className="text-xs text-muted-foreground">
            {forceBoardMode
              ? 'Disabled by your organization (Force board mode)'
              : 'Automatically create a session when selecting a worktree with none'}
          </p>
        </div>
        <button
          role="switch"
          aria-checked={forceBoardMode ? false : autoStartSession}
          disabled={forceBoardMode}
          onClick={() => updateSetting('autoStartSession', !autoStartSession)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent transition-colors',
            forceBoardMode
              ? 'bg-muted cursor-not-allowed opacity-50'
              : autoStartSession
                ? 'bg-primary cursor-pointer'
                : 'bg-muted cursor-pointer'
          )}
          data-testid="auto-start-session-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              !forceBoardMode && autoStartSession ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      {/* Auto-pull before worktree creation */}
      <div className="flex items-center justify-between">
        <div>
          <label className="text-sm font-medium">Auto-pull before worktree creation</label>
          <p className="text-xs text-muted-foreground">
            Automatically pull from origin before creating worktrees to ensure they're up-to-date
          </p>
        </div>
        <button
          role="switch"
          aria-checked={autoPullBeforeWorktree}
          onClick={() => updateSetting('autoPullBeforeWorktree', !autoPullBeforeWorktree)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            autoPullBeforeWorktree ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="auto-pull-before-worktree-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              autoPullBeforeWorktree ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      <DefaultSetupScriptSetting />

      {/* Pull the base branch before a ticket moves to Done/Merged */}
      <div className="flex items-center justify-between gap-4">
        <div>
          <label className="text-sm font-medium">Pull before moving tickets</label>
          <p className="text-xs text-muted-foreground">
            Pull the latest base branch from origin before a ticket moved to Done or Merged is
            checked for work to merge, so a branch already merged on the remote is not merged
            again. At most once a minute per project, however many tickets move.
          </p>
        </div>
        <button
          role="switch"
          aria-checked={autoPullOnTicketMove}
          onClick={() => updateSetting('autoPullOnTicketMove', !autoPullOnTicketMove)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            autoPullOnTicketMove ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="auto-pull-on-ticket-move-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              autoPullOnTicketMove ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      {/* Set a missing pull strategy without asking ("Remember my choice" of the pull dialog) */}
      <div className="flex items-center justify-between gap-4">
        <div>
          <label className="text-sm font-medium">Set up pulling automatically</label>
          <p className="text-xs text-muted-foreground">
            When a pull is refused because a repository has not been told how to combine
            diverged branches, run <code className="font-mono">git config pull.rebase false</code>{' '}
            there and pull again without asking.
          </p>
        </div>
        <button
          role="switch"
          aria-checked={autoConfigurePullStrategy}
          onClick={() => updateSetting('autoConfigurePullStrategy', !autoConfigurePullStrategy)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            autoConfigurePullStrategy ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="auto-configure-pull-strategy-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              autoConfigurePullStrategy ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      {/* What the Changes panel shows of the files a pull brought in */}
      <div className="space-y-2">
        <label className="text-sm font-medium">After a pull</label>
        <p className="text-xs text-muted-foreground">
          List the files a pull changed, with their added and removed lines, at the top of the
          Changes panel. For 10 seconds, after which one line with the totals stays there to
          open the list again; until you dismiss it; or not at all, with only the toast to say
          the pull worked.
        </p>
        <div className="flex gap-2" role="radiogroup" data-testid="pulled-changes-display">
          {PULLED_CHANGES_DISPLAY_OPTIONS.map((option) => {
            const selected = pulledChangesDisplay === option.value
            return (
              <button
                key={option.value}
                role="radio"
                aria-checked={selected}
                onClick={() => updateSetting('pulledChangesDisplay', option.value)}
                className={cn(
                  'px-3 py-1.5 rounded-md text-[13px] border transition-colors',
                  selected
                    ? 'bg-primary text-primary-foreground border-primary'
                    : 'bg-muted/50 text-muted-foreground border-border hover:bg-accent/50'
                )}
                data-testid={option.testId}
              >
                {option.label}
              </button>
            )
          })}
        </div>
      </div>

      {/* Board Mode */}
      <div className="space-y-2">
        <label className="text-sm font-medium">Board Mode</label>
        <p className="text-xs text-muted-foreground">Choose how the Kanban board is accessed.</p>
        <div className="flex gap-2">
          <button
            onClick={() => updateSetting('boardMode', 'toggle')}
            className={cn(
              'px-3 py-1.5 rounded-md text-[13px] border transition-colors',
              boardMode === 'toggle'
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-muted/50 text-muted-foreground border-border hover:bg-accent/50'
            )}
            data-testid="board-mode-toggle"
          >
            Toggle
          </button>
          <button
            onClick={() => updateSetting('boardMode', 'sticky-tab')}
            className={cn(
              'px-3 py-1.5 rounded-md text-[13px] border transition-colors',
              boardMode === 'sticky-tab'
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-muted/50 text-muted-foreground border-border hover:bg-accent/50'
            )}
            data-testid="board-mode-sticky-tab"
          >
            Sticky Tab
          </button>
        </div>
      </div>

      {/* Follow-up ticket trigger */}
      <div className="space-y-2">
        <label className="text-sm font-medium">Follow-up Ticket Trigger</label>
        <p className="text-xs text-muted-foreground">
          When should blocked tickets auto-launch? When all blockers reach this column.
        </p>
        <div className="flex gap-2">
          <button
            onClick={() => updateSetting('followUpTriggerColumn', 'review')}
            className={cn(
              'px-3 py-1.5 rounded-md text-[13px] border transition-colors',
              followUpTriggerColumn === 'review'
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-muted/50 text-muted-foreground border-border hover:bg-accent/50'
            )}
            data-testid="follow-up-trigger-review"
          >
            Review
          </button>
          <button
            onClick={() => updateSetting('followUpTriggerColumn', 'done')}
            className={cn(
              'px-3 py-1.5 rounded-md text-[13px] border transition-colors',
              followUpTriggerColumn === 'done'
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-muted/50 text-muted-foreground border-border hover:bg-accent/50'
            )}
            data-testid="follow-up-trigger-done"
          >
            Done
          </button>
        </div>
      </div>

      {/* Auto-pin project on board prompts */}
      <div className="space-y-2">
        <label className="text-sm font-medium">Auto-pin project on board prompts</label>
        <p className="text-xs text-muted-foreground">
          {forceBoardMode
            ? 'Set to Root branch by your organization (Force board mode)'
            : 'When a prompt is sent for a ticket (a fresh one from the board, or a follow-up that puts the ticket back in progress), automatically pin the project so its tickets appear on the pinned board. Root branch pins the base worktree; Current branch pins the worktree the session was sent on.'}
        </p>
        <div className="flex gap-2" role="radiogroup" data-testid="auto-pin-mode">
          {AUTO_PIN_MODE_OPTIONS.map((option) => {
            const selected = autoPinMode === option.value
            return (
              <button
                key={option.value}
                role="radio"
                aria-checked={selected}
                disabled={forceBoardMode}
                onClick={() => updateSetting('autoPinOnBoardPrompt', option.value)}
                className={cn(
                  'px-3 py-1.5 rounded-md text-[13px] border transition-colors',
                  selected
                    ? 'bg-primary text-primary-foreground border-primary'
                    : 'bg-muted/50 text-muted-foreground border-border hover:bg-accent/50',
                  forceBoardMode && 'cursor-not-allowed opacity-50'
                )}
                data-testid={option.testId}
              >
                {option.label}
              </button>
            )
          })}
        </div>
      </div>

      {/* Automatically create ticket */}
      <div className="flex items-center justify-between gap-4">
        <div>
          <label className="text-sm font-medium">Automatically create ticket</label>
          <p className="text-xs text-muted-foreground">
            When you send the first message in a session you started yourself, create a ticket in
            that project (using the first words of your prompt as the title) and keep its title in
            sync as the session is renamed.
          </p>
        </div>
        <button
          role="switch"
          aria-checked={automaticallyCreateTicket}
          onClick={() => updateSetting('automaticallyCreateTicket', !automaticallyCreateTicket)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            automaticallyCreateTicket ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="automatically-create-ticket-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              automaticallyCreateTicket ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      {/* Merged column */}
      <div className="flex items-center justify-between gap-4">
        <div>
          <label className="text-sm font-medium">Merged column</label>
          <p className="text-xs text-muted-foreground">
            Show a Merged column on the board between Review and Done. Dragging a ticket there
            prompts to merge its branch, so merged-but-unverified work can wait before moving to
            Done.
          </p>
        </div>
        <button
          role="switch"
          aria-checked={showMergedColumn}
          onClick={() => updateSetting('showMergedColumn', !showMergedColumn)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            showMergedColumn ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="show-merged-column-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              showMergedColumn ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      {/* Tickets that wait on an answer, first in a sorted In Progress column */}
      <div className="flex items-center justify-between gap-4">
        <div>
          <label className="text-sm font-medium">Sort order</label>
          <p className="text-xs text-muted-foreground">
            When In Progress is sorted, show the tickets that need an answer from you first,
            above everything else, orchestrators included. A ticket goes back to its usual
            place once it no longer needs one.
          </p>
        </div>
        <button
          role="switch"
          aria-checked={sortNeedsAnswerFirst}
          onClick={() => updateSetting('sortNeedsAnswerFirst', !sortNeedsAnswerFirst)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            sortNeedsAnswerFirst ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="sort-needs-answer-first-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              sortNeedsAnswerFirst ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      {/* Document run tickets folded into the run's card */}
      <div className="flex items-center justify-between gap-4">
        <div>
          <label className="text-sm font-medium">Group document run tickets</label>
          <p className="text-xs text-muted-foreground">
            Show the tickets of an Implement document run inside the run&apos;s card, as a
            collapsible list of small rows, instead of as separate cards in each column.
          </p>
        </div>
        <button
          role="switch"
          aria-checked={nestDocumentRunTickets}
          onClick={() => updateSetting('nestDocumentRunTickets', !nestDocumentRunTickets)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            nestDocumentRunTickets ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="nest-document-run-tickets-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              nestDocumentRunTickets ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      {/* Worktrees of tickets an orchestrator is finished with */}
      <div className="flex items-center justify-between gap-4">
        <div>
          <label className="text-sm font-medium">Clean up finished orchestrator tickets</label>
          <p className="text-xs text-muted-foreground">
            Once an orchestrator is finished with a ticket (merged, the document updated, sitting
            in Merged), remove everything git does not track from its worktree: dependencies,
            build output and other temporary files. Env files are kept. It happens once per
            ticket, so what you rebuild there afterwards stays until the worktree is archived.
          </p>
        </div>
        <button
          role="switch"
          aria-checked={cleanFinishedTicketWorktrees}
          onClick={() =>
            updateSetting('cleanFinishedTicketWorktrees', !cleanFinishedTicketWorktrees)
          }
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            cleanFinishedTicketWorktrees ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="clean-finished-ticket-worktrees-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              cleanFinishedTicketWorktrees ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      {/* Board Assistant */}
      <div className="flex items-center justify-between gap-4">
        <div>
          <label className="text-sm font-medium">Board Assistant</label>
          <p className="text-xs text-muted-foreground">
            Show the Board Assistant button in the corner of a project&apos;s board, and
            &quot;New Board Assistant&quot; in the new-session menu. It opens a chat that drafts
            tickets for the board from what you ask.
          </p>
        </div>
        <button
          role="switch"
          aria-checked={boardAssistantEnabled}
          onClick={() => updateSetting('boardAssistantEnabled', !boardAssistantEnabled)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            boardAssistantEnabled ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="board-assistant-enabled-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              boardAssistantEnabled ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      {/* Vim mode */}
      <div className="flex items-center justify-between">
        <div>
          <label className="text-sm font-medium">Vim mode</label>
          <p className="text-xs text-muted-foreground">
            Enable vim-style keyboard navigation with hints, hjkl scrolling, and mode switching
          </p>
        </div>
        <button
          role="switch"
          aria-checked={vimModeEnabled}
          onClick={() => updateSetting('vimModeEnabled', !vimModeEnabled)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            vimModeEnabled ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="vim-mode-enabled-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              vimModeEnabled ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      {/* Ticket autocomplete */}
      <div className="flex items-center justify-between">
        <div>
          <label className="text-sm font-medium">Ticket autocomplete</label>
          <p className="text-xs text-muted-foreground">
            Suggest the rest of what you are typing in ticket descriptions, learned on this computer
            from your own past tickets. Tab accepts, Shift+Tab accepts one word, Esc dismisses. Tab
            never leaves the description field while this is on
          </p>
        </div>
        <button
          role="switch"
          aria-checked={ticketAutocompleteEnabled}
          onClick={() => updateSetting('ticketAutocompleteEnabled', !ticketAutocompleteEnabled)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            ticketAutocompleteEnabled ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="ticket-autocomplete-enabled-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              ticketAutocompleteEnabled ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      {/* Keep computer awake during sessions */}
      <div className="flex items-center justify-between">
        <div>
          <label className="text-sm font-medium">Keep computer awake during sessions</label>
          <p className="text-xs text-muted-foreground">
            Prevent your computer from sleeping while any worktree has an AI session actively
            running.
          </p>
        </div>
        <button
          role="switch"
          aria-checked={keepAwakeEnabled}
          onClick={() => updateSetting('keepAwakeEnabled', !keepAwakeEnabled)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            keepAwakeEnabled ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="keep-awake-enabled-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              keepAwakeEnabled ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      {/* Merge conflict mode */}
      <div className="space-y-2">
        <label className="text-sm font-medium">Merge conflict mode</label>
        <p className="text-xs text-muted-foreground">
          Choose which mode to use when fixing merge conflicts with AI
        </p>
        <div className="flex gap-2">
          <button
            onClick={() => updateSetting('mergeConflictMode', 'build')}
            className={cn(
              'px-3 py-1.5 rounded-md text-[13px] border transition-colors',
              mergeConflictMode === 'build'
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-muted/50 text-muted-foreground border-border hover:bg-accent/50'
            )}
            data-testid="merge-conflict-mode-build"
          >
            Build
          </button>
          <button
            onClick={() => updateSetting('mergeConflictMode', 'plan')}
            className={cn(
              'px-3 py-1.5 rounded-md text-[13px] border transition-colors',
              mergeConflictMode === 'plan'
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-muted/50 text-muted-foreground border-border hover:bg-accent/50'
            )}
            data-testid="merge-conflict-mode-plan"
          >
            Plan
          </button>
          <button
            onClick={() => updateSetting('mergeConflictMode', 'always-ask')}
            className={cn(
              'px-3 py-1.5 rounded-md text-[13px] border transition-colors',
              mergeConflictMode === 'always-ask'
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-muted/50 text-muted-foreground border-border hover:bg-accent/50'
            )}
            data-testid="merge-conflict-mode-always-ask"
          >
            Always Ask
          </button>
        </div>
      </div>

      {/* Tips */}
      <div className="flex items-center justify-between">
        <div>
          <label className="text-sm font-medium">Show tips</label>
          <p className="text-xs text-muted-foreground">
            Show helpful tips when discovering new features
          </p>
        </div>
        <button
          role="switch"
          aria-checked={tipsEnabled}
          onClick={() => updateSetting('tipsEnabled', !tipsEnabled)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            tipsEnabled ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="tips-enabled-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              tipsEnabled ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      {/* Recent projects in the sidebar */}
      <div className="flex items-center justify-between">
        <div>
          <label className="text-sm font-medium">Recent projects</label>
          <p className="text-xs text-muted-foreground">
            Show the Recent section with your most recently opened projects at the top of the
            sidebar
          </p>
        </div>
        <button
          role="switch"
          aria-checked={showRecentProjects}
          onClick={() => updateSetting('showRecentProjects', !showRecentProjects)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            showRecentProjects ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="show-recent-projects-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              showRecentProjects ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      {/* Model icons */}
      <div className="flex items-center justify-between">
        <div>
          <label className="text-sm font-medium">Model icons</label>
          <p className="text-xs text-muted-foreground">
            Show the model icon (Claude, OpenAI) next to the worktree status and on kanban tickets
          </p>
        </div>
        <button
          role="switch"
          aria-checked={showModelIcons}
          onClick={() => updateSetting('showModelIcons', !showModelIcons)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            showModelIcons ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="show-model-icons-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              showModelIcons ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      {/* Sidebar extras */}
      <div className="flex items-center justify-between">
        <div>
          <label className="text-sm font-medium">Agents board</label>
          <p className="text-xs text-muted-foreground">
            Show Agents in the sidebar: every agent across projects, grouped by running, needs you and done
          </p>
        </div>
        <button
          role="switch"
          aria-checked={showAgentsBoard}
          onClick={() => updateSetting('showAgentsBoard', !showAgentsBoard)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            showAgentsBoard ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="show-agents-board-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              showAgentsBoard ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      <div className="flex items-center justify-between">
        <div>
          <label className="text-sm font-medium">Activity filter</label>
          <p className="text-xs text-muted-foreground">
            Show a button in the sidebar header that filters worktrees by what their agent is doing
          </p>
        </div>
        <button
          role="switch"
          aria-checked={showActivityFilter}
          onClick={() => updateSetting('showActivityFilter', !showActivityFilter)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            showActivityFilter ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="show-activity-filter-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              showActivityFilter ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      <div className="flex items-center justify-between">
        <div>
          <label className="text-sm font-medium">Reveal active workspace</label>
          <p className="text-xs text-muted-foreground">
            Show a button in the sidebar header (and enable ⌘⇧H) that scrolls to the active worktree and highlights it
          </p>
        </div>
        <button
          role="switch"
          aria-checked={showRevealWorkspace}
          onClick={() => updateSetting('showRevealWorkspace', !showRevealWorkspace)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            showRevealWorkspace ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="show-reveal-workspace-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              showRevealWorkspace ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      <div className="flex items-center justify-between">
        <div>
          <label className="text-sm font-medium">Notifications inbox</label>
          <p className="text-xs text-muted-foreground">
            Show a bell in the header that keeps a list of agent events (finished, question,
            permission, plan ready)
          </p>
        </div>
        <button
          role="switch"
          aria-checked={showNotificationsInbox}
          onClick={() => updateSetting('showNotificationsInbox', !showNotificationsInbox)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            showNotificationsInbox ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="show-notifications-inbox-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              showNotificationsInbox ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      <div className="flex items-center justify-between">
        <div>
          <label className="text-sm font-medium">Automations</label>
          <p className="text-xs text-muted-foreground">
            Show the Automations page in the sidebar and run scheduled agent prompts while Hive is
            open
          </p>
        </div>
        <button
          role="switch"
          aria-checked={showAutomations}
          onClick={() => updateSetting('showAutomations', !showAutomations)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            showAutomations ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="show-automations-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              showAutomations ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      {/* Effort border */}
      <div className="space-y-2">
        <label className="text-sm font-medium">Effort border</label>
        <p className="text-xs text-muted-foreground">
          The model badge on tickets gets a border coloured by the effort level the ticket was
          launched with. A ticket launched at your default model&apos;s effort, or with no effort
          level recorded, keeps the plain border.
        </p>
        <div className="flex gap-2" role="radiogroup" data-testid="effort-border-display">
          {EFFORT_BORDER_DISPLAY_OPTIONS.map((option) => {
            const selected = effortBorderDisplay === option.value
            return (
              <button
                key={option.value}
                role="radio"
                aria-checked={selected}
                onClick={() => updateSetting('effortBorderDisplay', option.value)}
                className={cn(
                  'px-3 py-1.5 rounded-md text-[13px] border transition-colors',
                  selected
                    ? 'bg-primary text-primary-foreground border-primary'
                    : 'bg-muted/50 text-muted-foreground border-border hover:bg-accent/50'
                )}
                data-testid={option.testId}
              >
                {option.label}
              </button>
            )
          })}
        </div>
        {effortBorderLevels.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5" data-testid="effort-border-legend">
            {effortBorderLevels.map((level) => {
              // The default model's effort gets no border on tickets, so its pill has none.
              const isDefault = isDefaultEffort(level.variant, defaultEffort)
              return (
                <span
                  key={level.variant}
                  className={cn(
                    ticketPillClass,
                    'font-mono text-[9px]',
                    !isDefault && level.className
                  )}
                  data-testid={`effort-border-legend-${level.variant}`}
                >
                  {isDefault ? `${level.label} (default)` : level.label}
                </span>
              )
            })}
          </div>
        )}
      </div>

      {/* Ticket keys */}
      <div className="space-y-2">
        <label className="text-sm font-medium">Ticket IDs</label>
        <p className="text-xs text-muted-foreground">
          Show the ticket ID (TD-12) on kanban cards and in ticket dialogs. Orchestrator tickets
          only shows the ID of Implement-document runs; each of a run&rsquo;s tickets then shows
          the run&rsquo;s ID it belongs to instead of its own.
        </p>
        <div className="flex gap-2" role="radiogroup" data-testid="ticket-key-display">
          {TICKET_KEY_DISPLAY_OPTIONS.map((option) => {
            const selected = ticketKeyDisplay === option.value
            return (
              <button
                key={option.value}
                role="radio"
                aria-checked={selected}
                onClick={() => updateSetting('ticketKeyDisplay', option.value)}
                className={cn(
                  'px-3 py-1.5 rounded-md text-[13px] border transition-colors',
                  selected
                    ? 'bg-primary text-primary-foreground border-primary'
                    : 'bg-muted/50 text-muted-foreground border-border hover:bg-accent/50'
                )}
                data-testid={option.testId}
              >
                {option.label}
              </button>
            )
          })}
        </div>
      </div>

      {/* Show model provider */}
      <div className="flex items-center justify-between">
        <div>
          <label className="text-sm font-medium">Show model provider</label>
          <p className="text-xs text-muted-foreground">
            Display the provider name (e.g. ANTHROPIC) next to the model in the selector pill
          </p>
        </div>
        <button
          role="switch"
          aria-checked={showModelProvider}
          onClick={() => updateSetting('showModelProvider', !showModelProvider)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            showModelProvider ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="show-model-provider-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              showModelProvider ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      {/* Usage indicator */}
      <div className="space-y-2">
        <label className="text-sm font-medium">Usage indicator</label>
        <p className="text-xs text-muted-foreground">
          Choose how usage is displayed. Current agent auto-detects from the active session.
          Specific providers lets you pin which usage bars always show.
        </p>
        <div className="flex gap-2">
          <button
            onClick={() => updateSetting('usageIndicatorMode', 'current-agent')}
            className={cn(
              'px-3 py-1.5 rounded-md text-[13px] border transition-colors',
              usageIndicatorMode === 'current-agent'
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-muted/50 text-muted-foreground border-border hover:bg-accent/50'
            )}
            data-testid="usage-indicator-mode-current-agent"
          >
            Current agent
          </button>
          <button
            onClick={() => updateSetting('usageIndicatorMode', 'specific-providers')}
            className={cn(
              'px-3 py-1.5 rounded-md text-[13px] border transition-colors',
              usageIndicatorMode === 'specific-providers'
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-muted/50 text-muted-foreground border-border hover:bg-accent/50'
            )}
            data-testid="usage-indicator-mode-specific-providers"
          >
            Specific providers
          </button>
        </div>
        {usageIndicatorMode === 'specific-providers' && (
          <div className="ml-2 mt-2 space-y-2">
            <button
              role="checkbox"
              aria-checked={usageIndicatorProviders.includes('anthropic')}
              onClick={() => toggleProvider('anthropic')}
              className={cn(
                'flex items-center gap-2 px-3 py-1.5 rounded-md text-[13px] border transition-colors w-full',
                usageIndicatorProviders.includes('anthropic')
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'bg-muted/50 text-muted-foreground border-border hover:bg-accent/50'
              )}
              data-testid="usage-provider-anthropic"
            >
              <img src={claudeIcon} alt="Claude" className="h-3.5 w-3.5" />
              Claude
            </button>
            <button
              role="checkbox"
              aria-checked={usageIndicatorProviders.includes('openai')}
              onClick={() => toggleProvider('openai')}
              className={cn(
                'flex items-center gap-2 px-3 py-1.5 rounded-md text-[13px] border transition-colors w-full',
                usageIndicatorProviders.includes('openai')
                  ? 'bg-primary text-primary-foreground border-primary'
                  : 'bg-muted/50 text-muted-foreground border-border hover:bg-accent/50'
              )}
              data-testid="usage-provider-openai"
            >
              <img src={openaiIcon} alt="OpenAI" className="h-3.5 w-3.5" />
              OpenAI
            </button>
            {usageIndicatorProviders.length === 0 && (
              <p className="text-xs text-muted-foreground/70 italic">
                Select at least one provider, or switch to Current agent mode.
              </p>
            )}
          </div>
        )}
        <p className="mt-4 border-t border-border/60 pt-4 text-xs text-muted-foreground">
          Accounts have moved to{' '}
          <button
            type="button"
            onClick={() => setActiveSection('accounts')}
            className="text-foreground underline underline-offset-2 hover:text-foreground/80"
            data-testid="accounts-moved-link"
          >
            Settings → Accounts
          </button>
        </p>
      </div>

      {/* Ignore Fable usage for auto-switch */}
      <div className="flex items-center justify-between">
        <div>
          <label className="text-sm font-medium">Ignore Fable usage for auto-switch</label>
          <p className="text-xs text-muted-foreground">
            Auto-switch disregards the Fable window when deciding when and where to switch, and the
            Fable bar is hidden from the sidebar (it still shows in the usage popover)
          </p>
        </div>
        <button
          role="switch"
          aria-checked={ignoreFableForAutoSwitch}
          onClick={() => updateSetting('ignoreFableForAutoSwitch', !ignoreFableForAutoSwitch)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            ignoreFableForAutoSwitch ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="ignore-fable-for-auto-switch-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              ignoreFableForAutoSwitch ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      {/* Default Agent SDK */}
      <div className="space-y-2">
        <label className="text-sm font-medium">AI Provider</label>
        <p className="text-xs text-muted-foreground">
          Choose which AI coding agent to use for new sessions. Existing sessions keep their
          original provider.
        </p>
        <div className="flex gap-2">
          <button
            onClick={() => updateSetting('defaultAgentSdk', 'opencode')}
            disabled={!opencodeAvailable}
            className={cn(
              'px-3 py-1.5 rounded-md text-[13px] border transition-colors disabled:opacity-50 disabled:cursor-not-allowed',
              defaultAgentSdk === 'opencode'
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-muted/50 text-muted-foreground border-border hover:bg-accent/50'
            )}
            data-testid="agent-sdk-opencode"
            title={!opencodeAvailable ? 'OpenCode is not currently available' : undefined}
          >
            OpenCode
          </button>
          <button
            onClick={() => updateSetting('defaultAgentSdk', 'claude-code')}
            disabled={!claudeAvailable}
            className={cn(
              'px-3 py-1.5 rounded-md text-[13px] border transition-colors disabled:opacity-50 disabled:cursor-not-allowed',
              defaultAgentSdk === 'claude-code'
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-muted/50 text-muted-foreground border-border hover:bg-accent/50'
            )}
            data-testid="agent-sdk-claude-code"
            title={!claudeAvailable ? 'Claude Code is not currently available' : undefined}
          >
            Claude Code
          </button>
          <button
            onClick={() => updateSetting('defaultAgentSdk', 'codex')}
            disabled={!codexAvailable}
            className={cn(
              'px-3 py-1.5 rounded-md text-[13px] border transition-colors disabled:opacity-50 disabled:cursor-not-allowed',
              defaultAgentSdk === 'codex'
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-muted/50 text-muted-foreground border-border hover:bg-accent/50'
            )}
            data-testid="agent-sdk-codex"
            title={!codexAvailable ? 'Codex is not currently available' : undefined}
          >
            Codex
          </button>
          <button
            onClick={() => updateSetting('defaultAgentSdk', 'terminal')}
            className={cn(
              'px-3 py-1.5 rounded-md text-[13px] border transition-colors',
              defaultAgentSdk === 'terminal'
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-muted/50 text-muted-foreground border-border hover:bg-accent/50'
            )}
            data-testid="agent-sdk-terminal"
          >
            Terminal
          </button>
          <button
            onClick={() => updateSetting('defaultAgentSdk', 'claude-code-cli')}
            disabled={!claudeCliAvailable}
            className={cn(
              'px-3 py-1.5 rounded-md text-[13px] border transition-colors disabled:opacity-50 disabled:cursor-not-allowed',
              defaultAgentSdk === 'claude-code-cli'
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-muted/50 text-muted-foreground border-border hover:bg-accent/50'
            )}
            data-testid="agent-sdk-claude-code-cli"
            title={!claudeCliAvailable ? 'Claude Code CLI is not currently available' : undefined}
          >
            Claude Code (CLI)
          </button>
          <button
            onClick={() => updateSetting('defaultAgentSdk', 'codex-cli')}
            disabled={!codexCliAvailable}
            className={cn(
              'px-3 py-1.5 rounded-md text-[13px] border transition-colors disabled:opacity-50 disabled:cursor-not-allowed',
              defaultAgentSdk === 'codex-cli'
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-muted/50 text-muted-foreground border-border hover:bg-accent/50'
            )}
            data-testid="agent-sdk-codex-cli"
            title={!codexCliAvailable ? 'Codex CLI is not currently available' : undefined}
          >
            Codex (CLI)
          </button>
        </div>
        {availableAgentSdks &&
          (!opencodeAvailable ||
            !claudeAvailable ||
            !claudeCliAvailable ||
            !codexAvailable ||
            !codexCliAvailable) && (
            <p className="text-xs text-muted-foreground/70 italic">
              Unavailable providers are disabled until their CLI is installed and launchable from
              Hive.
            </p>
          )}
        {defaultAgentSdk === 'terminal' && (
          <p className="text-xs text-muted-foreground/70 italic">
            Opens a terminal window. Run any AI tool manually (claude, aider, cursor, etc.)
          </p>
        )}
      </div>

      {/* Strip @ from file mentions */}
      <div className="flex items-center justify-between">
        <div>
          <label className="text-sm font-medium">Strip @ from file mentions</label>
          <p className="text-xs text-muted-foreground">
            Remove the @ symbol from file references inserted via the file picker before sending
          </p>
        </div>
        <button
          role="switch"
          aria-checked={stripAtMentions}
          onClick={() => updateSetting('stripAtMentions', !stripAtMentions)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            stripAtMentions ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="strip-at-mentions-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              stripAtMentions ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      {/* Branch naming */}
      <div className="space-y-2">
        <label className="text-sm font-medium">Branch Naming</label>
        <p className="text-xs text-muted-foreground">
          Choose the naming theme for auto-generated worktree branches
        </p>
        <div className="flex gap-2">
          <button
            onClick={() => updateSetting('breedType', 'dogs')}
            className={cn(
              'px-3 py-1.5 rounded-md text-[13px] border transition-colors',
              breedType === 'dogs'
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-muted/50 text-muted-foreground border-border hover:bg-accent/50'
            )}
            data-testid="breed-type-dogs"
          >
            Dogs
          </button>
          <button
            onClick={() => updateSetting('breedType', 'cats')}
            className={cn(
              'px-3 py-1.5 rounded-md text-[13px] border transition-colors',
              breedType === 'cats'
                ? 'bg-primary text-primary-foreground border-primary'
                : 'bg-muted/50 text-muted-foreground border-border hover:bg-accent/50'
            )}
            data-testid="breed-type-cats"
          >
            Cats
          </button>
        </div>
      </div>

      {/* Reset to defaults */}
      <div className="pt-4 border-t">
        <Button
          variant="outline"
          size="sm"
          onClick={handleResetAll}
          className="text-destructive hover:text-destructive"
          data-testid="reset-all-settings"
        >
          <RotateCcw className="h-3.5 w-3.5 mr-1.5" />
          Reset All to Defaults
        </Button>
        <p className="text-xs text-muted-foreground mt-1">
          This will reset all settings, theme, and keyboard shortcuts to their defaults. The dev
          folder is kept.
        </p>
      </div>
    </div>
  )
}
