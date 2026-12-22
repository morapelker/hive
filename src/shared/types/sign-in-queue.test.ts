import { describe, expect, it } from 'vitest'
import {
  QUEUE_SIGN_IN_OUTCOMES,
  QUEUE_SIGN_IN_REJECT_REASONS,
  SIGN_IN_EMAIL_MAX_LENGTH,
  SIGN_IN_QUEUE_ADD_MAX_EMAILS,
  SIGN_IN_QUEUE_ITEM_STATES,
  SIGN_IN_QUEUE_MAX_PENDING,
  SIGN_IN_QUEUE_UNAVAILABLE_REASONS,
  SignInQueueAddParamsSchema,
  SignInQueueCancelParamsSchema,
  isSignInQueueItemEnded,
  normalizeSignInEmail,
  parseQueueSignInResult,
  parseSignInQueueSnapshot,
  signInQueueUnavailableCopy,
  type SignInQueueItem
} from './sign-in-queue'

const emails = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `account-${index}@example.com`)

/** An address of exactly `length` characters. */
const emailOfLength = (length: number): string =>
  `${'a'.repeat(length - '@example.com'.length)}@example.com`

const item = (overrides: Partial<SignInQueueItem> = {}): SignInQueueItem => ({
  id: 'item-1',
  email: 'first@example.com',
  state: 'queued',
  queuedAt: 1_800_000_000_000,
  startedAt: null,
  endedAt: null,
  stage: null,
  stageDetail: null,
  error: null,
  signedInEmail: null,
  ...overrides
})

describe('normalizeSignInEmail', () => {
  it('trims and lower-cases an email address', () => {
    expect(normalizeSignInEmail('first@example.com')).toBe('first@example.com')
    expect(normalizeSignInEmail('  First.Last+tag@Example.COM \n')).toBe(
      'first.last+tag@example.com'
    )
  })

  it('answers null for anything that is not one email address', () => {
    for (const value of [
      '',
      '   ',
      'first',
      'first@',
      '@example.com',
      'first@example',
      'first@@example.com',
      'first @example.com',
      'first@exa mple.com',
      'first@example.com, second@example.com',
      'first@example.com\nsecond@example.com',
      null,
      undefined,
      7,
      {},
      ['first@example.com']
    ]) {
      expect(normalizeSignInEmail(value), JSON.stringify(value)).toBeNull()
    }
  })

  it('answers null for an address with a control, format or other invisible character', () => {
    // Unicode category C. None of these is whitespace, so `trim` and `\s` let them through.
    const unseen: Array<[string, string]> = [
      ['NUL', '\u0000'],
      ['BEL', '\u0007'],
      ['ESC', '\u001b'],
      ['DEL', '\u007f'],
      ['a C1 control', '\u0085'],
      ['soft hyphen', '\u00ad'],
      ['zero-width space', '\u200b'],
      ['zero-width non-joiner', '\u200c'],
      ['zero-width joiner', '\u200d'],
      ['right-to-left override', '\u202e'],
      ['word joiner', '\u2060'],
      ['left-to-right isolate', '\u2066'],
      ['pop directional isolate', '\u2069'],
      ['private use', '\ue000'],
      ['a lone surrogate', '\ud800']
    ]
    for (const [name, char] of unseen) {
      // In the name, in the domain and in its last label; at an end and in the middle.
      for (const address of [
        `first${char}@example.com`,
        `fi${char}rst@example.com`,
        `${char}first@example.com`,
        `first@exa${char}mple.com`,
        `first@example.c${char}om`,
        `first@example.com${char}`
      ]) {
        expect(normalizeSignInEmail(address), `${name}: ${JSON.stringify(address)}`).toBeNull()
      }
    }
    // An escape sequence that would colour a terminal line is refused with its first character.
    expect(normalizeSignInEmail('first\u001b[31m@example.com')).toBeNull()
  })

  it('still takes ordinary addresses: tags, dots, digits, hyphens and letters of any script', () => {
    for (const address of [
      'first@example.com',
      'first.last@example.com',
      'first+claude-2@example.com',
      'first_last-01@example.co.uk',
      "o'brien@example.com",
      '1234567890@example.com',
      'first@my-company.example',
      'first@mail.sub-domain.example.org',
      'first@xn--bcher-kva.example',
      'jörg@example.de',
      'josé.núñez@correo.example',
      'иван@пример.рф',
      '田中@例え.jp'
    ]) {
      expect(normalizeSignInEmail(address), address).toBe(address)
    }
    expect(normalizeSignInEmail('  JÖRG@Example.DE ')).toBe('jörg@example.de')
  })

  it('takes an address of up to 254 characters and none longer', () => {
    expect(SIGN_IN_EMAIL_MAX_LENGTH).toBe(254)
    const longest = emailOfLength(254)
    expect(longest).toHaveLength(254)
    expect(normalizeSignInEmail(longest)).toBe(longest)
    expect(normalizeSignInEmail(emailOfLength(255))).toBeNull()
    // The length that counts is the trimmed one.
    expect(normalizeSignInEmail(`  ${longest}  `)).toBe(longest)
  })
})

describe('parseQueueSignInResult', () => {
  it('reads an accepted answer row by row', () => {
    expect(
      parseQueueSignInResult({
        accepted: true,
        results: [
          { email: 'first@example.com', outcome: 'queued', position: 1 },
          { email: 'second@example.com', outcome: 'duplicate', position: 2 },
          { email: 'third@example.com', outcome: 'rejected', reason: 'queue-full' },
          { email: 'bad', outcome: 'rejected', reason: 'invalid-email' }
        ]
      })
    ).toEqual({
      accepted: true,
      results: [
        { email: 'first@example.com', outcome: 'queued', position: 1 },
        { email: 'second@example.com', outcome: 'duplicate', position: 2 },
        { email: 'third@example.com', outcome: 'rejected', reason: 'queue-full' },
        { email: 'bad', outcome: 'rejected', reason: 'invalid-email' }
      ]
    })
    expect(QUEUE_SIGN_IN_OUTCOMES).toEqual(['queued', 'duplicate', 'rejected'])
    expect(QUEUE_SIGN_IN_REJECT_REASONS).toEqual(['queue-full', 'invalid-email'])
  })

  it('ignores keys it does not know and drops what it cannot read, row by row', () => {
    expect(
      parseQueueSignInResult({
        accepted: true,
        queueLength: 4,
        results: [
          // Keys of a newer build are left out, the row is kept.
          { email: 'first@example.com', outcome: 'queued', position: 1, etaMs: 90_000 },
          // A position that is not a whole number from 1 up is left out.
          { email: 'second@example.com', outcome: 'queued', position: 0 },
          { email: 'third@example.com', outcome: 'duplicate', position: 1.5 },
          { email: 'fourth@example.com', outcome: 'queued', position: '2' },
          // A reason this build does not know is left out; the row still says `rejected`.
          { email: 'fifth@example.com', outcome: 'rejected', reason: 'account-blocked' },
          // Rows with an outcome this build does not know, or without an email, are dropped.
          { email: 'sixth@example.com', outcome: 'deferred' },
          { outcome: 'queued', position: 3 },
          { email: 7, outcome: 'queued' },
          null,
          'seventh@example.com',
          ['eighth@example.com']
        ]
      })
    ).toEqual({
      accepted: true,
      results: [
        { email: 'first@example.com', outcome: 'queued', position: 1 },
        { email: 'second@example.com', outcome: 'queued' },
        { email: 'third@example.com', outcome: 'duplicate' },
        { email: 'fourth@example.com', outcome: 'queued' },
        { email: 'fifth@example.com', outcome: 'rejected' }
      ]
    })
  })

  it('reads a refusal with its reason, and without one when the reason is not known here', () => {
    expect(SIGN_IN_QUEUE_UNAVAILABLE_REASONS).toEqual(['auto-sign-in-off', 'unsupported-platform'])
    expect(parseQueueSignInResult({ accepted: false, reason: 'auto-sign-in-off' })).toEqual({
      accepted: false,
      reason: 'auto-sign-in-off'
    })
    expect(parseQueueSignInResult({ accepted: false, reason: 'unsupported-platform' })).toEqual({
      accepted: false,
      reason: 'unsupported-platform'
    })
    for (const reason of ['maintenance', '', 7, null, undefined]) {
      expect(parseQueueSignInResult({ accepted: false, reason })).toEqual({
        accepted: false
      })
    }
    // A refusal never carries rows, whatever came with it.
    expect(
      parseQueueSignInResult({
        accepted: false,
        reason: 'auto-sign-in-off',
        results: [{ email: 'first@example.com', outcome: 'queued', position: 1 }]
      })
    ).toEqual({ accepted: false, reason: 'auto-sign-in-off' })
  })

  it('answers null for what is not an answer at all', () => {
    for (const junk of [
      null,
      undefined,
      '',
      'accepted',
      7,
      true,
      [],
      [{ accepted: true, results: [] }],
      {},
      { results: [] },
      { accepted: 'true', results: [] },
      { accepted: 1, results: [] },
      // Accepted, but the rows are missing or not a list.
      { accepted: true },
      { accepted: true, results: null },
      { accepted: true, results: { email: 'first@example.com', outcome: 'queued' } }
    ]) {
      expect(parseQueueSignInResult(junk), JSON.stringify(junk)).toBeNull()
    }
    expect(parseQueueSignInResult({ accepted: true, results: [] })).toEqual({
      accepted: true,
      results: []
    })
  })
})

describe('signInQueueUnavailableCopy', () => {
  it('says why, and has words for a refusal without a reason', () => {
    expect(signInQueueUnavailableCopy('auto-sign-in-off')).toBe('Auto sign-in is off')
    expect(signInQueueUnavailableCopy('unsupported-platform')).toBe('Account sign-in needs macOS')
    expect(signInQueueUnavailableCopy(undefined)).toBe('Sign-ins cannot be started right now')
  })
})

describe('the queue', () => {
  it('tells an ended account from one that waits or runs', () => {
    expect(SIGN_IN_QUEUE_ITEM_STATES).toEqual(['queued', 'running', 'done', 'failed', 'cancelled'])
    expect(SIGN_IN_QUEUE_ITEM_STATES.filter((state) => isSignInQueueItemEnded({ state }))).toEqual([
      'done',
      'failed',
      'cancelled'
    ])
  })

  it('takes a cancel for one item id and nothing else', () => {
    expect(SignInQueueCancelParamsSchema.parse({ itemId: 'item-1' })).toEqual({ itemId: 'item-1' })
    expect(SignInQueueCancelParamsSchema.safeParse({ itemId: 'x'.repeat(100) }).success).toBe(true)
    for (const bad of [
      {},
      { itemId: '' },
      { itemId: 'x'.repeat(101) },
      { itemId: 7 },
      { itemId: 'item-1', email: 'first@example.com' },
      null,
      'item-1'
    ]) {
      expect(SignInQueueCancelParamsSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
    }
  })

  it('takes the accounts the window adds: email addresses and nothing else', () => {
    // "Refresh sign-ins": more than may wait at once can be asked for, and the queue answers
    // for each address
    expect(SIGN_IN_QUEUE_ADD_MAX_EMAILS).toBeGreaterThan(SIGN_IN_QUEUE_MAX_PENDING)
    expect(SignInQueueAddParamsSchema.parse({ emails: ['first@example.com'] })).toEqual({
      emails: ['first@example.com']
    })
    expect(
      SignInQueueAddParamsSchema.safeParse({ emails: emails(SIGN_IN_QUEUE_ADD_MAX_EMAILS) }).success
    ).toBe(true)
    for (const bad of [
      {},
      { emails: [] },
      { emails: emails(SIGN_IN_QUEUE_ADD_MAX_EMAILS + 1) },
      { emails: ['not an address'] },
      { emails: [7] },
      { emails: 'first@example.com' },
      { emails: ['first@example.com'], provider: 'anthropic' },
      { emails: ['first@example.com'], path: '/tmp' },
      null,
      ['first@example.com']
    ]) {
      expect(SignInQueueAddParamsSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
    }
  })

  it('reads a snapshot its server sent', () => {
    const snapshot = {
      epoch: 'epoch-1',
      revision: 7,
      available: true,
      unavailableReason: null,
      waitingForLocalSignIn: true,
      items: [
        item({
          id: 'item-0',
          state: 'done',
          endedAt: 1_800_000_009_000,
          signedInEmail: 'first@example.com'
        }),
        item({
          id: 'item-1',
          state: 'running',
          stage: 'waiting-for-code',
          startedAt: 1_800_000_010_000
        }),
        item({ id: 'item-2', email: 'second@example.com' })
      ]
    }
    expect(parseSignInQueueSnapshot(snapshot)).toEqual(snapshot)
  })

  it('reads a queue that takes no sign-ins with its reason, and without one it does not know', () => {
    const base = { epoch: 'epoch-1', revision: 1, waitingForLocalSignIn: false, items: [] }
    expect(
      parseSignInQueueSnapshot({ ...base, available: false, unavailableReason: 'auto-sign-in-off' })
    ).toEqual({ ...base, available: false, unavailableReason: 'auto-sign-in-off' })
    expect(
      parseSignInQueueSnapshot({ ...base, available: false, unavailableReason: 'maintenance' })
    ).toEqual({ ...base, available: false, unavailableReason: null })
    // Anything but `true` reads as "takes none" / "not waiting".
    expect(
      parseSignInQueueSnapshot({ epoch: 'epoch-1', revision: 1, available: 'yes', items: [] })
    ).toEqual({ ...base, available: false, unavailableReason: null })
  })

  it('leaves out the rows it cannot read and keeps the rest', () => {
    const parsed = parseSignInQueueSnapshot({
      epoch: 'epoch-1',
      revision: 2,
      available: true,
      unavailableReason: null,
      waitingForLocalSignIn: false,
      items: [
        item({ id: 'item-1' }),
        { ...item({ id: 'item-2' }), state: 'paused' },
        { ...item(), id: 7 },
        { ...item({ id: 'item-4' }), email: null },
        null,
        'item-5',
        item({ id: 'item-6', state: 'failed', error: 'The code never arrived' })
      ]
    })
    expect(parsed?.items.map((row) => row.id)).toEqual(['item-1', 'item-6'])
    expect(parsed?.items[1]).toMatchObject({ state: 'failed', error: 'The code never arrived' })
  })

  it('answers null for anything that is not a snapshot (a test stub)', () => {
    for (const junk of [
      null,
      undefined,
      'snapshot',
      [],
      {},
      { items: [] },
      { epoch: 'epoch-1', revision: 1 },
      { epoch: 'epoch-1', revision: 1, items: null },
      { epoch: 'epoch-1', revision: '1', items: [] },
      { epoch: 7, revision: 1, items: [] }
    ]) {
      expect(parseSignInQueueSnapshot(junk), JSON.stringify(junk)).toBeNull()
    }
  })
})
