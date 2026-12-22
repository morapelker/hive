// The renderer's sign-in queue: it is read once and followed, an answer a newer one overtook is
// dropped, another run of the server replaces the queue, and the person is told once of each
// account that signs in or fails, with the saved accounts reloaded after a sign-in. Accounts
// that fail together for one reason are told of in one notice. What was in the queue before
// this window looked is not announced.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServerEvent } from '@shared/rpc/protocol'
import type { SignInQueueItem, SignInQueueSnapshot } from '@shared/types/sign-in-queue'
import { resetRendererRpcClientForTests } from '@/api/rpc-client'
import { installRpcTestDouble, leaveQuietRpcClient } from '@/lib/rpc-test-double'

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn()
}))
vi.mock('@/lib/toast', () => ({ toast: toastMock }))

import { useAccountStore } from './useAccountStore'
import { useUsageStore } from './useUsageStore'
import {
  resetSignInQueueStoreForTests,
  selectQueuedSignInRunning,
  useSignInQueueStore
} from './useSignInQueueStore'

type Listener = (event: ServerEvent) => void

const CHANNEL = 'accounts:signInQueue'

const item = (overrides: Partial<SignInQueueItem> = {}): SignInQueueItem => ({
  id: 'i1',
  email: 'a@x.com',
  state: 'queued',
  queuedAt: 1_000,
  startedAt: null,
  endedAt: null,
  stage: null,
  stageDetail: null,
  error: null,
  signedInEmail: null,
  ...overrides
})

const snapshot = (
  revision: number,
  items: SignInQueueItem[] = [],
  overrides: Partial<SignInQueueSnapshot> = {}
): SignInQueueSnapshot => ({
  epoch: 'run-1',
  revision,
  available: true,
  unavailableReason: null,
  waitingForLocalSignIn: false,
  items,
  ...overrides
})

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('useSignInQueueStore', () => {
  let request: ReturnType<typeof vi.fn>
  let subscribe: ReturnType<typeof vi.fn>
  let listeners: Map<string, Set<Listener>>
  let openListeners: Set<() => void>
  /** What `accountOps.signInQueue` answers. */
  let served: unknown

  const emit = (payload: unknown): void => {
    for (const listener of listeners.get(CHANNEL) ?? []) listener({ channel: CHANNEL, payload })
  }
  const callsOf = (method: string): unknown[][] =>
    request.mock.calls.filter(([called]) => called === method)
  /** Starts following with `first` as the queue the window finds. */
  const startWith = async (first: unknown): Promise<() => void> => {
    served = first
    const stop = useSignInQueueStore.getState().start()
    await flush()
    return stop
  }

  beforeEach(() => {
    listeners = new Map()
    openListeners = new Set()
    served = null
    request = vi.fn(async (method: string) => {
      if (method === 'accountOps.signInQueue') return served
      if (method === 'accountOps.listSaved') return []
      if (method === 'accountOps.getClaudeEmail') return 'active@example.com'
      return null
    })
    subscribe = vi.fn((channel: string, listener: Listener) => {
      const set = listeners.get(channel) ?? new Set<Listener>()
      set.add(listener)
      listeners.set(channel, set)
      return () => set.delete(listener)
    })
    installRpcTestDouble({
      request,
      subscribe,
      onOpen: vi.fn((listener: () => void) => {
        openListeners.add(listener)
        return () => openListeners.delete(listener)
      })
    })
    resetSignInQueueStoreForTests()
    useAccountStore.setState({ anthropicEmail: null, openaiEmail: null })
  })

  afterEach(() => {
    resetSignInQueueStoreForTests()
    leaveQuietRpcClient()
    vi.clearAllMocks()
  })

  describe('reading and following', () => {
    it('reads the queue once and then follows every change of it', async () => {
      const first = snapshot(1, [item()])
      await startWith(first)

      expect(callsOf('accountOps.signInQueue')).toEqual([['accountOps.signInQueue', {}]])
      expect(subscribe).toHaveBeenCalledTimes(1)
      expect(subscribe.mock.calls[0][0]).toBe(CHANNEL)
      expect(useSignInQueueStore.getState().snapshot).toEqual(first)

      const second = snapshot(2, [item({ state: 'running', stage: 'entering-email' })])
      emit(second)
      expect(useSignInQueueStore.getState().snapshot).toEqual(second)
    })

    it('follows before it reads, so no change falls between the two', async () => {
      let followedWhenRead = false
      request.mockImplementation(async (method: string) => {
        if (method === 'accountOps.signInQueue') followedWhenRead = listeners.has(CHANNEL)
        return snapshot(1)
      })
      useSignInQueueStore.getState().start()
      await flush()
      expect(followedWhenRead).toBe(true)
    })

    it('starts once however often it is asked, and stops following when stopped', async () => {
      const stop = await startWith(snapshot(1))
      const again = useSignInQueueStore.getState().start()
      await flush()

      expect(again).toBe(stop)
      expect(subscribe).toHaveBeenCalledTimes(1)
      expect(callsOf('accountOps.signInQueue')).toHaveLength(1)

      stop()
      expect(listeners.get(CHANNEL)?.size).toBe(0)
      expect(openListeners.size).toBe(0)
      emit(snapshot(2, [item()]))
      expect(useSignInQueueStore.getState().snapshot).toEqual(snapshot(1))

      // Stopped for good: it can be started afresh
      useSignInQueueStore.getState().start()
      expect(subscribe).toHaveBeenCalledTimes(2)
    })

    it('holds nothing when the server sends anything but a queue', async () => {
      for (const junk of [null, 'queue', 7, {}, { epoch: 'run-1', revision: 1 }, { items: [] }]) {
        resetSignInQueueStoreForTests()
        await startWith(junk)
        expect(useSignInQueueStore.getState().snapshot, JSON.stringify(junk)).toBeNull()
        emit(junk)
        expect(useSignInQueueStore.getState().snapshot, JSON.stringify(junk)).toBeNull()
      }
      expect(toastMock.info).not.toHaveBeenCalled()
      expect(toastMock.error).not.toHaveBeenCalled()
    })

    it('survives a read that fails, and takes the next change as the queue', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      request.mockRejectedValueOnce(new Error('socket closed'))
      useSignInQueueStore.getState().start()
      await flush()
      expect(useSignInQueueStore.getState().snapshot).toBeNull()
      expect(warn).toHaveBeenCalled()

      emit(snapshot(3, [item()]))
      expect(useSignInQueueStore.getState().snapshot?.revision).toBe(3)
      warn.mockRestore()
    })

    it('works with a client whose subscribe returns nothing, as test stubs do', async () => {
      installRpcTestDouble({ request, subscribe: vi.fn() })
      served = snapshot(1, [item()])
      const stop = useSignInQueueStore.getState().start()
      await flush()
      expect(useSignInQueueStore.getState().snapshot?.items).toHaveLength(1)
      expect(() => stop()).not.toThrow()
    })

    it('does not throw without an RPC client', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      resetRendererRpcClientForTests()
      let stop: (() => void) | undefined
      expect(() => {
        stop = useSignInQueueStore.getState().start()
      }).not.toThrow()
      // Microtasks only: no timer of the app is to fire while there is no client at all
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
      expect(useSignInQueueStore.getState().snapshot).toBeNull()
      expect(() => stop?.()).not.toThrow()
      leaveQuietRpcClient()
      warn.mockRestore()
    })

    it('reads the queue again when the socket to the server reopens', async () => {
      await startWith(snapshot(4, [item()]))
      // The server restarted: another run, an empty queue
      served = snapshot(0, [], { epoch: 'run-2' })
      for (const listener of openListeners) listener()
      await flush()

      expect(callsOf('accountOps.signInQueue')).toHaveLength(2)
      expect(useSignInQueueStore.getState().snapshot).toEqual(snapshot(0, [], { epoch: 'run-2' }))
    })
  })

  describe('which snapshot is kept', () => {
    it('drops a snapshot older than the one it holds', async () => {
      const held = snapshot(5, [item({ state: 'running' })])
      await startWith(held)

      emit(snapshot(4, [item()]))
      expect(useSignInQueueStore.getState().snapshot).toEqual(held)

      const newer = snapshot(6, [item({ state: 'done', signedInEmail: 'a@x.com' })])
      emit(newer)
      expect(useSignInQueueStore.getState().snapshot).toEqual(newer)
    })

    it('drops a first read that a change overtook', async () => {
      let answer: (value: unknown) => void = () => undefined
      request.mockImplementation(
        (method: string) =>
          new Promise((resolve) => {
            if (method === 'accountOps.signInQueue') answer = resolve
            else resolve(null)
          })
      )
      useSignInQueueStore.getState().start()
      emit(snapshot(8, [item({ state: 'running' })]))
      answer(snapshot(7, [item()]))
      await flush()

      expect(useSignInQueueStore.getState().snapshot?.revision).toBe(8)
    })

    it('lets another run of the server replace the queue, whatever its revision', async () => {
      await startWith(snapshot(9, [item(), item({ id: 'i2', email: 'b@x.com' })]))

      const restarted = snapshot(0, [], { epoch: 'run-2' })
      emit(restarted)
      expect(useSignInQueueStore.getState().snapshot).toEqual(restarted)

      // And the new run's own order applies from there
      emit(snapshot(2, [item({ id: 'n1' })], { epoch: 'run-2' }))
      emit(snapshot(1, [], { epoch: 'run-2' }))
      expect(useSignInQueueStore.getState().snapshot?.revision).toBe(2)
    })
  })

  describe('what the person is told', () => {
    it('announces nothing that was already in the queue when the window looked', async () => {
      await startWith(
        snapshot(12, [
          item({ id: 'd1', email: 'done@x.com', state: 'done', signedInEmail: 'done@x.com' }),
          item({ id: 'f1', email: 'failed@x.com', state: 'failed', error: 'No code arrived' }),
          item({ id: 'r1', email: 'running@x.com', state: 'running' }),
          item({ id: 'q1', email: 'queued@x.com' })
        ])
      )

      expect(toastMock.info).not.toHaveBeenCalled()
      expect(toastMock.success).not.toHaveBeenCalled()
      expect(toastMock.error).not.toHaveBeenCalled()
      expect(callsOf('accountOps.listSaved')).toHaveLength(0)

      // The same queue again changes nothing
      emit(snapshot(13, useSignInQueueStore.getState().snapshot!.items))
      expect(toastMock.info).not.toHaveBeenCalled()
      expect(toastMock.success).not.toHaveBeenCalled()
      expect(toastMock.error).not.toHaveBeenCalled()
    })

    it('says who signed in, once, and reloads the saved accounts', async () => {
      await startWith(snapshot(1, [item({ state: 'running' })]))
      const saved = [
        {
          id: 'acc-1',
          provider: 'anthropic',
          email: 'a@x.com',
          last_usage: null,
          last_fetched_at: null,
          status: 'ok',
          last_error: null,
          created_at: '2026-01-01T00:00:00.000Z',
          plan: null
        }
      ]
      request.mockImplementation(async (method: string) => {
        if (method === 'accountOps.listSaved') return saved
        if (method === 'accountOps.getClaudeEmail') return 'active@example.com'
        return null
      })

      const done = item({ state: 'done', signedInEmail: 'a@x.com', endedAt: 2_000 })
      emit(snapshot(2, [done]))
      await flush()

      expect(toastMock.success).toHaveBeenCalledTimes(1)
      expect(toastMock.success).toHaveBeenCalledWith('Signed in as a@x.com')
      // The same two reads the login store makes after a sign-in
      expect(callsOf('accountOps.listSaved')).toEqual([
        ['accountOps.listSaved', { provider: 'anthropic' }]
      ])
      expect(callsOf('accountOps.getClaudeEmail')).toHaveLength(1)
      expect(useUsageStore.getState().savedAccounts.anthropic).toEqual(saved)
      expect(useAccountStore.getState().anthropicEmail).toBe('active@example.com')

      emit(snapshot(3, [done]))
      emit(snapshot(4, [done, item({ id: 'i2', email: 'b@x.com' })]))
      await flush()
      expect(toastMock.success).toHaveBeenCalledTimes(1)
      expect(callsOf('accountOps.listSaved')).toHaveLength(1)
    })

    it('names the account that really signed in when a person stepped in with another', async () => {
      await startWith(snapshot(1, [item({ state: 'running', stage: 'needs-human' })]))
      emit(snapshot(2, [item({ state: 'done', signedInEmail: 'other@x.com' })]))
      expect(toastMock.success).toHaveBeenCalledWith('Signed in as other@x.com')

      // Without one, the account that was asked for
      emit(snapshot(3, [item({ id: 'i9', email: 'z@x.com', state: 'done' })]))
      expect(toastMock.success).toHaveBeenLastCalledWith('Signed in as z@x.com')
    })

    it('reloads the saved accounts once when two sign-ins end in one change', async () => {
      await startWith(
        snapshot(1, [item({ state: 'running' }), item({ id: 'i2', email: 'b@x.com' })])
      )
      emit(
        snapshot(2, [
          item({ state: 'done', signedInEmail: 'a@x.com' }),
          item({ id: 'i2', email: 'b@x.com', state: 'done', signedInEmail: 'b@x.com' })
        ])
      )
      await flush()
      expect(toastMock.success).toHaveBeenCalledTimes(2)
      expect(callsOf('accountOps.listSaved')).toHaveLength(1)
    })

    it('says once why an account could not be signed in to', async () => {
      await startWith(snapshot(1, [item({ state: 'running' })]))

      const failed = item({ state: 'failed', error: 'Nobody finished the sign-in in time' })
      emit(snapshot(2, [failed]))
      emit(snapshot(3, [failed]))

      expect(toastMock.error).toHaveBeenCalledTimes(1)
      expect(toastMock.error).toHaveBeenCalledWith(
        'Could not sign in to a@x.com: Nobody finished the sign-in in time'
      )
      // Nothing was added: nothing to reload
      await flush()
      expect(callsOf('accountOps.listSaved')).toHaveLength(0)

      emit(snapshot(4, [failed, item({ id: 'i2', email: 'b@x.com', state: 'failed' })]))
      expect(toastMock.error).toHaveBeenLastCalledWith('Could not sign in to b@x.com')
    })

    it('says it in the words the queue gives for a sign-in nobody stepped in for', async () => {
      await startWith(
        snapshot(1, [
          item({
            state: 'running',
            stage: 'needs-human',
            stageDetail: 'SMS verification code required — enter it in the Chrome window'
          })
        ])
      )

      // The two minutes ran out: the queue closed the window and says what was needed
      emit(
        snapshot(2, [
          item({
            state: 'failed',
            error: 'Nobody stepped in in time: SMS verification code required'
          })
        ])
      )

      expect(toastMock.error).toHaveBeenCalledTimes(1)
      expect(toastMock.error).toHaveBeenCalledWith(
        'Could not sign in to a@x.com: Nobody stepped in in time: SMS verification code required'
      )
    })

    it('says it in one notice when several accounts fail at once for the same reason', async () => {
      const waiting = Array.from({ length: 12 }, (_, index) =>
        item({ id: `i${index + 1}`, email: `user${index + 1}@x.com` })
      )
      await startWith(snapshot(1, waiting))

      // Auto sign-in was switched off: the queue fails every account that waits in one change
      const reason = 'Auto sign-in was switched off'
      const failed = waiting.map(
        (queued) => ({ ...queued, state: 'failed', error: reason }) as const
      )
      emit(snapshot(2, failed))

      expect(toastMock.error).toHaveBeenCalledTimes(1)
      expect(toastMock.error).toHaveBeenCalledWith(
        'Could not sign in to 12 Claude accounts: Auto sign-in was switched off'
      )

      // Said once: the same queue again is not news
      emit(snapshot(3, failed))
      expect(toastMock.error).toHaveBeenCalledTimes(1)
    })

    it('says it per reason when accounts fail at once for different reasons', async () => {
      await startWith(
        snapshot(1, [
          item({ id: 'i1', email: 'a@x.com', state: 'running' }),
          item({ id: 'i2', email: 'b@x.com' }),
          item({ id: 'i3', email: 'c@x.com' }),
          item({ id: 'i4', email: 'd@x.com' }),
          item({ id: 'i5', email: 'e@x.com' }),
          item({ id: 'i6', email: 'f@x.com' })
        ])
      )

      const off = 'Auto sign-in was switched off'
      emit(
        snapshot(2, [
          item({ id: 'i1', email: 'a@x.com', state: 'failed', error: 'Login timed out' }),
          item({ id: 'i2', email: 'b@x.com', state: 'failed', error: off }),
          item({ id: 'i3', email: 'c@x.com', state: 'failed', error: off }),
          item({ id: 'i4', email: 'd@x.com', state: 'failed' }),
          item({ id: 'i5', email: 'e@x.com', state: 'failed', error: null }),
          // Not a failure: it is not counted with any of them
          item({ id: 'i6', email: 'f@x.com', state: 'cancelled', error: off })
        ])
      )

      // One account is named; several are counted; a failure without a reason has no colon
      expect(toastMock.error.mock.calls).toEqual([
        ['Could not sign in to a@x.com: Login timed out'],
        ['Could not sign in to 2 Claude accounts: Auto sign-in was switched off'],
        ['Could not sign in to 2 Claude accounts']
      ])
    })

    it('counts only the accounts that failed in this change, not the ones it told of before', async () => {
      const reason = 'The code server did not answer'
      await startWith(
        snapshot(1, [
          item({ id: 'i1', email: 'a@x.com', state: 'running' }),
          item({ id: 'i2', email: 'b@x.com' }),
          item({ id: 'i3', email: 'c@x.com' })
        ])
      )

      // The code server is down: the accounts fail one after another, a change each
      const first = item({ id: 'i1', email: 'a@x.com', state: 'failed', error: reason })
      emit(snapshot(2, [first, item({ id: 'i2', email: 'b@x.com' }), item({ id: 'i3' })]))
      expect(toastMock.error).toHaveBeenLastCalledWith(
        'Could not sign in to a@x.com: The code server did not answer'
      )

      emit(
        snapshot(3, [
          first,
          item({ id: 'i2', email: 'b@x.com', state: 'failed', error: reason }),
          item({ id: 'i3', email: 'c@x.com', state: 'failed', error: reason })
        ])
      )
      expect(toastMock.error).toHaveBeenCalledTimes(2)
      expect(toastMock.error).toHaveBeenLastCalledWith(
        'Could not sign in to 2 Claude accounts: The code server did not answer'
      )
    })

    it('says nothing when the person cancels one', async () => {
      await startWith(snapshot(1, [item({ state: 'running' })]))
      emit(snapshot(2, [item({ state: 'cancelled', endedAt: 2_000 })]))
      expect(toastMock.success).not.toHaveBeenCalled()
      expect(toastMock.error).not.toHaveBeenCalled()
      expect(toastMock.info).not.toHaveBeenCalled()
    })

    it('tells of an account that is added and fails before the window sees it wait', async () => {
      await startWith(snapshot(1))
      emit(snapshot(2, [item({ state: 'failed', error: 'Auto sign-in was switched off' })]))

      expect(toastMock.error).toHaveBeenCalledWith(
        'Could not sign in to a@x.com: Auto sign-in was switched off'
      )
    })

    it('announces what a new run of the server takes in, also for an id it saw before', async () => {
      await startWith(snapshot(3, [item({ state: 'done', signedInEmail: 'a@x.com' })]))
      expect(toastMock.success).not.toHaveBeenCalled()

      emit(snapshot(1, [item()], { epoch: 'run-2' }))
      emit(snapshot(2, [item({ state: 'done', signedInEmail: 'a@x.com' })], { epoch: 'run-2' }))
      expect(toastMock.success).toHaveBeenCalledTimes(1)
    })
  })

  describe('cancelling', () => {
    it('asks the server to cancel one account by its id', async () => {
      await useSignInQueueStore.getState().cancel('i7')
      expect(callsOf('accountOps.signInQueueCancel')).toEqual([
        ['accountOps.signInQueueCancel', { itemId: 'i7' }]
      ])
      expect(callsOf('accountOps.signInQueueCancelAll')).toHaveLength(0)
      expect(toastMock.error).not.toHaveBeenCalled()
    })

    it('asks the server to cancel everything', async () => {
      await useSignInQueueStore.getState().cancelAll()
      expect(callsOf('accountOps.signInQueueCancelAll')).toEqual([
        ['accountOps.signInQueueCancelAll', {}]
      ])
      expect(callsOf('accountOps.signInQueueCancel')).toHaveLength(0)
    })

    it('says so when a cancel does not go through', async () => {
      request.mockRejectedValue(new Error('socket closed'))
      await expect(useSignInQueueStore.getState().cancel('i7')).resolves.toBeUndefined()
      expect(toastMock.error).toHaveBeenLastCalledWith(
        'Could not cancel the sign-in: socket closed'
      )
      await expect(useSignInQueueStore.getState().cancelAll()).resolves.toBeUndefined()
      expect(toastMock.error).toHaveBeenLastCalledWith(
        'Could not cancel the sign-ins: socket closed'
      )
    })
  })

  describe('selectQueuedSignInRunning', () => {
    it('is true only while an account is being signed in', () => {
      expect(selectQueuedSignInRunning({ snapshot: null })).toBe(false)
      expect(selectQueuedSignInRunning({ snapshot: snapshot(1) })).toBe(false)
      expect(selectQueuedSignInRunning({ snapshot: snapshot(1, [item()]) })).toBe(false)
      expect(
        selectQueuedSignInRunning({
          snapshot: snapshot(1, [item({ state: 'done' }), item({ id: 'i2', state: 'running' })])
        })
      ).toBe(true)
    })
  })
})
