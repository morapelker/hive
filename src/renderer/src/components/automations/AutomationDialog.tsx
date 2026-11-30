import { useEffect, useMemo, useState } from 'react'
import { Loader2 } from 'lucide-react'
import {
  describeSchedule,
  parseCron,
  previewOccurrences,
  scheduleToCron,
  SCHEDULE_PRESETS,
  type SchedulePreset
} from '@shared/automations/schedule'
import {
  AUTOMATION_AGENT_SDKS,
  AUTOMATION_NAME_MAX,
  AUTOMATION_PROMPT_MAX,
  MAX_MISSED_GRACE_MINUTES,
  type AutomationAgentSdk,
  type AutomationInput,
  type AutomationWithLatestRun
} from '@shared/automations/types'
import { getAgentSdkDisplayName } from '@shared/types/agent-sdk'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { resolveQuickLaunchModel } from '@/components/kanban/WorktreePickerModal'
import { ModelSelector } from '@/components/sessions/ModelSelector'
import { isAgentSdkAvailable } from '@/lib/agent-sdk-availability'
import { defaultSourceBranch, knownSourceBranches } from '@/lib/source-branches'
import { useAutomationsStore } from '@/stores/useAutomationsStore'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useProjectStore } from '@/stores/useProjectStore'
import { resolveModelForSdk, useSettingsStore } from '@/stores/useSettingsStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'
import { WEEKDAY_OPTIONS, blankAutomationInput, toAutomationSdk } from './automation-ui'

const FIELD = 'h-8 w-full rounded-md border border-input bg-background px-2 text-sm'
const PRESET_LABEL: Record<SchedulePreset, string> = {
  hourly: 'Every hour',
  daily: 'Every day',
  weekdays: 'Weekdays',
  weekly: 'Every week',
  custom: 'Custom cron'
}

interface AutomationDialogProps {
  /** The automation being edited, or null to create one. */
  automation: AutomationWithLatestRun | null
  /** Prefill for a new automation (starter templates). */
  seed?: Partial<AutomationInput> | null
  onClose: () => void
}

function timezoneOptions(current: string): string[] {
  const supported = (
    Intl as unknown as { supportedValuesOf?: (key: string) => string[] }
  ).supportedValuesOf?.('timeZone')
  return Array.from(new Set([current, 'UTC', ...(supported ?? [])]))
}

function toInput(automation: AutomationWithLatestRun): AutomationInput {
  return {
    name: automation.name,
    project_id: automation.project_id,
    prompt: automation.prompt,
    agent_sdk: automation.agent_sdk,
    model_provider_id: automation.model_provider_id,
    model_id: automation.model_id,
    model_variant: automation.model_variant,
    mode: automation.mode,
    workspace_mode: automation.workspace_mode,
    worktree_id: automation.worktree_id,
    connection_id: automation.connection_id,
    base_branch: automation.base_branch,
    schedule: {
      preset: automation.schedule_preset,
      time: automation.schedule_time,
      day: automation.schedule_day,
      cron: automation.schedule_cron
    },
    timezone: automation.timezone,
    enabled: automation.enabled,
    missed_grace_minutes: automation.missed_grace_minutes
  }
}

export function AutomationDialog({
  automation,
  seed,
  onClose
}: AutomationDialogProps): React.JSX.Element {
  const save = useAutomationsStore((s) => s.save)
  const allProjects = useProjectStore((s) => s.projects)
  const selectedProjectId = useProjectStore((s) => s.selectedProjectId)
  const loadWorktrees = useWorktreeStore((s) => s.loadWorktrees)
  const worktreesByProject = useWorktreeStore((s) => s.worktreesByProject)
  const allConnections = useConnectionStore((s) => s.connections)
  const loadConnections = useConnectionStore((s) => s.loadConnections)
  const availableAgentSdks = useSettingsStore((s) => s.availableAgentSdks)

  const projects = useMemo(() => allProjects.filter((p) => p.kind !== 'connection'), [allProjects])
  const [form, setForm] = useState<AutomationInput>(() => {
    if (automation) return toInput(automation)
    const initialProject =
      projects.find((p) => p.id === selectedProjectId)?.id ?? projects[0]?.id ?? ''
    const base = blankAutomationInput(initialProject)
    const defaults = resolveQuickLaunchModel()
    return {
      ...base,
      agent_sdk: toAutomationSdk(defaults.sdk),
      model_provider_id: defaults.model.providerID,
      model_id: defaults.model.modelID,
      model_variant: defaults.model.variant ?? null,
      ...seed
    }
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const patch = (changes: Partial<AutomationInput>): void => setForm((f) => ({ ...f, ...changes }))
  const patchSchedule = (changes: Partial<AutomationInput['schedule']>): void =>
    setForm((f) => ({ ...f, schedule: { ...f.schedule, ...changes } }))

  // Automation runs create connections in the main process: make sure the list is current.
  useEffect(() => {
    void loadConnections()
  }, [loadConnections])
  const connections = useMemo(
    () => allConnections.filter((c) => c.status !== 'archived' && c.members.length > 0),
    [allConnections]
  )
  const connection = form.connection_id
    ? (connections.find((c) => c.id === form.connection_id) ?? null)
    : null
  const connectionProjects = connection
    ? [...new Set(connection.members.map((m) => m.project_name))].join(', ')
    : ''

  useEffect(() => {
    if (form.project_id && !form.connection_id) void loadWorktrees(form.project_id)
  }, [form.project_id, form.connection_id, loadWorktrees])
  const worktrees = useMemo(
    () => (worktreesByProject.get(form.project_id) ?? []).filter((w) => w.status !== 'archived'),
    [worktreesByProject, form.project_id]
  )
  const branches = useMemo(
    () => (form.project_id ? knownSourceBranches(form.project_id) : []),
    // `worktreesByProject` is what changes when the project's worktrees load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [form.project_id, worktreesByProject]
  )

  // Next three runs, computed with the same engine the scheduler uses.
  const preview = useMemo(() => {
    const compiled = scheduleToCron(form.schedule)
    if (!compiled.ok) return { error: compiled.error, runs: [] as number[] }
    const parsed = parseCron(compiled.cron)
    if (!parsed.ok) return { error: parsed.error, runs: [] as number[] }
    try {
      return { error: null, runs: previewOccurrences(parsed.spec, Date.now(), form.timezone, 3) }
    } catch {
      return { error: `Unknown time zone "${form.timezone}"`, runs: [] as number[] }
    }
  }, [form.schedule, form.timezone])

  const timezones = useMemo(() => timezoneOptions(form.timezone), [form.timezone])

  // Only SDK-driven agents run unattended, so the CLI variants are not offered.
  const sdkOptions = AUTOMATION_AGENT_SDKS.filter(
    (sdk) => sdk === form.agent_sdk || isAgentSdkAvailable(sdk, availableAgentSdks)
  )
  const selectedModel =
    form.model_provider_id && form.model_id
      ? {
          agentSdk: form.agent_sdk,
          providerID: form.model_provider_id,
          modelID: form.model_id,
          ...(form.model_variant ? { variant: form.model_variant } : {})
        }
      : null
  // A model belongs to one agent's catalog: changing the agent picks that agent's default.
  const changeAgent = (sdk: AutomationAgentSdk): void => {
    const model = resolveModelForSdk(sdk)
    patch({
      agent_sdk: sdk,
      model_provider_id: model?.providerID ?? null,
      model_id: model?.modelID ?? null,
      model_variant: model?.variant ?? null
    })
  }

  /** `p:<project id>` or `c:<connection id>`, the value of the "Runs on" list. */
  const target = form.connection_id ? `c:${form.connection_id}` : `p:${form.project_id}`
  const changeTarget = (value: string): void => {
    const id = value.slice(2)
    if (value.startsWith('c:')) {
      patch({ connection_id: id, worktree_id: null, base_branch: null })
    } else {
      patch({ project_id: id, connection_id: null, worktree_id: null, base_branch: null })
    }
  }

  const submit = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await save(automation?.id ?? null, form)
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the automation.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        className="max-h-[90vh] max-w-2xl overflow-y-auto"
        data-testid="automation-dialog"
      >
        <DialogHeader>
          <DialogTitle>{automation ? 'Edit automation' : 'New automation'}</DialogTitle>
          <DialogDescription>
            Runs an agent on a schedule, on one project or on a connection of several.
          </DialogDescription>
        </DialogHeader>

        {projects.length === 0 ? (
          <p className="py-6 text-sm text-muted-foreground">Add a project to Hive first.</p>
        ) : (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1 text-xs text-muted-foreground">
                Name
                <Input
                  value={form.name}
                  maxLength={AUTOMATION_NAME_MAX}
                  placeholder="Weekday repo audit"
                  onChange={(e) => patch({ name: e.target.value })}
                  data-testid="automation-name"
                />
              </label>
              <label className="space-y-1 text-xs text-muted-foreground">
                Runs on
                <select
                  className={FIELD}
                  value={target}
                  onChange={(e) => changeTarget(e.target.value)}
                  data-testid="automation-project"
                >
                  <optgroup label="Projects">
                    {projects.map((p) => (
                      <option key={p.id} value={`p:${p.id}`}>
                        {p.name}
                      </option>
                    ))}
                  </optgroup>
                  {(connections.length > 0 || form.connection_id) && (
                    <optgroup label="Connections (several projects)">
                      {connections.map((c) => (
                        <option key={c.id} value={`c:${c.id}`}>
                          {c.custom_name || c.name}
                        </option>
                      ))}
                      {form.connection_id && !connection && (
                        <option value={`c:${form.connection_id}`}>Deleted connection</option>
                      )}
                    </optgroup>
                  )}
                </select>
              </label>
            </div>

            <label className="block space-y-1 text-xs text-muted-foreground">
              Prompt
              <Textarea
                rows={6}
                value={form.prompt}
                maxLength={AUTOMATION_PROMPT_MAX}
                onChange={(e) => patch({ prompt: e.target.value })}
                className="font-mono text-xs"
                placeholder="What should the agent do on each run?"
                data-testid="automation-prompt"
              />
            </label>

            <div className="grid grid-cols-3 gap-3">
              <label className="space-y-1 text-xs text-muted-foreground">
                Mode
                <select
                  className={FIELD}
                  value={form.mode}
                  onChange={(e) => patch({ mode: e.target.value as AutomationInput['mode'] })}
                  data-testid="automation-mode"
                >
                  <option value="plan">Plan (read-only)</option>
                  <option value="build">Build (can edit files)</option>
                </select>
              </label>
              <label className="space-y-1 text-xs text-muted-foreground">
                Runs in
                <select
                  className={FIELD}
                  value={form.workspace_mode}
                  onChange={(e) =>
                    patch({
                      workspace_mode: e.target.value as AutomationInput['workspace_mode'],
                      worktree_id: null
                    })
                  }
                  data-testid="automation-workspace"
                >
                  {form.connection_id ? (
                    <>
                      <option value="new_per_run">A new connection each run</option>
                      <option value="existing">This connection</option>
                    </>
                  ) : (
                    <>
                      <option value="new_per_run">A new worktree each run</option>
                      <option value="existing">An existing worktree</option>
                    </>
                  )}
                </select>
              </label>
              {form.connection_id ? (
                <p
                  className="self-end pb-1.5 text-xs text-muted-foreground"
                  data-testid="automation-connection-note"
                >
                  {form.workspace_mode === 'new_per_run'
                    ? `A fresh worktree from the default branch of ${connectionProjects || 'each project'}, connected for the run.`
                    : `In the connection as it is${connectionProjects ? ` (${connectionProjects})` : ''}.`}
                </p>
              ) : form.workspace_mode === 'existing' ? (
                <label className="space-y-1 text-xs text-muted-foreground">
                  Worktree
                  <select
                    className={FIELD}
                    value={form.worktree_id ?? ''}
                    onChange={(e) => patch({ worktree_id: e.target.value || null })}
                    data-testid="automation-worktree"
                  >
                    <option value="">Choose…</option>
                    {worktrees.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.branch_name || w.name}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <label className="space-y-1 text-xs text-muted-foreground">
                  Start from
                  <select
                    className={FIELD}
                    value={form.base_branch ?? ''}
                    onChange={(e) => patch({ base_branch: e.target.value || null })}
                    data-testid="automation-base"
                  >
                    <option value="">
                      {form.project_id
                        ? `Default (${defaultSourceBranch(form.project_id)})`
                        : 'Default'}
                    </option>
                    {branches.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>

            <div className="space-y-2 rounded-lg border border-border p-3">
              <div className="grid grid-cols-3 gap-3">
                <label className="space-y-1 text-xs text-muted-foreground">
                  Repeat
                  <select
                    className={FIELD}
                    value={form.schedule.preset}
                    onChange={(e) => {
                      const preset = e.target.value as SchedulePreset
                      // Moving to "custom" starts from what the preset compiled to.
                      const compiled = scheduleToCron(form.schedule)
                      patchSchedule({
                        preset,
                        ...(preset === 'custom' && compiled.ok ? { cron: compiled.cron } : {})
                      })
                    }}
                    data-testid="automation-preset"
                  >
                    {SCHEDULE_PRESETS.map((p) => (
                      <option key={p} value={p}>
                        {PRESET_LABEL[p]}
                      </option>
                    ))}
                  </select>
                </label>
                {form.schedule.preset === 'custom' ? (
                  <label className="col-span-2 space-y-1 text-xs text-muted-foreground">
                    Cron (minute hour day month weekday)
                    <Input
                      value={form.schedule.cron}
                      onChange={(e) => patchSchedule({ cron: e.target.value })}
                      className="font-mono"
                      placeholder="0 9 * * 1-5"
                      data-testid="automation-cron"
                    />
                  </label>
                ) : (
                  <>
                    {form.schedule.preset === 'weekly' && (
                      <label className="space-y-1 text-xs text-muted-foreground">
                        Day
                        <select
                          className={FIELD}
                          value={form.schedule.day}
                          onChange={(e) => patchSchedule({ day: Number(e.target.value) })}
                          data-testid="automation-day"
                        >
                          {WEEKDAY_OPTIONS.map((label, index) => (
                            <option key={label} value={index}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <label className="space-y-1 text-xs text-muted-foreground">
                      {form.schedule.preset === 'hourly' ? 'At minute (use :MM)' : 'At'}
                      <Input
                        type="time"
                        value={form.schedule.time}
                        onChange={(e) => patchSchedule({ time: e.target.value })}
                        data-testid="automation-time"
                      />
                    </label>
                  </>
                )}
              </div>
              <label className="block space-y-1 text-xs text-muted-foreground">
                Time zone
                <select
                  className={FIELD}
                  value={form.timezone}
                  onChange={(e) => patch({ timezone: e.target.value })}
                  data-testid="automation-timezone"
                >
                  {timezones.map((tz) => (
                    <option key={tz} value={tz}>
                      {tz}
                    </option>
                  ))}
                </select>
              </label>
              <div className="text-xs" data-testid="automation-preview">
                {preview.error ? (
                  <span className="text-destructive">{preview.error}</span>
                ) : (
                  <>
                    <span className="font-medium">{describeSchedule(form.schedule)}.</span>{' '}
                    <span className="text-muted-foreground">
                      Next:{' '}
                      {preview.runs
                        .map((ms) =>
                          new Date(ms).toLocaleString([], {
                            timeZone: form.timezone,
                            weekday: 'short',
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit'
                          })
                        )
                        .join(' · ') || 'never'}
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1 text-xs text-muted-foreground">
                Catch up after being closed for up to
                <div className="flex items-center gap-2">
                  <Input
                    type="number"
                    min={0}
                    max={MAX_MISSED_GRACE_MINUTES}
                    value={form.missed_grace_minutes}
                    onChange={(e) => patch({ missed_grace_minutes: Number(e.target.value) })}
                    data-testid="automation-grace"
                  />
                  <span className="shrink-0">minutes</span>
                </div>
              </label>
              <div className="space-y-1 text-xs text-muted-foreground">
                Agent and model
                <div className="flex h-8 min-w-0 items-center gap-2">
                  <select
                    className="h-8 max-w-[45%] shrink-0 rounded-md border border-input bg-background px-2 text-sm"
                    value={form.agent_sdk}
                    onChange={(e) => changeAgent(e.target.value as AutomationAgentSdk)}
                    aria-label="Agent"
                    data-testid="automation-agent-sdk"
                  >
                    {sdkOptions.map((sdk) => (
                      <option key={sdk} value={sdk}>
                        {getAgentSdkDisplayName(sdk)}
                      </option>
                    ))}
                  </select>
                  <div
                    className="flex h-8 min-w-0 flex-1 items-center rounded-md border border-input px-1"
                    data-testid="automation-agent"
                  >
                    <ModelSelector
                      key={form.agent_sdk}
                      agentSdkOverride={form.agent_sdk}
                      value={selectedModel}
                      onChange={(model) =>
                        patch({
                          model_provider_id: model.providerID,
                          model_id: model.modelID,
                          model_variant: model.variant ?? null
                        })
                      }
                    />
                  </div>
                </div>
              </div>
            </div>

            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) => patch({ enabled: e.target.checked })}
                data-testid="automation-enabled"
              />
              Enabled
            </label>

            {error && (
              <p className="text-sm text-destructive" data-testid="automation-error">
                {error}
              </p>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            onClick={() => void submit()}
            disabled={busy || projects.length === 0}
            data-testid="automation-save"
          >
            {busy ? <Loader2 className="size-4 animate-spin" /> : automation ? 'Save' : 'Create'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
