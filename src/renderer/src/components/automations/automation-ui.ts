import type {
  AutomationAgentSdk,
  AutomationInput,
  AutomationRunStatus
} from '@shared/automations/types'
import { DEFAULT_MISSED_GRACE_MINUTES } from '@shared/automations/types'
import type { ScheduleInput } from '@shared/automations/schedule'
import { systemTimezone } from '@shared/automations/schedule'

export interface RunStatusStyle {
  label: string
  dot: string
  /** Show a spinner instead of a dot. */
  busy: boolean
}

export const RUN_STATUS_STYLE: Readonly<Record<AutomationRunStatus, RunStatusStyle>> = {
  pending: { label: 'Queued', dot: 'bg-neutral-400', busy: false },
  dispatching: { label: 'Starting', dot: 'bg-yellow-500', busy: true },
  running: { label: 'Running', dot: 'bg-yellow-500', busy: true },
  needs_input: { label: 'Needs you', dot: 'bg-orange-500', busy: false },
  completed: { label: 'Completed', dot: 'bg-emerald-500', busy: false },
  failed: { label: 'Failed', dot: 'bg-red-500', busy: false },
  skipped_missed: { label: 'Missed', dot: 'bg-neutral-500', busy: false },
  skipped_overlap: { label: 'Skipped', dot: 'bg-neutral-500', busy: false }
}

/**
 * Only SDK-driven agents run unattended. A CLI/terminal default maps to its SDK sibling,
 * and the editor shows which agent a run will use.
 */
export function toAutomationSdk(sdk: string): AutomationAgentSdk {
  if (sdk === 'claude-code' || sdk === 'claude-code-cli') return 'claude-code'
  if (sdk === 'codex' || sdk === 'codex-cli') return 'codex'
  return 'opencode'
}

export interface AutomationTemplate {
  id: string
  title: string
  description: string
  prompt: string
  mode: 'build' | 'plan'
  schedule: ScheduleInput
}

/** Starter recipes for the empty state. All are read-only reviews: safe to run unattended. */
export const AUTOMATION_TEMPLATES: readonly AutomationTemplate[] = [
  {
    id: 'weekday-audit',
    title: 'Weekday repo audit',
    description: 'Each morning, review what changed since the last working day.',
    prompt:
      'Review the commits made to the default branch since the last working day. List risky changes, missing tests, and anything that looks like a regression, with file references. Do not modify any files.',
    mode: 'plan',
    schedule: { preset: 'weekdays', time: '09:00', day: 1, cron: '' }
  },
  {
    id: 'dependency-check',
    title: 'Daily dependency check',
    description: 'Look for outdated or vulnerable dependencies and say what to upgrade.',
    prompt:
      'Check this project for outdated or vulnerable dependencies (use whichever package manager applies). Summarize what should be upgraded first and why, noting any breaking changes. Do not modify any files.',
    mode: 'plan',
    schedule: { preset: 'daily', time: '08:00', day: 1, cron: '' }
  },
  {
    id: 'release-readiness',
    title: 'Weekly release readiness',
    description: 'Every Friday, summarize what is ready to ship and draft release notes.',
    prompt:
      'Summarize what changed since the last tag or release: features, fixes, breaking changes, and anything that is not documented yet. Draft release notes grouped by type. Do not modify any files.',
    mode: 'plan',
    schedule: { preset: 'weekly', time: '16:00', day: 5, cron: '' }
  }
]

export function blankAutomationInput(projectId: string): AutomationInput {
  return {
    name: '',
    project_id: projectId,
    prompt: '',
    agent_sdk: 'claude-code',
    model_provider_id: null,
    model_id: null,
    model_variant: null,
    mode: 'plan',
    workspace_mode: 'new_per_run',
    worktree_id: null,
    connection_id: null,
    base_branch: null,
    schedule: { preset: 'weekdays', time: '09:00', day: 1, cron: '0 9 * * 1-5' },
    timezone: systemTimezone(),
    enabled: true,
    missed_grace_minutes: DEFAULT_MISSED_GRACE_MINUTES
  }
}

export const WEEKDAY_OPTIONS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday'
] as const

export function formatDuration(startMs: number | null, endMs: number | null): string | null {
  if (!startMs || !endMs || endMs < startMs) return null
  const seconds = Math.round((endMs - startMs) / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}
