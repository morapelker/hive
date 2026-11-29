import type { SessionStatusType } from './types/session-status'

/** How long a saved agent status stays on the Agents board. */
export const AGENT_STATUS_RETENTION_MS = 7 * 24 * 60 * 60 * 1000

/** Most rows one history read returns. */
export const AGENT_STATUS_HISTORY_LIMIT = 500

export const AGENT_STATUS_VALUES = [
  'working',
  'planning',
  'answering',
  'permission',
  'command_approval',
  'unread',
  'completed',
  'plan_ready'
] as const satisfies readonly SessionStatusType[]

/** One session's last reported status. `updated_at` is epoch milliseconds. */
export interface AgentStatusRecord {
  session_id: string
  status: SessionStatusType
  updated_at: number
}

/** A saved status joined with what the Agents board needs to label and open the session. */
export interface AgentStatusHistoryRow extends AgentStatusRecord {
  name: string | null
  worktree_id: string | null
  project_id: string
  connection_id: string | null
  model_id: string | null
  agent_sdk: string
  session_type: string
}

export interface AgentStatusSync {
  upserts: AgentStatusRecord[]
  /** Sessions whose status was cleared, so they leave the saved board too. */
  removes: string[]
}
