// The sign-in queue of Settings › Accounts › "Refresh sign-ins": saved Claude accounts whose
// sign-in is about to end (or has ended), signed in to again one after another through auto
// sign-in, which replaces each one's stored tokens.
//
//   server    the queue (main/services/claude-sign-in-queue.ts): one sign-in at a time, in the
//             order the accounts were added
//   renderer  follows `SIGN_IN_QUEUE_CHANNEL` and lists the queue in Settings › Accounts, with
//             Cancel; the saved accounts are read again after each sign-in
//
// The queue is kept in the memory of the server: quitting the app empties it.
import { z } from 'zod'
import type { LoginStage } from './usage'

/** A `SignInQueueSnapshot` on every change of the sign-in queue, followed by the window. */
export const SIGN_IN_QUEUE_CHANNEL = 'accounts:signInQueue'

/** The window → its server. */
export const SIGN_IN_QUEUE_LOCAL_METHODS = {
  /** The queue as it is now (`SignInQueueSnapshot`). */
  get: 'accountOps.signInQueue',
  /** `{ itemId }`: takes a waiting account out, or cancels the sign-in that is running. */
  cancel: 'accountOps.signInQueueCancel',
  /** Cancels everything that waits or runs; answers how many that was. */
  cancelAll: 'accountOps.signInQueueCancelAll',
  /** `{ emails }`: sign in to those accounts again. Answers a `QueueSignInResult`. */
  add: 'accountOps.signInQueueAdd'
} as const

/** The most accounts that may wait or run at once; one more is answered `queue-full`. */
export const SIGN_IN_QUEUE_MAX_PENDING = 20
export const SIGN_IN_EMAIL_MAX_LENGTH = 254

// One `@`, a dot after it, no whitespace, and no character of Unicode category C: control
// (NUL, ESC, DEL), format (a zero-width space or joiner, a soft hyphen, a bidi mark), private
// use, a lone surrogate, unassigned. Of those, `\s` stops only tabs, line breaks and U+FEFF.
const SIGN_IN_EMAIL_PATTERN = /^[^\s@\p{C}]+@[^\s@\p{C}]+\.[^\s@\p{C}]+$/u

/**
 * The email as the queue keeps it: trimmed and lower-cased. Null when it does not have the
 * shape of one email address, or holds a control, format or other invisible character. The
 * queue keeps one entry per address, compared as text, and shows the address in a list: with
 * such a character one account could be queued twice under rows that read the same. This
 * checks the shape and nothing more: claude.ai, where the address is typed, decides whether it
 * is an account.
 */
export const normalizeSignInEmail = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const email = value.trim().toLowerCase()
  if (email.length === 0 || email.length > SIGN_IN_EMAIL_MAX_LENGTH) return null
  return SIGN_IN_EMAIL_PATTERN.test(email) ? email : null
}

/** Why no sign-in can be queued right now. */
export const SIGN_IN_QUEUE_UNAVAILABLE_REASONS = [
  /** Auto sign-in is switched off (or has no code server). */
  'auto-sign-in-off',
  /** Account sign-in only runs on macOS. */
  'unsupported-platform'
] as const
export type SignInQueueUnavailableReason = (typeof SIGN_IN_QUEUE_UNAVAILABLE_REASONS)[number]

/** The reason in words. */
export const signInQueueUnavailableCopy = (
  reason: SignInQueueUnavailableReason | null | undefined
): string => {
  if (reason === 'auto-sign-in-off') return 'Auto sign-in is off'
  if (reason === 'unsupported-platform') return 'Account sign-in needs macOS'
  return 'Sign-ins cannot be started right now'
}

export const QUEUE_SIGN_IN_OUTCOMES = ['queued', 'duplicate', 'rejected'] as const
export type QueueSignInOutcome = (typeof QUEUE_SIGN_IN_OUTCOMES)[number]

export const QUEUE_SIGN_IN_REJECT_REASONS = ['queue-full', 'invalid-email'] as const
export type QueueSignInRejectReason = (typeof QUEUE_SIGN_IN_REJECT_REASONS)[number]

/** What became of one email that was asked for. */
export interface QueueSignInEmailResult {
  /** As the queue keeps it (`normalizeSignInEmail`). */
  readonly email: string
  /**
   * `queued`: added. `duplicate`: that account already waits or is signing in, and
   * nothing was added. `rejected`: not added, see `reason`.
   */
  readonly outcome: QueueSignInOutcome
  /** `queued` / `duplicate`: its place among the accounts waiting or signing in, from 1. */
  readonly position?: number
  /** `rejected`: why. */
  readonly reason?: QueueSignInRejectReason
}

/**
 * Answered at once: the sign-ins themselves run later, one after another. While none can be
 * taken the answer is `accepted: false` with the reason as a value, never an error.
 */
export type QueueSignInResult =
  | { readonly accepted: true; readonly results: QueueSignInEmailResult[] }
  | { readonly accepted: false; readonly reason: SignInQueueUnavailableReason }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const parseUnavailableReason = (value: unknown): SignInQueueUnavailableReason | undefined =>
  (SIGN_IN_QUEUE_UNAVAILABLE_REASONS as readonly unknown[]).includes(value)
    ? (value as SignInQueueUnavailableReason)
    : undefined

const parseEmailResult = (value: unknown): QueueSignInEmailResult | null => {
  if (!isRecord(value) || typeof value.email !== 'string') return null
  if (!(QUEUE_SIGN_IN_OUTCOMES as readonly unknown[]).includes(value.outcome)) return null
  const position =
    typeof value.position === 'number' && Number.isInteger(value.position) && value.position > 0
      ? value.position
      : undefined
  const reason = (QUEUE_SIGN_IN_REJECT_REASONS as readonly unknown[]).includes(value.reason)
    ? (value.reason as QueueSignInRejectReason)
    : undefined
  return {
    email: value.email,
    outcome: value.outcome as QueueSignInOutcome,
    ...(position !== undefined ? { position } : {}),
    ...(reason !== undefined ? { reason } : {})
  }
}

/** Reads what the server answered to an add; null when it is not such an answer. */
export const parseQueueSignInResult = (
  value: unknown
):
  | { readonly accepted: true; readonly results: QueueSignInEmailResult[] }
  | { readonly accepted: false; readonly reason?: SignInQueueUnavailableReason }
  | null => {
  if (!isRecord(value) || typeof value.accepted !== 'boolean') return null
  if (!value.accepted) {
    const reason = parseUnavailableReason(value.reason)
    return { accepted: false, ...(reason ? { reason } : {}) }
  }
  if (!Array.isArray(value.results)) return null
  const results: QueueSignInEmailResult[] = []
  for (const row of value.results) {
    const parsed = parseEmailResult(row)
    if (parsed) results.push(parsed)
  }
  return { accepted: true, results }
}

// ── The queue, as the window sees it ──────────────────────────────────────────

export const SIGN_IN_QUEUE_ITEM_STATES = [
  'queued',
  'running',
  'done',
  'failed',
  'cancelled'
] as const
export type SignInQueueItemState = (typeof SIGN_IN_QUEUE_ITEM_STATES)[number]

export interface SignInQueueItem {
  readonly id: string
  /** The account that was asked for (`normalizeSignInEmail`). */
  readonly email: string
  readonly state: SignInQueueItemState
  /** Epoch milliseconds. */
  readonly queuedAt: number
  readonly startedAt: number | null
  readonly endedAt: number | null
  /** While it runs: where the automated sign-in is. */
  readonly stage: LoginStage | null
  readonly stageDetail: string | null
  /** `failed` / `cancelled`: why, in words. */
  readonly error: string | null
  /** `done`: the account that signed in. It can differ from `email` when a person stepped in. */
  readonly signedInEmail: string | null
}

export interface SignInQueueSnapshot {
  /** Names one run of the server: the queue is in memory and a restart empties it. */
  readonly epoch: string
  /** Grows by one with every change. */
  readonly revision: number
  /** Whether sign-ins can be queued right now. */
  readonly available: boolean
  readonly unavailableReason: SignInQueueUnavailableReason | null
  /**
   * A sign-in this queue did not start ("Add account", "Sign in again") holds the one sign-in
   * slot: the next account starts when that sign-in has ended.
   */
  readonly waitingForLocalSignIn: boolean
  /** The ended ones still remembered (oldest first), then the running one, then the waiting. */
  readonly items: SignInQueueItem[]
}

export const isSignInQueueItemEnded = (item: Pick<SignInQueueItem, 'state'>): boolean =>
  item.state === 'done' || item.state === 'failed' || item.state === 'cancelled'

/** `accountOps.signInQueueCancel`. */
export const SignInQueueCancelParamsSchema = z
  .object({ itemId: z.string().min(1).max(100) })
  .strict()
export type SignInQueueCancelParams = z.infer<typeof SignInQueueCancelParamsSchema>

/**
 * The most accounts one `accountOps.signInQueueAdd` may carry. More than may wait at once: the
 * ones beyond `SIGN_IN_QUEUE_MAX_PENDING` are answered `queue-full`, each by its address, and
 * the window says so.
 */
export const SIGN_IN_QUEUE_ADD_MAX_EMAILS = 100

/** `accountOps.signInQueueAdd`: the saved accounts to sign in to again. */
export const SignInQueueAddParamsSchema = z
  .object({
    emails: z
      .array(
        z
          .string()
          .min(3)
          .max(SIGN_IN_EMAIL_MAX_LENGTH)
          .refine((value) => normalizeSignInEmail(value) !== null, 'not an email address')
      )
      .min(1)
      .max(SIGN_IN_QUEUE_ADD_MAX_EMAILS)
  })
  .strict()
export type SignInQueueAddParams = z.infer<typeof SignInQueueAddParamsSchema>

/** A snapshot the server sent, or null for anything else (a test stub). */
export const parseSignInQueueSnapshot = (value: unknown): SignInQueueSnapshot | null => {
  if (!isRecord(value) || !Array.isArray(value.items)) return null
  if (typeof value.epoch !== 'string' || typeof value.revision !== 'number') return null
  const items = value.items.filter(
    (item): item is SignInQueueItem =>
      isRecord(item) &&
      typeof item.id === 'string' &&
      typeof item.email === 'string' &&
      (SIGN_IN_QUEUE_ITEM_STATES as readonly unknown[]).includes(item.state)
  )
  return {
    epoch: value.epoch,
    revision: value.revision,
    available: value.available === true,
    unavailableReason: parseUnavailableReason(value.unavailableReason) ?? null,
    waitingForLocalSignIn: value.waitingForLocalSignIn === true,
    items
  }
}
