import type { SessionStatusType } from '@shared/types/session-status'
import { STATUS_PRIORITY } from '@shared/types/session-status'
import type { AgentStatusHistoryRow } from '@shared/agent-status-history'
import { statusToActivityState, type ActivityState } from '@/lib/activity-state'

/** Minimal shapes the dashboard reads, so the builder stays independent of the stores. */
export interface DashboardSession {
  id: string
  name: string | null
  agent_sdk: string
  model_id: string | null
  session_type: string
}

export interface DashboardStatusEntry {
  status: SessionStatusType
  timestamp: number
}

export interface DashboardWorktree {
  id: string
  project_id: string
  name: string
  branch_name: string
}

export interface DashboardConnection {
  id: string
  name: string
  custom_name: string | null
}

export interface AgentRow {
  sessionId: string
  /** What the row opens: a worktree session or a connection session. */
  scope:
    | { kind: 'worktree'; worktreeId: string; projectId: string }
    | { kind: 'connection'; connectionId: string }
  projectName: string
  workspaceLabel: string
  sessionName: string
  status: SessionStatusType
  activity: ActivityState
  /**
   * Restored from a previous run with its agent gone: it was working or waiting on a prompt
   * that no longer exists. Listed under Done as idle; `status` is what it was doing.
   */
  stopped: boolean
  timestamp: number
  agentSdk: string
  modelId: string | null
}

export interface AgentDashboardInput {
  sessionsByWorktree: ReadonlyMap<string, readonly DashboardSession[]>
  sessionsByConnection: ReadonlyMap<string, readonly DashboardSession[]>
  sessionStatuses: Readonly<Record<string, DashboardStatusEntry | null>>
  worktrees: readonly DashboardWorktree[]
  connections: readonly DashboardConnection[]
  projectNames: ReadonlyMap<string, string>
}

/**
 * One row per session that has reported a status this app run, most urgent first
 * (priority, then newest). Sessions that never reported a status are not listed — an "idle"
 * row per historical session would bury the live agents.
 * Board-assistant sessions are internal and excluded.
 */
export function buildAgentRows(input: AgentDashboardInput): AgentRow[] {
  const rows: AgentRow[] = []
  const worktreeById = new Map(input.worktrees.map((w) => [w.id, w]))
  const connectionById = new Map(input.connections.map((c) => [c.id, c]))

  const pushRow = (
    session: DashboardSession,
    scope: AgentRow['scope'],
    projectName: string,
    workspaceLabel: string
  ): void => {
    if (session.session_type === 'board-assistant') return
    const entry = input.sessionStatuses[session.id]
    if (!entry) return
    rows.push({
      sessionId: session.id,
      scope,
      projectName,
      workspaceLabel,
      sessionName: session.name?.trim() || 'Untitled session',
      status: entry.status,
      activity: statusToActivityState(entry.status),
      stopped: false,
      timestamp: entry.timestamp,
      agentSdk: session.agent_sdk,
      modelId: session.model_id
    })
  }

  for (const [worktreeId, sessions] of input.sessionsByWorktree) {
    const worktree = worktreeById.get(worktreeId)
    if (!worktree) continue
    const projectName = input.projectNames.get(worktree.project_id) ?? 'Unknown project'
    const label = worktree.branch_name || worktree.name
    for (const session of sessions) {
      pushRow(
        session,
        { kind: 'worktree', worktreeId, projectId: worktree.project_id },
        projectName,
        label
      )
    }
  }

  for (const [connectionId, sessions] of input.sessionsByConnection) {
    const connection = connectionById.get(connectionId)
    if (!connection) continue
    const label = connection.custom_name || connection.name
    for (const session of sessions) {
      pushRow(session, { kind: 'connection', connectionId }, 'Connection', label)
    }
  }

  rows.sort(
    (a, b) => STATUS_PRIORITY[b.status] - STATUS_PRIORITY[a.status] || b.timestamp - a.timestamp
  )
  return rows
}

/** Dashboard columns, in display order. `idle` is never produced by `buildAgentRows`. */
export const DASHBOARD_ACTIVITY_ORDER: readonly ActivityState[] = ['attention', 'running', 'done']

export function groupRowsByActivity(rows: readonly AgentRow[]): Map<ActivityState, AgentRow[]> {
  const grouped = new Map<ActivityState, AgentRow[]>()
  for (const activity of DASHBOARD_ACTIVITY_ORDER) grouped.set(activity, [])
  for (const row of rows) grouped.get(row.activity)?.push(row)
  // Done mixes finished, unread and interrupted sessions: newest first, not by status priority.
  grouped.get('done')?.sort((a, b) => b.timestamp - a.timestamp)
  return grouped
}

/** How long after finishing a session still counts as "just finished" rather than idle. */
export const RECENTLY_FINISHED_MS = 30 * 60 * 1000

/**
 * Tells the Done column's two kinds of card apart: `finished` ended its turn a moment ago and
 * is worth a look, `idle` has been sitting a while (or was interrupted by a restart).
 */
export function doneKind(row: AgentRow, now: number): 'finished' | 'idle' {
  if (row.stopped) return 'idle'
  return now - row.timestamp < RECENTLY_FINISHED_MS ? 'finished' : 'idle'
}

/**
 * Statuses whose agent, or the prompt it was waiting on, cannot survive a restart. A saved
 * `plan_ready`, `completed` or `unread` stays as it was: the plan or result is in the transcript.
 */
const STOPPED_ON_RESTORE: ReadonlySet<SessionStatusType> = new Set([
  'working',
  'planning',
  'answering',
  'permission',
  'command_approval'
])

type HistoryLookups = Pick<AgentDashboardInput, 'worktrees' | 'connections' | 'projectNames'>

/**
 * Which saved statuses to show next to the live rows, and with what status.
 *
 * - A session with a live row is shown by that row.
 * - A session this run knows a status for, but whose row is not loaded in this window, is
 *   shown from its saved row with the status known now.
 * - Otherwise the saved row stands, unless this run already reported or cleared it.
 */
export function restorableHistory(
  history: readonly AgentStatusHistoryRow[],
  superseded: ReadonlySet<string>,
  sessionStatuses: Readonly<Record<string, DashboardStatusEntry | null | undefined>>,
  liveRowIds: ReadonlySet<string>
): AgentStatusHistoryRow[] {
  return history.flatMap((row) => {
    if (liveRowIds.has(row.session_id)) return []
    const known = sessionStatuses[row.session_id]
    if (known) return [{ ...row, status: known.status, updated_at: known.timestamp }]
    return superseded.has(row.session_id) ? [] : [row]
  })
}

/**
 * Rows for saved statuses, labelled the same way as live rows. A "working" or "waiting" status
 * saved by an earlier run of this computer's Hive is over (that run ended), so it is shown as
 * interrupted. Not so for `current` sessions (known to be in that state right now).
 */
export function buildHistoryRows(
  history: readonly AgentStatusHistoryRow[],
  lookups: HistoryLookups,
  current: ReadonlySet<string> = new Set()
): AgentRow[] {
  const sessionsByWorktree = new Map<string, DashboardSession[]>()
  const sessionsByConnection = new Map<string, DashboardSession[]>()
  const sessionStatuses: Record<string, DashboardStatusEntry> = {}
  for (const row of history) {
    const session: DashboardSession = {
      id: row.session_id,
      name: row.name,
      agent_sdk: row.agent_sdk,
      model_id: row.model_id,
      session_type: row.session_type
    }
    const target = row.connection_id
      ? sessionsByConnection.set(row.connection_id, [
          ...(sessionsByConnection.get(row.connection_id) ?? []),
          session
        ])
      : row.worktree_id
        ? sessionsByWorktree.set(row.worktree_id, [
            ...(sessionsByWorktree.get(row.worktree_id) ?? []),
            session
          ])
        : null
    if (!target) continue
    sessionStatuses[row.session_id] = { status: row.status, timestamp: row.updated_at }
  }
  return buildAgentRows({
    ...lookups,
    sessionsByWorktree,
    sessionsByConnection,
    sessionStatuses
  }).map((row) =>
    STOPPED_ON_RESTORE.has(row.status) && !current.has(row.sessionId)
      ? { ...row, activity: 'done' as const, stopped: true }
      : row
  )
}
