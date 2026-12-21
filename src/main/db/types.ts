import type { CustomProjectCommand } from '@shared/lib/custom-commands'
import type { ProjectShellCommand } from '@shared/lib/shell-commands'
import type { TicketLabel } from '@shared/lib/ticket-labels'
import type { TicketShortcutTag } from '@shared/lib/ticket-shortcut-tag'
import type { AgentSdk } from '@shared/types/agent-sdk'

/** Project discriminator: 'git' = a regular repo project, 'connection' = a saved connection project. */
export type ProjectKind = 'git' | 'connection'

export interface Project {
  id: string
  name: string
  path: string
  /** 'git' (default) or 'connection' (a saved connection promoted to a project). */
  kind?: ProjectKind
  /** connection projects only: JSON array of member project ids (creation order). */
  member_project_ids?: string | null
  description: string | null
  tags: string | null // JSON array
  language: string | null
  custom_icon: string | null
  detected_icon: string | null
  setup_script: string | null
  run_script: string | null
  archive_script: string | null
  worktree_create_script: string | null
  custom_commands: CustomProjectCommand[] | null
  /** Named shell commands runnable from the project / worktree menus (see shared/lib/shell-commands). */
  shell_commands?: ProjectShellCommand[] | null
  auto_assign_port: boolean
  /** True once the claude CLI folder-trust pre-flight verified/stamped this
   * project's root in ~/.claude.json (so later launches skip the file check). */
  trust_check_done?: boolean
  kanban_storage_mode?: KanbanStorageMode
  kanban_markdown_config?: string | null
  sort_order: number
  created_at: string
  last_accessed_at: string
}

export type KanbanStorageMode = 'internal' | 'markdown'

export type KanbanMarkdownConfig =
  | {
      layout: 'single-folder'
      singleFolder: string
      statusFolders?: {
        todo: string
        in_progress: string
        review: string
        /** Optional — merged cards fall back to the done folder when unset. */
        merged?: string
        done: string
      }
    }
  | {
      layout: 'status-folders'
      singleFolder?: string
      statusFolders: {
        todo: string
        in_progress: string
        review: string
        /** Optional — merged cards fall back to the done folder when unset. */
        merged?: string
        done: string
      }
    }

export interface KanbanStorageConfig {
  mode: KanbanStorageMode
  markdown: KanbanMarkdownConfig
}

export interface ProjectCreate {
  name: string
  path: string
  description?: string | null
  tags?: string[] | null
  setup_script?: string | null
  run_script?: string | null
  archive_script?: string | null
  worktree_create_script?: string | null
}

export interface ProjectUpdate {
  name?: string
  description?: string | null
  tags?: string[] | null
  language?: string | null
  custom_icon?: string | null
  detected_icon?: string | null
  setup_script?: string | null
  run_script?: string | null
  archive_script?: string | null
  worktree_create_script?: string | null
  custom_commands?: CustomProjectCommand[] | null
  shell_commands?: ProjectShellCommand[] | null
  auto_assign_port?: boolean
  last_accessed_at?: string
}

export interface Worktree {
  id: string
  project_id: string
  name: string
  branch_name: string
  path: string
  status: 'active' | 'archived'
  is_default: boolean
  branch_renamed: number // 0 = auto-named (city), 1 = user/auto renamed
  last_message_at: number | null // epoch ms of last AI message activity
  session_titles: string // JSON array of session title strings
  last_model_provider_id: string | null
  last_model_id: string | null
  last_model_variant: string | null
  attachments: string // JSON array of Attachment objects
  pinned: number // 0 = not pinned, 1 = pinned
  context: string | null
  github_pr_number: number | null
  github_pr_url: string | null
  teleported_to?: string | null
  base_branch: string | null
  created_at: string
  last_accessed_at: string
}

export interface WorktreeCreate {
  project_id: string
  name: string
  branch_name: string
  path: string
  is_default?: boolean
  base_branch?: string | null
}

export interface WorktreeUpdate {
  name?: string
  branch_name?: string
  status?: 'active' | 'archived'
  branch_renamed?: number
  last_message_at?: number | null
  last_model_provider_id?: string | null
  last_model_id?: string | null
  last_model_variant?: string | null
  pinned?: number
  github_pr_number?: number | null
  github_pr_url?: string | null
  teleported_to?: string | null
  last_accessed_at?: string
}

export interface DiscordResource {
  id: string
  project_id: string
  worktree_id: string | null
  discord_id: string
  type: 'category' | 'channel'
  guild_id: string
  managed_session_id: string | null
  created_at: string
}

export interface DiscordResourceCreate {
  id?: string
  project_id: string
  worktree_id: string | null
  discord_id: string
  type: 'category' | 'channel'
  guild_id: string
  managed_session_id?: string | null
  created_at?: string
}

export type SessionMode = 'build' | 'plan' | 'super-plan' | 'super-build'
export type SessionType = 'default' | 'board-assistant' | 'shell-command'

export interface Session {
  id: string
  worktree_id: string | null
  project_id: string
  connection_id: string | null
  name: string | null
  status: 'active' | 'completed' | 'error'
  opencode_session_id: string | null
  claude_session_id: string | null
  agent_sdk: AgentSdk
  /** References a CustomClaudeProvider id in settings when this claude-code-cli session runs a custom command. */
  custom_provider_id?: string | null
  mode: SessionMode
  session_type: SessionType
  model_provider_id: string | null
  model_id: string | null
  model_variant: string | null
  remote_launch: string | null
  /** JSON SessionShellCommand: script snapshot + run state of a 'shell-command' session. */
  shell_command?: string | null
  created_at: string
  updated_at: string
  completed_at: string | null
  pinned_to_board: boolean
}

export interface SessionCreate {
  worktree_id: string | null
  project_id: string
  connection_id?: string | null
  name?: string | null
  opencode_session_id?: string | null
  claude_session_id?: string | null
  agent_sdk?: AgentSdk
  custom_provider_id?: string | null
  mode?: SessionMode
  session_type?: SessionType
  model_provider_id?: string | null
  model_id?: string | null
  model_variant?: string | null
  remote_launch?: string | null
  shell_command?: string | null
  pinned_to_board?: boolean
}

export interface SessionUpdate {
  name?: string | null
  status?: 'active' | 'completed' | 'error'
  opencode_session_id?: string | null
  claude_session_id?: string | null
  agent_sdk?: AgentSdk
  custom_provider_id?: string | null
  mode?: SessionMode
  session_type?: SessionType
  model_provider_id?: string | null
  model_id?: string | null
  model_variant?: string | null
  remote_launch?: string | null
  shell_command?: string | null
  updated_at?: string
  completed_at?: string | null
  pinned_to_board?: boolean
}

export interface SessionMessage {
  id: string
  session_id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  opencode_message_id: string | null
  opencode_message_json: string | null
  opencode_parts_json: string | null
  opencode_timeline_json: string | null
  created_at: string
}

export interface SessionMessageCreate {
  session_id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  opencode_message_id?: string | null
  opencode_message_json?: string | null
  opencode_parts_json?: string | null
  opencode_timeline_json?: string | null
  created_at?: string
}

export interface SessionMessageUpdate {
  content?: string
  opencode_message_json?: string | null
  opencode_parts_json?: string | null
  opencode_timeline_json?: string | null
}

export interface SessionMessageUpsertByOpenCode {
  session_id: string
  role: 'assistant' | 'user' | 'system'
  opencode_message_id: string
  content: string
  opencode_message_json?: string | null
  opencode_parts_json?: string | null
  opencode_timeline_json?: string | null
  created_at?: string
}

export type SessionActivityKind =
  | 'tool.started'
  | 'tool.updated'
  | 'tool.completed'
  | 'tool.failed'
  | 'approval.requested'
  | 'approval.resolved'
  | 'user-input.requested'
  | 'user-input.resolved'
  | 'task.started'
  | 'task.updated'
  | 'task.completed'
  | 'plan.ready'
  | 'plan.resolved'
  | 'session.error'
  | 'session.retry'
  | 'session.info'

export type SessionActivityTone = 'tool' | 'approval' | 'info' | 'error'

export interface SessionActivity {
  id: string
  session_id: string
  agent_session_id: string | null
  thread_id: string | null
  turn_id: string | null
  item_id: string | null
  request_id: string | null
  kind: SessionActivityKind
  tone: SessionActivityTone
  summary: string
  payload_json: string | null
  sequence: number | null
  created_at: string
}

export interface SessionActivityCreate {
  id?: string
  session_id: string
  agent_session_id?: string | null
  thread_id?: string | null
  turn_id?: string | null
  item_id?: string | null
  request_id?: string | null
  kind: SessionActivityKind
  tone: SessionActivityTone
  summary: string
  payload_json?: string | null
  sequence?: number | null
  created_at?: string
}

export interface StorageStats {
  dbFileBytes: number
  walFileBytes: number
  shmFileBytes: number
  totalFileBytes: number
  freeBytes: number
  pageSize: number
  pageCount: number
}

export interface CompactionPreview {
  storage: StorageStats
  reclaimableFreeBytes: number
  reclaimableWalBytes: number
  orphaned: {
    rows: {
      messages: number
      activities: number
    }
    bytes: number
  }
  estimatedSavedBytes: number
}

export interface CompactionResult {
  beforeBytes: number
  afterBytes: number
  savedBytes: number
  deletedCounts: {
    orphanedMessages: number
    orphanedActivities: number
  }
}

export interface Setting {
  key: string
  value: string
}

export interface Space {
  id: string
  name: string
  icon_type: string
  icon_value: string
  sort_order: number
  created_at: string
}

export interface SpaceCreate {
  name: string
  icon_type?: string
  icon_value?: string
}

export interface SpaceUpdate {
  name?: string
  icon_type?: string
  icon_value?: string
  sort_order?: number
}

export interface ProjectSpaceAssignment {
  project_id: string
  space_id: string
}

export type SavedUsageProvider = 'anthropic' | 'openai'
export type SavedUsageStatus = 'ok' | 'stale' | 'error'

export interface SavedUsageAccount {
  id: string
  provider: SavedUsageProvider
  email: string
  credentials_json: string
  last_usage_json: string | null
  last_fetched_at: string | null
  status: SavedUsageStatus
  last_error: string | null
  /**
   * The organization this account's requests are billed to (Anthropic's
   * `anthropic-organization-id`), in the form normalizeOrgUuid() gives. Null until it is learned.
   */
  org_uuid: string | null
  created_at: string
  updated_at: string
}

/** One saved usage account and the organization stored for it (null: not known yet). */
export interface SavedUsageAccountOrganization {
  id: string
  email: string
  org_uuid: string | null
}

/**
 * The form an organization id is stored in and has to be looked up by: trimmed and lower-cased
 * (SQLite compares TEXT case-sensitively). Null for a missing or empty value.
 */
export function normalizeOrgUuid(value: string | null | undefined): string | null {
  const normalized = value?.trim().toLowerCase()
  return normalized ? normalized : null
}

export interface SavedUsageAccountUpsert {
  provider: SavedUsageProvider
  email: string
  credentials_json: string
  last_usage_json?: string | null
  status?: SavedUsageStatus
  last_error?: string | null
}

export interface SavedUsageAccountUsageUpdate {
  last_usage_json: string | null
  status: SavedUsageStatus
  last_error?: string | null
}

// Connection color quad: [inactiveBg, activeBg, inactiveText, activeText] stored as JSON string
export type ConnectionColorQuad = [string, string, string, string]

// Connection types
export interface Connection {
  id: string
  name: string
  custom_name: string | null
  path: string
  color: string | null // JSON-serialised ConnectionColorQuad
  status: 'active' | 'archived'
  pinned: number // 0 = not pinned, 1 = pinned
  /** Saved-connection project this connection is an instance of (null/absent = ad-hoc connection). */
  saved_project_id?: string | null
  /**
   * 1 = the BASE instance of a connection project: its members are each member
   * project's default worktree. Mirrors worktrees.is_default — it cannot be
   * deleted/archived and its member set is fixed.
   */
  is_base?: number
  created_at: string
  updated_at: string
}

export interface ConnectionCreate {
  name: string
  path: string
  color?: string | null
  custom_name?: string | null
  saved_project_id?: string | null
  is_base?: number
}

export interface ConnectionUpdate {
  name?: string
  custom_name?: string | null
  path?: string
  color?: string | null
  status?: 'active' | 'archived'
  pinned?: number
  saved_project_id?: string | null
  is_base?: number
}

export interface ConnectionMember {
  id: string
  connection_id: string
  worktree_id: string
  project_id: string
  symlink_name: string
  added_at: string
}

export interface ConnectionMemberCreate {
  connection_id: string
  worktree_id: string
  project_id: string
  symlink_name: string
}

export interface ConnectionWithMembers extends Connection {
  members: (ConnectionMember & {
    worktree_name: string
    worktree_branch: string
    worktree_path: string
    project_name: string
  })[]
}

export interface ConnectionHistoryEntry {
  id: string
  project_set_key: string
  project_ids: string // JSON array of sorted distinct project IDs
  last_used_at: string
  use_count: number
  created_at: string
  note: string | null
}

// Database response types for queries
export interface SessionWithWorktree extends Session {
  worktree_name?: string
  worktree_branch_name?: string
  project_name?: string
}

// Search/filter types
export interface SessionSearchOptions {
  keyword?: string
  project_id?: string
  worktree_id?: string
  dateFrom?: string
  dateTo?: string
  includeArchived?: boolean
}

// Kanban ticket types
export type KanbanTicketColumn = 'todo' | 'in_progress' | 'review' | 'merged' | 'done'
export type TicketMark = 'common' | 'rare' | 'epic' | 'legendary'
export type {
  TicketLabel,
  TicketLabelColor,
  TicketLabelKind,
  SavedTicketLabel,
  SavedTicketLabelCreate,
  SavedTicketLabelUpdate,
  SavedTicketLabelChange,
  SavedTicketLabelMutationResult
} from '@shared/lib/ticket-labels'
export type { TicketShortcutTag } from '@shared/lib/ticket-shortcut-tag'

export interface KanbanTicket {
  id: string
  project_id: string
  title: string
  description: string | null
  attachments: unknown[] // Parsed JSON array (stored as TEXT in DB)
  column: KanbanTicketColumn
  sort_order: number
  current_session_id: string | null
  worktree_id: string | null
  mode: 'build' | 'plan' | 'super-plan' | 'super-build' | null
  plan_ready: boolean // Mapped from INTEGER 0/1 in DB
  created_at: string
  updated_at: string
  /** When the ticket last moved between columns (set to created_at on creation). */
  column_changed_at: string | null
  archived_at: string | null
  external_provider: string | null
  external_id: string | null
  external_url: string | null
  github_pr_number: number | null
  github_pr_url: string | null
  mark: TicketMark | null
  total_tokens: number
  pending_launch_config: string | null
  goal_mode: boolean
  goal_success_criteria: string | null
  /** Personal annotation. MUST NOT be included in any LLM prompt. */
  note: string | null
  /**
   * Coloured tags drawn on the card (shared/lib/ticket-labels.ts). Display-only: MUST NOT be
   * included in any LLM prompt, the markdown card file or the autocomplete corpus. Always set
   * on rows this build reads; optional because a row from another Mac's older build has none
   * (read it with ticketLabelsOf).
   */
  labels?: TicketLabel[]
  /**
   * The follow-up shortcut last sent to the ticket's session, drawn on the card as the
   * shortcut's button is (shared/lib/ticket-shortcut-tag.ts): set when a shortcut is sent, gone
   * with the next prompt to that session. Display-only, like the labels: MUST NOT be included
   * in any LLM prompt or the markdown card file. Left out of a ticket that has none
   * (read it with ticketShortcutTagOf).
   */
  shortcut_tag?: TicketShortcutTag | null
  /** True when auto-created by the "automatically create ticket" setting on a session's first message. */
  created_from_session: boolean
  /** One-shot: auto-approve the next claude-cli ExitPlanMode plan, then self-clears. */
  auto_approve_plan: boolean
  /** Set when the ticket enters the review column; cleared on open or on leaving review. */
  unread: boolean
  /**
   * Set on an in-progress ticket when its Claude CLI session stopped without
   * a detected completion (its Stop reported pending background tasks or a
   * scheduled wakeup due within the hour, or no Stop hook ended the turn at all). The ticket is
   * not moved to review — the agent is still expected to be woken again — and
   * its card shows an hourglass where the progress bar was. Cleared when the
   * run resumes or on any column change (a real completion moves it to review).
   */
  awaiting_completion: boolean
  model_provider_id: string | null
  model_id: string | null
  model_variant: string | null
  variant_group_id: string | null
  /**
   * The Jira-like key `TD-12` is `ticket_prefix` + `ticket_number` (shared/ticket-key.ts).
   * `ticket_number` is allocated from one machine-wide sequence when the row is inserted and
   * never reused; `ticket_prefix` is the organisation prefix stored in settings at that time
   * (stamped later when a ticket was created before the first sign-in). Both null on
   * markdown-backed boards, which have no ticket rows.
   */
  ticket_prefix: string | null
  ticket_number: number | null
  /**
   * The orchestrator ("Implement document" run) ticket this ticket belongs to: set on the
   * run's task tickets and fix tickets, null otherwise. A plain id (the parent may be gone).
   */
  parent_ticket_id: string | null
  /** The parent's key as read with the row (a join), null when unknown or the parent is gone. */
  parent_ticket_key: string | null
}

export interface KanbanTicketCreate {
  id?: string
  project_id: string
  title: string
  description?: string | null
  attachments?: unknown[]
  column?: KanbanTicketColumn
  sort_order?: number
  current_session_id?: string | null
  worktree_id?: string | null
  mode?: 'build' | 'plan' | 'super-plan' | 'super-build' | null
  plan_ready?: boolean
  external_provider?: string | null
  external_id?: string | null
  external_url?: string | null
  github_pr_number?: number | null
  github_pr_url?: string | null
  mark?: TicketMark | null
  created_from_session?: boolean
  note?: string | null
  labels?: TicketLabel[]
  model_provider_id?: string | null
  model_id?: string | null
  model_variant?: string | null
  variant_group_id?: string | null
  parent_ticket_id?: string | null
}

export interface KanbanTicketUpdate {
  title?: string
  description?: string | null
  attachments?: unknown[]
  column?: KanbanTicketColumn
  sort_order?: number
  current_session_id?: string | null
  worktree_id?: string | null
  mode?: 'build' | 'plan' | 'super-plan' | 'super-build' | null
  plan_ready?: boolean
  github_pr_number?: number | null
  github_pr_url?: string | null
  mark?: TicketMark | null
  archived_at?: string | null
  pending_launch_config?: string | null
  goal_mode?: boolean
  goal_success_criteria?: string | null
  note?: string | null
  /** The full list (replaces the stored one). */
  labels?: TicketLabel[]
  /** The tag to show, or null to take it away. */
  shortcut_tag?: TicketShortcutTag | null
  auto_approve_plan?: boolean
  unread?: boolean
  awaiting_completion?: boolean
  model_provider_id?: string | null
  model_id?: string | null
  model_variant?: string | null
  variant_group_id?: string | null
  parent_ticket_id?: string | null
}

// Favorite ticket templates (global, cross-project; may contain {{placeholder.x}} tokens)
export interface FavoriteTicket {
  id: string
  title: string
  description: string | null
  goal_mode: boolean
  goal_success_criteria: string | null
  created_at: string
  updated_at: string
}

export interface FavoriteTicketCreate {
  id?: string
  title: string
  description?: string | null
  goal_mode?: boolean
  goal_success_criteria?: string | null
}

export interface FavoriteTicketUpdate {
  title?: string
  description?: string | null
  goal_mode?: boolean
  goal_success_criteria?: string | null
}

/** Fields a caller may override on a freshly duplicated ticket; see KanbanBackend.duplicate. */
export interface KanbanTicketDuplicateOverrides {
  column?: KanbanTicketColumn
  sort_order?: number
  model_provider_id?: string | null
  model_id?: string | null
  model_variant?: string | null
  variant_group_id?: string | null
}

export interface BoardAssistantDraft {
  draftKey: string
  title: string
  description: string | null
  projectId: string
  dependsOn: string[]
  warnings: string[]
}

export interface KanbanTicketBatchCreateItem {
  draft_key: string
  project_id: string
  title: string
  description?: string | null
  attachments?: unknown[]
  column?: KanbanTicketColumn
  sort_order?: number
  current_session_id?: string | null
  worktree_id?: string | null
  mode?: 'build' | 'plan' | 'super-plan' | 'super-build' | null
  plan_ready?: boolean
  external_provider?: string | null
  external_id?: string | null
  external_url?: string | null
  github_pr_number?: number | null
  github_pr_url?: string | null
  mark?: TicketMark | null
  note?: string | null
  labels?: TicketLabel[]
  model_provider_id?: string | null
  model_id?: string | null
  model_variant?: string | null
  variant_group_id?: string | null
  parent_ticket_id?: string | null
  depends_on?: string[]
}

export interface KanbanTicketBatchCreate {
  drafts: KanbanTicketBatchCreateItem[]
}

export interface TicketDependency {
  dependent_id: string
  blocker_id: string
  created_at: string
}

export interface TicketDependencyEdgePayload {
  dependentId: string
  blockerId: string
}

export interface AssistantTicketDraft {
  draftKey: string
  title: string
  description?: string | null
  projectId: string
  dependsOn?: string[]
  warnings?: string[]
}

export interface AssistantTicketDraftPayload {
  drafts: AssistantTicketDraft[]
}

export interface ExistingAssistantDraftTicket {
  draftKey: string
  ticketId: string
}

export interface KanbanTicketBatchCreateRequest {
  drafts: AssistantTicketDraft[]
  existingDraftTickets?: ExistingAssistantDraftTicket[]
  column?: KanbanTicketColumn
}

export interface KanbanTicketBatchCreateResponse {
  tickets: KanbanTicket[]
  dependencies: TicketDependencyEdgePayload[]
  dependencyCount: number
}

export interface KanbanTicketBatchCreateResult {
  tickets: KanbanTicket[]
  dependencies: TicketDependency[]
}

export type MarkdownCardDiagnosticKind = 'parse_error' | 'invalid_frontmatter' | 'duplicate_id'

export interface MarkdownCardDiagnostic {
  projectId: string
  ticketId: string | null
  filePath: string
  kind: MarkdownCardDiagnosticKind
  message: string
  blocking: true
}

export interface PendingLaunchConfig {
  worktree: { type: 'new'; sourceBranch: string } | { type: 'existing'; worktreeId: string }
  prompt: string
  mode: 'build' | 'plan' | 'super-plan' | 'super-build'
  model: { providerID: string; modelID: string; variant?: string } | null
  sdk: 'opencode' | 'claude-code' | 'codex'
  codexFastMode: boolean
  goalMode: boolean
  goalSuccessCriteria: string | null
}

// Ticket followup message types
export interface TicketFollowupMessage {
  id: string
  ticket_id: string
  content: string
  role: 'user' | 'assistant'
  mode: 'build' | 'plan' | 'super-plan' | 'super-build'
  session_id: string | null
  source: 'direct' | 'supercharge' | 'error_retry'
  created_at: string
}

export interface TicketFollowupMessageCreate {
  ticket_id: string
  content: string
  role?: 'user' | 'assistant'
  mode: 'build' | 'plan' | 'super-plan' | 'super-build'
  session_id?: string | null
  source?: 'direct' | 'supercharge' | 'error_retry'
}

// Diff comment types
export interface DiffComment {
  id: string
  worktree_id: string
  file_path: string
  line_start: number
  line_end: number | null
  anchor_text: string | null
  anchor_context_before: string | null
  anchor_context_after: string | null
  body: string
  is_outdated: boolean
  created_at: string
  updated_at: string
}

export interface DiffCommentCreate {
  worktree_id: string
  file_path: string
  line_start: number
  line_end?: number | null
  anchor_text?: string | null
  anchor_context_before?: string | null
  anchor_context_after?: string | null
  body: string
}

export interface DiffCommentUpdate {
  body?: string
  line_start?: number
  line_end?: number | null
  anchor_text?: string | null
  anchor_context_before?: string | null
  anchor_context_after?: string | null
  is_outdated?: boolean
}

// Voice dictation history (voice_history table)
export interface VoiceHistoryRow {
  id: string
  /** Delivered text (after AI cleanup and dictionary passes). */
  text: string
  /** Local transcript when it differed from `text`. */
  raw_text: string | null
  duration_ms: number
  cleaned: boolean
  speech_model: string
  created_at: string
}

export interface VoiceHistoryRowCreate {
  text: string
  raw_text?: string | null
  duration_ms?: number
  cleaned?: boolean
  speech_model?: string
}

// In-app notification inbox (global; see NOTIFICATIONS_TABLES_SQL). Shared with the renderer.
export type {
  AppNotification,
  AppNotificationCreate,
  NotificationKind
} from '../../shared/notification-inbox'

// Automations (scheduled agent runs; see AUTOMATIONS_TABLES_SQL). Shared with the renderer.
export type {
  Automation,
  AutomationRun,
  AutomationRunCreate,
  AutomationRunUpdate,
  AutomationWrite
} from '../../shared/automations/types'
