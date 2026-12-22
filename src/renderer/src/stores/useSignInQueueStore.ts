// The renderer side of the sign-in queue (Settings › Accounts › "Refresh sign-ins"): the server
// keeps the queue (saved Claude accounts signed in to again, one at a time, through auto
// sign-in) and publishes the whole of it on every change; this store reads it once, follows it,
// and holds the latest for Settings › Accounts, which lists it with Cancel.
//
// It also tells the person how each one ended, from the difference between one snapshot and the
// next: "Signed in as …" with the saved accounts reloaded when one finishes, and the reason when
// one fails. Each is said once, and accounts that fail for one reason in one change are said in
// one notice. The first queue this window sees is where it starts from: what is already in it
// is not news.
import { create } from 'zustand'
import type { SignInQueueItem, SignInQueueSnapshot } from '@shared/types/sign-in-queue'
import { accountApi } from '@/api/account-api'
import { onRpcOpen } from '@/api/rpc-open'
import { toast } from '@/lib/toast'
import { useAccountStore } from './useAccountStore'
import { useUsageStore } from './useUsageStore'

interface SignInQueueState {
  /** The queue as the server last sent it; null until one arrived. */
  snapshot: SignInQueueSnapshot | null
  /** Reads the queue and follows it. Called once from the app layout; returns the stop. */
  start: () => () => void
  /** Takes a waiting account out, or cancels the sign-in that is running. */
  cancel: (itemId: string) => Promise<void>
  /** Cancels every account that waits or runs. */
  cancelAll: () => Promise<void>
}

type Notice = 'done' | 'failed'

let stopStart: (() => void) | null = null
/** What was already said about each item (by epoch and id), so nothing is said twice. */
const announced = new Map<string, Set<Notice>>()

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const itemKey = (snapshot: SignInQueueSnapshot, item: SignInQueueItem): string =>
  `${snapshot.epoch}\u0000${item.id}`

/** True the first time it is asked for that item and notice. */
const firstTime = (key: string, notice: Notice): boolean => {
  const said = announced.get(key) ?? new Set<Notice>()
  announced.set(key, said)
  if (said.has(notice)) return false
  said.add(notice)
  return true
}

const reloadAccounts = (): void => {
  // The same two reads the login store makes after a sign-in
  useUsageStore
    .getState()
    .loadSavedAccounts('anthropic')
    .catch(() => {})
  void useAccountStore.getState().fetchEmail('anthropic')
}

/** Says what is new in `next`. `held` is the queue this window knew before, if any. */
const announce = (held: SignInQueueSnapshot | null, next: SignInQueueSnapshot): void => {
  if (!held) {
    // Where this window starts from: these accounts may have ended before it looked. Only what
    // happens to them from here on is said.
    for (const item of next.items) {
      const key = itemKey(next, item)
      if (item.state === 'done' || item.state === 'failed') firstTime(key, item.state)
    }
    return
  }

  // The accounts that just failed, by the reason: one notice per reason. Auto sign-in being
  // switched off fails every account that waits in one change, and that is one piece of news.
  const failed = new Map<string, SignInQueueItem[]>()
  let signedIn = false
  for (const item of next.items) {
    const key = itemKey(next, item)
    if (item.state === 'done' && firstTime(key, 'done')) {
      signedIn = true
      toast.success(`Signed in as ${item.signedInEmail ?? item.email}`)
    }
    if (item.state === 'failed' && firstTime(key, 'failed')) {
      const reason = item.error ?? ''
      failed.set(reason, [...(failed.get(reason) ?? []), item])
    }
  }

  for (const [reason, items] of failed) {
    const what = items.length === 1 ? items[0].email : `${items.length} Claude accounts`
    toast.error(reason ? `Could not sign in to ${what}: ${reason}` : `Could not sign in to ${what}`)
  }
  if (signedIn) reloadAccounts()

  // An account the queue no longer remembers never comes back: forget what was said of it
  const present = new Set(next.items.map((item) => itemKey(next, item)))
  for (const key of [...announced.keys()]) {
    if (!present.has(key)) announced.delete(key)
  }
}

const accept = (next: SignInQueueSnapshot): void => {
  const held = useSignInQueueStore.getState().snapshot
  // The first read and the events travel apart: an answer a newer one overtook is dropped.
  // Another epoch is another run of the server, whose queue replaces this one whole.
  if (held && held.epoch === next.epoch && next.revision < held.revision) return
  useSignInQueueStore.setState({ snapshot: next })
  announce(held, next)
}

const read = (): void => {
  accountApi.signInQueue().then(
    (snapshot) => {
      // Null when the server sent anything else (a test stub)
      if (snapshot) accept(snapshot)
    },
    (error: unknown) => {
      console.warn('[sign-in-queue] could not read the sign-in queue', error)
    }
  )
}

export const useSignInQueueStore = create<SignInQueueState>()(() => ({
  snapshot: null,

  start: () => {
    if (stopStart) return stopStart
    const stops: (() => void)[] = []
    // Followed BEFORE the read, so no change falls between the two
    try {
      const off = accountApi.onSignInQueueChanged(accept)
      if (typeof off === 'function') stops.push(off)
    } catch (error) {
      // No RPC client (tests, detached windows)
      console.warn('[sign-in-queue] could not follow the sign-in queue', error)
    }
    // The server restarted: the queue it has now is a new, empty one
    stops.push(onRpcOpen(read))
    read()
    stopStart = () => {
      for (const stop of stops) stop()
      stopStart = null
    }
    return stopStart
  },

  cancel: async (itemId) => {
    try {
      // The queue as it is afterwards arrives as a change
      await accountApi.signInQueueCancel(itemId)
    } catch (error) {
      toast.error(`Could not cancel the sign-in: ${describe(error)}`)
    }
  },

  cancelAll: async () => {
    try {
      await accountApi.signInQueueCancelAll()
    } catch (error) {
      toast.error(`Could not cancel the sign-ins: ${describe(error)}`)
    }
  }
}))

/**
 * Selector: the queue is signing in to an account right now. There is one sign-in slot for
 * Claude and OpenAI together, so "Add account" and "Sign in again" wait meanwhile.
 */
export const selectQueuedSignInRunning = (state: Pick<SignInQueueState, 'snapshot'>): boolean =>
  state.snapshot?.items.some((item) => item.state === 'running') ?? false

/** Test seam: stop following, and forget the queue and what was said of it. */
export const resetSignInQueueStoreForTests = (): void => {
  stopStart?.()
  announced.clear()
  useSignInQueueStore.setState({ snapshot: null })
}
