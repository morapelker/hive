/**
 * The sign-in queue of Settings › Accounts › "Refresh sign-ins": saved Claude accounts to sign
 * in to again before (or after) their sign-in ends, one after another through auto sign-in
 * (login-service.ts with `requireAutomation`). Every sign-in replaces the tokens stored for
 * its account.
 *
 * In memory, in the server process: quitting the app empties it. One sign-in runs at a time,
 * because login-service has one sign-in slot for the whole app. The queue never cancels a
 * sign-in it did not start: while someone adds an account or signs in again by hand, the
 * queued accounts wait.
 *
 * An account that cannot go on does not hold the others up. One that stays at `needs-human`
 * for `SIGN_IN_QUEUE_NEEDS_HUMAN_GRACE_MS` is failed, as is one that takes longer than
 * `SIGN_IN_QUEUE_ITEM_MAX_MS`, and when auto sign-in is switched off every account that still
 * waits is failed with that reason. The user's own browser is never opened for a queued account.
 *
 * `createSignInQueue` takes everything it touches as `deps`, so the queue is tested with a
 * fake login-service and fake timers. `getSignInQueue` is the one queue of this process.
 */
import { randomUUID } from 'crypto'
import { isAutoSignInUsable } from '@shared/types/settings'
import type { LoginState, LoginStatusDTO } from '@shared/types/usage'
import {
  SIGN_IN_QUEUE_MAX_PENDING,
  isSignInQueueItemEnded,
  normalizeSignInEmail,
  type QueueSignInEmailResult,
  type QueueSignInResult,
  type SignInQueueItem,
  type SignInQueueSnapshot,
  type SignInQueueUnavailableReason
} from '@shared/types/sign-in-queue'
import { readAutoSignInSettings } from './auto-sign-in-settings'
import { testCodeServer } from './claude-auto-login'
import { createLogger } from './logger'
import { isLoginActive, loginCancel, loginStart, onLoginChange } from './login-service'

/** A person gets this long at the `needs-human` stage before the account is failed. */
export const SIGN_IN_QUEUE_NEEDS_HUMAN_GRACE_MS = 2 * 60_000
/** No single account may hold the queue longer than this. */
export const SIGN_IN_QUEUE_ITEM_MAX_MS = 15 * 60_000
/** The pause between one sign-in ending (whoever started it) and the next one starting. */
export const SIGN_IN_QUEUE_START_GAP_MS = 4_000
/** How long an ended account stays in the snapshot, and how many of them at most. */
export const SIGN_IN_QUEUE_ENDED_TTL_MS = 10 * 60_000
export const SIGN_IN_QUEUE_ENDED_KEEP = 20

/** What the queue needs from login-service. */
export interface SignInQueueLogin {
  /** Starts an automated Claude sign-in for that email; never the manual browser flow. */
  readonly start: (email: string) => Promise<{ loginId: string }>
  readonly cancel: (loginId: string) => Promise<boolean>
  /** A sign-in (anyone's, any provider) holds the slot right now. */
  readonly isActive: () => boolean
  /** Every change of the current sign-in: state, stage, the terminal state. */
  readonly onChange: (listener: (status: LoginStatusDTO) => void) => () => void
}

export interface SignInQueueDeps {
  readonly login: SignInQueueLogin
  /** Null while sign-ins can run; otherwise why they cannot. Read fresh on every call. */
  readonly unavailableReason: () => SignInQueueUnavailableReason | null
  /**
   * Asked before each account: does the code server answer? An account whose check fails is
   * failed with the message, without a browser being opened. Absent = no check.
   */
  readonly checkCodeServer?: () => Promise<{ ok: boolean; message: string }>
  readonly now?: () => number
  readonly newId?: () => string
  /** Names this run of the server in the snapshot. */
  readonly epoch?: string
  readonly log?: (message: string, detail?: Record<string, unknown>) => void
  readonly needsHumanGraceMs?: number
  readonly itemMaxMs?: number
  readonly startGapMs?: number
  readonly endedTtlMs?: number
}

export interface SignInQueue {
  /** Adds the accounts in order and answers at once; the sign-ins run later. */
  readonly enqueue: (emails: readonly string[]) => QueueSignInResult
  /** What the window reads. */
  readonly snapshot: () => SignInQueueSnapshot
  /**
   * Takes a waiting account out, or cancels the running sign-in. False when there was nothing
   * to do. A running account that has no sign-in yet (the code server is still being asked)
   * ends at once.
   */
  readonly cancel: (itemId: string) => boolean
  /** Cancels everything that waits or runs; answers how many. */
  readonly cancelAll: () => number
  /** Called with the new snapshot after every change. Returns the release. */
  readonly onChange: (listener: (snapshot: SignInQueueSnapshot) => void) => () => void
  /** Stops the queue for good: cancels its running sign-in and every timer. */
  readonly dispose: () => void
}

/**
 * How long login-service gets to report the end of a sign-in the queue cancelled. After that
 * the queue ends the account itself, so one sign-in that never reports cannot stop the rest.
 */
const CANCEL_SETTLE_MS = 10_000

const AUTO_SIGN_IN_OFF_ERROR = 'Auto sign-in was switched off'
const NEEDS_MACOS_ERROR = 'Account sign-in needs macOS'
const NOBODY_STEPPED_IN_ERROR = 'The sign-in needs a person and nobody stepped in'
const OUT_OF_TIME_ERROR = 'The sign-in did not finish in time'
const WINDOW_CLOSED_ERROR = 'The sign-in window was closed'
const SIGN_IN_FAILED_ERROR = 'Sign-in failed'
const CODE_SERVER_SILENT_ERROR = 'The code server did not answer'

/** login-service's refusal while another sign-in holds the slot. */
const ALREADY_IN_PROGRESS = /already in progress/i

/**
 * The driver ends what it says at `needs-human` with what to do in its window: mostly as a
 * clause after a dash (" — enter it in the Chrome window", " — complete it in the Chrome
 * window"), once without one ("Choose the organisation to connect in the Chrome window"). The
 * dash is the driver's, U+2014, written as its code here so that it cannot be taken for a
 * hyphen.
 */
const WINDOW_INSTRUCTION =
  /(?:\s+\u2014\s+[^\u2014]*\bChrome window|\s+in the Chrome window)\.?\s*$/

/**
 * Why an account that nobody stepped in for was failed: what the stage said, without its
 * instruction to use the Chrome window, because the queue has closed that window by the time
 * anyone reads this. A detail that does not end in such an instruction is kept whole.
 */
const nobodySteppedInError = (detail: string | null): string => {
  const reason = detail ? detail.replace(WINDOW_INSTRUCTION, '').trim() : ''
  return reason ? `Nobody stepped in in time: ${reason}` : NOBODY_STEPPED_IN_ERROR
}

type Timer = ReturnType<typeof setTimeout>
type QueueItem = { -readonly [Key in keyof SignInQueueItem]: SignInQueueItem[Key] }
type EndedState = 'done' | 'failed' | 'cancelled'

/** The one account that is being signed in. */
interface Run {
  readonly item: QueueItem
  /** Null until login-service answered the start. */
  loginId: string | null
  /** `login.start` is in flight: what login-service reports meanwhile is kept in `early`. */
  starting: boolean
  early: LoginStatusDTO[]
  /** A person asked to cancel this account. */
  cancelRequested: boolean
  /** Why the queue gave up on it: nobody stepped in, or it ran out of time. */
  failure: string | null
  /** The queue asked login-service to cancel and waits for the end to be reported. */
  cancelAsked: boolean
  maxTimer: Timer | null
  graceTimer: Timer | null
  cancelTimer: Timer | null
}

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)

const isLoginEnded = (state: LoginState): boolean =>
  state === 'done' || state === 'failed' || state === 'cancelled'

const byEndedAt = (a: QueueItem, b: QueueItem): number => (a.endedAt ?? 0) - (b.endedAt ?? 0)

export const createSignInQueue = (deps: SignInQueueDeps): SignInQueue => {
  const now = (): number => (deps.now ? deps.now() : Date.now())
  const newId = deps.newId ?? randomUUID
  const epoch = deps.epoch ?? randomUUID()
  const needsHumanGraceMs = deps.needsHumanGraceMs ?? SIGN_IN_QUEUE_NEEDS_HUMAN_GRACE_MS
  const itemMaxMs = deps.itemMaxMs ?? SIGN_IN_QUEUE_ITEM_MAX_MS
  const startGapMs = deps.startGapMs ?? SIGN_IN_QUEUE_START_GAP_MS
  const endedTtlMs = deps.endedTtlMs ?? SIGN_IN_QUEUE_ENDED_TTL_MS

  /** Every account in the order it arrived; the ended ones stay a while. */
  let items: QueueItem[] = []
  let run: Run | null = null
  let gapTimer: Timer | null = null
  let expiryTimer: Timer | null = null
  /** When the last sign-in ended, the queue's own or one started by hand. */
  let lastSignInEndedAt: number | null = null
  let waitingForLocalSignIn = false
  let revision = 0
  let disposed = false
  let pumping = false
  let pumpAgain = false
  let releaseLogin: (() => void) | null = null
  const listeners = new Set<(snapshot: SignInQueueSnapshot) => void>()

  const log = (message: string, detail?: Record<string, unknown>): void => {
    try {
      deps.log?.(message, detail)
    } catch {
      // A log line never stops the queue.
    }
  }

  /** A timer of the queue: it keeps no process alive, and what it runs cannot throw out of it. */
  const later = (ms: number, task: () => void): Timer => {
    const timer = setTimeout(() => {
      try {
        task()
      } catch (cause) {
        log('A sign-in queue timer failed', { error: messageOf(cause) })
      }
    }, ms)
    timer.unref?.()
    return timer
  }

  const pendingItems = (): QueueItem[] => items.filter((item) => !isSignInQueueItemEnded(item))

  const copyOf = (item: QueueItem): SignInQueueItem => ({ ...item })

  const snapshot = (): SignInQueueSnapshot => {
    const reason = deps.unavailableReason()
    const ended = items.filter(isSignInQueueItemEnded).sort(byEndedAt)
    const running = items.filter((item) => item.state === 'running')
    const queued = items.filter((item) => item.state === 'queued')
    return {
      epoch,
      revision,
      available: reason === null,
      unavailableReason: reason,
      waitingForLocalSignIn,
      items: [...ended, ...running, ...queued].map(copyOf)
    }
  }

  const emit = (): void => {
    revision += 1
    for (const listener of [...listeners]) {
      try {
        listener(snapshot())
      } catch (cause) {
        log('A sign-in queue listener threw', { error: messageOf(cause) })
      }
    }
  }

  /**
   * Forgets the ended accounts that are older than `endedTtlMs` or beyond the newest
   * `SIGN_IN_QUEUE_ENDED_KEEP`, and sets the timer for the next one to go, so the list empties
   * by itself. True when something went.
   */
  const prune = (): boolean => {
    const at = now()
    const ended = items.filter(isSignInQueueItemEnded).sort(byEndedAt)
    const overflow = ended.length - SIGN_IN_QUEUE_ENDED_KEEP
    const gone = new Set(
      ended.filter((item, index) => index < overflow || at - (item.endedAt ?? at) >= endedTtlMs)
    )
    if (gone.size > 0) items = items.filter((item) => !gone.has(item))

    if (expiryTimer) clearTimeout(expiryTimer)
    expiryTimer = null
    const oldest = items.filter(isSignInQueueItemEnded).sort(byEndedAt)[0]
    if (oldest && !disposed) {
      expiryTimer = later(Math.max(0, (oldest.endedAt ?? at) + endedTtlMs - at), () => {
        expiryTimer = null
        if (prune()) emit()
      })
    }
    return gone.size > 0
  }

  /** One change of the queue: one new revision, told to every listener. */
  const changed = (): void => {
    prune()
    emit()
  }

  const endItem = (item: QueueItem, state: EndedState, error: string | null): void => {
    item.state = state
    item.error = error
    item.stage = null
    item.stageDetail = null
    item.endedAt = now()
  }

  const setWaitingForLocalSignIn = (value: boolean): void => {
    if (waitingForLocalSignIn === value) return
    waitingForLocalSignIn = value
    changed()
  }

  const clearRun = (current: Run): void => {
    for (const timer of [current.maxTimer, current.graceTimer, current.cancelTimer]) {
      if (timer) clearTimeout(timer)
    }
    current.maxTimer = null
    current.graceTimer = null
    current.cancelTimer = null
    run = null
  }

  const endRun = (
    current: Run,
    state: EndedState,
    error: string | null,
    signedInEmail: string | null = null
  ): void => {
    if (run !== current) return
    clearRun(current)
    endItem(current.item, state, error)
    current.item.signedInEmail = signedInEmail
    // Only a sign-in that was started leaves a session and a window behind to wait for. An
    // account that ended before that (the code server did not answer) holds nobody up.
    if (current.loginId !== null) lastSignInEndedAt = current.item.endedAt
    log('Queued sign-in ended', { itemId: current.item.id, state, error })
    changed()
    pump()
  }

  /** The end of a run whose sign-in was cancelled, by the queue or by hand. */
  const endCancelledRun = (current: Run): void => {
    if (current.failure !== null) endRun(current, 'failed', current.failure)
    else if (current.cancelRequested) endRun(current, 'cancelled', null)
    else endRun(current, 'cancelled', WINDOW_CLOSED_ERROR)
  }

  /** Ends a run that was cancelled or ran out of time before it had a sign-in to cancel. */
  const endIfGivenUp = (current: Run): boolean => {
    if (current.failure === null && !current.cancelRequested) return false
    endCancelledRun(current)
    return true
  }

  /** Back in line at its place: the account did not fail, its turn just has not come. */
  const putBack = (current: Run, waiting: boolean): void => {
    clearRun(current)
    current.item.state = 'queued'
    current.item.startedAt = null
    current.item.stage = null
    current.item.stageDetail = null
    waitingForLocalSignIn = waiting
    changed()
  }

  const cancelQuietly = (loginId: string): void => {
    try {
      deps.login.cancel(loginId).catch(() => {})
    } catch {
      // Best effort: the queue is stopping.
    }
  }

  /**
   * Asks login-service to cancel the run's sign-in. The end normally comes back as a
   * `cancelled` change. When it does not within `CANCEL_SETTLE_MS`, or login-service has no
   * such sign-in any more, the queue ends the account itself and moves on: the check for an
   * active sign-in before every start keeps it from colliding with whatever is left.
   */
  const cancelLogin = (current: Run): void => {
    const loginId = current.loginId
    // No sign-in yet: the step that is pending (the start, or the code-server check of a run
    // that ran out of time) ends the run when it returns.
    if (loginId === null || current.cancelAsked) return
    current.cancelAsked = true
    const giveUp = (): void => {
      try {
        endCancelledRun(current)
      } catch (cause) {
        log('Ending a cancelled sign-in failed', { error: messageOf(cause) })
      }
    }
    current.cancelTimer = later(CANCEL_SETTLE_MS, giveUp)
    try {
      deps.login.cancel(loginId).then((cancelled) => {
        if (!cancelled) giveUp()
      }, giveUp)
    } catch {
      giveUp()
    }
  }

  /** A change of the sign-in the queue started for `current`. */
  const followRun = (current: Run, change: LoginStatusDTO): void => {
    if (change.state === 'done') {
      endRun(current, 'done', null, change.email ? change.email.toLowerCase() : null)
      return
    }
    if (change.state === 'failed') {
      endRun(current, 'failed', change.error || SIGN_IN_FAILED_ERROR)
      return
    }
    if (change.state === 'cancelled') {
      endCancelledRun(current)
      return
    }

    const stage = change.stage ?? null
    const stageDetail = change.stageDetail ?? null
    // The stage is not cleared when the redirect arrives: once the code is being exchanged,
    // a person did step in.
    if (stage === 'needs-human' && change.state !== 'exchanging') {
      current.graceTimer ??= later(needsHumanGraceMs, () => {
        current.graceTimer = null
        if (run !== current) return
        current.failure ??= nobodySteppedInError(current.item.stageDetail)
        cancelLogin(current)
      })
    } else if (current.graceTimer) {
      clearTimeout(current.graceTimer)
      current.graceTimer = null
    }

    const item = current.item
    if (item.stage === stage && item.stageDetail === stageDetail) return
    item.stage = stage
    item.stageDetail = stageDetail
    changed()
  }

  const onLoginChange = (change: LoginStatusDTO): void => {
    if (disposed) return
    const current = run
    if (current?.starting) {
      // Whose change this is shows only when `login.start` has answered with the id.
      current.early.push(change)
      return
    }
    if (current && current.loginId === change.loginId) {
      followRun(current, change)
      return
    }
    if (!isLoginEnded(change.state)) return
    // A sign-in the queue did not start has ended: the slot is free once the gap has passed.
    lastSignInEndedAt = now()
    setWaitingForLocalSignIn(false)
    pump()
  }

  /**
   * Subscribed when the queue is made and tried again whenever there is work: a queue has to
   * come up, and answer `snapshot`, even where login-service cannot be followed yet (a test
   * that stubs it).
   */
  const followLogin = (): void => {
    if (releaseLogin !== null || disposed) return
    try {
      releaseLogin = deps.login.onChange(onLoginChange)
    } catch (cause) {
      log('The sign-in queue cannot follow sign-ins', { error: messageOf(cause) })
    }
  }

  const gapLeft = (): number => {
    if (lastSignInEndedAt === null) return 0
    const since = now() - lastSignInEndedAt
    // A clock that was set back must not hold the queue up: the gap then counts as over.
    return since < 0 ? 0 : Math.max(0, startGapMs - since)
  }

  /** Signs one account in. Never rejects: every way out ends the run or puts the account back. */
  const signIn = async (current: Run): Promise<void> => {
    try {
      if (run !== current || endIfGivenUp(current)) return
      if (deps.checkCodeServer) {
        let check: { ok: boolean; message: string }
        try {
          check = await deps.checkCodeServer()
        } catch (cause) {
          check = { ok: false, message: messageOf(cause) }
        }
        if (run !== current || endIfGivenUp(current)) return
        if (!check.ok) {
          endRun(current, 'failed', check.message || CODE_SERVER_SILENT_ERROR)
          return
        }
        // The check took a moment: someone may have started a sign-in by hand meanwhile,
        // or one may have just ended. Either way this account's turn has not come yet.
        const taken = deps.login.isActive()
        if (taken || gapLeft() > 0) {
          putBack(current, taken)
          pump()
          return
        }
      }

      // The new sign-in announces itself (`launching`) from inside `start`, before the id is
      // known here. Those changes are kept and looked at once it is.
      current.starting = true
      let loginId: string
      try {
        loginId = (await deps.login.start(current.item.email)).loginId
      } catch (cause) {
        current.starting = false
        // This sign-in never started, so whatever was reported meanwhile is someone else's.
        // Should theirs have ended already, nothing else will announce it.
        const endedMeanwhile = current.early.splice(0).some((change) => isLoginEnded(change.state))
        if (endedMeanwhile) lastSignInEndedAt = now()
        if (run !== current) return
        const message = messageOf(cause)
        if (!ALREADY_IN_PROGRESS.test(message)) {
          endRun(current, 'failed', message)
          return
        }
        if (endIfGivenUp(current)) return
        // Someone by hand started a sign-in first. That is not a failure: the account
        // waits for it like for any other.
        putBack(current, !endedMeanwhile)
        if (endedMeanwhile) pump()
        return
      }
      current.starting = false
      const early = current.early.splice(0)
      if (run !== current) {
        // The queue was stopped while the sign-in was starting: it is nobody's now.
        cancelQuietly(loginId)
        return
      }
      current.loginId = loginId
      log('Queued sign-in started', { itemId: current.item.id, loginId })
      for (const change of early) {
        if (run !== current) return
        if (change.loginId === loginId) followRun(current, change)
      }
      // Cancelled or out of time while it was starting: there is a sign-in to cancel now.
      if (run === current && (current.failure !== null || current.cancelRequested)) {
        cancelLogin(current)
      }
    } catch (cause) {
      log('A queued sign-in broke the queue step', {
        itemId: current.item.id,
        error: messageOf(cause)
      })
      endRun(current, 'failed', messageOf(cause))
    }
  }

  const startRun = (item: QueueItem): void => {
    item.state = 'running'
    item.startedAt = now()
    waitingForLocalSignIn = false
    const current: Run = {
      item,
      loginId: null,
      starting: false,
      early: [],
      cancelRequested: false,
      failure: null,
      cancelAsked: false,
      maxTimer: null,
      graceTimer: null,
      cancelTimer: null
    }
    run = current
    current.maxTimer = later(itemMaxMs, () => {
      current.maxTimer = null
      if (run !== current) return
      current.failure ??= OUT_OF_TIME_ERROR
      cancelLogin(current)
    })
    changed()
    signIn(current).catch((cause) => {
      log('A queued sign-in could not be ended', { itemId: item.id, error: messageOf(cause) })
    })
  }

  const failWaitingItems = (reason: SignInQueueUnavailableReason): void => {
    const error = reason === 'unsupported-platform' ? NEEDS_MACOS_ERROR : AUTO_SIGN_IN_OFF_ERROR
    const waiting = items.filter((item) => item.state === 'queued')
    for (const item of waiting) endItem(item, 'failed', error)
    waitingForLocalSignIn = false
    log('Queued sign-ins failed: none can run any more', { reason, count: waiting.length })
    changed()
  }

  const pumpOnce = (): void => {
    if (disposed || run !== null || gapTimer !== null) return
    followLogin()
    const next = items.find((item) => item.state === 'queued')
    if (!next) {
      setWaitingForLocalSignIn(false)
      return
    }
    // The window that started a sign-in by hand asks for its status every 1.5 s and would
    // report "Sign-in failed" if the session were replaced at once, and the Chrome window of
    // the previous sign-in closes 1.5 s after it succeeded. So the next one waits a moment.
    const wait = gapLeft()
    if (wait > 0) {
      gapTimer = later(wait, () => {
        gapTimer = null
        pump()
      })
      return
    }
    const reason = deps.unavailableReason()
    if (reason !== null) {
      failWaitingItems(reason)
      return
    }
    // A sign-in the queue did not start holds the slot. It is never cancelled: the change
    // that reports its end starts the queue again.
    if (deps.login.isActive()) {
      setWaitingForLocalSignIn(true)
      return
    }
    startRun(next)
  }

  /**
   * Starts the next account when nothing stands in the way. Called from `enqueue`, from the
   * timers and from the login listener, also from inside one another: a call that arrives
   * while one is at work asks for one more pass instead of running inside it.
   */
  function pump(): void {
    if (pumping) {
      pumpAgain = true
      return
    }
    pumping = true
    try {
      do {
        pumpAgain = false
        pumpOnce()
      } while (pumpAgain)
    } catch (cause) {
      log('The sign-in queue could not start the next account', { error: messageOf(cause) })
    } finally {
      pumping = false
    }
  }

  const enqueue = (emails: readonly string[]): QueueSignInResult => {
    const reason = deps.unavailableReason()
    if (reason !== null) return { accepted: false, reason }
    // A stopped queue has no reason of the contract to give ("auto sign-in is off" and "not
    // macOS" are both untrue), so it adds nothing, answers no rows and never starts anything.
    if (disposed) return { accepted: true, results: [] }

    const results: QueueSignInEmailResult[] = []
    let added = 0
    const givenEmails: readonly unknown[] = Array.isArray(emails) ? emails : []
    for (const given of givenEmails) {
      const email = normalizeSignInEmail(given)
      if (email === null) {
        results.push({
          email: typeof given === 'string' ? given.trim() : '',
          outcome: 'rejected',
          reason: 'invalid-email'
        })
        continue
      }
      const pending = pendingItems()
      const existing = pending.find((item) => item.email === email)
      if (existing) {
        results.push({ email, outcome: 'duplicate', position: pending.indexOf(existing) + 1 })
        continue
      }
      if (pending.length >= SIGN_IN_QUEUE_MAX_PENDING) {
        results.push({ email, outcome: 'rejected', reason: 'queue-full' })
        continue
      }
      const item: QueueItem = {
        id: newId(),
        email,
        state: 'queued',
        queuedAt: now(),
        startedAt: null,
        endedAt: null,
        stage: null,
        stageDetail: null,
        error: null,
        signedInEmail: null
      }
      items.push(item)
      added += 1
      results.push({ email, outcome: 'queued', position: pending.length + 1 })
    }
    if (added > 0) {
      log('Sign-ins queued', { count: added, pending: pendingItems().length })
      changed()
    }
    pump()
    return { accepted: true, results }
  }

  /**
   * The queued ones only, told as one change. The flag goes with the last of them: nothing
   * waits for the slot then.
   */
  const cancelQueued = (queued: readonly QueueItem[]): void => {
    for (const item of queued) endItem(item, 'cancelled', null)
    if (!items.some((item) => item.state === 'queued')) waitingForLocalSignIn = false
    changed()
  }

  const cancelRunning = (current: Run): void => {
    current.cancelRequested = true
    // Neither a sign-in nor a start in flight: the run waits for the code server to answer,
    // which can take ten seconds. There is nothing to cancel, so it ends here and now, and
    // `signIn` drops the late answer because the run is no longer the current one. No sign-in
    // was started, so the next account does not wait out the gap either.
    if (current.loginId === null && !current.starting) {
      endCancelledRun(current)
      return
    }
    cancelLogin(current)
  }

  const cancel = (itemId: string): boolean => {
    if (disposed) return false
    const item = items.find((candidate) => candidate.id === itemId)
    if (!item) return false
    if (item.state === 'queued') {
      cancelQueued([item])
      return true
    }
    if (run !== null && run.item === item) {
      cancelRunning(run)
      return true
    }
    return false
  }

  const cancelAll = (): number => {
    if (disposed) return 0
    // The waiting ones first: the end of the running one would otherwise start the next.
    const queued = items.filter((item) => item.state === 'queued')
    if (queued.length > 0) cancelQueued(queued)
    const current = run
    if (current === null) return queued.length
    cancelRunning(current)
    return queued.length + 1
  }

  const onChange = (listener: (snapshot: SignInQueueSnapshot) => void): (() => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    const current = run
    if (current) clearRun(current)
    if (gapTimer) clearTimeout(gapTimer)
    gapTimer = null
    if (expiryTimer) clearTimeout(expiryTimer)
    expiryTimer = null
    try {
      releaseLogin?.()
    } catch {
      // Best effort: the queue is stopping.
    }
    releaseLogin = null
    // A sign-in that is still starting is cancelled by `signIn` when its id arrives.
    if (current && current.loginId !== null) cancelQuietly(current.loginId)
    // Nothing waits or runs any more. Said once, to whoever still listens.
    const pending = pendingItems()
    for (const item of pending) endItem(item, 'cancelled', null)
    waitingForLocalSignIn = false
    if (pending.length > 0) emit()
    listeners.clear()
  }

  followLogin()

  return { enqueue, snapshot, cancel, cancelAll, onChange, dispose }
}

let processQueue: SignInQueue | null = null

/**
 * The one queue of this process, wired to login-service and the auto sign-in settings.
 * Created on first use, so importing this module touches neither.
 */
export const getSignInQueue = (): SignInQueue => {
  if (processQueue) return processQueue
  // Item and login ids only, like login-service: an email is never written to the log.
  const logger = createLogger({ component: 'SignInQueue' })
  const queue = createSignInQueue({
    login: {
      start: (email) => loginStart('anthropic', email, { requireAutomation: true }),
      cancel: (loginId) => loginCancel(loginId),
      isActive: () => isLoginActive(),
      onChange: (listener) => onLoginChange(listener)
    },
    unavailableReason: () => {
      if (process.platform !== 'darwin') return 'unsupported-platform'
      return isAutoSignInUsable(readAutoSignInSettings()) ? null : 'auto-sign-in-off'
    },
    // With the settings as they are when the account's turn comes, not when it was queued.
    checkCodeServer: () => {
      const settings = readAutoSignInSettings()
      return testCodeServer({
        baseUrl: settings.codeServerUrl,
        apiToken: settings.apiToken || undefined
      })
    },
    log: (message, detail) => logger.info(message, detail)
  })
  // Stopping it also forgets it: a server that is started again in this process (tests do
  // that) gets a queue that works, not the stopped one.
  const own: SignInQueue = {
    ...queue,
    dispose: () => {
      queue.dispose()
      if (processQueue === own) processQueue = null
    }
  }
  processQueue = own
  return own
}

/** Test-only seam: disposes and forgets the process-wide queue. */
export const resetSignInQueueForTests = (): void => {
  processQueue?.dispose()
  processQueue = null
}
