import { useEffect } from 'react'
import { agentStatusApi } from '@/api/agent-status-api'
import { diffStatuses } from '@/lib/agent-status-persistence'
import { useAgentHistoryStore } from '@/stores/useAgentHistoryStore'
import { useSessionStore } from '@/stores/useSessionStore'
import { useWorktreeStatusStore } from '@/stores/useWorktreeStatusStore'
import type { AgentStatusRecord } from '@shared/agent-status-history'

const FLUSH_DELAY_MS = 500
const RETRY_DELAY_MS = 5000

/**
 * Keeps the Agents board across restarts: loads what earlier runs saved, and saves every
 * session status change (debounced) so the next run can show it.
 */
export function useAgentStatusPersistence(): void {
  useEffect(() => {
    void useAgentHistoryStore.getState().load()

    const saved = new Map<string, string>()
    const upserts = new Map<string, AgentStatusRecord>()
    const removes = new Set<string>()
    let timer: ReturnType<typeof setTimeout> | null = null

    const flush = (): void => {
      timer = null
      if (upserts.size === 0 && removes.size === 0) return
      const batch = { upserts: [...upserts.values()], removes: [...removes] }
      upserts.clear()
      removes.clear()
      agentStatusApi.sync(batch).catch(() => {
        // Put the batch back, unless a newer change for the same session came in meanwhile,
        // and try again a little later.
        for (const r of batch.upserts) {
          if (!upserts.has(r.session_id) && !removes.has(r.session_id)) upserts.set(r.session_id, r)
        }
        for (const id of batch.removes) {
          if (!upserts.has(id)) removes.add(id)
        }
        if (!disposed) retry()
      })
    }

    const schedule = (): void => {
      if (timer === null) timer = setTimeout(flush, FLUSH_DELAY_MS)
    }

    let disposed = false
    const retry = (): void => {
      if (timer === null) timer = setTimeout(flush, RETRY_DELAY_MS)
    }

    let prev = useWorktreeStatusStore.getState().sessionStatuses
    const unsubscribe = useWorktreeStatusStore.subscribe((state) => {
      const next = state.sessionStatuses
      if (next === prev) return
      const diff = diffStatuses(prev, next, saved)
      prev = next
      if (diff.upserts.length === 0 && diff.removes.length === 0) return
      useAgentHistoryStore
        .getState()
        .supersede([...diff.upserts.map((r) => r.session_id), ...diff.removes])
      for (const r of diff.upserts) {
        removes.delete(r.session_id)
        upserts.set(r.session_id, r)
      }
      for (const id of diff.removes) {
        upserts.delete(id)
        removes.add(id)
      }
      schedule()
    })

    // Opening a restored session counts as seeing it, like a live "done" clearing when its
    // worktree opens: drop it from the saved board.
    const unsubscribeActive = useSessionStore.subscribe((state, before) => {
      const id = state.activeSessionId
      if (!id || id === before.activeSessionId) return
      const history = useAgentHistoryStore.getState()
      if (history.superseded.has(id) || !history.rows.some((r) => r.session_id === id)) return
      history.supersede([id])
      upserts.delete(id)
      removes.add(id)
      schedule()
    })

    const flushNow = (): void => {
      if (timer !== null) clearTimeout(timer)
      flush()
    }
    window.addEventListener('pagehide', flushNow)
    return () => {
      window.removeEventListener('pagehide', flushNow)
      unsubscribe()
      unsubscribeActive()
      disposed = true
      flushNow()
    }
  }, [])
}
