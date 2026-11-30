import type { ScheduleInput } from './schedule'

/** Server event published after any change to automations or their runs. */
export const AUTOMATIONS_CHANGED_CHANNEL = 'automations:changed'

/** Only SDK-driven agents run unattended; CLI/terminal sessions need a human at the terminal. */
export const AUTOMATION_AGENT_SDKS = ['claude-code', 'codex', 'opencode'] as const
export type AutomationAgentSdk = (typeof AUTOMATION_AGENT_SDKS)[number]

export const AUTOMATION_MODES = ['build', 'plan'] as const
export type AutomationMode = (typeof AUTOMATION_MODES)[number]

export const AUTOMATION_WORKSPACE_MODES = ['new_per_run', 'existing'] as const
export type AutomationWorkspaceMode = (typeof AUTOMATION_WORKSPACE_MODES)[number]

export const AUTOMATION_RUN_STATUSES = [
  'pending',
  'dispatching',
  'running',
  'needs_input',
  'completed',
  'failed',
  'skipped_missed',
  'skipped_overlap'
] as const
export type AutomationRunStatus = (typeof AUTOMATION_RUN_STATUSES)[number]

export type AutomationRunTrigger = 'scheduled' | 'manual'

/** A run that has not finished: it blocks a new scheduled run of the same automation. */
export const ACTIVE_RUN_STATUSES: readonly AutomationRunStatus[] = [
  'pending',
  'dispatching',
  'running',
  'needs_input'
]

export function isActiveRunStatus(status: AutomationRunStatus): boolean {
  return ACTIVE_RUN_STATUSES.includes(status)
}

export const MAX_RUNS_PER_AUTOMATION = 100
/** A scheduled run still counts as "on time" within this window after its slot (12 hours). */
export const DEFAULT_MISSED_GRACE_MINUTES = 720
export const MAX_MISSED_GRACE_MINUTES = 7 * 24 * 60
export const AUTOMATION_NAME_MAX = 80
export const AUTOMATION_PROMPT_MAX = 20_000
/** A run that has not finished after this long is aborted and marked failed. */
export const RUN_TIMEOUT_MS = 6 * 60 * 60 * 1000
export const OUTPUT_SNAPSHOT_MAX = 4000

export interface Automation {
  id: string
  name: string
  project_id: string
  prompt: string
  agent_sdk: AutomationAgentSdk
  model_provider_id: string | null
  model_id: string | null
  model_variant: string | null
  mode: AutomationMode
  workspace_mode: AutomationWorkspaceMode
  /** The worktree runs use when `workspace_mode` is `existing` on a git project. */
  worktree_id: string | null
  /**
   * The connection runs use when `workspace_mode` is `existing` on a connection project (a saved
   * group of projects). A `new_per_run` connection project makes a fresh worktree in every member
   * project and connects them; `base_branch` does not apply there.
   */
  connection_id: string | null
  /** Branch new run worktrees are cut from; null = the project's default worktree branch. */
  base_branch: string | null
  schedule_preset: ScheduleInput['preset']
  schedule_time: string
  schedule_day: number
  /** The compiled 5-field cron the scheduler evaluates. */
  schedule_cron: string
  timezone: string
  enabled: boolean
  missed_grace_minutes: number
  /** Epoch ms of the next scheduled run; null when disabled or the schedule never fires. */
  next_run_at: number | null
  last_run_at: number | null
  created_at: string
  updated_at: string
}

/** What the server stores on create/update; derived fields (cron, next run) are computed there. */
export interface AutomationWrite {
  name: string
  project_id: string
  prompt: string
  agent_sdk: AutomationAgentSdk
  model_provider_id: string | null
  model_id: string | null
  model_variant: string | null
  mode: AutomationMode
  workspace_mode: AutomationWorkspaceMode
  worktree_id: string | null
  connection_id: string | null
  base_branch: string | null
  schedule_preset: ScheduleInput['preset']
  schedule_time: string
  schedule_day: number
  schedule_cron: string
  timezone: string
  enabled: boolean
  missed_grace_minutes: number
  next_run_at: number | null
}

export interface AutomationRun {
  id: string
  automation_id: string
  run_number: number
  title: string
  trigger: AutomationRunTrigger
  /** The slot this run was for (epoch ms); `now` for manual runs. */
  scheduled_for: number
  status: AutomationRunStatus
  worktree_id: string | null
  /** Set instead of `worktree_id` when the run used a connection. */
  connection_id: string | null
  session_id: string | null
  /** The agent's final reply, trimmed. */
  output_snapshot: string | null
  error: string | null
  error_code: string | null
  /** How many identical skipped slots this row stands for. */
  occurrence_count: number
  created_at: number
  started_at: number | null
  finished_at: number | null
}

export interface AutomationRunCreate {
  automation_id: string
  automation_name: string
  trigger: AutomationRunTrigger
  scheduled_for: number
  status: AutomationRunStatus
  error?: string | null
  error_code?: string | null
}

export interface AutomationRunUpdate {
  status?: AutomationRunStatus
  worktree_id?: string | null
  connection_id?: string | null
  session_id?: string | null
  output_snapshot?: string | null
  error?: string | null
  error_code?: string | null
  started_at?: number | null
  finished_at?: number | null
}

/** An automation with its most recent run, for the list view. */
export interface AutomationWithLatestRun extends Automation {
  latest_run: AutomationRun | null
}

/** What the editor sends: the schedule as the user entered it, not yet compiled. */
export interface AutomationInput {
  name: string
  project_id: string
  prompt: string
  agent_sdk: AutomationAgentSdk
  model_provider_id: string | null
  model_id: string | null
  model_variant: string | null
  mode: AutomationMode
  workspace_mode: AutomationWorkspaceMode
  worktree_id: string | null
  connection_id: string | null
  base_branch: string | null
  schedule: ScheduleInput
  timezone: string
  enabled: boolean
  missed_grace_minutes: number
}
