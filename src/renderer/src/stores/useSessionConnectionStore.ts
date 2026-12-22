import { create } from 'zustand'
import { dbApi } from '@/api/db-api'

interface SessionConnectionState {
  /**
   * Session id → the connection the session runs in (null: none), as its own row says.
   * A session never changes connection, so an answer is kept for as long as the app runs.
   */
  connectionBySession: Record<string, string | null>
  /** Read the session's row once; a read that failed is made again by the next caller. */
  resolve: (sessionId: string) => void
}

const inFlight = new Set<string>()

/**
 * Which connection a session runs in, for sessions the session store does not hold.
 *
 * Why its own store: `useSessionStore.sessionsByConnection` holds a connection's sessions only
 * once that connection was opened (or hovered in the sidebar next to the pinned board), so a
 * ticket card cannot tell from it alone that its session runs in a connection. Loading every
 * connection's sessions for that would also touch their tab order; this reads one row per
 * ticket instead, and only the ticket cards listen.
 */
export const useSessionConnectionStore = create<SessionConnectionState>()((set, get) => ({
  connectionBySession: {},
  resolve: (sessionId) => {
    if (sessionId in get().connectionBySession || inFlight.has(sessionId)) return
    inFlight.add(sessionId)
    void (async () => {
      try {
        const session = await dbApi.session.get<{ connection_id: string | null }>(sessionId)
        set((state) => ({
          connectionBySession: {
            ...state.connectionBySession,
            [sessionId]: session?.connection_id ?? null
          }
        }))
      } catch {
        // Not known: the card shows no connection, as it did
      } finally {
        inFlight.delete(sessionId)
      }
    })()
  }
}))
