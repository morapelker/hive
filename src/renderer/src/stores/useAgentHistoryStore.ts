import { create } from 'zustand'
import type { AgentStatusHistoryRow } from '@shared/agent-status-history'
import { agentStatusApi } from '@/api/agent-status-api'

interface AgentHistoryState {
  /** Statuses saved by earlier runs, read once at startup. */
  rows: AgentStatusHistoryRow[]
  /**
   * Sessions whose status changed or cleared during this run. Their saved row is out of date,
   * so the live status (or its absence) wins over it.
   */
  superseded: ReadonlySet<string>
  load: () => Promise<void>
  supersede: (sessionIds: readonly string[]) => void
}

export const useAgentHistoryStore = create<AgentHistoryState>((set, get) => ({
  rows: [],
  superseded: new Set(),
  load: async () => {
    try {
      const rows = await agentStatusApi.history()
      set({ rows })
    } catch {
      // History is a convenience; the board still works from live statuses.
    }
  },
  supersede: (sessionIds) => {
    if (sessionIds.length === 0) return
    const next = new Set(get().superseded)
    for (const id of sessionIds) next.add(id)
    set({ superseded: next })
  }
}))
