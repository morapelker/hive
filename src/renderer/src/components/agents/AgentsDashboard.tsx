import { useCallback, useEffect, useMemo, useState } from 'react'
import { Activity } from 'lucide-react'
import { useProjectStore } from '@/stores/useProjectStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'
import { useSessionStore } from '@/stores/useSessionStore'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useWorktreeStatusStore } from '@/stores/useWorktreeStatusStore'
import { leaveBoardViews } from '@/lib/board-navigation'
import { formatRelativeTime } from '@/lib/format-utils'
import { activityStateLabel, activityStateToDot, sessionStatusLabel } from '@/lib/activity-state'
import { useAgentHistoryStore } from '@/stores/useAgentHistoryStore'
import {
  buildAgentRows,
  buildHistoryRows,
  restorableHistory,
  doneKind,
  groupRowsByActivity,
  DASHBOARD_ACTIVITY_ORDER,
  type AgentRow
} from '@/lib/agent-dashboard'
import { AgentStateDot } from '@/components/sidebar'
import { cn } from '@/lib/utils'

/** Re-renders now and then so a card moves from "Just finished" to "Idle" on its own. */
function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(id)
  }, [intervalMs])
  return now
}

function DoneTag({ kind }: { kind: 'finished' | 'idle' }): React.JSX.Element {
  const finished = kind === 'finished'
  return (
    <span
      className={cn(
        'shrink-0 rounded-full px-1.5 py-px text-[10px] font-medium',
        finished ? 'bg-emerald-500/15 text-emerald-500' : 'bg-muted text-muted-foreground'
      )}
      title={
        finished
          ? 'Finished a moment ago'
          : 'Finished a while ago, or was interrupted when Hive closed'
      }
      data-testid={`agents-done-tag-${kind}`}
    >
      {finished ? 'Just finished' : 'Idle'}
    </span>
  )
}

/**
 * Cross-project view of every agent that has reported a status: what needs you, what is
 * running and what just finished. Rows open the session in its worktree or connection.
 */
export function AgentsDashboard(): React.JSX.Element {
  const projects = useProjectStore((s) => s.projects)
  const worktreesByProject = useWorktreeStore((s) => s.worktreesByProject)
  const sessionsByWorktree = useSessionStore((s) => s.sessionsByWorktree)
  const sessionsByConnection = useSessionStore((s) => s.sessionsByConnection)
  const connections = useConnectionStore((s) => s.connections)
  const sessionStatuses = useWorktreeStatusStore((s) => s.sessionStatuses)
  const history = useAgentHistoryStore((s) => s.rows)
  const superseded = useAgentHistoryStore((s) => s.superseded)

  // A saved status names its worktree, and the sidebar only loads a project's worktrees once
  // the project is expanded: load the ones the board needs that nobody has loaded yet.
  useEffect(() => {
    const missing = new Set(
      history
        .filter((row) => row.worktree_id && !worktreesByProject.has(row.project_id))
        .map((row) => row.project_id)
    )
    for (const projectId of missing) void useWorktreeStore.getState().loadWorktrees(projectId)
  }, [history, worktreesByProject])

  const rows = useMemo(() => {
    const worktrees = Array.from(worktreesByProject.values()).flat()
    const projectNames = new Map(projects.map((p) => [p.id, p.name]))
    const live = buildAgentRows({
      sessionsByWorktree,
      sessionsByConnection,
      sessionStatuses,
      worktrees,
      connections,
      projectNames
    })
    // Statuses saved by an earlier run, unless this run has already reported (or cleared) them.
    const liveRowIds = new Set(live.map((row) => row.sessionId))
    const restorable = restorableHistory(history, superseded, sessionStatuses, liveRowIds)
    const restored = buildHistoryRows(
      restorable,
      { worktrees, connections, projectNames },
      // Known to be in that state now: not something an earlier run left behind.
      new Set(restorable.filter((r) => r.session_id in sessionStatuses).map((r) => r.session_id))
    )
    return [...live, ...restored]
  }, [
    sessionsByWorktree,
    sessionsByConnection,
    sessionStatuses,
    worktreesByProject,
    connections,
    projects,
    history,
    superseded
  ])
  const grouped = useMemo(() => groupRowsByActivity(rows), [rows])
  const now = useNow(30_000)

  const openRow = useCallback((row: AgentRow): void => {
    leaveBoardViews()
    // Same sequence as the ticket card's "jump to session": the session store needs to know
    // which worktree / connection it is activating in, or it restores that scope's own tab.
    if (row.scope.kind === 'worktree') {
      useProjectStore.getState().selectProject(row.scope.projectId)
      useWorktreeStore.getState().selectWorktree(row.scope.worktreeId)
      useSessionStore.getState().setActiveWorktree(row.scope.worktreeId)
    } else {
      useConnectionStore.getState().selectConnection(row.scope.connectionId)
      useSessionStore.getState().setActiveConnection(row.scope.connectionId)
    }
    useSessionStore.getState().setActiveSession(row.sessionId)
  }, [])

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col" data-testid="agents-dashboard">
      <div className="flex items-center gap-2 border-b border-border px-4 py-3">
        <Activity className="size-4 text-muted-foreground" />
        <h1 className="text-sm font-semibold">Agents</h1>
        <span className="text-xs text-muted-foreground" data-testid="agents-dashboard-total">
          {rows.length} {rows.length === 1 ? 'session' : 'sessions'}
        </span>
      </div>

      {rows.length === 0 ? (
        <div
          className="flex h-full flex-col items-center justify-center gap-2 text-center text-muted-foreground"
          data-testid="agents-dashboard-empty"
        >
          <Activity className="size-8 opacity-50" />
          <p className="text-sm">No agent activity yet</p>
          <p className="max-w-xs text-xs">
            Sessions show up here once an agent starts working, asks a question or finishes.
          </p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-3" data-testid="agents-board">
          {DASHBOARD_ACTIVITY_ORDER.map((activity) => {
            const columnRows = grouped.get(activity) ?? []
            return (
              <section
                key={activity}
                className="flex min-h-0 min-w-[260px] flex-1 flex-col rounded-lg border border-border bg-muted/20"
                data-testid={`agents-dashboard-section-${activity}`}
              >
                <h2 className="flex items-center gap-2 border-b border-border px-3 py-2 text-xs font-medium">
                  <AgentStateDot state={activityStateToDot(activity)} size="md" />
                  {activityStateLabel(activity)}
                  <span className="tabular-nums text-muted-foreground">{columnRows.length}</span>
                </h2>
                <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2">
                  {columnRows.length === 0 && (
                    <p className="px-1 py-4 text-center text-xs text-muted-foreground">
                      Nothing here
                    </p>
                  )}
                  {columnRows.map((row) => (
                    <div
                      key={row.sessionId}
                      role="button"
                      tabIndex={0}
                      className="cursor-pointer rounded-md border border-border bg-card px-3 py-2 text-left transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                      onClick={() => openRow(row)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          openRow(row)
                        }
                      }}
                      data-testid={`agents-dashboard-row-${row.sessionId}`}
                    >
                      <div className="flex items-center gap-2">
                        <div className="min-w-0 flex-1 truncate text-[13px] font-medium">
                          {row.sessionName}
                        </div>
                        {activity === 'done' && <DoneTag kind={doneKind(row, now)} />}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                        {row.projectName} / {row.workspaceLabel}
                      </div>
                      <div className="mt-2 flex items-center gap-2 text-[11px] text-muted-foreground">
                        <span className="min-w-0 flex-1 truncate">
                          {row.stopped
                            ? `Interrupted, was ${sessionStatusLabel(row.status).toLowerCase()}`
                            : sessionStatusLabel(row.status)}
                        </span>
                        {row.modelId && (
                          <span className="shrink-0 rounded border border-border px-1 font-mono text-[10px]">
                            {row.modelId}
                          </span>
                        )}
                        <span className="shrink-0 tabular-nums">
                          {formatRelativeTime(row.timestamp)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}
