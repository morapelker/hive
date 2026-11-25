import { create } from 'zustand'

/** A pull that git refused for want of a pull strategy, waiting on the user's answer. */
export interface PullStrategyRequest {
  id: number
  worktreePath: string
}

interface PullStrategyPromptState {
  /** The waiting pulls, oldest first. The dialog shows the first. */
  requests: PullStrategyRequest[]
  /**
   * Opens the pull-setup dialog for a pull (behind any already open). Resolves true when the
   * user chose to set the strategy and pull again, false when they left it.
   */
  ask: (worktreePath: string) => Promise<boolean>
  /**
   * Answers the pull on show. `forAll` gives the pulls queued behind it the same answer,
   * as when the choice was remembered.
   */
  answer: (configure: boolean, forAll?: boolean) => void
}

// Kept out of the store: a resolver is not state, and nothing renders from it.
const resolvers = new Map<number, (configure: boolean) => void>()
let nextRequestId = 1

export const usePullStrategyPromptStore = create<PullStrategyPromptState>()((set, get) => ({
  requests: [],

  ask: (worktreePath) =>
    new Promise<boolean>((resolve) => {
      const id = nextRequestId++
      resolvers.set(id, resolve)
      set((state) => ({ requests: [...state.requests, { id, worktreePath }] }))
    }),

  answer: (configure, forAll = false) => {
    const { requests } = get()
    const answered = forAll ? requests : requests.slice(0, 1)
    if (answered.length === 0) return
    set({ requests: requests.slice(answered.length) })
    for (const request of answered) {
      resolvers.get(request.id)?.(configure)
      resolvers.delete(request.id)
    }
  }
}))
