// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LoginStage, LoginState, LoginStatusDTO } from '@shared/types/usage'
import type {
  SignInQueueItem,
  SignInQueueSnapshot,
  SignInQueueUnavailableReason
} from '@shared/types/sign-in-queue'
import { SIGN_IN_QUEUE_MAX_PENDING, isSignInQueueItemEnded } from '@shared/types/sign-in-queue'

// The queue module imports the real login-service, settings reader, code-server probe and
// logger for its process-wide instance. None of them is wanted here: `createSignInQueue` is
// tested with a hand-written login, and `getSignInQueue` with these stand-ins.
const mocks = vi.hoisted(() => ({
  loginStart: vi.fn(),
  loginCancel: vi.fn(),
  isLoginActive: vi.fn(),
  onLoginChange: vi.fn(),
  readAutoSignInSettings: vi.fn(),
  testCodeServer: vi.fn(),
  logInfo: vi.fn()
}))

vi.mock('../login-service', () => ({
  loginStart: mocks.loginStart,
  loginCancel: mocks.loginCancel,
  isLoginActive: mocks.isLoginActive,
  onLoginChange: mocks.onLoginChange
}))
vi.mock('../auto-sign-in-settings', () => ({
  readAutoSignInSettings: mocks.readAutoSignInSettings
}))
vi.mock('../claude-auto-login', () => ({ testCodeServer: mocks.testCodeServer }))
vi.mock('../logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: mocks.logInfo, warn: vi.fn(), error: vi.fn() })
}))

import {
  SIGN_IN_QUEUE_ENDED_KEEP,
  SIGN_IN_QUEUE_ENDED_TTL_MS,
  SIGN_IN_QUEUE_ITEM_MAX_MS,
  SIGN_IN_QUEUE_NEEDS_HUMAN_GRACE_MS,
  SIGN_IN_QUEUE_START_GAP_MS,
  createSignInQueue,
  getSignInQueue,
  resetSignInQueueForTests,
  type SignInQueue,
  type SignInQueueDeps,
  type SignInQueueLogin
} from '../claude-sign-in-queue'

/** How long the queue waits for the end of a sign-in it cancelled before it moves on. */
const CANCEL_SETTLE_MS = 10_000

const A = 'a@example.com'
const B = 'b@example.com'
const C = 'c@example.com'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (cause: unknown) => void
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (cause: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function change(
  loginId: string,
  state: LoginState,
  extra: Partial<LoginStatusDTO> = {}
): LoginStatusDTO {
  return {
    loginId,
    provider: 'anthropic',
    state,
    email: null,
    error: null,
    stage: null,
    stageDetail: null,
    ...extra
  }
}

/**
 * login-service as the queue sees it. Like the real one it announces `launching` from inside
 * `start`, before the caller has the id, and announces `cancelled` from inside `cancel`.
 */
interface FakeLogin extends SignInQueueLogin {
  /** The email of every `start` call, in order. The n-th one gets the id `login-n`. */
  readonly starts: string[]
  /** The id of every `cancel` call, in order. */
  readonly cancels: string[]
  /** A sign-in the queue did not start holds the slot. */
  foreignActive: boolean
  /** The next `start` is refused with this, and no sign-in is made. */
  rejectNextStart: Error | null
  /** The next `start` makes no sign-in and is refused when the test rejects this. */
  refuseNextStartLater: Deferred<{ loginId: string }> | null
  /** The next `start` makes its sign-in but answers only when this is resolved. */
  holdNextStart: Deferred<void> | null
  /** `announce`: as login-service. `silent`: true, no change. `refuse`: false. `reject`: throws. */
  cancelMode: 'announce' | 'silent' | 'refuse' | 'reject'
  readonly listenerCount: () => number
  readonly emit: (status: LoginStatusDTO) => void
  /** A stage of the automated sign-in, reported while the login is `waiting`. */
  readonly stage: (loginId: string, stage: LoginStage, detail?: string) => void
  /** The terminal change of a sign-in. */
  readonly end: (
    loginId: string,
    state: 'done' | 'failed' | 'cancelled',
    extra?: Partial<LoginStatusDTO>
  ) => void
}

function createFakeLogin(): FakeLogin {
  const listeners = new Set<(status: LoginStatusDTO) => void>()
  const live = new Set<string>()
  const fake: FakeLogin = {
    starts: [],
    cancels: [],
    foreignActive: false,
    rejectNextStart: null,
    refuseNextStartLater: null,
    holdNextStart: null,
    cancelMode: 'announce',
    listenerCount: () => listeners.size,
    emit: (status) => {
      for (const listener of [...listeners]) listener(status)
    },
    stage: (loginId, stage, detail) => {
      fake.emit(change(loginId, 'waiting', { stage, stageDetail: detail ?? null }))
    },
    end: (loginId, state, extra) => {
      live.delete(loginId)
      fake.emit(change(loginId, state, extra))
    },
    start: (email) => {
      fake.starts.push(email)
      const refusal = fake.rejectNextStart
      if (refusal) {
        fake.rejectNextStart = null
        return Promise.reject(refusal)
      }
      const laterRefusal = fake.refuseNextStartLater
      if (laterRefusal) {
        fake.refuseNextStartLater = null
        return laterRefusal.promise
      }
      const loginId = `login-${fake.starts.length}`
      live.add(loginId)
      fake.emit(change(loginId, 'launching', { email }))
      const hold = fake.holdNextStart
      fake.holdNextStart = null
      return hold ? hold.promise.then(() => ({ loginId })) : Promise.resolve({ loginId })
    },
    cancel: (loginId) => {
      fake.cancels.push(loginId)
      if (fake.cancelMode === 'reject') return Promise.reject(new Error('cancel broke'))
      if (fake.cancelMode === 'refuse') return Promise.resolve(false)
      if (fake.cancelMode === 'silent') return Promise.resolve(true)
      if (!live.has(loginId)) return Promise.resolve(false)
      fake.end(loginId, 'cancelled')
      return Promise.resolve(true)
    },
    isActive: () => fake.foreignActive || live.size > 0,
    onChange: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }
  return fake
}

const queues: SignInQueue[] = []

interface Harness {
  queue: SignInQueue
  login: FakeLogin
  env: { reason: SignInQueueUnavailableReason | null }
  logs: Array<{ message: string; detail?: Record<string, unknown> }>
}

/** A queue with the real timings, a fake login and ids `item-1`, `item-2`, … */
function setup(overrides: Partial<SignInQueueDeps> = {}): Harness {
  const login = createFakeLogin()
  const env: Harness['env'] = { reason: null }
  const logs: Harness['logs'] = []
  let nextId = 0
  const queue = createSignInQueue({
    login,
    unavailableReason: () => env.reason,
    newId: () => `item-${++nextId}`,
    epoch: 'epoch-1',
    log: (message, detail) => logs.push({ message, detail }),
    ...overrides
  })
  queues.push(queue)
  return { queue, login, env, logs }
}

/** Lets promise continuations run without moving the clock. */
const flush = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0)

const itemOf = (queue: SignInQueue, email: string): SignInQueueItem => {
  const item = queue.snapshot().items.find((candidate) => candidate.email === email)
  if (!item) throw new Error(`no item for ${email}`)
  return item
}

const statesOf = (queue: SignInQueue): Record<string, string> =>
  Object.fromEntries(queue.snapshot().items.map((item) => [item.email, item.state]))

/** Whether the queue takes accounts, and the ones that wait or run, first to last. */
const statusOf = (
  queue: SignInQueue
): { available: boolean; reason?: string | null; pending: string[] } => {
  const { available, unavailableReason, items } = queue.snapshot()
  const pending = items.filter((item) => !isSignInQueueItemEnded(item)).map((item) => item.email)
  return available ? { available, pending } : { available, reason: unavailableReason, pending }
}

describe('the sign-in queue', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
  })

  afterEach(() => {
    for (const queue of queues.splice(0)) queue.dispose()
    vi.useRealTimers()
  })

  // The other tests move the clock by these constants, so they would pass with any value.
  // The numbers themselves are decisions: two minutes for a person, fifteen for one account,
  // four seconds between sign-ins, ended accounts kept for ten minutes and twenty at most.
  it('has the timings it was given', () => {
    expect(SIGN_IN_QUEUE_NEEDS_HUMAN_GRACE_MS).toBe(120_000)
    expect(SIGN_IN_QUEUE_ITEM_MAX_MS).toBe(900_000)
    expect(SIGN_IN_QUEUE_START_GAP_MS).toBe(4_000)
    expect(SIGN_IN_QUEUE_ENDED_TTL_MS).toBe(600_000)
    expect(SIGN_IN_QUEUE_ENDED_KEEP).toBe(20)
  })

  describe('order', () => {
    it('starts the first account at once and runs only one at a time', async () => {
      const { queue, login } = setup()

      const result = queue.enqueue([A, B])

      expect(result).toEqual({
        accepted: true,
        results: [
          { email: A, outcome: 'queued', position: 1 },
          { email: B, outcome: 'queued', position: 2 }
        ]
      })
      expect(login.starts).toEqual([A])
      await flush()
      expect(statesOf(queue)).toEqual({ [A]: 'running', [B]: 'queued' })
      expect(itemOf(queue, A).startedAt).toBe(Date.now())

      // However long the first one takes, the second does not start beside it.
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(login.starts).toEqual([A])
      expect(statesOf(queue)).toEqual({ [A]: 'running', [B]: 'queued' })
    })

    it('signs three accounts in strictly in order, each after the previous ended plus the gap', async () => {
      const { queue, login } = setup()
      queue.enqueue([A, B, C])
      await flush()

      await vi.advanceTimersByTimeAsync(30_000)
      login.end('login-1', 'done', { email: A })
      expect(statesOf(queue)).toEqual({ [A]: 'done', [B]: 'queued', [C]: 'queued' })
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS - 1)
      expect(login.starts).toEqual([A])
      await vi.advanceTimersByTimeAsync(1)
      expect(login.starts).toEqual([A, B])
      expect(statesOf(queue)).toEqual({ [A]: 'done', [B]: 'running', [C]: 'queued' })

      await vi.advanceTimersByTimeAsync(45_000)
      login.end('login-2', 'done', { email: B })
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS - 1)
      expect(login.starts).toEqual([A, B])
      await vi.advanceTimersByTimeAsync(1)
      expect(login.starts).toEqual([A, B, C])

      login.end('login-3', 'done', { email: C })
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS)
      expect(login.starts).toEqual([A, B, C])
      expect(statesOf(queue)).toEqual({ [A]: 'done', [B]: 'done', [C]: 'done' })
    })

    it('goes on with the next account when one fails', async () => {
      const { queue, login } = setup()
      queue.enqueue([A, B])
      await flush()

      login.end('login-1', 'failed', { error: 'Could not start the automated sign-in: no Chrome' })
      expect(itemOf(queue, A)).toMatchObject({
        state: 'failed',
        error: 'Could not start the automated sign-in: no Chrome',
        endedAt: Date.now()
      })
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS)

      expect(login.starts).toEqual([A, B])
      expect(itemOf(queue, B).state).toBe('running')
    })

    it('says "Sign-in failed" for a failure that came without a reason', async () => {
      const { queue, login } = setup()
      queue.enqueue([A])
      await flush()

      login.end('login-1', 'failed')

      expect(itemOf(queue, A)).toMatchObject({ state: 'failed', error: 'Sign-in failed' })
    })

    it('records the account that signed in when one is done', async () => {
      const { queue, login } = setup()
      queue.enqueue([A])
      await flush()
      login.stage('login-1', 'authorizing')

      // A person stepped in and finished with another account.
      login.end('login-1', 'done', { email: 'Other@Example.com', stage: 'authorizing' })

      expect(itemOf(queue, A)).toMatchObject({
        email: A,
        state: 'done',
        signedInEmail: 'other@example.com',
        error: null,
        stage: null,
        stageDetail: null,
        endedAt: Date.now()
      })
    })
  })

  describe('what is taken in', () => {
    it('refuses with the reason while no sign-ins can be taken, and queues nothing', () => {
      const { queue, login, env } = setup()

      env.reason = 'auto-sign-in-off'
      expect(queue.enqueue([A, B])).toEqual({ accepted: false, reason: 'auto-sign-in-off' })
      env.reason = 'unsupported-platform'
      expect(queue.enqueue([A])).toEqual({
        accepted: false,
        reason: 'unsupported-platform'
      })

      expect(queue.snapshot().items).toEqual([])
      expect(queue.snapshot().revision).toBe(0)
      expect(login.starts).toEqual([])
    })

    it('answers duplicate with the position of the entry that is there, in one call and across calls', async () => {
      const { queue, login } = setup()

      const first = queue.enqueue([A, '  A@Example.COM ', B])
      expect(first).toEqual({
        accepted: true,
        results: [
          { email: A, outcome: 'queued', position: 1 },
          { email: A, outcome: 'duplicate', position: 1 },
          { email: B, outcome: 'queued', position: 2 }
        ]
      })

      const second = queue.enqueue([B, C, A])
      expect(second).toEqual({
        accepted: true,
        results: [
          { email: B, outcome: 'duplicate', position: 2 },
          { email: C, outcome: 'queued', position: 3 },
          { email: A, outcome: 'duplicate', position: 1 }
        ]
      })
      expect(queue.snapshot().items.map((item) => item.email)).toEqual([A, B, C])

      // Once it has ended, the same account can be sent again: it goes to the back.
      await flush()
      login.end('login-1', 'done', { email: A })
      expect(queue.enqueue([A])).toEqual({
        accepted: true,
        results: [{ email: A, outcome: 'queued', position: 3 }]
      })
      expect(statusOf(queue).pending).toEqual([B, C, A])
    })

    it('answers queue-full for the account that would be one too many', async () => {
      const { queue, login } = setup()
      const emails = Array.from({ length: SIGN_IN_QUEUE_MAX_PENDING + 2 }, (_, i) => `u${i}@x.io`)

      const result = queue.enqueue(emails)

      if (!result.accepted) throw new Error('expected the request to be accepted')
      expect(result.results.slice(0, SIGN_IN_QUEUE_MAX_PENDING)).toEqual(
        emails
          .slice(0, SIGN_IN_QUEUE_MAX_PENDING)
          .map((email, index) => ({ email, outcome: 'queued', position: index + 1 }))
      )
      expect(result.results.slice(SIGN_IN_QUEUE_MAX_PENDING)).toEqual([
        { email: emails[20], outcome: 'rejected', reason: 'queue-full' },
        { email: emails[21], outcome: 'rejected', reason: 'queue-full' }
      ])
      expect(statusOf(queue).pending).toHaveLength(SIGN_IN_QUEUE_MAX_PENDING)
      expect(queue.enqueue([A])).toEqual({
        accepted: true,
        results: [{ email: A, outcome: 'rejected', reason: 'queue-full' }]
      })

      // An account that ended makes room: the running one counts, an ended one does not.
      await flush()
      login.end('login-1', 'done', { email: emails[0] })
      expect(queue.enqueue([A])).toEqual({
        accepted: true,
        results: [{ email: A, outcome: 'queued', position: SIGN_IN_QUEUE_MAX_PENDING }]
      })
    })

    it('rejects what is not an email address and never throws for bad input', () => {
      const { queue, login } = setup()

      const result = queue.enqueue([
        ' not-an-email ',
        '',
        'two words@example.com',
        42 as unknown as string,
        A
      ])

      expect(result).toEqual({
        accepted: true,
        results: [
          { email: 'not-an-email', outcome: 'rejected', reason: 'invalid-email' },
          { email: '', outcome: 'rejected', reason: 'invalid-email' },
          { email: 'two words@example.com', outcome: 'rejected', reason: 'invalid-email' },
          { email: '', outcome: 'rejected', reason: 'invalid-email' },
          { email: A, outcome: 'queued', position: 1 }
        ]
      })
      expect(queue.snapshot().items.map((item) => item.email)).toEqual([A])
      expect(login.starts).toEqual([A])
      expect(queue.enqueue(null as unknown as string[])).toEqual({
        accepted: true,
        results: []
      })
    })

    it('says whether it takes sign-ins and which accounts wait or run', async () => {
      const { queue, login, env } = setup()
      expect(statusOf(queue)).toEqual({ available: true, pending: [] })

      queue.enqueue([A, B, C])
      await flush()
      expect(statusOf(queue)).toEqual({ available: true, pending: [A, B, C] })

      login.end('login-1', 'done', { email: A })
      expect(statusOf(queue)).toEqual({ available: true, pending: [B, C] })

      env.reason = 'auto-sign-in-off'
      expect(statusOf(queue)).toEqual({
        available: false,
        reason: 'auto-sign-in-off',
        pending: [B, C]
      })
    })
  })

  describe('auto sign-in switched off while accounts wait', () => {
    it('fails every waiting account with that reason and starts no sign-in', async () => {
      const { queue, login, env } = setup()
      queue.enqueue([A, B, C])
      await flush()

      env.reason = 'auto-sign-in-off'
      // The one that runs keeps the settings it started with.
      expect(statesOf(queue)).toEqual({ [A]: 'running', [B]: 'queued', [C]: 'queued' })
      login.end('login-1', 'done', { email: A })
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS)

      expect(login.starts).toEqual([A])
      for (const email of [B, C]) {
        expect(itemOf(queue, email)).toMatchObject({
          state: 'failed',
          error: 'Auto sign-in was switched off',
          startedAt: null,
          endedAt: Date.now()
        })
      }
      expect(queue.snapshot()).toMatchObject({
        available: false,
        unavailableReason: 'auto-sign-in-off',
        waitingForLocalSignIn: false
      })

      // Switching it back on does not bring them back.
      env.reason = null
      await vi.advanceTimersByTimeAsync(60_000)
      expect(login.starts).toEqual([A])
    })

    it('fails them with the macOS reason when that is why', async () => {
      const { queue, login, env } = setup()
      login.foreignActive = true
      queue.enqueue([A])

      env.reason = 'unsupported-platform'
      login.foreignActive = false
      login.emit(change('someone-elses', 'cancelled'))
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS)

      expect(itemOf(queue, A)).toMatchObject({
        state: 'failed',
        error: 'Account sign-in needs macOS'
      })
      expect(login.starts).toEqual([])
    })
  })

  describe('a sign-in the queue did not start', () => {
    it('is waited for, never cancelled, and the account starts after it ended plus the gap', async () => {
      const { queue, login } = setup()
      login.foreignActive = true

      const result = queue.enqueue([A])

      expect(result).toEqual({
        accepted: true,
        results: [{ email: A, outcome: 'queued', position: 1 }]
      })
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(login.starts).toEqual([])
      expect(queue.snapshot().waitingForLocalSignIn).toBe(true)
      expect(itemOf(queue, A).state).toBe('queued')

      // What that sign-in does on its way changes nothing.
      login.emit(change('someone-elses', 'waiting'))
      login.emit(change('someone-elses', 'exchanging'))
      await vi.advanceTimersByTimeAsync(60_000)
      expect(login.starts).toEqual([])

      login.foreignActive = false
      login.emit(change('someone-elses', 'done', { email: 'local@example.com' }))
      expect(queue.snapshot().waitingForLocalSignIn).toBe(false)
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS - 1)
      expect(login.starts).toEqual([])
      await vi.advanceTimersByTimeAsync(1)

      expect(login.starts).toEqual([A])
      expect(itemOf(queue, A).state).toBe('running')
      expect(login.cancels).toEqual([])
    })

    it('holds a new account back for the gap when it ended a moment before the account arrived', async () => {
      const { queue, login } = setup()
      login.emit(change('someone-elses', 'failed', { error: 'Login timed out' }))
      await vi.advanceTimersByTimeAsync(1_000)

      queue.enqueue([A])

      expect(login.starts).toEqual([])
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS - 1_000 - 1)
      expect(login.starts).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      expect(login.starts).toEqual([A])
    })

    it('does not hold an account back when the clock was set back after a sign-in ended', () => {
      const { queue, login } = setup()
      login.emit(change('someone-elses', 'done'))
      vi.setSystemTime(new Date('2025-12-31T00:00:00.000Z'))

      queue.enqueue([A])

      expect(login.starts).toEqual([A])
    })

    it('puts the account back in line when login-service answers "already in progress"', async () => {
      const { queue, login } = setup()
      queue.enqueue([A, B])
      await flush()
      login.end('login-1', 'done', { email: A })

      // Someone clicks "Add account" inside the gap and wins the slot.
      login.rejectNextStart = new Error('A login is already in progress')
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS)

      expect(login.starts).toEqual([A, B])
      expect(itemOf(queue, B)).toMatchObject({
        state: 'queued',
        startedAt: null,
        endedAt: null,
        error: null
      })
      expect(queue.snapshot().waitingForLocalSignIn).toBe(true)
      expect(statusOf(queue).pending).toEqual([B])
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_ITEM_MAX_MS)
      expect(itemOf(queue, B).state).toBe('queued')

      login.emit(change('someone-elses', 'cancelled'))
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS)
      expect(login.starts).toEqual([A, B, B])
      expect(itemOf(queue, B).state).toBe('running')
      expect(queue.snapshot().waitingForLocalSignIn).toBe(false)
    })

    it('fails the account when login-service refuses the start for any other reason', async () => {
      const { queue, login } = setup()
      login.rejectNextStart = new Error('Account sign-in is only supported on macOS')

      queue.enqueue([A, B])
      await flush()

      expect(itemOf(queue, A)).toMatchObject({
        state: 'failed',
        error: 'Account sign-in is only supported on macOS'
      })
      // No sign-in was started for it, so there is nothing to wait out.
      expect(login.starts).toEqual([A, B])
      expect(itemOf(queue, B).state).toBe('running')
    })
  })

  describe('an account that needs a person', () => {
    it('is failed with the detail after the grace period, its sign-in cancelled, and the next one starts', async () => {
      const { queue, login } = setup()
      queue.enqueue([A, B])
      await flush()

      login.stage('login-1', 'waiting-for-code')
      login.stage('login-1', 'needs-human', 'Cloudflare verification is required')
      expect(itemOf(queue, A)).toMatchObject({
        state: 'running',
        stage: 'needs-human',
        stageDetail: 'Cloudflare verification is required'
      })

      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_NEEDS_HUMAN_GRACE_MS - 1)
      expect(login.cancels).toEqual([])
      expect(itemOf(queue, A).state).toBe('running')
      await vi.advanceTimersByTimeAsync(1)

      expect(login.cancels).toEqual(['login-1'])
      expect(itemOf(queue, A)).toMatchObject({
        state: 'failed',
        error: 'Nobody stepped in in time: Cloudflare verification is required',
        stage: null,
        stageDetail: null
      })
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS)
      expect(login.starts).toEqual([A, B])
      expect(itemOf(queue, B).state).toBe('running')
    })

    it('says that nobody stepped in when the stage came without a detail', async () => {
      const { queue, login } = setup()
      queue.enqueue([A])
      await flush()

      login.stage('login-1', 'needs-human')
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_NEEDS_HUMAN_GRACE_MS)

      expect(itemOf(queue, A)).toMatchObject({
        state: 'failed',
        error: 'The sign-in needs a person and nobody stepped in'
      })
    })

    // The first four are what the driver says at this stage, word for word
    // (claude-auto-login/claude-login-driver.ts). Its dash is U+2014.
    it.each([
      [
        'SMS verification code required — enter it in the Chrome window',
        'Nobody stepped in in time: SMS verification code required'
      ],
      [
        'Cloudflare verification is required — complete it in the Chrome window',
        'Nobody stepped in in time: Cloudflare verification is required'
      ],
      [
        'No sign-in code arrived within 90s — enter it in the Chrome window',
        'Nobody stepped in in time: No sign-in code arrived within 90s'
      ],
      // The one instruction without a dash: only the pointer to the window goes.
      [
        'Choose the organisation to connect in the Chrome window',
        'Nobody stepped in in time: Choose the organisation to connect'
      ],
      // A dash that does not lead to the window stays, and only the last clause goes.
      ['State mismatch — please retry', 'Nobody stepped in in time: State mismatch — please retry'],
      [
        'Step 2 — a code is required — enter it in the Chrome window',
        'Nobody stepped in in time: Step 2 — a code is required'
      ],
      // Nothing but blanks is no detail.
      ['   ', 'The sign-in needs a person and nobody stepped in']
    ])('fails "%s" without pointing at the Chrome window it has closed', async (detail, error) => {
      const { queue, login } = setup()
      queue.enqueue([A])
      await flush()

      login.stage('login-1', 'needs-human', detail)
      // While the sign-in runs the window is open and the instruction is right: it stays.
      expect(itemOf(queue, A).stageDetail).toBe(detail)
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_NEEDS_HUMAN_GRACE_MS)

      expect(login.cancels).toEqual(['login-1'])
      expect(itemOf(queue, A)).toMatchObject({ state: 'failed', error })
      expect(error).not.toMatch(/timed out/i)
    })

    it('is not failed when a person steps in before the grace period is over', async () => {
      const { queue, login } = setup()
      queue.enqueue([A])
      await flush()

      login.stage('login-1', 'needs-human', 'Cloudflare verification is required')
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_NEEDS_HUMAN_GRACE_MS - 1_000)
      login.stage('login-1', 'entering-code')
      await vi.advanceTimersByTimeAsync(60_000)

      expect(login.cancels).toEqual([])
      expect(itemOf(queue, A)).toMatchObject({
        state: 'running',
        stage: 'entering-code',
        stageDetail: null
      })

      // Stuck again: the person gets the whole period again, not what was left of the first.
      login.stage('login-1', 'needs-human', 'An SMS code is required')
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_NEEDS_HUMAN_GRACE_MS - 1)
      expect(login.cancels).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      expect(login.cancels).toEqual(['login-1'])
      expect(itemOf(queue, A).error).toBe('Nobody stepped in in time: An SMS code is required')
    })

    it('is not failed while the code a person brought in is being exchanged', async () => {
      const { queue, login } = setup()
      queue.enqueue([A])
      await flush()

      login.stage('login-1', 'needs-human', 'Cloudflare verification is required')
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_NEEDS_HUMAN_GRACE_MS - 1_000)
      // login-service keeps the last stage on the status while it exchanges the code.
      login.emit(change('login-1', 'exchanging', { stage: 'needs-human' }))
      await vi.advanceTimersByTimeAsync(5_000)

      expect(login.cancels).toEqual([])
      login.end('login-1', 'done', { email: A })
      expect(itemOf(queue, A).state).toBe('done')
    })
  })

  describe('the time one account may take', () => {
    it('fails an account that has not finished in time and cancels its sign-in', async () => {
      const { queue, login } = setup()
      queue.enqueue([A, B])
      await flush()
      login.stage('login-1', 'waiting-for-code')

      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_ITEM_MAX_MS - 1)
      expect(login.cancels).toEqual([])
      expect(itemOf(queue, A).state).toBe('running')
      await vi.advanceTimersByTimeAsync(1)

      expect(login.cancels).toEqual(['login-1'])
      expect(itemOf(queue, A)).toMatchObject({
        state: 'failed',
        error: 'The sign-in did not finish in time'
      })
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS)
      expect(login.starts).toEqual([A, B])
    })

    it('gives each account its own time', async () => {
      const { queue, login } = setup()
      queue.enqueue([A, B])
      await flush()
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_ITEM_MAX_MS - 60_000)
      login.end('login-1', 'done', { email: A })
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS)

      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_ITEM_MAX_MS - 1)
      expect(itemOf(queue, B).state).toBe('running')
      await vi.advanceTimersByTimeAsync(1)
      expect(itemOf(queue, B)).toMatchObject({
        state: 'failed',
        error: 'The sign-in did not finish in time'
      })
    })
  })

  describe('cancel', () => {
    it('takes a waiting account out', async () => {
      const { queue, login } = setup()
      queue.enqueue([A, B, C])
      await flush()
      await vi.advanceTimersByTimeAsync(1_000)

      expect(queue.cancel(itemOf(queue, B).id)).toBe(true)

      expect(itemOf(queue, B)).toMatchObject({
        state: 'cancelled',
        error: null,
        startedAt: null,
        endedAt: Date.now()
      })
      expect(statusOf(queue).pending).toEqual([A, C])
      expect(login.cancels).toEqual([])

      login.end('login-1', 'done', { email: A })
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS)
      expect(login.starts).toEqual([A, C])
    })

    it('answers false for an account that has ended and for one it does not know', async () => {
      const { queue, login } = setup()
      queue.enqueue([A, B])
      await flush()
      const cancelled = itemOf(queue, B).id
      queue.cancel(cancelled)
      login.end('login-1', 'done', { email: A })
      const revision = queue.snapshot().revision

      expect(queue.cancel(cancelled)).toBe(false)
      expect(queue.cancel(itemOf(queue, A).id)).toBe(false)
      expect(queue.cancel('no-such-item')).toBe(false)
      expect(queue.snapshot().revision).toBe(revision)
    })

    it('cancels the running sign-in, which ends cancelled, and the next one starts', async () => {
      const { queue, login } = setup()
      queue.enqueue([A, B])
      await flush()

      expect(queue.cancel(itemOf(queue, A).id)).toBe(true)

      expect(login.cancels).toEqual(['login-1'])
      expect(itemOf(queue, A)).toMatchObject({ state: 'cancelled', error: null })
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS - 1)
      expect(login.starts).toEqual([A])
      await vi.advanceTimersByTimeAsync(1)
      expect(login.starts).toEqual([A, B])
    })

    it('says the window was closed when the sign-in was cancelled outside the queue', async () => {
      const { queue, login } = setup()
      queue.enqueue([A, B])
      await flush()

      // Nobody asked the queue: the Chrome window was closed.
      login.end('login-1', 'cancelled')

      expect(login.cancels).toEqual([])
      expect(itemOf(queue, A)).toMatchObject({
        state: 'cancelled',
        error: 'The sign-in window was closed'
      })
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS)
      expect(login.starts).toEqual([A, B])
    })

    it('cancels everything that waits or runs, and nothing starts afterwards', async () => {
      const { queue, login } = setup()
      queue.enqueue([A, B, C])
      await flush()
      const seen: SignInQueueSnapshot[] = []
      queue.onChange((snapshot) => seen.push(snapshot))

      expect(queue.cancelAll()).toBe(3)

      expect(login.cancels).toEqual(['login-1'])
      expect(statesOf(queue)).toEqual({ [A]: 'cancelled', [B]: 'cancelled', [C]: 'cancelled' })
      expect(queue.snapshot().items.every((item) => item.error === null)).toBe(true)
      // One change for the waiting ones together, one for the end of the running one.
      expect(seen).toHaveLength(2)
      expect(seen[0].items.map((item) => item.state).sort()).toEqual([
        'cancelled',
        'cancelled',
        'running'
      ])

      await vi.advanceTimersByTimeAsync(60_000)
      expect(login.starts).toEqual([A])
      expect(queue.cancelAll()).toBe(0)
    })

    it('counts only the waiting ones when nothing runs', () => {
      const { queue, login } = setup()
      login.foreignActive = true
      queue.enqueue([A, B])
      expect(queue.snapshot().waitingForLocalSignIn).toBe(true)

      expect(queue.cancelAll()).toBe(2)

      expect(login.cancels).toEqual([])
      // Nothing waits for the slot any more.
      expect(queue.snapshot().waitingForLocalSignIn).toBe(false)
    })

    it('ends the account itself when no end follows the cancel, and keeps clear of what is left', async () => {
      const { queue, login } = setup()
      login.cancelMode = 'silent'
      queue.enqueue([A, B])
      await flush()

      expect(queue.cancel(itemOf(queue, A).id)).toBe(true)
      expect(login.cancels).toEqual(['login-1'])
      await vi.advanceTimersByTimeAsync(CANCEL_SETTLE_MS - 1)
      expect(itemOf(queue, A).state).toBe('running')
      await vi.advanceTimersByTimeAsync(1)
      expect(itemOf(queue, A)).toMatchObject({ state: 'cancelled', error: null })

      // The sign-in that never reported still holds the slot: the next account waits for it.
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS)
      expect(login.starts).toEqual([A])
      expect(queue.snapshot().waitingForLocalSignIn).toBe(true)

      login.end('login-1', 'cancelled')
      // Its late end does not touch the account that was already ended.
      expect(itemOf(queue, A)).toMatchObject({ state: 'cancelled', error: null })
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS)
      expect(login.starts).toEqual([A, B])
    })

    it('ends the account at once with what it remembered when login-service has no such sign-in', async () => {
      const { queue, login } = setup()
      login.cancelMode = 'refuse'
      queue.enqueue([A])
      await flush()
      login.stage('login-1', 'needs-human', 'An SMS code is required')

      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_NEEDS_HUMAN_GRACE_MS)

      expect(login.cancels).toEqual(['login-1'])
      expect(itemOf(queue, A)).toMatchObject({
        state: 'failed',
        error: 'Nobody stepped in in time: An SMS code is required'
      })
    })

    it('ends the account at once when the cancel itself fails', async () => {
      const { queue, login } = setup()
      login.cancelMode = 'reject'
      queue.enqueue([A])
      await flush()

      queue.cancel(itemOf(queue, A).id)
      await flush()

      expect(itemOf(queue, A)).toMatchObject({ state: 'cancelled', error: null })
    })
  })

  describe('the code server check', () => {
    it('fails an account whose check fails without starting a sign-in, and goes on', async () => {
      const checkCodeServer = vi
        .fn<() => Promise<{ ok: boolean; message: string }>>()
        .mockResolvedValueOnce({ ok: false, message: 'The code server rejected the API token' })
        .mockRejectedValueOnce(new Error('socket hang up'))
        .mockResolvedValue({ ok: true, message: 'Code server reachable' })
      const { queue, login } = setup({ checkCodeServer })

      queue.enqueue([A, B, C])
      // Nothing is started before the check has answered.
      expect(login.starts).toEqual([])
      expect(itemOf(queue, A).state).toBe('running')
      await flush()

      expect(itemOf(queue, A)).toMatchObject({
        state: 'failed',
        error: 'The code server rejected the API token'
      })
      expect(itemOf(queue, B)).toMatchObject({ state: 'failed', error: 'socket hang up' })
      // No sign-in ran for them, so the third did not have to wait out a gap.
      expect(login.starts).toEqual([C])
      expect(checkCodeServer).toHaveBeenCalledTimes(3)
    })

    it('ends a cancelled account at once while the check is still out, without a sign-in', async () => {
      const check = createDeferred<{ ok: boolean; message: string }>()
      const checkCodeServer = vi
        .fn<() => Promise<{ ok: boolean; message: string }>>()
        .mockReturnValueOnce(check.promise)
        .mockResolvedValue({ ok: true, message: 'Code server reachable' })
      const { queue, login } = setup({ checkCodeServer })
      queue.enqueue([A, B])
      // The code server takes its time to answer.
      await vi.advanceTimersByTimeAsync(3_000)
      expect(statesOf(queue)).toEqual({ [A]: 'running', [B]: 'queued' })
      const seen: SignInQueueSnapshot[] = []
      queue.onChange((snapshot) => seen.push(snapshot))

      expect(queue.cancel(itemOf(queue, A).id)).toBe(true)

      // Said at once, inside the call, not when the code server answers.
      expect(seen.length).toBeGreaterThan(0)
      expect(seen[0].items.find((item) => item.email === A)).toMatchObject({
        state: 'cancelled',
        error: null,
        endedAt: Date.now()
      })
      // No sign-in was started for it, so the next account does not wait out the gap.
      expect(itemOf(queue, B)).toMatchObject({ state: 'running', startedAt: Date.now() })
      expect(checkCodeServer).toHaveBeenCalledTimes(2)
      await flush()
      expect(login.starts).toEqual([B])

      // The answer that comes late is dropped: no sign-in for the cancelled account.
      check.resolve({ ok: true, message: 'Code server reachable' })
      await flush()
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS)
      expect(login.starts).toEqual([B])
      expect(login.cancels).toEqual([])
      expect(itemOf(queue, A)).toMatchObject({ state: 'cancelled', error: null })
      expect(itemOf(queue, B).state).toBe('running')
    })

    it('ends it at once for "Cancel all" too, and a late answer that failed does not change it', async () => {
      const check = createDeferred<{ ok: boolean; message: string }>()
      const { queue, login } = setup({ checkCodeServer: () => check.promise })
      queue.enqueue([A, B])
      const seen: SignInQueueSnapshot[] = []
      queue.onChange((snapshot) => seen.push(snapshot))

      expect(queue.cancelAll()).toBe(2)

      expect(statesOf(queue)).toEqual({ [A]: 'cancelled', [B]: 'cancelled' })
      // One change for the waiting one, one for the end of the running one.
      expect(seen).toHaveLength(2)
      check.resolve({ ok: false, message: 'The code server rejected the API token' })
      await flush()

      expect(itemOf(queue, A)).toMatchObject({ state: 'cancelled', error: null })
      expect(seen).toHaveLength(2)
      expect(login.starts).toEqual([])
      expect(login.cancels).toEqual([])
    })

    it('puts the account back when someone started a sign-in of the person during the check', async () => {
      const check = createDeferred<{ ok: boolean; message: string }>()
      const checkCodeServer = vi
        .fn<() => Promise<{ ok: boolean; message: string }>>()
        .mockReturnValueOnce(check.promise)
        .mockResolvedValue({ ok: true, message: 'Code server reachable' })
      const { queue, login } = setup({ checkCodeServer })
      queue.enqueue([A])

      login.foreignActive = true
      check.resolve({ ok: true, message: 'Code server reachable' })
      await flush()

      expect(login.starts).toEqual([])
      expect(itemOf(queue, A)).toMatchObject({ state: 'queued', startedAt: null, error: null })
      expect(queue.snapshot().waitingForLocalSignIn).toBe(true)

      login.foreignActive = false
      login.emit(change('someone-elses', 'done'))
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS)
      expect(login.starts).toEqual([A])
    })

    it('waits out the gap when a sign-in of the person ended during the check', async () => {
      const check = createDeferred<{ ok: boolean; message: string }>()
      const checkCodeServer = vi
        .fn<() => Promise<{ ok: boolean; message: string }>>()
        .mockReturnValueOnce(check.promise)
        .mockResolvedValue({ ok: true, message: 'Code server reachable' })
      const { queue, login } = setup({ checkCodeServer })
      queue.enqueue([A])

      login.emit(change('someone-elses', 'done'))
      check.resolve({ ok: true, message: 'Code server reachable' })
      await flush()

      expect(login.starts).toEqual([])
      expect(itemOf(queue, A).state).toBe('queued')
      expect(queue.snapshot().waitingForLocalSignIn).toBe(false)
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS)
      expect(login.starts).toEqual([A])
      expect(checkCodeServer).toHaveBeenCalledTimes(2)
    })
  })

  describe('what login-service reports before the start has answered', () => {
    it('is not lost: a sign-in that finished meanwhile ends the account', async () => {
      const { queue, login } = setup()
      const hold = createDeferred<void>()
      login.holdNextStart = hold
      queue.enqueue([A, B])

      // All of this arrives while the queue does not know the id yet.
      login.stage('login-1', 'entering-email')
      login.end('login-1', 'done', { email: A })
      expect(itemOf(queue, A).state).toBe('running')
      hold.resolve()
      await flush()

      expect(itemOf(queue, A)).toMatchObject({ state: 'done', signedInEmail: A })
      // It was the queue's own sign-in, so the next account follows it after the gap.
      expect(login.starts).toEqual([A])
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS)
      expect(login.starts).toEqual([A, B])
    })

    it('is followed from there on: a stage reported early still starts the grace period', async () => {
      const { queue, login } = setup()
      const hold = createDeferred<void>()
      login.holdNextStart = hold
      queue.enqueue([A])

      login.stage('login-1', 'needs-human', 'Cloudflare verification is required')
      hold.resolve()
      await flush()

      expect(itemOf(queue, A)).toMatchObject({
        state: 'running',
        stage: 'needs-human',
        stageDetail: 'Cloudflare verification is required'
      })
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_NEEDS_HUMAN_GRACE_MS)
      expect(login.cancels).toEqual(['login-1'])
      expect(itemOf(queue, A).state).toBe('failed')
    })

    it('cancels the sign-in as soon as it exists when the account was cancelled while it started', async () => {
      const { queue, login } = setup()
      const hold = createDeferred<void>()
      login.holdNextStart = hold
      queue.enqueue([A])

      expect(queue.cancel(itemOf(queue, A).id)).toBe(true)
      expect(login.cancels).toEqual([])
      // A start is in flight: the account ends when its sign-in was cancelled, not before.
      expect(itemOf(queue, A).state).toBe('running')
      hold.resolve()
      await flush()

      expect(login.cancels).toEqual(['login-1'])
      expect(itemOf(queue, A)).toMatchObject({ state: 'cancelled', error: null })
    })

    it('starts again when the sign-in that was in the way has ended by the time the start is refused', async () => {
      const { queue, login } = setup()
      const refusal = createDeferred<{ loginId: string }>()
      login.refuseNextStartLater = refusal
      queue.enqueue([A])

      // The end of the other sign-in arrives while the refusal is still on its way. Nothing
      // else will announce it, so the account must not wait for it.
      login.emit(change('someone-elses', 'done'))
      refusal.reject(new Error('A login is already in progress'))
      await flush()

      expect(itemOf(queue, A)).toMatchObject({ state: 'queued', error: null })
      expect(queue.snapshot().waitingForLocalSignIn).toBe(false)
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS - 1)
      expect(login.starts).toEqual([A])
      await vi.advanceTimersByTimeAsync(1)
      expect(login.starts).toEqual([A, A])
      expect(itemOf(queue, A).state).toBe('running')
    })
  })

  describe('the snapshot', () => {
    it('grows by one revision with every change and hands out copies', async () => {
      const { queue, login } = setup()
      const seen: SignInQueueSnapshot[] = []
      const release = queue.onChange((snapshot) => seen.push(snapshot))
      expect(queue.snapshot()).toEqual({
        epoch: 'epoch-1',
        revision: 0,
        available: true,
        unavailableReason: null,
        waitingForLocalSignIn: false,
        items: []
      })

      queue.enqueue([A])
      await flush()
      login.stage('login-1', 'entering-email')
      // The same stage again is not a change.
      login.stage('login-1', 'entering-email')
      login.end('login-1', 'done', { email: A })

      // Queued, running, the stage, done.
      expect(seen.map((snapshot) => snapshot.revision)).toEqual([1, 2, 3, 4])
      expect(seen.map((snapshot) => snapshot.items[0].state)).toEqual([
        'queued',
        'running',
        'running',
        'done'
      ])
      expect(seen[2].items[0].stage).toBe('entering-email')
      expect(queue.snapshot().revision).toBe(4)

      // What a listener does to its snapshot stays with that listener.
      const mine = seen[3] as unknown as {
        items: Array<{ state: string }>
      }
      mine.items[0].state = 'queued'
      mine.items.length = 0
      expect(itemOf(queue, A)).toMatchObject({ state: 'done' })
      expect(seen[0].items[0].state).toBe('queued')

      release()
      queue.enqueue([B])
      expect(seen).toHaveLength(4)
      expect(queue.snapshot().revision).toBeGreaterThan(4)
    })

    it('lists the ended accounts oldest first, then the running one, then the waiting', async () => {
      const { queue, login } = setup()
      queue.enqueue([A, B, C, 'd@example.com'])
      await flush()

      await vi.advanceTimersByTimeAsync(1_000)
      queue.cancel(itemOf(queue, C).id)
      await vi.advanceTimersByTimeAsync(1_000)
      login.end('login-1', 'done', { email: A })
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS)

      expect(queue.snapshot().items.map((item) => [item.email, item.state])).toEqual([
        [C, 'cancelled'],
        [A, 'done'],
        [B, 'running'],
        ['d@example.com', 'queued']
      ])
    })

    it('keeps telling the others when one listener throws', () => {
      const { queue } = setup()
      const seen: number[] = []
      queue.onChange(() => {
        throw new Error('listener broke')
      })
      queue.onChange((snapshot) => seen.push(snapshot.revision))

      expect(() => queue.enqueue([A])).not.toThrow()

      expect(seen).toEqual([1, 2])
      expect(itemOf(queue, A).state).toBe('running')
    })

    it('forgets an ended account after a while, by itself, and says so', async () => {
      const { queue, login } = setup()
      queue.enqueue([A, B])
      await flush()
      login.end('login-1', 'done', { email: A })
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS)
      login.end('login-2', 'failed', { error: 'Login timed out' })
      const seen: SignInQueueSnapshot[] = []
      queue.onChange((snapshot) => seen.push(snapshot))

      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_ENDED_TTL_MS - SIGN_IN_QUEUE_START_GAP_MS - 1)
      expect(queue.snapshot().items.map((item) => item.email)).toEqual([A, B])
      expect(seen).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      expect(queue.snapshot().items.map((item) => item.email)).toEqual([B])
      expect(seen).toHaveLength(1)
      expect(seen[0].items.map((item) => item.email)).toEqual([B])

      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS)
      expect(queue.snapshot().items).toEqual([])
      expect(seen).toHaveLength(2)
      expect(seen[1].revision).toBe(seen[0].revision + 1)
    })

    it('keeps no more ended accounts than the limit, dropping the oldest', async () => {
      const { queue, login } = setup()
      login.foreignActive = true
      const emails = Array.from({ length: SIGN_IN_QUEUE_ENDED_KEEP }, (_, i) => `u${i}@x.io`)
      queue.enqueue(emails)
      queue.cancel(itemOf(queue, emails[0]).id)
      await vi.advanceTimersByTimeAsync(1_000)
      queue.cancelAll()
      expect(queue.snapshot().items).toHaveLength(SIGN_IN_QUEUE_ENDED_KEEP)

      await vi.advanceTimersByTimeAsync(1_000)
      queue.enqueue([A])
      queue.cancel(itemOf(queue, A).id)

      const kept = queue.snapshot().items.map((item) => item.email)
      expect(kept).toHaveLength(SIGN_IN_QUEUE_ENDED_KEEP)
      expect(kept).not.toContain(emails[0])
      expect(kept).toContain(emails[1])
      expect(kept[kept.length - 1]).toBe(A)
    })
  })

  describe('dispose', () => {
    it('cancels the running sign-in and stops everything', async () => {
      const { queue, login } = setup()
      queue.enqueue([A, B])
      await flush()
      const seen: SignInQueueSnapshot[] = []
      queue.onChange((snapshot) => seen.push(snapshot))
      expect(login.listenerCount()).toBe(1)

      queue.dispose()

      expect(login.cancels).toEqual(['login-1'])
      expect(login.listenerCount()).toBe(0)
      // Said once: nothing waits or runs any more.
      expect(seen).toHaveLength(1)
      expect(seen[0].items.map((item) => item.state)).toEqual(['cancelled', 'cancelled'])
      expect(statusOf(queue).pending).toEqual([])

      // No gap timer, no time limit, no expiry: nothing happens any more.
      await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_ITEM_MAX_MS + SIGN_IN_QUEUE_ENDED_TTL_MS)
      expect(login.starts).toEqual([A])
      expect(login.cancels).toEqual(['login-1'])
      expect(seen).toHaveLength(1)
      expect(vi.getTimerCount()).toBe(0)

      // A stopped queue takes nothing in and starts nothing.
      expect(queue.enqueue([C])).toEqual({ accepted: true, results: [] })
      expect(queue.cancel(seen[0].items[0].id)).toBe(false)
      expect(queue.cancelAll()).toBe(0)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(login.starts).toEqual([A])
      expect(() => queue.dispose()).not.toThrow()
      expect(login.cancels).toEqual(['login-1'])
    })

    it('cancels a sign-in that was still starting once its id arrives', async () => {
      const { queue, login } = setup()
      const hold = createDeferred<void>()
      login.holdNextStart = hold
      queue.enqueue([A])

      queue.dispose()
      expect(login.cancels).toEqual([])
      hold.resolve()
      await flush()

      expect(login.cancels).toEqual(['login-1'])
    })

    it('does not mind a cancel that fails', async () => {
      const { queue, login } = setup()
      login.cancelMode = 'reject'
      queue.enqueue([A])
      await flush()

      expect(() => queue.dispose()).not.toThrow()
      await flush()

      expect(login.cancels).toEqual(['login-1'])
    })
  })

  it('comes up when login-service cannot be followed yet, and follows it once there is work', async () => {
    const login = createFakeLogin()
    let reachable = false
    const queue = createSignInQueue({
      login: {
        ...login,
        onChange: (listener) => {
          if (!reachable) throw new Error('No "onLoginChange" export is defined on the mock')
          return login.onChange(listener)
        }
      },
      unavailableReason: () => null
    })
    queues.push(queue)

    expect(queue.snapshot().items).toEqual([])
    expect(login.listenerCount()).toBe(0)

    reachable = true
    queue.enqueue([A])
    expect(login.listenerCount()).toBe(1)
    await flush()
    login.end('login-1', 'done', { email: A })
    expect(statesOf(queue)).toEqual({ [A]: 'done' })
  })

  it('writes item and login ids to its log, never an email', async () => {
    const { queue, login, logs } = setup()
    queue.enqueue([A, B, C])
    await flush()
    login.end('login-1', 'done', { email: A })
    await vi.advanceTimersByTimeAsync(SIGN_IN_QUEUE_START_GAP_MS)
    login.end('login-2', 'failed', { error: 'Login timed out' })
    queue.cancelAll()

    expect(logs.length).toBeGreaterThan(0)
    const written = JSON.stringify(logs)
    expect(written).toContain('item-1')
    expect(written).toContain('login-1')
    expect(written).not.toContain('example.com')
  })
})

describe('the sign-in queue of this process', () => {
  const realPlatform = process.platform
  const USABLE = {
    enabled: true,
    codeServerUrl: 'http://claudit-dashboard:3000',
    apiToken: 'tok',
    codeTimeoutSeconds: 90
  }

  beforeEach(() => {
    vi.resetAllMocks()
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
    mocks.readAutoSignInSettings.mockReturnValue(USABLE)
    mocks.isLoginActive.mockReturnValue(false)
    mocks.onLoginChange.mockReturnValue(() => {})
    mocks.loginStart.mockResolvedValue({ loginId: 'login-1' })
    mocks.loginCancel.mockResolvedValue(true)
    mocks.testCodeServer.mockResolvedValue({ ok: true, message: 'Code server reachable' })
  })

  afterEach(() => {
    resetSignInQueueForTests()
    Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true })
  })

  it('touches neither login-service nor the settings until it is asked for', async () => {
    vi.resetModules()
    const fresh = await import('../claude-sign-in-queue')

    for (const mock of Object.values(mocks)) expect(mock).not.toHaveBeenCalled()

    const queue = fresh.getSignInQueue()
    expect(mocks.onLoginChange).toHaveBeenCalledTimes(1)
    expect(fresh.getSignInQueue()).toBe(queue)
    expect(mocks.onLoginChange).toHaveBeenCalledTimes(1)
    fresh.resetSignInQueueForTests()
  })

  it('signs a queued account in through the automation only, after asking the code server', async () => {
    const queue = getSignInQueue()

    expect(queue.enqueue(['Sent@Example.com'])).toEqual({
      accepted: true,
      results: [{ email: 'sent@example.com', outcome: 'queued', position: 1 }]
    })
    await vi.waitFor(() => expect(mocks.loginStart).toHaveBeenCalled())

    expect(mocks.testCodeServer).toHaveBeenCalledWith({
      baseUrl: 'http://claudit-dashboard:3000',
      apiToken: 'tok'
    })
    expect(mocks.loginStart).toHaveBeenCalledTimes(1)
    expect(mocks.loginStart).toHaveBeenCalledWith('anthropic', 'sent@example.com', {
      requireAutomation: true
    })
    expect(JSON.stringify(mocks.logInfo.mock.calls)).not.toContain('sent@example.com')
  })

  it('asks the code server with the settings of that moment and without an empty token', async () => {
    const queue = getSignInQueue()
    mocks.readAutoSignInSettings.mockReturnValue({ ...USABLE, apiToken: '' })
    mocks.testCodeServer.mockResolvedValue({
      ok: false,
      message: 'Could not reach the code server: connect ECONNREFUSED'
    })

    queue.enqueue(['sent@example.com'])
    await vi.waitFor(() => expect(queue.snapshot().items[0].state).toBe('failed'))

    expect(mocks.testCodeServer).toHaveBeenCalledWith({
      baseUrl: 'http://claudit-dashboard:3000',
      apiToken: undefined
    })
    expect(queue.snapshot().items[0].error).toBe(
      'Could not reach the code server: connect ECONNREFUSED'
    )
    expect(mocks.loginStart).not.toHaveBeenCalled()
  })

  it('takes no sign-ins while auto sign-in is off, and reads that fresh every time', () => {
    const queue = getSignInQueue()
    mocks.readAutoSignInSettings.mockReturnValue({ ...USABLE, enabled: false })

    expect(queue.enqueue(['sent@example.com'])).toEqual({
      accepted: false,
      reason: 'auto-sign-in-off'
    })
    expect(statusOf(queue)).toEqual({ available: false, reason: 'auto-sign-in-off', pending: [] })
    expect(queue.snapshot()).toMatchObject({
      available: false,
      unavailableReason: 'auto-sign-in-off'
    })

    mocks.readAutoSignInSettings.mockReturnValue({ ...USABLE, codeServerUrl: '' })
    expect(statusOf(queue).reason).toBe('auto-sign-in-off')

    mocks.readAutoSignInSettings.mockReturnValue(USABLE)
    expect(statusOf(queue)).toEqual({ available: true, pending: [] })
    expect(mocks.loginStart).not.toHaveBeenCalled()
  })

  it('takes none off macOS, whatever the settings say', () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })

    expect(getSignInQueue().enqueue(['sent@example.com'])).toEqual({
      accepted: false,
      reason: 'unsupported-platform'
    })
  })

  it('is disposed and forgotten by the test seam', () => {
    const release = vi.fn()
    mocks.onLoginChange.mockReturnValue(release)
    const first = getSignInQueue()

    resetSignInQueueForTests()

    expect(release).toHaveBeenCalledTimes(1)
    const second = getSignInQueue()
    expect(second).not.toBe(first)
    expect(second.snapshot().epoch).not.toBe(first.snapshot().epoch)
  })

  it('is made anew after it was stopped, as a server started again in this process needs', async () => {
    const first = getSignInQueue()
    first.dispose()

    const second = getSignInQueue()

    expect(second).not.toBe(first)
    expect(first.enqueue(['sent@example.com'])).toEqual({ accepted: true, results: [] })
    expect(second.enqueue(['sent@example.com'])).toEqual({
      accepted: true,
      results: [{ email: 'sent@example.com', outcome: 'queued', position: 1 }]
    })
    await vi.waitFor(() => expect(mocks.loginStart).toHaveBeenCalledTimes(1))
    // Stopping the old one again does not take the new one away.
    first.dispose()
    expect(getSignInQueue()).toBe(second)
  })

  it('comes up where login-service is stubbed with three functions, as older tests do', async () => {
    vi.resetModules()
    vi.doMock('../login-service', () => ({
      loginStart: mocks.loginStart,
      loginStatus: vi.fn(),
      loginCancel: mocks.loginCancel
    }))
    try {
      const fresh = await import('../claude-sign-in-queue')

      const queue = fresh.getSignInQueue()

      expect(queue.snapshot().items).toEqual([])
      expect(statusOf(queue)).toEqual({ available: true, pending: [] })
      mocks.readAutoSignInSettings.mockReturnValue({ ...USABLE, enabled: false })
      expect(queue.enqueue(['sent@example.com'])).toEqual({
        accepted: false,
        reason: 'auto-sign-in-off'
      })
      expect(queue.cancelAll()).toBe(0)
      expect(() => queue.dispose()).not.toThrow()
    } finally {
      vi.doMock('../login-service', () => ({
        loginStart: mocks.loginStart,
        loginCancel: mocks.loginCancel,
        isLoginActive: mocks.isLoginActive,
        onLoginChange: mocks.onLoginChange
      }))
      vi.resetModules()
    }
  })
})
