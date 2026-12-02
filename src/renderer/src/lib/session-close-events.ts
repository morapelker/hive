/**
 * Tells whoever cares that a session was closed (its tab closed, its worktree or connection
 * archived, its ticket finished, …). Kept out of the session store so listeners need not import
 * it.
 */
const listeners = new Set<(sessionId: string) => void>()

export function onSessionClosed(listener: (sessionId: string) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function emitSessionClosed(sessionId: string): void {
  for (const listener of listeners) {
    try {
      listener(sessionId)
    } catch {
      // A listener must never break closing a session.
    }
  }
}
