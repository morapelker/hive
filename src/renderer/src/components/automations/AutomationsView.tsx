import { useEffect, useMemo, useState } from 'react'
import { useElementWidth } from '@/hooks/useElementWidth'
import {
  CalendarClock,
  ChevronDown,
  ChevronRight,
  Loader2,
  ArrowLeft,
  Pause,
  Pencil,
  Play,
  Plus,
  Trash2
} from 'lucide-react'
import { describeSchedule, formatUntil } from '@shared/automations/schedule'
import type {
  AutomationInput,
  AutomationRun,
  AutomationWithLatestRun
} from '@shared/automations/types'
import { Button } from '@/components/ui/button'
import { automationsApi } from '@/api/automations-api'
import { cn } from '@/lib/utils'
import { formatRelativeTime } from '@/lib/format-utils'
import { openAutomationRun } from '@/lib/automation-nav'
import { toast } from '@/lib/toast'
import { useAutomationsStore } from '@/stores/useAutomationsStore'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useProjectStore } from '@/stores/useProjectStore'
import { AutomationDialog } from './AutomationDialog'
import {
  AUTOMATION_TEMPLATES,
  RUN_STATUS_STYLE,
  formatDuration,
  type AutomationTemplate
} from './automation-ui'

/** Below this width the list and the detail pane no longer fit side by side. */
const COMPACT_BELOW_PX = 720

function StatusBadge({ run }: { run: AutomationRun }): React.JSX.Element {
  const style = RUN_STATUS_STYLE[run.status]
  return (
    <span
      className="inline-flex items-center gap-1.5 text-xs"
      data-testid={`run-status-${run.id}`}
      data-status={run.status}
    >
      {style.busy ? (
        <Loader2 className="size-3 animate-spin text-yellow-500" />
      ) : (
        <span className={cn('size-2 rounded-full', style.dot)} />
      )}
      {style.label}
      {run.occurrence_count > 1 && (
        <span className="text-muted-foreground">×{run.occurrence_count}</span>
      )}
    </span>
  )
}

function nextRunLabel(automation: AutomationWithLatestRun): string {
  if (!automation.enabled) return 'Paused'
  if (automation.next_run_at === null) return 'No upcoming run'
  return `Next ${formatUntil(automation.next_run_at, Date.now())}`
}

function AutomationRow({
  automation,
  selected,
  projectName,
  onSelect
}: {
  automation: AutomationWithLatestRun
  selected: boolean
  projectName: string
  onSelect: () => void
}): React.JSX.Element {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect()
        }
      }}
      className={cn(
        'cursor-pointer border-b border-border/60 px-4 py-3 outline-none hover:bg-accent/40 focus-visible:bg-accent/40',
        selected && 'bg-accent/60'
      )}
      data-testid={`automation-row-${automation.id}`}
    >
      <div className="flex items-center gap-2">
        <span className="truncate text-[13px] font-medium">{automation.name}</span>
        {!automation.enabled && (
          <span className="rounded border border-border px-1.5 text-[10px] text-muted-foreground">
            Paused
          </span>
        )}
        {automation.latest_run && (
          <span className="ml-auto shrink-0">
            <StatusBadge run={automation.latest_run} />
          </span>
        )}
      </div>
      <div className="mt-0.5 flex items-center gap-2 text-[11px] text-muted-foreground">
        <span className="truncate">{projectName}</span>
        <span>·</span>
        <span className="truncate">
          {describeSchedule({
            preset: automation.schedule_preset,
            time: automation.schedule_time,
            day: automation.schedule_day,
            cron: automation.schedule_cron
          })}
        </span>
        <span className="ml-auto shrink-0">{nextRunLabel(automation)}</span>
      </div>
    </div>
  )
}

function RunRow({
  run,
  projectId,
  expanded,
  onToggle
}: {
  run: AutomationRun
  projectId: string
  expanded: boolean
  onToggle: () => void
}): React.JSX.Element {
  const deleteRun = useAutomationsStore((s) => s.deleteRun)
  const duration = formatDuration(run.started_at, run.finished_at)
  const hasDetail = !!(run.output_snapshot || run.error)
  const finished = ['completed', 'failed', 'skipped_missed', 'skipped_overlap'].includes(run.status)

  const open = async (): Promise<void> => {
    if (!(await openAutomationRun(projectId, run)))
      toast.info('That run’s session is no longer available.')
  }

  return (
    <div className="border-b border-border/60" data-testid={`run-row-${run.id}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
        <button
          type="button"
          className="flex min-w-[160px] flex-1 items-center gap-2 text-left"
          onClick={onToggle}
          disabled={!hasDetail}
        >
          {hasDetail ? (
            expanded ? (
              <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
            )
          ) : (
            <span className="size-3.5 shrink-0" />
          )}
          <StatusBadge run={run} />
          <span className="min-w-0 truncate text-[13px]">{run.title}</span>
          <span className="shrink-0 whitespace-nowrap text-[11px] text-muted-foreground">
            {run.trigger === 'manual' ? 'Manual' : 'Scheduled'}
          </span>
        </button>
        <span className="shrink-0 whitespace-nowrap text-[11px] text-muted-foreground">
          {duration ? `${duration} · ` : ''}
          {formatRelativeTime(run.created_at)}
        </span>
        {run.session_id && (
          <Button
            variant="secondary"
            size="sm"
            className="h-6 px-2 text-xs"
            onClick={() => void open()}
            data-testid={`run-open-${run.id}`}
          >
            Open
          </Button>
        )}
        {finished && (
          <Button
            variant="ghost"
            size="icon-xs"
            title="Delete this run"
            onClick={() => void deleteRun(run.id)}
          >
            <Trash2 className="size-3.5" />
          </Button>
        )}
      </div>
      {expanded && hasDetail && (
        <div className="space-y-2 px-11 pb-3 text-xs" data-testid={`run-detail-${run.id}`}>
          {run.error && (
            <p className="text-destructive">
              {run.error}
              {run.error_code ? (
                <span className="text-muted-foreground"> ({run.error_code})</span>
              ) : null}
            </p>
          )}
          {run.output_snapshot && (
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-muted/40 p-2 font-sans">
              {run.output_snapshot}
            </pre>
          )}
        </div>
      )}
    </div>
  )
}

function AutomationDetail({
  automation,
  projectName,
  onEdit,
  onBack
}: {
  automation: AutomationWithLatestRun
  projectName: string
  onEdit: () => void
  /** Set in the single-column layout: returns to the list. */
  onBack?: () => void
}): React.JSX.Element {
  const runs = useAutomationsStore((s) => s.runs)
  const setEnabled = useAutomationsStore((s) => s.setEnabled)
  const runNow = useAutomationsStore((s) => s.runNow)
  const remove = useAutomationsStore((s) => s.remove)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const act = async (work: () => Promise<void>, failure: string): Promise<void> => {
    try {
      await work()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : failure)
    }
  }

  return (
    <div className="flex min-w-0 flex-1 flex-col" data-testid="automation-detail">
      <div className="space-y-3 border-b border-border px-5 py-4">
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            data-testid="automation-back"
          >
            <ArrowLeft className="size-3.5" /> All automations
          </button>
        )}
        <div className="min-w-0">
          <h2 className="truncate text-base font-semibold" title={automation.name}>
            {automation.name}
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {projectName} ·{' '}
            {describeSchedule({
              preset: automation.schedule_preset,
              time: automation.schedule_time,
              day: automation.schedule_day,
              cron: automation.schedule_cron
            })}{' '}
            · {automation.timezone} · {nextRunLabel(automation)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            onClick={() => void act(() => runNow(automation.id), 'Could not start the run.')}
            data-testid="automation-run-now"
          >
            <Play className="size-3.5" /> Run now
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              void act(() => setEnabled(automation.id, !automation.enabled), 'Could not update.')
            }
            data-testid="automation-toggle"
          >
            {automation.enabled ? (
              <>
                <Pause className="size-3.5" /> Pause
              </>
            ) : (
              <>
                <Play className="size-3.5" /> Resume
              </>
            )}
          </Button>
          <Button size="sm" variant="outline" onClick={onEdit} data-testid="automation-edit">
            <Pencil className="size-3.5" /> Edit
          </Button>
          {confirmDelete ? (
            <Button
              size="sm"
              variant="destructive"
              onClick={() => void act(() => remove(automation.id), 'Could not delete.')}
              data-testid="automation-delete-confirm"
            >
              Confirm delete
            </Button>
          ) : (
            <Button
              size="icon-xs"
              variant="ghost"
              title="Delete"
              onClick={() => setConfirmDelete(true)}
              onBlur={() => setConfirmDelete(false)}
              data-testid="automation-delete"
            >
              <Trash2 className="size-4" />
            </Button>
          )}
        </div>
        <pre className="max-h-28 overflow-auto whitespace-pre-wrap rounded-md bg-muted/40 p-2 font-mono text-[11px]">
          {automation.prompt}
        </pre>
        <p className="text-[11px] text-muted-foreground">
          {automation.mode === 'plan' ? 'Plan (read-only)' : 'Build'} ·{' '}
          <span data-testid="automation-workspace-summary">
            {automation.connection_id
              ? automation.workspace_mode === 'new_per_run'
                ? 'New connection each run'
                : 'In the connection itself'
              : automation.workspace_mode === 'new_per_run'
                ? 'New worktree each run'
                : 'Existing worktree'}
          </span>{' '}
          · {automation.agent_sdk}
          {automation.model_id ? ` · ${automation.model_id}` : ''}
        </p>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto" data-testid="automation-runs">
        <div className="border-b border-border px-4 py-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          Runs
        </div>
        {runs.length === 0 ? (
          <p
            className="px-5 py-8 text-center text-xs text-muted-foreground"
            data-testid="automation-no-runs"
          >
            No runs yet. Use Run now to try it.
          </p>
        ) : (
          runs.map((run) => (
            <RunRow
              key={run.id}
              run={run}
              projectId={automation.project_id}
              expanded={expanded === run.id}
              onToggle={() => setExpanded(expanded === run.id ? null : run.id)}
            />
          ))
        )}
      </div>
    </div>
  )
}

/** Automations: scheduled agent runs with history. */
export function AutomationsView(): React.JSX.Element {
  const automations = useAutomationsStore((s) => s.automations)
  const loaded = useAutomationsStore((s) => s.loaded)
  const loadError = useAutomationsStore((s) => s.loadError)
  const selectedId = useAutomationsStore((s) => s.selectedId)
  const select = useAutomationsStore((s) => s.select)
  const refresh = useAutomationsStore((s) => s.refresh)
  const projects = useProjectStore((s) => s.projects)
  const connections = useConnectionStore((s) => s.connections)

  const [editing, setEditing] = useState<{
    automation: AutomationWithLatestRun | null
    seed?: Partial<AutomationInput>
  } | null>(null)

  useEffect(() => {
    void refresh()
    // The scheduler runs in the main process: it announces every change it makes.
    const off = automationsApi.onChanged(() => void refresh())
    // "Next in 5m" labels and running durations age on their own.
    const timer = setInterval(() => void refresh(), 30_000)
    return () => {
      off()
      clearInterval(timer)
    }
  }, [refresh])

  // What an automation runs on: its connection when it has one, else its project.
  const targetName = useMemo(() => {
    const names = new Map(projects.map((p) => [p.id, p.name]))
    const connectionNames = new Map(connections.map((c) => [c.id, c.custom_name || c.name]))
    return (automation: AutomationWithLatestRun): string =>
      automation.connection_id
        ? (connectionNames.get(automation.connection_id) ?? 'Deleted connection')
        : (names.get(automation.project_id) ?? 'Unknown project')
  }, [projects, connections])

  const selected = automations.find((a) => a.id === selectedId) ?? null
  // Two columns need room: with both sidebars open a small window leaves too little.
  const [bodyRef, bodyWidth] = useElementWidth<HTMLDivElement>()
  const compact = bodyWidth > 0 && bodyWidth < COMPACT_BELOW_PX

  const startFromTemplate = (template: AutomationTemplate): void => {
    setEditing({
      automation: null,
      seed: {
        name: template.title,
        prompt: template.prompt,
        mode: template.mode,
        schedule: template.schedule
      }
    })
  }

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col" data-testid="automations-view">
      <div className="flex items-center gap-3 border-b border-border px-4 py-2.5">
        <CalendarClock className="size-4 text-muted-foreground" />
        <h1 className="text-sm font-semibold">Automations</h1>
        <span className="text-xs text-muted-foreground" data-testid="automations-count">
          {automations.length} {automations.length === 1 ? 'automation' : 'automations'}
        </span>
        <Button
          size="sm"
          className="ml-auto h-7"
          onClick={() => setEditing({ automation: null })}
          data-testid="automation-new"
        >
          <Plus className="size-3.5" /> New automation
        </Button>
      </div>

      {loadError && (
        <div
          className="border-b border-border bg-destructive/10 px-4 py-2 text-xs text-destructive"
          data-testid="automations-error"
        >
          {loadError}
        </div>
      )}

      {!loaded ? (
        <div className="flex flex-1 items-center justify-center text-muted-foreground">
          <Loader2 className="size-5 animate-spin" />
        </div>
      ) : automations.length === 0 ? (
        <div
          className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center gap-4 px-6 py-10"
          data-testid="automations-empty"
        >
          <div>
            <h2 className="text-base font-semibold">Put an agent on a schedule</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Automations run a prompt in a fresh worktree on a schedule: audits, dependency checks,
              release notes. Start from a template or create your own.
            </p>
          </div>
          <div className="grid gap-2">
            {AUTOMATION_TEMPLATES.map((template) => (
              <button
                key={template.id}
                type="button"
                onClick={() => startFromTemplate(template)}
                className="rounded-lg border border-border p-3 text-left hover:bg-accent/40"
                data-testid={`automations-template-${template.id}`}
              >
                <div className="text-sm font-medium">{template.title}</div>
                <div className="text-xs text-muted-foreground">{template.description}</div>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div ref={bodyRef} className="flex min-h-0 flex-1">
          {/* Narrow: the list or the detail, one at a time. */}
          {(!compact || !selected) && (
            <div
              className={cn(
                'overflow-y-auto',
                compact ? 'w-full' : 'w-[300px] shrink-0 border-r border-border'
              )}
              data-testid="automations-list"
            >
              {automations.map((automation) => (
                <AutomationRow
                  key={automation.id}
                  automation={automation}
                  selected={automation.id === selectedId}
                  projectName={targetName(automation)}
                  onSelect={() => select(automation.id)}
                />
              ))}
            </div>
          )}
          {selected ? (
            <AutomationDetail
              automation={selected}
              projectName={targetName(selected)}
              onEdit={() => setEditing({ automation: selected })}
              onBack={compact ? () => select(null) : undefined}
            />
          ) : (
            !compact && (
              <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
                Select an automation to see its runs.
              </div>
            )
          )}
        </div>
      )}

      {editing && (
        <AutomationDialog
          automation={editing.automation}
          seed={editing.seed}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  )
}
