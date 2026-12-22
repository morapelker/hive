import { describe, expect, it } from 'vitest'
import type { SavedAccountDTO } from '@shared/types/usage'
import {
  sessionEndingSoonLabel,
  signInRefreshCandidates,
  staleAccountNotice
} from './account-session'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const NOW = Date.parse('2026-10-02T12:00:00.000Z')

function refreshError(description: string): string {
  return `Token refresh failed: Anthropic refresh needs login (400): {"error": "invalid_grant", "error_description": "${description}"}`
}

describe('staleAccountNotice', () => {
  it('tells an ended session, a replaced sign-in and an account hold apart', () => {
    expect(staleAccountNotice(refreshError('Refresh token expired')).label).toBe('Session expired')
    expect(staleAccountNotice(refreshError('Refresh token not found or invalid')).label).toBe(
      'Signed out'
    )
    expect(staleAccountNotice(refreshError('account_on_hold')).label).toBe('On hold')
  })

  it('falls back to the generic notice for anything else', () => {
    expect(staleAccountNotice(null)).toEqual({
      label: 'Expired',
      detail: 'expired - sign in again'
    })
    expect(staleAccountNotice('Invalid Claude credentials').label).toBe('Expired')
  })
})

describe('sessionEndingSoonLabel', () => {
  it('counts down sessions ending within a week', () => {
    expect(sessionEndingSoonLabel(NOW + 4 * DAY_MS + 5 * HOUR_MS, NOW)).toBe('Session ends in 4d')
    expect(sessionEndingSoonLabel(NOW + 5 * HOUR_MS, NOW)).toBe('Session ends in 5h')
    expect(sessionEndingSoonLabel(NOW + 10 * 60 * 1000, NOW)).toBe('Session ends in 1h')
  })

  it('stays quiet when the end is unknown, far off, or already past', () => {
    expect(sessionEndingSoonLabel(null, NOW)).toBeNull()
    expect(sessionEndingSoonLabel(undefined, NOW)).toBeNull()
    expect(sessionEndingSoonLabel(NOW + 8 * DAY_MS, NOW)).toBeNull()
    expect(sessionEndingSoonLabel(NOW - HOUR_MS, NOW)).toBeNull()
  })
})

describe('signInRefreshCandidates', () => {
  const account = (overrides: Partial<SavedAccountDTO>): SavedAccountDTO => ({
    id: 'acc',
    provider: 'anthropic',
    email: 'someone@example.com',
    last_usage: null,
    last_fetched_at: null,
    status: 'ok',
    last_error: null,
    created_at: '2026-01-01T00:00:00.000Z',
    plan: null,
    ...overrides
  })

  it('lists the accounts whose sign-in ends in less than the threshold, soonest first', () => {
    const accounts = [
      account({ id: 'far', session_expires_at: NOW + 20 * DAY_MS }),
      account({ id: 'in-40h', session_expires_at: NOW + 40 * HOUR_MS }),
      account({ id: 'unknown' }),
      account({ id: 'in-5h', session_expires_at: NOW + 5 * HOUR_MS }),
      // Exactly the threshold is not below it
      account({ id: 'in-48h', session_expires_at: NOW + 48 * HOUR_MS })
    ]

    const due = signInRefreshCandidates(accounts, 48, NOW)
    expect(due.map((candidate) => candidate.account.id)).toEqual(['in-5h', 'in-40h'])
    expect(due.map((candidate) => candidate.label)).toEqual([
      'Session ends in 5h',
      'Session ends in 1d'
    ])
    expect(due.every((candidate) => !candidate.ended && !candidate.onHold)).toBe(true)

    // The threshold is what decides: a wider one takes in more, a narrower one fewer
    expect(
      signInRefreshCandidates(accounts, 24 * 30, NOW).map((candidate) => candidate.account.id)
    ).toEqual(['in-5h', 'in-40h', 'in-48h', 'far'])
    expect(
      signInRefreshCandidates(accounts, 6, NOW).map((candidate) => candidate.account.id)
    ).toEqual(['in-5h'])
    expect(signInRefreshCandidates(accounts, 1, NOW)).toEqual([])
  })

  it('puts the sign-ins that have already ended first, and says how they ended', () => {
    const due = signInRefreshCandidates(
      [
        account({ id: 'soon', session_expires_at: NOW + 2 * HOUR_MS }),
        account({ id: 'past', session_expires_at: NOW - HOUR_MS }),
        account({
          id: 'stale',
          status: 'stale',
          last_error: refreshError('Refresh token expired'),
          // What the row last knew no longer counts for an account that stopped working
          session_expires_at: NOW + 20 * DAY_MS
        }),
        account({ id: 'held', status: 'stale', last_error: refreshError('account_on_hold') })
      ],
      48,
      NOW
    )

    expect(due.map((candidate) => candidate.account.id)).toEqual(['past', 'stale', 'held', 'soon'])
    expect(due.map((candidate) => candidate.label)).toEqual([
      'Session ended',
      'Session expired',
      'On hold',
      'Session ends in 2h'
    ])
    expect(due.map((candidate) => candidate.ended)).toEqual([true, true, true, false])
    expect(due.map((candidate) => candidate.remainingMs)).toEqual([0, 0, 0, 2 * HOUR_MS])
    // Signing in again does not bring an account on hold back
    expect(due.map((candidate) => candidate.onHold)).toEqual([false, false, true, false])
  })

  it('leaves out an account that works and whose end is not known', () => {
    expect(
      signInRefreshCandidates(
        [
          account({ id: 'unknown', session_expires_at: null }),
          account({ id: 'error', status: 'error', last_error: 'rate limited' })
        ],
        24 * 30,
        NOW
      )
    ).toEqual([])
  })
})
