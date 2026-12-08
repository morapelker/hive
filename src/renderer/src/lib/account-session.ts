/**
 * Why a saved account stopped working, and when a working one will. Claude
 * sign-ins are not permanent: each one ends about 30 days after it was made
 * (refreshing its tokens does not extend it), so "expired" is routine and
 * predictable — while the other reasons below call for different handling.
 */

import type { SavedAccountDTO } from '@shared/types/usage'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
/** How far ahead an upcoming session end is called out. */
const SESSION_ENDING_SOON_MS = 7 * DAY_MS

export interface StaleAccountNotice {
  /** Short badge text. */
  label: string
  /** One-line explanation of what happened and what to do. */
  detail: string
}

/** Classify a `stale` account from the token-endpoint error stored as its `last_error`. */
export function staleAccountNotice(lastError: string | null): StaleAccountNotice {
  const error = lastError ?? ''
  if (error.includes('account_on_hold')) {
    return {
      label: 'On hold',
      detail: 'on hold at Anthropic - signing in again will not help until that is resolved'
    }
  }
  if (error.includes('Refresh token expired')) {
    return {
      label: 'Session expired',
      detail: 'sign-in expired (they last about 30 days) - sign in again'
    }
  }
  if (error.includes('Refresh token not found or invalid')) {
    return {
      label: 'Signed out',
      detail: 'sign-in was replaced or revoked elsewhere - sign in again'
    }
  }
  return { label: 'Expired', detail: 'expired - sign in again' }
}

/**
 * "Session ends in 3d" when a working account's sign-in ends within the next
 * week, so it can be renewed before it drops out; null otherwise (unknown,
 * comfortably far off, or already past — the next refresh reports that).
 */
export function sessionEndingSoonLabel(
  sessionExpiresAt: number | null | undefined,
  nowMs: number
): string | null {
  if (typeof sessionExpiresAt !== 'number') return null
  const remainingMs = sessionExpiresAt - nowMs
  if (remainingMs <= 0 || remainingMs > SESSION_ENDING_SOON_MS) return null
  return sessionEndsInLabel(remainingMs)
}

/** "Session ends in 5h" / "Session ends in 3d" for a sign-in with that long left. */
function sessionEndsInLabel(remainingMs: number): string {
  if (remainingMs < DAY_MS) {
    return `Session ends in ${Math.max(1, Math.round(remainingMs / HOUR_MS))}h`
  }
  return `Session ends in ${Math.floor(remainingMs / DAY_MS)}d`
}

/** A saved account whose sign-in is worth making again now ("Refresh sign-ins"). */
export interface SignInRefreshCandidate {
  readonly account: SavedAccountDTO
  /** How long the sign-in still lasts; 0 once it has ended. */
  readonly remainingMs: number
  /** The sign-in is over: the account is `stale`, or the end of its session has passed. */
  readonly ended: boolean
  /** Short badge text: how long is left, or how it ended. */
  readonly label: string
  /** One line more about an ended sign-in, when there is one to say. */
  readonly detail: string | null
  /** On hold at Anthropic: a new sign-in does not bring the account back. */
  readonly onHold: boolean
}

/**
 * The accounts whose sign-in ends in less than `thresholdHours`, soonest first: the ones that
 * have already ended (a `stale` account, or a session whose end has passed), then the ones
 * that are about to. An account whose end is not known, and that still works, is left out:
 * nothing says it is due.
 */
export function signInRefreshCandidates(
  accounts: readonly SavedAccountDTO[],
  thresholdHours: number,
  nowMs: number
): SignInRefreshCandidate[] {
  const thresholdMs = thresholdHours * HOUR_MS
  const candidates: SignInRefreshCandidate[] = []
  for (const account of accounts) {
    if (account.status === 'stale') {
      const notice = staleAccountNotice(account.last_error)
      candidates.push({
        account,
        remainingMs: 0,
        ended: true,
        label: notice.label,
        detail: notice.detail,
        onHold: (account.last_error ?? '').includes('account_on_hold')
      })
      continue
    }
    if (typeof account.session_expires_at !== 'number') continue
    const remainingMs = account.session_expires_at - nowMs
    if (remainingMs >= thresholdMs) continue
    const ended = remainingMs <= 0
    candidates.push({
      account,
      remainingMs: Math.max(0, remainingMs),
      ended,
      label: ended ? 'Session ended' : sessionEndsInLabel(remainingMs),
      detail: ended ? 'sign-in ended (they last about 30 days) - sign in again' : null,
      onHold: false
    })
  }
  // Stable: accounts with the same time left keep the order of the list they came from
  return candidates.sort((a, b) => a.remainingMs - b.remainingMs)
}
