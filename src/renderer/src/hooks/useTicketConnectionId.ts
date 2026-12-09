import { useCallback, useEffect } from 'react'
import { useSessionConnectionStore } from '@/stores/useSessionConnectionStore'
import { useSessionStore } from '@/stores/useSessionStore'

/**
 * The connection a ticket's session runs in, or null.
 *
 * The session store answers when the connection's sessions are loaded there (they load once the
 * connection is opened). Otherwise, with `lookUp`, the session's own row is read once, so the
 * answer does not depend on which board or connection was opened before.
 *
 * @param sessionId the ticket's current session (null: no session)
 * @param lookUp read the session's row when the session store does not hold the session
 */
export function useTicketConnectionId(sessionId: string | null, lookUp: boolean): string | null {
  // Selectors return primitives (string | null): a new object per evaluation would re-render
  // the card on every store change.
  const loadedConnectionId = useSessionStore(
    useCallback(
      (state) => {
        if (!sessionId) return null
        for (const [connectionId, sessions] of state.sessionsByConnection.entries()) {
          if (sessions.some((s) => s.id === sessionId)) return connectionId
        }
        return null
      },
      [sessionId]
    )
  )

  const lookedUpConnectionId = useSessionConnectionStore(
    useCallback(
      (state) => (sessionId && lookUp ? (state.connectionBySession[sessionId] ?? null) : null),
      [sessionId, lookUp]
    )
  )

  useEffect(() => {
    if (!sessionId || !lookUp || loadedConnectionId) return
    // A session the store holds under a worktree runs in no connection: nothing to read
    for (const sessions of useSessionStore.getState().sessionsByWorktree.values()) {
      if (sessions.some((s) => s.id === sessionId)) return
    }
    useSessionConnectionStore.getState().resolve(sessionId)
  }, [sessionId, lookUp, loadedConnectionId])

  return loadedConnectionId ?? lookedUpConnectionId
}
