import type { AgentStatusRecord, AgentStatusSync } from '@shared/agent-status-history'
import type { SessionStatusType } from '@shared/types/session-status'

export interface StatusEntryLike {
  status: SessionStatusType
  timestamp: number
}

export type StatusMap = Readonly<Record<string, StatusEntryLike | null | undefined>>

/**
 * What to save after the live status map changed from `prev` to `next`: entries that are new or
 * differ from what was last saved, and sessions whose status is gone. `saved` tracks what the
 * database holds for this run (`status:timestamp` per session) and is updated in place.
 */
export function diffStatuses(
  prev: StatusMap,
  next: StatusMap,
  saved: Map<string, string>
): AgentStatusSync {
  const upserts: AgentStatusRecord[] = []
  const removes: string[] = []
  for (const [id, entry] of Object.entries(next)) {
    if (prev[id] === entry) continue
    if (!entry) {
      if (saved.delete(id) || prev[id]) removes.push(id)
      continue
    }
    const key = `${entry.status}:${entry.timestamp}`
    if (saved.get(id) === key) continue
    saved.set(id, key)
    upserts.push({ session_id: id, status: entry.status, updated_at: entry.timestamp })
  }
  for (const id of Object.keys(prev)) {
    if (id in next) continue
    saved.delete(id)
    removes.push(id)
  }
  return { upserts, removes }
}
