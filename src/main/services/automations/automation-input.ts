import {
  isValidTimezone,
  nextOccurrenceAfter,
  parseCron,
  scheduleToCron
} from '../../../shared/automations/schedule'
import {
  AUTOMATION_NAME_MAX,
  AUTOMATION_PROMPT_MAX,
  MAX_MISSED_GRACE_MINUTES,
  type AutomationInput,
  type AutomationWrite
} from '../../../shared/automations/types'

/** What validation needs to know about the world (the database, in production). */
export interface AutomationLookups {
  projectExists(projectId: string): boolean
  /** The project a worktree belongs to, or null when it does not exist. */
  worktreeProjectId(worktreeId: string): string | null
  /**
   * The project a connection's sessions are filed under (its saved project, else its first
   * member's), or null when the connection does not exist or has no members.
   */
  connectionProjectId(connectionId: string): string | null
}

export type AutomationWriteResult =
  | { ok: true; write: AutomationWrite }
  | { ok: false; error: string }

/**
 * Validate an editor payload and derive what the scheduler needs: the compiled cron and the next
 * run. A paused automation has no next run, so resuming it computes a fresh one from "now"
 * (it never fires for slots that passed while it was paused).
 */
export function buildAutomationWrite(
  input: AutomationInput,
  now: number,
  lookups: AutomationLookups
): AutomationWriteResult {
  const name = input.name.trim()
  if (!name) return { ok: false, error: 'Give the automation a name.' }
  if (name.length > AUTOMATION_NAME_MAX) {
    return { ok: false, error: `The name can be at most ${AUTOMATION_NAME_MAX} characters.` }
  }
  const prompt = input.prompt.trim()
  if (!prompt) return { ok: false, error: 'Write the prompt the agent should run.' }
  if (prompt.length > AUTOMATION_PROMPT_MAX) {
    return { ok: false, error: `The prompt can be at most ${AUTOMATION_PROMPT_MAX} characters.` }
  }
  if ((input.model_provider_id === null) !== (input.model_id === null)) {
    return { ok: false, error: 'A model needs both a provider and a model id.' }
  }

  // A connection automation is filed under the connection's own project, whatever was sent.
  let projectId = input.project_id
  let connectionId: string | null = null
  if (input.connection_id) {
    const owner = lookups.connectionProjectId(input.connection_id)
    if (owner === null) return { ok: false, error: 'That connection no longer exists.' }
    projectId = owner
    connectionId = input.connection_id
  } else if (!lookups.projectExists(input.project_id)) {
    return { ok: false, error: 'Choose a project that exists in Hive.' }
  }

  let worktreeId: string | null = null
  if (!connectionId && input.workspace_mode === 'existing') {
    if (!input.worktree_id) return { ok: false, error: 'Choose the worktree the runs should use.' }
    const owner = lookups.worktreeProjectId(input.worktree_id)
    if (owner === null) return { ok: false, error: 'That worktree no longer exists.' }
    if (owner !== input.project_id) {
      return { ok: false, error: 'That worktree belongs to a different project.' }
    }
    worktreeId = input.worktree_id
  }

  if (!isValidTimezone(input.timezone)) {
    return { ok: false, error: `Unknown time zone "${input.timezone}".` }
  }
  const compiled = scheduleToCron(input.schedule)
  if (!compiled.ok) return { ok: false, error: compiled.error }
  const parsed = parseCron(compiled.cron)
  if (!parsed.ok) return { ok: false, error: parsed.error }

  const nextRunAt = input.enabled ? nextOccurrenceAfter(parsed.spec, now, input.timezone) : null
  if (input.enabled && nextRunAt === null) {
    return { ok: false, error: 'That schedule never fires. Check the day and month.' }
  }

  const grace = Math.round(input.missed_grace_minutes)
  if (!Number.isFinite(grace) || grace < 0 || grace > MAX_MISSED_GRACE_MINUTES) {
    return { ok: false, error: 'The missed-run grace period must be between 0 minutes and 7 days.' }
  }

  return {
    ok: true,
    write: {
      name,
      project_id: projectId,
      prompt,
      agent_sdk: input.agent_sdk,
      model_provider_id: input.model_provider_id,
      model_id: input.model_id,
      model_variant: input.model_variant,
      mode: input.mode,
      workspace_mode: input.workspace_mode,
      worktree_id: worktreeId,
      connection_id: connectionId,
      base_branch:
        !connectionId && input.workspace_mode === 'new_per_run'
          ? input.base_branch?.trim() || null
          : null,
      schedule_preset: input.schedule.preset,
      schedule_time: input.schedule.time,
      schedule_day: input.schedule.day,
      schedule_cron: compiled.cron,
      timezone: input.timezone,
      enabled: input.enabled,
      missed_grace_minutes: grace,
      next_run_at: nextRunAt
    }
  }
}
