import { create } from 'zustand'
import { isTerminalBacked } from '@shared/types/agent-sdk'
import {
  normalizeAgentSdk,
  resolveModelForSdk as resolveSharedModelForSdk
} from '@shared/model-resolution'
import { persist, createJSONStorage } from 'zustand/middleware'
import {
  APP_SETTINGS_DB_KEY,
  DEFAULT_AUTO_SIGN_IN_SETTINGS,
  DEFAULT_REFRESH_SIGN_INS_THRESHOLD_HOURS,
  DEFAULT_HIVE_ENTERPRISE_SERVER_URL,
  sanitizeAutoSignInSettings
} from '@shared/types/settings'
import type { AutoSignInSettings, TeleportSettings } from '@shared/types/settings'
import type { TelegramConfig } from '@shared/types/telegram'
import type { UsageProvider } from '@shared/types/usage'
import type { PetSettings } from '@shared/types/pet'
import {
  DEFAULT_VOICE_SETTINGS,
  sanitizeVoiceSettings,
  type VoiceSettings
} from '@shared/types/voice'
import type { AgentSdk, HandoffAgentSdk } from '@shared/types/agent-sdk'
import type { CustomClaudeProvider } from '@shared/types/custom-provider'
import { sanitizeCustomProviders } from '@shared/types/custom-provider'
import type { ReviewPromptType } from '@/constants/reviewPrompts'
import { unwrapEnvelope } from '@/lib/ipc-envelope'
import { systemApi } from '@/api/system-api'
import { dbApi } from '@/api/db-api'
import { opencodeApi } from '@/api/opencode-api'
import { updaterApi } from '@/api/updater-api'
import { petApi } from '@/api/pet-api'
import { telegramApi } from '@/api/telegram-api'
import { settingsApi } from '@/api/settings-api'
import type { CustomProjectCommand } from '@/lib/custom-commands'
import type { FollowupShortcut } from '@/lib/followup-shortcuts'
import { validateCustomCommand } from '@/lib/custom-commands'
import { toast } from '@/lib/toast'
import type { NotificationSoundChoice } from '@/lib/notification-sounds'
import { DEFAULT_EFFORT_BORDER_DISPLAY } from '@/lib/effort-border'
import { DEFAULT_PULLED_CHANGES_DISPLAY } from '@/lib/pulled-changes'

// ==========================================
// Types
// ==========================================

export type EditorOption = 'vscode' | 'cursor' | 'sublime' | 'webstorm' | 'zed' | 'custom'
export type TerminalOption =
  | 'terminal'
  | 'iterm'
  | 'warp'
  | 'alacritty'
  | 'kitty'
  | 'ghostty'
  | 'cmux'
  | 'rex'
  | 'powershell'
  | 'cmd'
  | 'custom'
export type EmbeddedTerminalBackend = 'xterm' | 'ghostty'
export type TerminalPosition = 'sidebar' | 'bottom'
export type MergeConflictMode = 'build' | 'plan' | 'always-ask'
export type FollowUpTriggerColumn = 'review' | 'done'
/**
 * What a board prompt auto-pins so the project's tickets show on the pinned
 * board: nothing, the project's root/base worktree (or base connection
 * instance), or the worktree/instance the session was actually sent on.
 */
export type AutoPinMode = 'off' | 'root-branch' | 'current-branch'

/** When the Jira-like ticket key is shown. */
export type TicketKeyDisplay = 'always' | 'orchestrator' | 'never'

/** Which effort levels colour the border of a ticket's model badge (the default model's
 * effort never does). */
export type EffortBorderDisplay = 'none' | 'ultracode' | 'all'

/**
 * What the Changes panel shows of the files a pull brought in: nothing (the toast is all),
 * the list for ten seconds and then one line of totals, or the list until it is dismissed.
 */
export type PulledChangesDisplay = 'off' | 'auto-hide' | 'keep'
export const AUTO_PIN_MODES: readonly AutoPinMode[] = ['off', 'root-branch', 'current-branch']
export function isAutoPinMode(value: unknown): value is AutoPinMode {
  return (AUTO_PIN_MODES as readonly unknown[]).includes(value)
}
/** Pre-3-way boolean setting; migrated to `autoPinOnBoardPrompt` on load. */
const LEGACY_AUTO_PIN_KEY = 'autoPinBaseWorktreeOnBoardPrompt'

/**
 * Migrate a persisted settings blob from the legacy
 * `autoPinBaseWorktreeOnBoardPrompt` boolean to the 3-way `autoPinOnBoardPrompt`
 * mode. `true` meant "pin the project's root/base worktree" → 'root-branch';
 * `false` → 'off'. A user's explicit new-key choice always wins over the legacy
 * key, and an unrecognized new-key value is dropped so the default applies.
 * Pure: returns the input untouched when there is nothing to migrate.
 */
export function migrateLegacyAutoPinSetting<T extends Record<string, unknown>>(persisted: T): T {
  const hasLegacy = LEGACY_AUTO_PIN_KEY in persisted
  const hasNew = 'autoPinOnBoardPrompt' in persisted
  if (!hasLegacy && (!hasNew || isAutoPinMode(persisted.autoPinOnBoardPrompt))) return persisted

  const { [LEGACY_AUTO_PIN_KEY]: legacy, autoPinOnBoardPrompt, ...rest } = persisted
  const migrated: Record<string, unknown> = rest
  if (isAutoPinMode(autoPinOnBoardPrompt)) {
    migrated.autoPinOnBoardPrompt = autoPinOnBoardPrompt
  } else if (hasLegacy) {
    migrated.autoPinOnBoardPrompt = legacy === true ? 'root-branch' : 'off'
  }
  return migrated as T
}

// Re-exported from the shared single source of truth (see @shared/types/agent-sdk)
// so existing `import { AgentSdk } from '@/stores/useSettingsStore'` sites keep working.
export type { AgentSdk, HandoffAgentSdk }

export interface SelectedModel {
  agentSdk?: HandoffAgentSdk
  providerID: string
  modelID: string
  variant?: string
}

export interface ModeDefaultModels {
  build: SelectedModel | null
  plan: SelectedModel | null
  ask: SelectedModel | null
  review: SelectedModel | null
}

export type QuickActionType = 'cursor' | 'terminal' | 'copy-path' | 'finder'

export interface CommandFilterSettings {
  allowlist: string[]
  blocklist: string[]
  defaultBehavior: 'ask' | 'allow' | 'block'
  enabled: boolean
  enterToApprove: boolean
}

export interface AppSettings {
  // General
  autoStartSession: boolean
  autoPullBeforeWorktree: boolean
  /**
   * Setup script of every project that never had one of its own set (`setup_script` null).
   * A project whose script was cleared keeps running nothing. Empty: no default.
   */
  defaultSetupScript: string
  /**
   * Pull a project's base branch from origin before a ticket's move to Done/Merged checks its
   * branch against it (at most once a minute per base branch). Off: no such pull at all.
   */
  autoPullOnTicketMove: boolean
  /**
   * The "Pull latest from origin" switch of the New Connection dialog and of the "Go to
   * project" switcher (one switch, shown in both): pull each project's base branch from origin
   * before a new connection's worktrees are cut. Starts on; switched off in either place, it
   * stays off in both until it is switched back on. Not the "auto-pull before worktree"
   * setting, which is about a single new worktree.
   */
  pullBeforeConnection: boolean
  /**
   * The "Remember my choice" of the pull-setup dialog: when a pull is refused because the
   * repository has no pull strategy, run `git config pull.rebase false` there and pull again
   * without asking. Off: the dialog asks each time.
   */
  autoConfigurePullStrategy: boolean
  /** "After a pull": how the Changes panel shows what a pull brought in. */
  pulledChangesDisplay: PulledChangesDisplay
  warnBeforeQuitting: boolean
  breedType: 'dogs' | 'cats'
  vimModeEnabled: boolean
  /** Inline completions in ticket descriptions, learned locally from past tickets. */
  ticketAutocompleteEnabled: boolean
  keepAwakeEnabled: boolean
  taskListCollapsed: boolean
  goalStatusCollapsed: boolean
  mergeConflictMode: MergeConflictMode
  boardMode: 'toggle' | 'sticky-tab'
  followUpTriggerColumn: FollowUpTriggerColumn
  autoPinOnBoardPrompt: AutoPinMode
  /** Auto-create a kanban ticket on the first message of a manually-created session. */
  automaticallyCreateTicket: boolean
  /** Show the optional Merged column on the board between Review and Done. */
  showMergedColumn: boolean
  /**
   * Fold the tickets of an "Implement document" run into the run's card on the board (a
   * collapsible strip of compact rows) instead of laying each out as a card of its own.
   */
  nestDocumentRunTickets: boolean
  /**
   * "Sort order": in an In Progress column sorted by latest transition, list the tickets that
   * wait on an answer from the user first, above every other ticket (orchestrators included).
   * Off, the column is sorted by transition alone, orchestrators on top.
   */
  sortNeedsAnswerFirst: boolean
  /**
   * Once an orchestrator (a run made from a document or from board tickets) is finished with a
   * ticket — merged, the document updated, sitting in Merged — clean its worktree of what git
   * does not track (dependencies, build output; env files stay). Once per ticket.
   */
  cleanFinishedTicketWorktrees: boolean
  /**
   * The Board Assistant: its launcher in the board's corner and "New Board Assistant" in the
   * tab strip's menu. Off, neither is offered; an assistant tab that is already open stays
   * until it is closed.
   */
  boardAssistantEnabled: boolean

  // Editor
  defaultEditor: EditorOption
  customEditorCommand: string

  // Terminal
  defaultTerminal: TerminalOption
  customTerminalCommand: string
  embeddedTerminalBackend: EmbeddedTerminalBackend
  /**
   * Font size for every embedded terminal (bottom panel, sidebar, and the
   * xterm-based Claude/Codex CLI session views). Named for the Ghostty
   * backend it was added for; kept as-is so persisted values keep working.
   */
  ghosttyFontSize: number
  ghosttyPromotionDismissed: boolean
  terminalPosition: TerminalPosition

  // Model
  /**
   * Global default model. Stamped with the `agentSdk` it was picked for; it
   * only applies to that SDK (see `resolveModelForSdk`).
   */
  selectedModel: SelectedModel | null
  /**
   * Default model + effort per agent SDK (Settings › Models › Provider
   * Defaults). Whatever switches a session/ticket to an SDK — the ticket
   * modal's provider toggle, the handoff picker, the model selector's provider
   * pill — defaults to this SDK's entry.
   */
  selectedModelByProvider: Record<string, SelectedModel>
  defaultModels: ModeDefaultModels | null
  /** Model + effort used for PR title/description generation (null = follow defaultAgentSdk). */
  prContentModel: SelectedModel | null
  lastHandoffOverride: {
    agentSdk: HandoffAgentSdk
    customProviderId?: string | null
    providerID: string
    modelID: string
    variant?: string
  } | null

  // Quick Actions
  lastOpenAction: QuickActionType | null

  // Projects
  /** Root directory picked the last time a project was created via the plus button. */
  lastProjectDirectory: string | null

  // Favorites
  favoriteModels: string[] // Array of "providerID::modelID" keys

  // Chrome
  customChromeCommand: string // Custom chrome launch command, e.g. "open -a Chrome {url}"

  // Variant defaults per model
  modelVariantDefaults: Record<string, string> // "providerID::modelID" → variant

  // Model icons
  showModelIcons: boolean

  /** Sidebar extras, off unless turned on in Settings → General. */
  showAgentsBoard: boolean
  showActivityFilter: boolean
  showRevealWorkspace: boolean
  /** Bell in the header with an inbox of agent events; off unless turned on in Settings → General. */
  showNotificationsInbox: boolean
  /** Automations page and scheduler; off unless turned on in Settings → General. */
  showAutomations: boolean
  /** Play a sound when an agent finishes or needs you (independent of the inbox). */
  notificationSoundEnabled: boolean
  /** 0..1 */
  notificationSoundVolume: number
  /** Sound for "an agent finished". */
  notificationSoundDone: NotificationSoundChoice
  /** Sound for "an agent needs you" (question, permission, command approval, plan ready). */
  notificationSoundAttention: NotificationSoundChoice

  // Ticket keys (TD-12) on cards and in ticket dialogs: always, only on orchestrator
  // (Implement document) run tickets and their children, or never.
  ticketKeyDisplay: TicketKeyDisplay

  // The effort-coloured border of the model badge on tickets: off, only for ultracode
  // launches, or one colour per effort level. A launch at the default model's effort
  // always keeps the plain border.
  effortBorderDisplay: EffortBorderDisplay

  // Model provider
  showModelProvider: boolean

  /** Show the Recent section (recently opened projects) at the top of the sidebar. */
  showRecentProjects: boolean

  // Usage indicator
  usageIndicatorMode: 'current-agent' | 'specific-providers'
  usageIndicatorProviders: UsageProvider[]
  /** Leave the Fable window out of auto-switch decisions and the sidebar usage bars. */
  ignoreFableForAutoSwitch: boolean

  // Agent SDK
  defaultAgentSdk: AgentSdk

  // Custom claude-cli-based providers
  customProviders: CustomClaudeProvider[]

  // Setup
  initialSetupComplete: boolean

  // Chat
  stripAtMentions: boolean
  codexFastMode: boolean
  codexFastModeAccepted: boolean

  // Updates
  updateChannel: 'stable' | 'canary'
  skippedUpdateVersion: string | null

  // Command Filter
  commandFilter: CommandFilterSettings

  // Privacy
  telemetryEnabled: boolean

  // Hive Enterprise
  hiveEnterpriseServerUrl: string
  hiveAuthToken: string | null
  hiveLoggedInEmail: string | null
  hiveOrganizationId: string | null
  hiveOrganizationName: string | null
  hiveOrganizationStorePrompts: boolean
  hiveOrganizationRecordQuestions: boolean
  hiveOrganizationForceBoardMode: boolean
  hiveOrganizationMinAppVersion: string | null

  // Tips
  tipsEnabled: boolean

  // Telegram
  telegramConfig: TelegramConfig | null

  // Teleport
  teleport: TeleportSettings | null

  // Automated Claude sign-in (email + code typed for you, code fetched from a server)
  autoSignIn: AutoSignInSettings
  /**
   * Settings › Accounts › "Refresh sign-ins": a Claude account is offered for a fresh sign-in
   * when its sign-in ends in less than this many hours.
   */
  refreshSignInsThresholdHours: number

  // Pet
  pet: PetSettings

  // Voice dictation (hotkey → local speech model → paste)
  voice: VoiceSettings

  // Advanced
  environmentVariables: Array<{ key: string; value: string }>
  customProjectCommands: CustomProjectCommand[]

  // Diagnostics
  perfDiagnosticsEnabled: boolean
  /** Re-prompt a Claude CLI session whose turn died of a transient API error once the API answers again. */
  claudeCliAutoResumeAfterApiError: boolean
  /**
   * Settings › Advanced › "Live usage in Code Mode sessions". The main process reads it through
   * isClaudeDebugUsageEnabled (src/main/services/claude-api-proxy/claude-debug-usage-setting.ts),
   * where the HIVE_DISABLE_CLAUDE_DEBUG_USAGE kill switch overrides it.
   */
  claudeCodeModeLiveUsage: boolean
  codexJsonlLoggingEnabled: boolean
  codexJsonlResetPerSession: boolean
  /**
   * Header counter of the agent CLI processes the app has alive (HeaderSessionProfiler), sampled
   * from the OS on demand. Renderer-only: main and the server never read it.
   */
  sessionProfilerEnabled: boolean

  // Review
  reviewPromptType: ReviewPromptType
  /**
   * The prompt "Execute manual steps" starts from, when the user chose to keep an edit of it.
   * Null: the built-in one.
   */
  manualStepsPromptTemplate: string | null

  /**
   * Follow-up shortcuts: the saved prompts a ticket's review dialog offers as one-click buttons
   * (lib/followup-shortcuts.ts). The same list in every project. Read it through
   * `sanitizeFollowupShortcuts`: the blob may come from another build.
   */
  followupShortcuts: FollowupShortcut[]

  // Migration flags
  _boardModeMigratedToStickyTab?: boolean
}

const DEFAULT_SETTINGS: AppSettings = {
  autoStartSession: true,
  autoPullBeforeWorktree: true,
  defaultSetupScript: '',
  autoPullOnTicketMove: true,
  pullBeforeConnection: true,
  autoConfigurePullStrategy: false,
  pulledChangesDisplay: DEFAULT_PULLED_CHANGES_DISPLAY,
  warnBeforeQuitting: true,
  breedType: 'dogs',
  vimModeEnabled: false,
  ticketAutocompleteEnabled: true,
  keepAwakeEnabled: false,
  taskListCollapsed: false,
  goalStatusCollapsed: false,
  mergeConflictMode: 'always-ask',
  boardMode: 'sticky-tab',
  followUpTriggerColumn: 'done',
  autoPinOnBoardPrompt: 'off',
  automaticallyCreateTicket: false,
  showMergedColumn: false,
  nestDocumentRunTickets: false,
  sortNeedsAnswerFirst: true,
  cleanFinishedTicketWorktrees: true,
  boardAssistantEnabled: false,
  defaultEditor: 'vscode',
  customEditorCommand: '',
  defaultTerminal: 'terminal',
  customTerminalCommand: '',
  embeddedTerminalBackend: 'xterm',
  ghosttyFontSize: 14,
  ghosttyPromotionDismissed: false,
  terminalPosition: 'sidebar',
  selectedModel: null,
  selectedModelByProvider: {},
  defaultModels: null,
  prContentModel: null,
  lastHandoffOverride: null,
  lastOpenAction: null,
  lastProjectDirectory: null,
  favoriteModels: [],
  customChromeCommand: '',
  modelVariantDefaults: {},
  showModelIcons: false,
  showAgentsBoard: false,
  showActivityFilter: false,
  showRevealWorkspace: false,
  showNotificationsInbox: false,
  showAutomations: false,
  notificationSoundEnabled: false,
  notificationSoundVolume: 0.6,
  notificationSoundDone: 'chime',
  notificationSoundAttention: 'ping',
  ticketKeyDisplay: 'always',
  effortBorderDisplay: DEFAULT_EFFORT_BORDER_DISPLAY,
  showModelProvider: false,
  showRecentProjects: true,
  usageIndicatorMode: 'current-agent',
  usageIndicatorProviders: [],
  ignoreFableForAutoSwitch: false,
  defaultAgentSdk: 'opencode',
  customProviders: [],
  stripAtMentions: true,
  codexFastMode: false,
  codexFastModeAccepted: false,
  updateChannel: 'stable',
  skippedUpdateVersion: null,
  initialSetupComplete: false,
  commandFilter: {
    allowlist: ['edit: **', 'write: **'],
    blocklist: [
      'bash: rm -rf *',
      'bash: sudo rm *',
      'bash: sudo *',
      'edit: **/.env',
      'edit: **/*.key',
      'edit: **/credentials*',
      'write: **/.env',
      'write: **/*.key',
      'write: **/credentials*'
    ],
    defaultBehavior: 'ask',
    enabled: false,
    enterToApprove: false
  },
  telemetryEnabled: true,
  hiveEnterpriseServerUrl: DEFAULT_HIVE_ENTERPRISE_SERVER_URL,
  hiveAuthToken: null,
  hiveLoggedInEmail: null,
  hiveOrganizationId: null,
  hiveOrganizationName: null,
  hiveOrganizationStorePrompts: true,
  hiveOrganizationRecordQuestions: true,
  hiveOrganizationForceBoardMode: false,
  hiveOrganizationMinAppVersion: null,
  tipsEnabled: true,
  telegramConfig: null,
  teleport: null,
  autoSignIn: DEFAULT_AUTO_SIGN_IN_SETTINGS,
  refreshSignInsThresholdHours: DEFAULT_REFRESH_SIGN_INS_THRESHOLD_HOURS,
  pet: {
    enabled: false,
    petId: 'bee',
    size: 'M',
    opacity: 1,
    animationSpeedEnabled: false,
    animationSpeed: 5,
    hasHatched: false
  },
  voice: DEFAULT_VOICE_SETTINGS,
  environmentVariables: [],
  customProjectCommands: [],
  perfDiagnosticsEnabled: false,
  claudeCliAutoResumeAfterApiError: true,
  claudeCodeModeLiveUsage: true,
  codexJsonlLoggingEnabled: false,
  codexJsonlResetPerSession: true,
  sessionProfilerEnabled: false,
  reviewPromptType: 'standard',
  manualStepsPromptTemplate: null,
  followupShortcuts: [],
  _boardModeMigratedToStickyTab: false
}

interface SettingsState extends AppSettings {
  isOpen: boolean
  activeSection: string
  isLoading: boolean
  customCommandsFileMtime: number | null

  // Cached SDK availability (non-persisted, re-detected each launch)
  availableAgentSdks: { opencode: boolean; claude: boolean; codex: boolean } | null

  // Actions
  openSettings: (section?: string) => void
  closeSettings: () => void
  setActiveSection: (section: string) => void
  updateSetting: <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => Promise<void>
  updateSettings: (values: Partial<AppSettings>) => Promise<void>
  setTelegramConfig: (config: TelegramConfig | null) => void
  setSelectedModel: (
    model: SelectedModel | null,
    agentSdk?: AppSettings['defaultAgentSdk']
  ) => Promise<void>
  setSelectedModelForSdk: (
    agentSdk: AppSettings['defaultAgentSdk'],
    model: SelectedModel | null
  ) => Promise<void>
  setModeDefaultModel: (
    mode: 'build' | 'plan' | 'ask' | 'review',
    model: SelectedModel | null
  ) => Promise<void>
  getModelForMode: (
    mode: 'build' | 'plan' | 'super-plan' | 'super-build' | 'ask' | 'review'
  ) => SelectedModel | null
  setLastHandoffOverride: (value: AppSettings['lastHandoffOverride']) => void
  toggleFavoriteModel: (providerID: string, modelID: string) => void
  setModelVariantDefault: (providerID: string, modelID: string, variant: string) => void
  getModelVariantDefault: (providerID: string, modelID: string) => string | undefined
  resetToDefaults: () => void
  loadFromDatabase: () => Promise<void>
  detectAvailableAgentSdks: () => Promise<void>
  reloadCustomCommands: () => Promise<void>
}

async function saveToDatabase(settings: AppSettings): Promise<void> {
  try {
    if (typeof window !== 'undefined') {
      await dbApi.setting.set(APP_SETTINGS_DB_KEY, JSON.stringify(settings))
    }
  } catch (error) {
    console.error('Failed to save settings to database:', error)
  }
}

async function loadSettingsFromDatabase(): Promise<AppSettings | null> {
  try {
    if (typeof window !== 'undefined') {
      const fileResult = await settingsApi.loadCustomCommandsFile()

      // Always sync to database when file load succeeds, even if empty.
      if (fileResult.success && fileResult.commands !== undefined) {
        const dbValue = await dbApi.setting.get(APP_SETTINGS_DB_KEY)
        const settings = dbValue ? JSON.parse(dbValue) : {}
        settings.customProjectCommands = fileResult.commands

        await dbApi.setting.set(APP_SETTINGS_DB_KEY, JSON.stringify(settings))
      }

      const value = await dbApi.setting.get(APP_SETTINGS_DB_KEY)
      if (value) {
        // Legacy autoPinBaseWorktreeOnBoardPrompt boolean → autoPinOnBoardPrompt mode
        const parsed = migrateLegacyAutoPinSetting(JSON.parse(value))
        const result = {
          ...DEFAULT_SETTINGS,
          ...parsed,
          // Deep-merge commandFilter so new fields (e.g. `enabled`) always have defaults
          // even for users whose saved settings pre-date those fields being added.
          commandFilter: {
            ...DEFAULT_SETTINGS.commandFilter,
            ...(parsed.commandFilter || {})
          },
          pet: {
            ...DEFAULT_SETTINGS.pet,
            ...(parsed.pet || {})
          },
          teleport: parsed.teleport ?? null,
          autoSignIn: sanitizeAutoSignInSettings(parsed.autoSignIn),
          // Validate every voice field so pre-feature or hand-edited blobs get defaults
          voice: sanitizeVoiceSettings(parsed.voice)
        }

        // Migrate legacy showUsageIndicator boolean
        if ('showUsageIndicator' in parsed && !('usageIndicatorMode' in parsed)) {
          if (parsed.showUsageIndicator === false) {
            result.usageIndicatorMode = 'specific-providers'
            result.usageIndicatorProviders = []
          } else {
            result.usageIndicatorMode = 'current-agent'
            result.usageIndicatorProviders = []
          }
          delete (result as Record<string, unknown>).showUsageIndicator
        }

        // Migrate boardMode default from 'toggle' to 'sticky-tab' (one-time)
        if (!parsed._boardModeMigratedToStickyTab) {
          if (result.boardMode === 'toggle') {
            result.boardMode = 'sticky-tab'
          }
          result._boardModeMigratedToStickyTab = true
        }

        // Validate and filter custom project commands
        if (Array.isArray(result.customProjectCommands)) {
          const validCommands: CustomProjectCommand[] = []
          result.customProjectCommands.forEach((cmd: unknown) => {
            const validation = validateCustomCommand(cmd)
            if (validation.valid) {
              validCommands.push(cmd as CustomProjectCommand)
            } else {
              console.warn(
                'Invalid custom command filtered during settings load:',
                validation.errors
              )
            }
          })
          result.customProjectCommands = validCommands
        } else {
          console.warn('customProjectCommands is not an array, setting to empty array')
          result.customProjectCommands = []
        }

        result.customProviders = sanitizeCustomProviders(parsed.customProviders)

        return result
      }
    }
  } catch (error) {
    console.error('Failed to load settings from database:', error)
  }
  return null
}

function extractSettings(state: SettingsState): AppSettings {
  return {
    autoStartSession: state.autoStartSession,
    autoPullBeforeWorktree: state.autoPullBeforeWorktree,
    defaultSetupScript: state.defaultSetupScript,
    autoPullOnTicketMove: state.autoPullOnTicketMove,
    pullBeforeConnection: state.pullBeforeConnection,
    autoConfigurePullStrategy: state.autoConfigurePullStrategy,
    pulledChangesDisplay: state.pulledChangesDisplay,
    warnBeforeQuitting: state.warnBeforeQuitting,
    breedType: state.breedType,
    vimModeEnabled: state.vimModeEnabled,
    ticketAutocompleteEnabled: state.ticketAutocompleteEnabled,
    keepAwakeEnabled: state.keepAwakeEnabled,
    taskListCollapsed: state.taskListCollapsed,
    goalStatusCollapsed: state.goalStatusCollapsed,
    mergeConflictMode: state.mergeConflictMode,
    boardMode: state.boardMode,
    followUpTriggerColumn: state.followUpTriggerColumn,
    autoPinOnBoardPrompt: state.autoPinOnBoardPrompt,
    automaticallyCreateTicket: state.automaticallyCreateTicket,
    showMergedColumn: state.showMergedColumn,
    nestDocumentRunTickets: state.nestDocumentRunTickets,
    sortNeedsAnswerFirst: state.sortNeedsAnswerFirst,
    cleanFinishedTicketWorktrees: state.cleanFinishedTicketWorktrees,
    boardAssistantEnabled: state.boardAssistantEnabled,
    defaultEditor: state.defaultEditor,
    customEditorCommand: state.customEditorCommand,
    defaultTerminal: state.defaultTerminal,
    customTerminalCommand: state.customTerminalCommand,
    embeddedTerminalBackend: state.embeddedTerminalBackend,
    ghosttyFontSize: state.ghosttyFontSize,
    ghosttyPromotionDismissed: state.ghosttyPromotionDismissed,
    terminalPosition: state.terminalPosition,
    selectedModel: state.selectedModel,
    selectedModelByProvider: state.selectedModelByProvider,
    defaultModels: state.defaultModels,
    prContentModel: state.prContentModel,
    lastHandoffOverride: state.lastHandoffOverride,
    lastOpenAction: state.lastOpenAction,
    lastProjectDirectory: state.lastProjectDirectory,
    favoriteModels: state.favoriteModels,
    customChromeCommand: state.customChromeCommand,
    modelVariantDefaults: state.modelVariantDefaults,
    showModelIcons: state.showModelIcons,
    showAgentsBoard: state.showAgentsBoard,
    showActivityFilter: state.showActivityFilter,
    showRevealWorkspace: state.showRevealWorkspace,
    showNotificationsInbox: state.showNotificationsInbox,
    showAutomations: state.showAutomations,
    notificationSoundEnabled: state.notificationSoundEnabled,
    notificationSoundVolume: state.notificationSoundVolume,
    notificationSoundDone: state.notificationSoundDone,
    notificationSoundAttention: state.notificationSoundAttention,
    ticketKeyDisplay: state.ticketKeyDisplay,
    effortBorderDisplay: state.effortBorderDisplay,
    showModelProvider: state.showModelProvider,
    showRecentProjects: state.showRecentProjects,
    usageIndicatorMode: state.usageIndicatorMode,
    usageIndicatorProviders: state.usageIndicatorProviders,
    ignoreFableForAutoSwitch: state.ignoreFableForAutoSwitch,
    defaultAgentSdk: state.defaultAgentSdk,
    customProviders: state.customProviders,
    stripAtMentions: state.stripAtMentions,
    codexFastMode: state.codexFastMode,
    codexFastModeAccepted: state.codexFastModeAccepted,
    updateChannel: state.updateChannel,
    skippedUpdateVersion: state.skippedUpdateVersion,
    initialSetupComplete: state.initialSetupComplete,
    commandFilter: state.commandFilter,
    telemetryEnabled: state.telemetryEnabled,
    hiveEnterpriseServerUrl: state.hiveEnterpriseServerUrl,
    hiveAuthToken: state.hiveAuthToken,
    hiveLoggedInEmail: state.hiveLoggedInEmail,
    hiveOrganizationId: state.hiveOrganizationId,
    hiveOrganizationName: state.hiveOrganizationName,
    hiveOrganizationStorePrompts: state.hiveOrganizationStorePrompts,
    hiveOrganizationRecordQuestions: state.hiveOrganizationRecordQuestions,
    hiveOrganizationForceBoardMode: state.hiveOrganizationForceBoardMode,
    hiveOrganizationMinAppVersion: state.hiveOrganizationMinAppVersion,
    tipsEnabled: state.tipsEnabled,
    telegramConfig: null,
    teleport: state.teleport,
    autoSignIn: state.autoSignIn,
    refreshSignInsThresholdHours: state.refreshSignInsThresholdHours,
    pet: state.pet,
    voice: state.voice,
    environmentVariables: state.environmentVariables,
    customProjectCommands: state.customProjectCommands,
    perfDiagnosticsEnabled: state.perfDiagnosticsEnabled,
        claudeCliAutoResumeAfterApiError: state.claudeCliAutoResumeAfterApiError,
    claudeCodeModeLiveUsage: state.claudeCodeModeLiveUsage,
    codexJsonlLoggingEnabled: state.codexJsonlLoggingEnabled,
    codexJsonlResetPerSession: state.codexJsonlResetPerSession,
    sessionProfilerEnabled: state.sessionProfilerEnabled,
    reviewPromptType: state.reviewPromptType,
    manualStepsPromptTemplate: state.manualStepsPromptTemplate,
    followupShortcuts: state.followupShortcuts,
    _boardModeMigratedToStickyTab: state._boardModeMigratedToStickyTab
  }
}

/**
 * The stored default model for an agent SDK: its provider default (Settings ›
 * Models › Provider Defaults), else the global default when that belongs to
 * the SDK. Returns null when nothing stored applies, so callers can layer the
 * catalog / hard SDK fallback on top. The rules live in the shared resolver
 * (`@shared/model-resolution`) so the main process resolves identically.
 *
 * Accepts an optional state snapshot so it can be used inside Zustand selectors
 * (where getState() must not be called). Falls back to store.getState() when omitted.
 */
export function resolveModelForSdk(
  agentSdk: string,
  state?: Pick<AppSettings, 'selectedModelByProvider' | 'selectedModel'>
): SelectedModel | null {
  const s = state ?? useSettingsStore.getState()
  return resolveSharedModelForSdk(normalizeAgentSdk(agentSdk), {
    selectedModel: s.selectedModel,
    selectedModelByProvider: s.selectedModelByProvider
  }) as SelectedModel | null
}

/**
 * The SDK new sessions and ticket launches default to: the `defaultAgentSdk`
 * configured on the settings page, and only that. Launching a ticket or
 * switching a session's model never changes it. The bare terminal SDK has no
 * models, so it degrades to opencode for model resolution, matching every
 * picker.
 *
 * Accepts a state snapshot so it can run inside Zustand selectors; falls back
 * to store.getState() when omitted.
 */
export function resolvePreferredAgentSdk(
  state?: Pick<AppSettings, 'defaultAgentSdk'>
): HandoffAgentSdk {
  const s = state ?? useSettingsStore.getState()
  const configured = s.defaultAgentSdk ?? 'opencode'
  return configured === 'terminal' ? 'opencode' : configured
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set, get) => ({
      // Default values
      ...DEFAULT_SETTINGS,
      isOpen: false,
      activeSection: 'appearance',
      isLoading: true,
      availableAgentSdks: null,
      customCommandsFileMtime: null,

      openSettings: (section?: string) => {
        set({ isOpen: true, activeSection: section || get().activeSection })
      },

      closeSettings: () => {
        set({ isOpen: false })
      },

      setActiveSection: (section: string) => {
        set({ activeSection: section })
      },

      updateSetting: async <K extends keyof AppSettings>(
        key: K,
        value: AppSettings[K]
      ): Promise<void> => {
        set({ [key]: value } as Partial<SettingsState>)
        // Persist to database
        const settings = extractSettings({ ...get(), [key]: value } as SettingsState)
        const savePromise = saveToDatabase(settings)
        const fileSavePromise =
          key === 'customProjectCommands'
            ? settingsApi
                .saveCustomCommandsFile(value as CustomProjectCommand[])
                .then((result) => {
                  if (!result.success) {
                    console.error(
                      'Failed to save custom commands file:',
                      result.error || 'Unknown error'
                    )
                  }
                })
                .catch((error) => {
                  console.error('Failed to save custom commands file:', error)
                })
            : Promise.resolve()
        // Notify main process of channel change
        if (key === 'updateChannel') {
          updaterApi.setChannel(value as AppSettings['updateChannel']).catch(() => {})
        }
        if (key === 'pet') {
          const pet = value as PetSettings
          petApi.updateSettings(pet)
          if (pet.enabled) {
            petApi.show().catch(() => {})
          } else {
            petApi.hide().catch(() => {})
          }
        }
        // Voice dictation runs in the main process: hand it the new settings directly
        // so it never has to race the async DB write.
        if (key === 'voice') {
          window.desktopBridge?.voice
            ?.updateSettings(value as VoiceSettings)
            .catch((error) => console.error('Failed to apply voice settings:', error))
        }
        // Handle board mode switching side effects
        if (key === 'boardMode') {
          // setTimeout ensures the state update completes before side effects run.
          // Dynamic import() avoids circular dependency (useSessionStore imports useSettingsStore).
          setTimeout(() => {
            Promise.all([import('./useKanbanStore'), import('./useSessionStore')])
              .then(([{ useKanbanStore }, { useSessionStore, BOARD_TAB_ID }]) => {
                if (value === 'sticky-tab') {
                  // Toggle → Sticky Tab: deactivate toggle board view, activate board tab
                  if (useKanbanStore.getState().isBoardViewActive) {
                    useKanbanStore.getState().toggleBoardView()
                  }
                  useSessionStore.getState().setActiveSession(BOARD_TAB_ID)
                } else {
                  // Sticky Tab → Toggle: if on board tab, fall back to first real session
                  const sessionStore = useSessionStore.getState()
                  if (sessionStore.activeSessionId === BOARD_TAB_ID) {
                    const worktreeId = sessionStore.activeWorktreeId
                    if (worktreeId) {
                      const tabOrder = sessionStore.tabOrderByWorktree.get(worktreeId) || []
                      const sessions = sessionStore.sessionsByWorktree.get(worktreeId) || []
                      const fallbackId =
                        tabOrder.find((id) => id !== BOARD_TAB_ID) ||
                        (sessions.length > 0 ? sessions[0].id : null)
                      sessionStore.setActiveSession(fallbackId)
                    } else {
                      sessionStore.setActiveSession(null)
                    }
                  }
                }
              })
              .catch(console.error)
          }, 0)
        }
        await Promise.all([savePromise, fileSavePromise])
      },

      updateSettings: async (values) => {
        // Apply all keys in a single state update and persist the full blob once.
        // Writing each key via updateSetting concurrently races on saveToDatabase,
        // which serializes the entire settings object and can persist a stale snapshot.
        set(values as Partial<SettingsState>)
        await saveToDatabase(extractSettings({ ...get(), ...values } as SettingsState))
      },

      setTelegramConfig: (config) => {
        set({ telegramConfig: config })
      },

      setSelectedModel: async (
        model: SelectedModel | null,
        agentSdk?: AppSettings['defaultAgentSdk']
      ) => {
        if (agentSdk) {
          return get().setSelectedModelForSdk(agentSdk, model)
        }
        set({ selectedModel: model })
        // Push to the live service only for SDKs with a structured implementer
        // (the terminal-backed CLIs read their model at spawn time).
        if (!isTerminalBacked(model?.agentSdk)) {
          try {
            unwrapEnvelope(await opencodeApi.setModel(model))
          } catch (error) {
            console.error('Failed to persist model selection:', error)
          }
        }
        // Always save to app settings (including null to clear)
        const settings = extractSettings({ ...get(), selectedModel: model } as SettingsState)
        saveToDatabase(settings)
      },

      setSelectedModelForSdk: async (
        agentSdk: AppSettings['defaultAgentSdk'],
        model: SelectedModel | null
      ) => {
        // null clears the per-SDK entry
        const current = { ...get().selectedModelByProvider }
        if (model) {
          current[agentSdk] = model
        } else {
          delete current[agentSdk]
        }
        set({ selectedModelByProvider: current })
        // Push to backend only for SDKs with a structured implementer.
        if (!isTerminalBacked(agentSdk)) {
          try {
            unwrapEnvelope(await opencodeApi.setModel(model ? { ...model, agentSdk } : null))
          } catch (error) {
            console.error('Failed to persist model selection for SDK:', error)
          }
        }
        // Persist to app settings DB
        const settings = extractSettings({
          ...get(),
          selectedModelByProvider: current
        } as SettingsState)
        saveToDatabase(settings)
      },

      setModeDefaultModel: async (
        mode: 'build' | 'plan' | 'ask' | 'review',
        model: SelectedModel | null
      ) => {
        const currentDefaults = get().defaultModels || {
          build: null,
          plan: null,
          ask: null,
          review: null
        }
        const updated = { ...currentDefaults, [mode]: model }
        set({ defaultModels: updated })

        // Save to database (preference only — don't mutate the live service model)
        const settings = extractSettings({ ...get(), defaultModels: updated } as SettingsState)
        await saveToDatabase(settings)
      },

      getModelForMode: (mode: 'build' | 'plan' | 'super-plan' | 'super-build' | 'ask' | 'review') => {
        // Return only the mode-specific default (no global fallback).
        // Callers that need a fallback chain should check selectedModel separately.
        const key = mode === 'super-plan' ? 'plan' : mode === 'super-build' ? 'build' : mode
        return get().defaultModels?.[key] ?? null
      },

      setLastHandoffOverride: (value) => {
        set({ lastHandoffOverride: value })
        const settings = extractSettings({ ...get(), lastHandoffOverride: value } as SettingsState)
        saveToDatabase(settings)
      },

      setModelVariantDefault: (providerID: string, modelID: string, variant: string) => {
        const key = `${providerID}::${modelID}`
        const updated = { ...get().modelVariantDefaults, [key]: variant }
        set({ modelVariantDefaults: updated })
        const settings = extractSettings({
          ...get(),
          modelVariantDefaults: updated
        } as SettingsState)
        saveToDatabase(settings)
      },

      getModelVariantDefault: (providerID: string, modelID: string) => {
        const key = `${providerID}::${modelID}`
        return get().modelVariantDefaults[key]
      },

      toggleFavoriteModel: (providerID: string, modelID: string) => {
        const key = `${providerID}::${modelID}`
        const current = get().favoriteModels
        const updated = current.includes(key) ? current.filter((k) => k !== key) : [...current, key]
        set({ favoriteModels: updated })
        const settings = extractSettings({ ...get(), favoriteModels: updated } as SettingsState)
        saveToDatabase(settings)
      },

      resetToDefaults: () => {
        set({ ...DEFAULT_SETTINGS })
        saveToDatabase(DEFAULT_SETTINGS)
        settingsApi.saveCustomCommandsFile(DEFAULT_SETTINGS.customProjectCommands).catch(() => {})
        petApi.updateSettings(DEFAULT_SETTINGS.pet)
        petApi.hide().catch(() => {})
        window.desktopBridge?.voice?.updateSettings(DEFAULT_SETTINGS.voice).catch(() => {})
      },

      loadFromDatabase: async () => {
        const dbSettings = await loadSettingsFromDatabase()
        const telegramConfig = await telegramApi.getConfig().catch(() => null)
        if (dbSettings) {
          set({
            ...dbSettings,
            telegramConfig: telegramConfig ?? null,
            // Existing users upgrading: if field missing, they've already set up
            initialSetupComplete: dbSettings.initialSetupComplete ?? true,
            isLoading: false
          })
          petApi.updateSettings(dbSettings.pet)
          if (dbSettings.pet.enabled) {
            petApi.show().catch(() => {})
          }
        } else {
          set({ isLoading: false, telegramConfig: telegramConfig ?? null })
          await saveToDatabase(extractSettings(get()))
          petApi.updateSettings(get().pet)
        }
      },

      detectAvailableAgentSdks: async () => {
        try {
          const result = await systemApi.detectAgentSdks()
          set({ availableAgentSdks: result })
        } catch {
          // Fail gracefully — context menu just won't show
          set({ availableAgentSdks: null })
        }
      },

      reloadCustomCommands: async () => {
        try {
          const result = await settingsApi.reloadCustomCommands()

          if (result.success) {
            // Reload all settings from database
            await get().loadFromDatabase()

            // Update mtime
            set({ customCommandsFileMtime: result.mtime ?? null })

            toast.success(`Loaded ${result.count ?? 0} custom commands`)
          } else {
            toast.error(`Failed to reload: ${result.error || 'Unknown error'}`)
          }
        } catch (error) {
          console.error('Failed to reload custom commands:', error)
          toast.error('Failed to reload custom commands')
        }
      }
    }),
    {
      name: 'hive-settings',
      storage: createJSONStorage(() => localStorage),
      // Same legacy autoPin migration as the settings DB path, so the ~200ms
      // window before loadFromDatabase resolves (and a missing DB row, which
      // is then seeded from this hydrated state) never regress a user's choice.
      merge: (persisted, current) => {
        const hydrated = migrateLegacyAutoPinSetting(
          (persisted ?? {}) as Record<string, unknown>
        )
        return {
          ...current,
          ...hydrated,
          // Must survive rehydration: every save before loadFromDatabase resolves
          // serializes the whole store into the app_settings blob, so a field that
          // is not persisted here is wiped from the DB by that first write.
          autoSignIn: sanitizeAutoSignInSettings(hydrated.autoSignIn)
        }
      },
      partialize: (state) => ({
        autoStartSession: state.autoStartSession,
        autoPullBeforeWorktree: state.autoPullBeforeWorktree,
        defaultSetupScript: state.defaultSetupScript,
        autoPullOnTicketMove: state.autoPullOnTicketMove,
        pullBeforeConnection: state.pullBeforeConnection,
        autoConfigurePullStrategy: state.autoConfigurePullStrategy,
        pulledChangesDisplay: state.pulledChangesDisplay,
        warnBeforeQuitting: state.warnBeforeQuitting,
        breedType: state.breedType,
        vimModeEnabled: state.vimModeEnabled,
        ticketAutocompleteEnabled: state.ticketAutocompleteEnabled,
        keepAwakeEnabled: state.keepAwakeEnabled,
        taskListCollapsed: state.taskListCollapsed,
        goalStatusCollapsed: state.goalStatusCollapsed,
        mergeConflictMode: state.mergeConflictMode,
        boardMode: state.boardMode,
        followUpTriggerColumn: state.followUpTriggerColumn,
        autoPinOnBoardPrompt: state.autoPinOnBoardPrompt,
        automaticallyCreateTicket: state.automaticallyCreateTicket,
        showMergedColumn: state.showMergedColumn,
        nestDocumentRunTickets: state.nestDocumentRunTickets,
        sortNeedsAnswerFirst: state.sortNeedsAnswerFirst,
        cleanFinishedTicketWorktrees: state.cleanFinishedTicketWorktrees,
        boardAssistantEnabled: state.boardAssistantEnabled,
        defaultEditor: state.defaultEditor,
        customEditorCommand: state.customEditorCommand,
        defaultTerminal: state.defaultTerminal,
        customTerminalCommand: state.customTerminalCommand,
        embeddedTerminalBackend: state.embeddedTerminalBackend,
        ghosttyFontSize: state.ghosttyFontSize,
        ghosttyPromotionDismissed: state.ghosttyPromotionDismissed,
        terminalPosition: state.terminalPosition,
        selectedModel: state.selectedModel,
        selectedModelByProvider: state.selectedModelByProvider,
        defaultModels: state.defaultModels,
        prContentModel: state.prContentModel,
        lastHandoffOverride: state.lastHandoffOverride,
        lastOpenAction: state.lastOpenAction,
        lastProjectDirectory: state.lastProjectDirectory,
        favoriteModels: state.favoriteModels,
        customChromeCommand: state.customChromeCommand,
        modelVariantDefaults: state.modelVariantDefaults,
        showModelIcons: state.showModelIcons,
        showAgentsBoard: state.showAgentsBoard,
        showActivityFilter: state.showActivityFilter,
        showRevealWorkspace: state.showRevealWorkspace,
        showNotificationsInbox: state.showNotificationsInbox,
        showAutomations: state.showAutomations,
        notificationSoundEnabled: state.notificationSoundEnabled,
        notificationSoundVolume: state.notificationSoundVolume,
        notificationSoundDone: state.notificationSoundDone,
        notificationSoundAttention: state.notificationSoundAttention,
        ticketKeyDisplay: state.ticketKeyDisplay,
        effortBorderDisplay: state.effortBorderDisplay,
        showModelProvider: state.showModelProvider,
        showRecentProjects: state.showRecentProjects,
        usageIndicatorMode: state.usageIndicatorMode,
        usageIndicatorProviders: state.usageIndicatorProviders,
        ignoreFableForAutoSwitch: state.ignoreFableForAutoSwitch,
        defaultAgentSdk: state.defaultAgentSdk,
        customProviders: state.customProviders,
        activeSection: state.activeSection,
        stripAtMentions: state.stripAtMentions,
        codexFastMode: state.codexFastMode,
        codexFastModeAccepted: state.codexFastModeAccepted,
        updateChannel: state.updateChannel,
        skippedUpdateVersion: state.skippedUpdateVersion,
        initialSetupComplete: state.initialSetupComplete,
        commandFilter: state.commandFilter,
        telemetryEnabled: state.telemetryEnabled,
        hiveEnterpriseServerUrl: state.hiveEnterpriseServerUrl,
        hiveAuthToken: state.hiveAuthToken,
        hiveLoggedInEmail: state.hiveLoggedInEmail,
        hiveOrganizationId: state.hiveOrganizationId,
        hiveOrganizationName: state.hiveOrganizationName,
        hiveOrganizationStorePrompts: state.hiveOrganizationStorePrompts,
        hiveOrganizationRecordQuestions: state.hiveOrganizationRecordQuestions,
        hiveOrganizationForceBoardMode: state.hiveOrganizationForceBoardMode,
        hiveOrganizationMinAppVersion: state.hiveOrganizationMinAppVersion,
        tipsEnabled: state.tipsEnabled,
        autoSignIn: state.autoSignIn,
        refreshSignInsThresholdHours: state.refreshSignInsThresholdHours,
        pet: state.pet,
        voice: state.voice,
        environmentVariables: state.environmentVariables,
        customProjectCommands: state.customProjectCommands,
        perfDiagnosticsEnabled: state.perfDiagnosticsEnabled,
        claudeCliAutoResumeAfterApiError: state.claudeCliAutoResumeAfterApiError,
        claudeCodeModeLiveUsage: state.claudeCodeModeLiveUsage,
        codexJsonlLoggingEnabled: state.codexJsonlLoggingEnabled,
        codexJsonlResetPerSession: state.codexJsonlResetPerSession,
        sessionProfilerEnabled: state.sessionProfilerEnabled,
        reviewPromptType: state.reviewPromptType,
        manualStepsPromptTemplate: state.manualStepsPromptTemplate,
        followupShortcuts: state.followupShortcuts,
        _boardModeMigratedToStickyTab: state._boardModeMigratedToStickyTab
      })
    }
  )
)

// Load from database on startup, then detect available agent SDKs
if (typeof window !== 'undefined') {
  setTimeout(() => {
    if (typeof window === 'undefined') return
    useSettingsStore
      .getState()
      .loadFromDatabase()
      .then(() => {
        useSettingsStore.getState().detectAvailableAgentSdks()
      })
  }, 200)

  // Listen for settings updates from main process (e.g., when "Allow always" adds to allowlist)
  settingsApi.onSettingsUpdated((data) => {
    const typedData = data as {
      commandFilter?: CommandFilterSettings
      customProjectCommands?: unknown
      hiveAuthToken?: unknown
    }
    if (typedData.commandFilter) {
      useSettingsStore.setState({ commandFilter: typedData.commandFilter })
    }
    // Main persists a rotated Hive Enterprise token (e.g. during a share-link
    // claim); sync it here so a later full-blob save doesn't restore the stale one.
    if (typeof typedData.hiveAuthToken === 'string' && typedData.hiveAuthToken) {
      useSettingsStore.setState({ hiveAuthToken: typedData.hiveAuthToken })
    }
    if (Array.isArray(typedData.customProjectCommands)) {
      const validCommands: CustomProjectCommand[] = []
      typedData.customProjectCommands.forEach((cmd) => {
        const validation = validateCustomCommand(cmd)
        if (validation.valid) {
          validCommands.push(cmd as CustomProjectCommand)
        } else {
          console.warn('Invalid custom command filtered during settings update:', validation.errors)
        }
      })
      useSettingsStore.setState({ customProjectCommands: validCommands })
    }
  })
}
