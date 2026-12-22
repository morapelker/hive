// @vitest-environment node
import { request as httpRequest } from 'http'
import { createServer, type Server } from 'net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LoginUrlOpener } from '../../src/main/services/login-service'
import type { SignInQueue } from '../../src/main/services/claude-sign-in-queue'
import type { SignInQueueItem } from '../../src/shared/types/sign-in-queue'
import type { LoginStatusDTO } from '../../src/shared/types/usage'

const mocks = vi.hoisted(() => ({
  db: {
    getSavedUsageAccountByProviderEmail: vi.fn(),
    getSetting: vi.fn(() => null)
  },
  addClaudeAccount: vi.fn(),
  readClaudeLiveEmail: vi.fn(),
  switchClaudeAccount: vi.fn(),
  addCodexAccount: vi.fn(),
  exchangeAnthropicCode: vi.fn(),
  exchangeOpenAICode: vi.fn(),
  listSavedAccounts: vi.fn(),
  fetchForSavedAccount: vi.fn(),
  testCodeServer: vi.fn()
}))

vi.mock('../../src/main/services/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() })
}))

vi.mock('../../src/main/db', () => ({
  getDatabase: () => mocks.db
}))

vi.mock('../../src/main/services/account-store-claude', () => ({
  addClaudeAccount: mocks.addClaudeAccount,
  readClaudeLiveEmail: mocks.readClaudeLiveEmail,
  switchClaudeAccount: mocks.switchClaudeAccount
}))

vi.mock('../../src/main/services/account-store-codex', () => ({
  addCodexAccount: mocks.addCodexAccount
}))

vi.mock('../../src/main/services/oauth-anthropic', async () => {
  const actual = await vi.importActual<typeof import('../../src/main/services/oauth-anthropic')>(
    '../../src/main/services/oauth-anthropic'
  )
  return { ...actual, exchangeAnthropicCode: mocks.exchangeAnthropicCode }
})

vi.mock('../../src/main/services/oauth-openai', async () => {
  const actual = await vi.importActual<typeof import('../../src/main/services/oauth-openai')>(
    '../../src/main/services/oauth-openai'
  )
  return { ...actual, exchangeOpenAICode: mocks.exchangeOpenAICode }
})

vi.mock('../../src/main/services/saved-usage-orchestrator', () => ({
  listSavedAccounts: mocks.listSavedAccounts,
  fetchForSavedAccount: mocks.fetchForSavedAccount
}))

// The sign-in queue of the process asks the code server before each account. No test may
// reach a real one.
vi.mock('../../src/main/services/claude-auto-login/code-server-client', async () => {
  const actual = await vi.importActual<
    typeof import('../../src/main/services/claude-auto-login/code-server-client')
  >('../../src/main/services/claude-auto-login/code-server-client')
  return { ...actual, testCodeServer: mocks.testCodeServer }
})

type LoginServiceModule = typeof import('../../src/main/services/login-service')

/**
 * Each test gets a fresh module (fresh `currentSession`). Every module the
 * suite loads is tracked so `afterEach` can cancel whatever it left behind —
 * otherwise a stray callback server would outlive the test.
 */
const loadedModules: LoginServiceModule[] = []

async function importFresh(): Promise<LoginServiceModule> {
  vi.resetModules()
  const mod = await import('../../src/main/services/login-service')
  // Never bind the real Claude Code / Codex CLI ports from a test run.
  mod.setLoginCallbackPortsForTests({ anthropic: 0, openai: 0 })
  loadedModules.push(mod)
  return mod
}

/** A fake browser: records the authorize URLs it was asked to open. */
function createFakeOpener(): { opener: LoginUrlOpener; openedUrls: string[] } {
  const openedUrls: string[] = []
  const opener: LoginUrlOpener = vi.fn(async (url: string) => {
    openedUrls.push(url)
  })
  return { opener, openedUrls }
}

/** The authorize URL's `redirect_uri` is our loopback callback URL. */
function redirectUriOf(authorizeUrl: string): string {
  const redirectUri = new URL(authorizeUrl).searchParams.get('redirect_uri')
  if (!redirectUri) throw new Error('authorize URL has no redirect_uri')
  return redirectUri
}

function stateOf(authorizeUrl: string): string {
  const state = new URL(authorizeUrl).searchParams.get('state')
  if (!state) throw new Error('authorize URL has no state')
  return state
}

interface HttpReply {
  status: number
  body: string
}

/**
 * Plain Node http client (not fetch/undici, whose internal timers the fake
 * clock would freeze). `localhost` in the redirect URI is what the browser
 * sees; the server listens on 127.0.0.1, so hit that directly.
 */
function httpGet(url: string): Promise<HttpReply> {
  const target = new URL(url)
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: Number(target.port),
        path: target.pathname + target.search,
        method: 'GET'
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') })
        )
        res.on('error', reject)
      }
    )
    req.on('error', reject)
    req.end()
  })
}

/** Follows the provider's redirect to our callback with the given query. */
async function hitCallback(
  authorizeUrl: string,
  query: Record<string, string>
): Promise<HttpReply> {
  const url = new URL(redirectUriOf(authorizeUrl))
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value)
  return httpGet(url.toString())
}

async function isPortClosed(url: string): Promise<boolean> {
  try {
    await httpGet(url)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ECONNREFUSED'
  }
}

/** Occupies a loopback port so the login service finds it busy. */
async function occupyPort(): Promise<{ port: number; server: Server }> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no address')
  return { port: address.port, server }
}

/** Advances the fake clock in small steps, letting real microtasks/socket I/O interleave, until `predicate` holds. */
async function pumpUntil(predicate: () => boolean, maxIterations = 400): Promise<void> {
  for (let i = 0; i < maxIterations; i++) {
    if (predicate()) return
    await vi.advanceTimersByTimeAsync(5)
  }
  if (!predicate()) {
    throw new Error('pumpUntil: condition was never satisfied within the iteration budget')
  }
}

/** Lets a test control exactly when a mocked async dependency resolves. */
function createDeferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe('login-service', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.db.getSavedUsageAccountByProviderEmail.mockReturnValue(null)
    mocks.listSavedAccounts.mockResolvedValue([])
    mocks.fetchForSavedAccount.mockResolvedValue({ success: true, status: 'ok' })
    mocks.exchangeAnthropicCode.mockResolvedValue({
      accessToken: 'anthropic-access-token',
      refreshToken: 'anthropic-refresh-token',
      expiresAt: 1_700_000_000_000,
      scope: 'org:create_api_key user:profile user:inference',
      account: { uuid: 'uuid-1', emailAddress: 'User@Example.com' }
    })
    mocks.exchangeOpenAICode.mockResolvedValue({
      idToken: 'id-token',
      accessToken: 'openai-access-token',
      refreshToken: 'openai-refresh-token'
    })
    mocks.addClaudeAccount.mockResolvedValue('1')
    mocks.readClaudeLiveEmail.mockResolvedValue(null)
    mocks.addCodexAccount.mockResolvedValue({
      accountKey: 'user-1::acct-1',
      email: 'codex@example.com'
    })

    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
  })

  afterEach(async () => {
    // Tear down any callback server a test left listening.
    for (const mod of loadedModules.splice(0)) {
      mod.resetLoginServiceForTests()
      mod.setLoginUrlOpenerForTests(null)
      mod.setLoginCallbackPortsForTests(null)
    }
    await vi.runOnlyPendingTimersAsync()
    vi.useRealTimers()
  })

  it('makes a re-sign-in of the live Anthropic account live, and stores when its session ends', async () => {
    mocks.readClaudeLiveEmail.mockResolvedValue('user@example.com')
    mocks.exchangeAnthropicCode.mockResolvedValue({
      accessToken: 'anthropic-access-token',
      refreshToken: 'anthropic-refresh-token',
      expiresAt: 1_700_000_000_000,
      refreshTokenExpiresAt: 1_702_592_000_000,
      scope: 'user:inference',
      account: { uuid: 'uuid-1', emailAddress: 'User@Example.com' }
    })
    const { opener, openedUrls } = createFakeOpener()
    const { loginStart, loginStatus, setLoginUrlOpenerForTests } = await importFresh()
    setLoginUrlOpenerForTests(opener)

    const { loginId } = await loginStart('anthropic', 'user@example.com')
    await pumpUntil(() => openedUrls.length === 1)
    await hitCallback(openedUrls[0], { code: 'abc123', state: stateOf(openedUrls[0]) })
    await pumpUntil(() => loginStatus(loginId).state === 'done')

    expect(mocks.addClaudeAccount).toHaveBeenCalledWith(
      'user@example.com',
      'uuid-1',
      JSON.stringify({
        claudeAiOauth: {
          accessToken: 'anthropic-access-token',
          refreshToken: 'anthropic-refresh-token',
          expiresAt: 1_700_000_000_000,
          refreshTokenExpiresAt: 1_702_592_000_000,
          scopes: ['user:inference']
        }
      })
    )
    expect(mocks.switchClaudeAccount).toHaveBeenCalledWith('1', 'user@example.com')
  })

  it('runs the full happy path for an Anthropic login: launching -> waiting -> exchanging -> done', async () => {
    const { opener, openedUrls } = createFakeOpener()
    const { loginStart, loginStatus, setLoginUrlOpenerForTests } = await importFresh()
    setLoginUrlOpenerForTests(opener)

    const { loginId } = await loginStart('anthropic', 'user@example.com')
    expect(loginStatus(loginId).state).toBe('launching')
    // The email hint is surfaced to the renderer right away.
    expect(loginStatus(loginId).email).toBe('user@example.com')

    await pumpUntil(() => loginStatus(loginId).state === 'waiting')
    await pumpUntil(() => openedUrls.length === 1)

    const authorizeUrl = openedUrls[0]
    expect(authorizeUrl.startsWith('https://claude.ai/oauth/authorize')).toBe(true)
    const redirectUri = redirectUriOf(authorizeUrl)
    expect(redirectUri).toMatch(/^http:\/\/localhost:\d+\/callback$/)
    const state = stateOf(authorizeUrl)

    const reply = await hitCallback(authorizeUrl, { code: 'abc123', state })
    expect(reply.status).toBe(200)
    expect(reply.body).toContain('Signed in')

    await pumpUntil(() => loginStatus(loginId).state === 'done')

    // The exchange must echo the exact redirect URI the authorize URL used.
    expect(mocks.exchangeAnthropicCode).toHaveBeenCalledWith(
      'abc123',
      state,
      expect.objectContaining({ state }),
      redirectUri
    )
    expect(mocks.addClaudeAccount).toHaveBeenCalledWith(
      'user@example.com',
      'uuid-1',
      JSON.stringify({
        claudeAiOauth: {
          accessToken: 'anthropic-access-token',
          refreshToken: 'anthropic-refresh-token',
          expiresAt: 1_700_000_000_000,
          scopes: ['org:create_api_key', 'user:profile', 'user:inference']
        }
      })
    )
    // Not the live account: the live credentials are left alone.
    expect(mocks.switchClaudeAccount).not.toHaveBeenCalled()
    expect(mocks.listSavedAccounts).toHaveBeenCalledWith('anthropic')
    expect(mocks.db.getSavedUsageAccountByProviderEmail).toHaveBeenCalledWith(
      'anthropic',
      'user@example.com'
    )

    const status = loginStatus(loginId)
    expect(status.email).toBe('user@example.com')
    expect(status.error).toBeNull()

    // The callback server is torn down once the login succeeds.
    await pumpUntil(() => loginStatus(loginId).state === 'done')
    expect(await isPortClosed(redirectUri)).toBe(true)

    // The 30-minute waiting timeout is cancelled once a login succeeds — it
    // must not re-fire as time passes. A 'done' session stays queryable
    // comfortably before the 5-minute GC mark (leaving margin for the
    // pumpUntil polling jitter above)...
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000 - 5000)
    expect(loginStatus(loginId).state).toBe('done')
    expect(loginStatus(loginId).error).toBeNull()

    // ...and is GC'd once 5 minutes since it went 'done' has elapsed, so a
    // stale poll doesn't retain it forever.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(() => loginStatus(loginId)).toThrow('login session not found')
  })

  it('resolves the cache row id via getSavedUsageAccountByProviderEmail and fires fetchForSavedAccount', async () => {
    const { opener, openedUrls } = createFakeOpener()
    mocks.db.getSavedUsageAccountByProviderEmail.mockReturnValue({ id: 'row-42' })
    const { loginStart, loginStatus, setLoginUrlOpenerForTests } = await importFresh()
    setLoginUrlOpenerForTests(opener)

    const { loginId } = await loginStart('anthropic', 'user@example.com')
    await pumpUntil(() => openedUrls.length === 1)
    await hitCallback(openedUrls[0], { code: 'abc123', state: stateOf(openedUrls[0]) })
    await pumpUntil(() => loginStatus(loginId).state === 'done')

    expect(mocks.fetchForSavedAccount).toHaveBeenCalledWith('row-42')
  })

  it('lowercases the addCodexAccount email before the cache lookup, and swallows a rejected fetch', async () => {
    const { opener, openedUrls } = createFakeOpener()
    mocks.addCodexAccount.mockResolvedValue({
      accountKey: 'user-1::acct-1',
      email: 'User@Example.com'
    })
    mocks.db.getSavedUsageAccountByProviderEmail.mockReturnValue({ id: 'row-99' })
    mocks.fetchForSavedAccount.mockRejectedValue(new Error('network blip'))

    const { loginStart, loginStatus, setLoginUrlOpenerForTests } = await importFresh()
    setLoginUrlOpenerForTests(opener)

    const { loginId } = await loginStart('openai')
    await pumpUntil(() => openedUrls.length === 1)
    await hitCallback(openedUrls[0], { code: 'codex-code', state: stateOf(openedUrls[0]) })
    await pumpUntil(() => loginStatus(loginId).state === 'done')

    expect(mocks.db.getSavedUsageAccountByProviderEmail).toHaveBeenCalledWith(
      'openai',
      'user@example.com'
    )
    expect(mocks.fetchForSavedAccount).toHaveBeenCalledWith('row-99')
    // The status keeps the email as the store returned it.
    expect(loginStatus(loginId).email).toBe('User@Example.com')
    expect(loginStatus(loginId).state).toBe('done')
  })

  it('runs the full happy path for an OpenAI (Codex) login', async () => {
    const { opener, openedUrls } = createFakeOpener()
    const { loginStart, loginStatus, setLoginUrlOpenerForTests } = await importFresh()
    setLoginUrlOpenerForTests(opener)

    const { loginId } = await loginStart('openai')
    await pumpUntil(() => loginStatus(loginId).state === 'waiting')
    await pumpUntil(() => openedUrls.length === 1)

    const authorizeUrl = openedUrls[0]
    expect(authorizeUrl.startsWith('https://auth.openai.com/oauth/authorize')).toBe(true)
    const redirectUri = redirectUriOf(authorizeUrl)
    expect(redirectUri).toMatch(/^http:\/\/localhost:\d+\/auth\/callback$/)
    const state = stateOf(authorizeUrl)

    const reply = await hitCallback(authorizeUrl, { code: 'codex-code', state })
    expect(reply.status).toBe(200)
    expect(reply.body).toContain('Signed in')

    await pumpUntil(() => loginStatus(loginId).state === 'done')

    expect(mocks.exchangeOpenAICode).toHaveBeenCalledWith(
      'codex-code',
      expect.objectContaining({ state }),
      redirectUri
    )
    expect(mocks.addCodexAccount).toHaveBeenCalledWith(
      'id-token',
      'openai-access-token',
      'openai-refresh-token'
    )
    expect(loginStatus(loginId).email).toBe('codex@example.com')
  })

  it('uses the real Codex CLI callback (port 1455, /auth/callback) for OpenAI by default', async () => {
    const { opener, openedUrls } = createFakeOpener()
    const { loginStart, loginStatus, setLoginUrlOpenerForTests, setLoginCallbackPortsForTests } =
      await importFresh()
    setLoginUrlOpenerForTests(opener)
    setLoginCallbackPortsForTests(null)

    const { loginId } = await loginStart('openai')
    await pumpUntil(() => loginStatus(loginId).state !== 'launching')

    if (loginStatus(loginId).state === 'failed') {
      // Something else on this machine (a real Codex sign-in) already owns
      // 1455 — that's the documented failure, and the message names the port.
      expect(loginStatus(loginId).error).toContain('1455')
      return
    }
    await pumpUntil(() => openedUrls.length === 1)
    expect(redirectUriOf(openedUrls[0])).toBe('http://localhost:1455/auth/callback')
  })

  it('prefers the configured Anthropic port and echoes it in the redirect URI', async () => {
    const { port, server } = await occupyPort()
    await new Promise<void>((resolve) => server.close(() => resolve()))

    const { opener, openedUrls } = createFakeOpener()
    const { loginStart, setLoginUrlOpenerForTests, setLoginCallbackPortsForTests } =
      await importFresh()
    setLoginUrlOpenerForTests(opener)
    setLoginCallbackPortsForTests({ anthropic: port, openai: 0 })

    await loginStart('anthropic')
    await pumpUntil(() => openedUrls.length === 1)
    expect(redirectUriOf(openedUrls[0])).toBe(`http://localhost:${port}/callback`)
  })

  it('falls back to an OS-assigned port for Anthropic when the preferred port is busy', async () => {
    const { port, server } = await occupyPort()
    try {
      const { opener, openedUrls } = createFakeOpener()
      const { loginStart, loginStatus, setLoginUrlOpenerForTests, setLoginCallbackPortsForTests } =
        await importFresh()
      setLoginUrlOpenerForTests(opener)
      setLoginCallbackPortsForTests({ anthropic: port, openai: 0 })

      const { loginId } = await loginStart('anthropic')
      await pumpUntil(() => openedUrls.length === 1)

      const redirectUri = redirectUriOf(openedUrls[0])
      expect(redirectUri).toMatch(/^http:\/\/localhost:\d+\/callback$/)
      expect(new URL(redirectUri).port).not.toBe(String(port))
      expect(loginStatus(loginId).state).toBe('waiting')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('fails an OpenAI login when port 1455 is busy instead of redirecting somewhere it cannot hear', async () => {
    const { port, server } = await occupyPort()
    try {
      const { opener, openedUrls } = createFakeOpener()
      const { loginStart, loginStatus, setLoginUrlOpenerForTests, setLoginCallbackPortsForTests } =
        await importFresh()
      setLoginUrlOpenerForTests(opener)
      setLoginCallbackPortsForTests({ anthropic: 0, openai: port })

      const { loginId } = await loginStart('openai')
      await pumpUntil(() => loginStatus(loginId).state === 'failed')

      expect(loginStatus(loginId).error).toContain('Port 1455 is in use')
      expect(openedUrls).toEqual([])
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('answers 404 for any other path and keeps waiting', async () => {
    const { opener, openedUrls } = createFakeOpener()
    const { loginStart, loginStatus, setLoginUrlOpenerForTests } = await importFresh()
    setLoginUrlOpenerForTests(opener)

    const { loginId } = await loginStart('anthropic')
    await pumpUntil(() => openedUrls.length === 1)
    const state = stateOf(openedUrls[0])
    const base = new URL(redirectUriOf(openedUrls[0]))

    const reply = await httpGet(`${base.origin}/elsewhere?code=abc123&state=${state}`)
    expect(reply.status).toBe(404)
    await vi.advanceTimersByTimeAsync(20)

    expect(loginStatus(loginId).state).toBe('waiting')
    expect(mocks.exchangeAnthropicCode).not.toHaveBeenCalled()
  })

  it('ignores a callback without a code and keeps waiting', async () => {
    const { opener, openedUrls } = createFakeOpener()
    const { loginStart, loginStatus, setLoginUrlOpenerForTests } = await importFresh()
    setLoginUrlOpenerForTests(opener)

    const { loginId } = await loginStart('anthropic')
    await pumpUntil(() => openedUrls.length === 1)

    const reply = await hitCallback(openedUrls[0], { state: stateOf(openedUrls[0]) })
    expect(reply.status).toBe(400)
    await vi.advanceTimersByTimeAsync(20)

    expect(loginStatus(loginId).state).toBe('waiting')
    expect(mocks.exchangeAnthropicCode).not.toHaveBeenCalled()
  })

  it('serves the signed-in page again on a duplicate callback without a second exchange', async () => {
    const deferred = createDeferred<never>()
    mocks.exchangeAnthropicCode.mockReturnValue(deferred.promise)
    const { opener, openedUrls } = createFakeOpener()
    const { loginStart, loginStatus, setLoginUrlOpenerForTests } = await importFresh()
    setLoginUrlOpenerForTests(opener)

    const { loginId } = await loginStart('anthropic')
    await pumpUntil(() => openedUrls.length === 1)
    const state = stateOf(openedUrls[0])

    await hitCallback(openedUrls[0], { code: 'abc123', state })
    expect(loginStatus(loginId).state).toBe('exchanging')

    // The user reloads the tab while the exchange is still in flight.
    const reply = await hitCallback(openedUrls[0], { code: 'abc123', state })
    expect(reply.status).toBe(200)
    expect(reply.body).toContain('Signed in')
    expect(mocks.exchangeAnthropicCode).toHaveBeenCalledTimes(1)
  })

  it('fails on a PKCE state mismatch and never calls the token exchange', async () => {
    const { opener, openedUrls } = createFakeOpener()
    const { loginStart, loginStatus, setLoginUrlOpenerForTests } = await importFresh()
    setLoginUrlOpenerForTests(opener)

    const { loginId } = await loginStart('anthropic')
    await pumpUntil(() => openedUrls.length === 1)
    const redirectUri = redirectUriOf(openedUrls[0])

    await hitCallback(openedUrls[0], { code: 'abc123', state: 'wrong-state' })
    await pumpUntil(() => loginStatus(loginId).state === 'failed')

    expect(loginStatus(loginId).error).toBe('State mismatch — please retry')
    expect(mocks.exchangeAnthropicCode).not.toHaveBeenCalled()
    // A failed login tears its server down too.
    await vi.advanceTimersByTimeAsync(1500)
    expect(await isPortClosed(redirectUri)).toBe(true)
  })

  it('fails when the provider redirect carries an error query param', async () => {
    const { opener, openedUrls } = createFakeOpener()
    const { loginStart, loginStatus, setLoginUrlOpenerForTests } = await importFresh()
    setLoginUrlOpenerForTests(opener)

    const { loginId } = await loginStart('anthropic')
    await pumpUntil(() => openedUrls.length === 1)

    const reply = await hitCallback(openedUrls[0], {
      error: 'access_denied',
      state: stateOf(openedUrls[0])
    })
    expect(reply.status).toBe(200)
    expect(reply.body).toContain('Sign-in failed')
    expect(reply.body).toContain('access_denied')

    await pumpUntil(() => loginStatus(loginId).state === 'failed')
    expect(loginStatus(loginId).error).toBe('Provider returned error: access_denied')
    expect(mocks.exchangeAnthropicCode).not.toHaveBeenCalled()
  })

  it('escapes provider error text before rendering it in the callback page', async () => {
    const { opener, openedUrls } = createFakeOpener()
    const { loginStart, setLoginUrlOpenerForTests } = await importFresh()
    setLoginUrlOpenerForTests(opener)

    await loginStart('anthropic')
    await pumpUntil(() => openedUrls.length === 1)

    const reply = await hitCallback(openedUrls[0], { error: '<script>alert(1)</script>' })
    expect(reply.body).not.toContain('<script>')
    expect(reply.body).toContain('&lt;script&gt;')
  })

  it('fails when no account email is returned from the Anthropic exchange', async () => {
    mocks.exchangeAnthropicCode.mockResolvedValue({
      accessToken: 'at',
      refreshToken: 'rt',
      expiresAt: 1,
      account: { uuid: 'uuid-1' }
    })
    const { opener, openedUrls } = createFakeOpener()
    const { loginStart, loginStatus, setLoginUrlOpenerForTests } = await importFresh()
    setLoginUrlOpenerForTests(opener)

    const { loginId } = await loginStart('anthropic')
    await pumpUntil(() => openedUrls.length === 1)
    await hitCallback(openedUrls[0], { code: 'abc123', state: stateOf(openedUrls[0]) })
    await pumpUntil(() => loginStatus(loginId).state === 'failed')

    expect(loginStatus(loginId).error).toBe('Login succeeded but no account email was returned')
    expect(mocks.addClaudeAccount).not.toHaveBeenCalled()
  })

  it('cancels a non-terminal login and tears down the callback server', async () => {
    const { opener, openedUrls } = createFakeOpener()
    const { loginStart, loginStatus, loginCancel, setLoginUrlOpenerForTests } = await importFresh()
    setLoginUrlOpenerForTests(opener)

    const { loginId } = await loginStart('anthropic', 'user@example.com')
    await pumpUntil(() => openedUrls.length === 1)
    const redirectUri = redirectUriOf(openedUrls[0])
    expect(await isPortClosed(redirectUri)).toBe(false)

    const result = await loginCancel(loginId)

    expect(result).toBe(true)
    expect(loginStatus(loginId).state).toBe('cancelled')
    expect(loginStatus(loginId).error).toBeNull()
    // A redirect landing after the cancel finds nobody listening — it can
    // never resurrect the flow into 'exchanging'/'done'.
    await vi.advanceTimersByTimeAsync(1500)
    expect(await isPortClosed(redirectUri)).toBe(true)
    expect(mocks.exchangeAnthropicCode).not.toHaveBeenCalled()
  })

  it('a cancel that lands during the in-flight token exchange is not clobbered back to done', async () => {
    const deferred = createDeferred<{
      accessToken: string
      refreshToken: string
      expiresAt: number
      scope: string
      account: { uuid: string; emailAddress: string }
    }>()
    mocks.exchangeAnthropicCode.mockReturnValue(deferred.promise)

    const { opener, openedUrls } = createFakeOpener()
    const { loginStart, loginStatus, loginCancel, setLoginUrlOpenerForTests } = await importFresh()
    setLoginUrlOpenerForTests(opener)

    const { loginId } = await loginStart('anthropic', 'user@example.com')
    await pumpUntil(() => openedUrls.length === 1)

    await hitCallback(openedUrls[0], { code: 'abc123', state: stateOf(openedUrls[0]) })
    // The request handler runs extractAndHandle -> exchange() synchronously up
    // to the awaited (still-pending) token exchange call.
    expect(loginStatus(loginId).state).toBe('exchanging')

    const cancelled = await loginCancel(loginId)
    expect(cancelled).toBe(true)
    expect(loginStatus(loginId).state).toBe('cancelled')

    // Now let the in-flight exchange resolve — it must NOT overwrite the
    // already-terminal 'cancelled' state back to 'done'.
    deferred.resolve({
      accessToken: 'at',
      refreshToken: 'rt',
      expiresAt: 1,
      scope: 'org:create_api_key user:profile user:inference',
      account: { uuid: 'uuid-1', emailAddress: 'user@example.com' }
    })
    await vi.advanceTimersByTimeAsync(0)

    // The account may still get stored (the code was consumed; that's fine) —
    // only the session STATE must hold.
    expect(mocks.addClaudeAccount).toHaveBeenCalled()
    expect(loginStatus(loginId).state).toBe('cancelled')
    expect(loginStatus(loginId).error).toBeNull()
  })

  it('cancels while the browser is still being opened without leaving a server behind', async () => {
    let openedUrl: string | null = null
    const neverResolves = new Promise<void>(() => {})
    const { loginStart, loginStatus, loginCancel, setLoginUrlOpenerForTests } = await importFresh()
    setLoginUrlOpenerForTests((url) => {
      openedUrl = url
      return neverResolves
    })

    const { loginId } = await loginStart('anthropic')
    await pumpUntil(() => openedUrl !== null)
    expect(loginStatus(loginId).state).toBe('waiting')

    expect(await loginCancel(loginId)).toBe(true)
    await vi.advanceTimersByTimeAsync(1500)
    expect(await isPortClosed(redirectUriOf(openedUrl!))).toBe(true)
  })

  it('times out even while the browser is still being opened (a hung opener does not block future logins)', async () => {
    const neverResolves = new Promise<void>(() => {})
    const { loginStart, loginStatus, setLoginUrlOpenerForTests } = await importFresh()
    setLoginUrlOpenerForTests(() => neverResolves)

    const { loginId } = await loginStart('anthropic', 'user@example.com')
    expect(loginStatus(loginId).state).toBe('launching')

    await vi.advanceTimersByTimeAsync(30 * 60 * 1000)

    expect(loginStatus(loginId).state).toBe('failed')
    expect(loginStatus(loginId).error).toBe('Login timed out')
  })

  it('loginCancel returns false for an unknown login', async () => {
    const { loginCancel } = await importFresh()
    expect(await loginCancel('does-not-exist')).toBe(false)
  })

  it('loginCancel returns false once the session is already terminal', async () => {
    const { opener, openedUrls } = createFakeOpener()
    const { loginStart, loginStatus, loginCancel, setLoginUrlOpenerForTests } = await importFresh()
    setLoginUrlOpenerForTests(opener)

    const { loginId } = await loginStart('anthropic')
    await pumpUntil(() => openedUrls.length === 1)
    await hitCallback(openedUrls[0], { code: 'abc123', state: stateOf(openedUrls[0]) })
    await pumpUntil(() => loginStatus(loginId).state === 'done')

    expect(await loginCancel(loginId)).toBe(false)
    expect(loginStatus(loginId).state).toBe('done')
  })

  it('throws when a login is already in progress', async () => {
    const { opener } = createFakeOpener()
    const { loginStart, loginCancel, setLoginUrlOpenerForTests } = await importFresh()
    setLoginUrlOpenerForTests(opener)

    const { loginId } = await loginStart('anthropic')
    await expect(loginStart('openai')).rejects.toThrow('A login is already in progress')
    await loginCancel(loginId)
  })

  it('lets a new loginStart supersede a terminal session; the old loginId 404s', async () => {
    const { opener, openedUrls } = createFakeOpener()
    const { loginStart, loginStatus, loginCancel, setLoginUrlOpenerForTests } = await importFresh()
    setLoginUrlOpenerForTests(opener)

    const { loginId: first } = await loginStart('anthropic')
    await pumpUntil(() => openedUrls.length === 1)
    await loginCancel(first)
    expect(loginStatus(first).state).toBe('cancelled')

    const { loginId: second } = await loginStart('openai')
    expect(second).not.toBe(first)
    expect(() => loginStatus(first)).toThrow('login session not found')
    expect(loginStatus(second).provider).toBe('openai')
    await loginCancel(second)
  })

  it('GCs a terminal session after 5 minutes if no new login starts', async () => {
    const { opener, openedUrls } = createFakeOpener()
    const { loginStart, loginStatus, loginCancel, setLoginUrlOpenerForTests, isLoginActive } =
      await importFresh()
    setLoginUrlOpenerForTests(opener)

    const { loginId } = await loginStart('anthropic')
    await pumpUntil(() => openedUrls.length === 1)
    await loginCancel(loginId)
    expect(loginStatus(loginId).state).toBe('cancelled')

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000 - 1)
    expect(loginStatus(loginId).state).toBe('cancelled')
    await vi.advanceTimersByTimeAsync(2)
    expect(() => loginStatus(loginId)).toThrow('login session not found')
    expect(isLoginActive()).toBe(false)
  })

  it('fails with a timeout after 30 minutes of waiting, and closes the callback server', async () => {
    const { opener, openedUrls } = createFakeOpener()
    const { loginStart, loginStatus, setLoginUrlOpenerForTests } = await importFresh()
    setLoginUrlOpenerForTests(opener)

    const { loginId } = await loginStart('anthropic')
    await pumpUntil(() => openedUrls.length === 1)
    const redirectUri = redirectUriOf(openedUrls[0])

    await vi.advanceTimersByTimeAsync(30 * 60 * 1000)

    expect(loginStatus(loginId).state).toBe('failed')
    expect(loginStatus(loginId).error).toBe('Login timed out')
    expect(await isPortClosed(redirectUri)).toBe(true)
  })

  it('fails with the opener error when the browser cannot be opened', async () => {
    let openedUrl: string | null = null
    const { loginStart, loginStatus, setLoginUrlOpenerForTests } = await importFresh()
    setLoginUrlOpenerForTests(async (url) => {
      openedUrl = url
      throw new Error('LSOpenURLsWithRole() failed with error -10814')
    })

    const { loginId } = await loginStart('anthropic')
    await pumpUntil(() => loginStatus(loginId).state === 'failed')

    expect(loginStatus(loginId).error).toBe(
      'Could not open the browser for sign-in: LSOpenURLsWithRole() failed with error -10814'
    )
    await vi.advanceTimersByTimeAsync(1500)
    expect(await isPortClosed(redirectUriOf(openedUrl!))).toBe(true)
  })

  it('throws on non-macOS platforms', async () => {
    const original = process.platform
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
    try {
      const { loginStart } = await importFresh()
      await expect(loginStart('anthropic')).rejects.toThrow(
        'Account sign-in is only supported on macOS'
      )
    } finally {
      Object.defineProperty(process, 'platform', { value: original, configurable: true })
    }
  })

  it('isLoginActive reflects whether the current session is non-terminal', async () => {
    const { opener, openedUrls } = createFakeOpener()
    const { loginStart, loginCancel, isLoginActive, setLoginUrlOpenerForTests } =
      await importFresh()
    setLoginUrlOpenerForTests(opener)

    expect(isLoginActive()).toBe(false)
    const { loginId } = await loginStart('anthropic')
    expect(isLoginActive()).toBe(true)
    await pumpUntil(() => openedUrls.length === 1)
    expect(isLoginActive()).toBe(true)
    await loginCancel(loginId)
    expect(isLoginActive()).toBe(false)
  })

  // ─── Automated sign-in ────────────────────────────────────────────────────

  type AutoLoginModule = typeof import('../../src/main/services/claude-auto-login')
  type AutoLoginInput = Parameters<AutoLoginModule['runClaudeAutoLogin']>[0]

  /** A fake driver: records what it was started with and exposes the callbacks it was given. */
  function createFakeAutoLogin(): {
    runner: AutoLoginModule['runClaudeAutoLogin']
    inputs: AutoLoginInput[]
    close: ReturnType<typeof vi.fn>
  } {
    const inputs: AutoLoginInput[] = []
    const close = vi.fn(async () => {})
    const runner: AutoLoginModule['runClaudeAutoLogin'] = vi.fn(async (input: AutoLoginInput) => {
      inputs.push(input)
      return { finished: new Promise<void>(() => {}), close }
    })
    return { runner, inputs, close }
  }

  const AUTO_SETTINGS_BLOB = JSON.stringify({
    autoSignIn: {
      enabled: true,
      codeServerUrl: 'http://claudit-dashboard:3000/',
      apiToken: 'tok',
      codeTimeoutSeconds: 60
    }
  })

  describe('login-service automated Claude sign-in', () => {
    beforeEach(() => {
      mocks.db.getSetting.mockReturnValue(null)
    })

    it('drives the sign-in instead of opening the browser when enabled and the email is known', async () => {
      mocks.db.getSetting.mockReturnValue(AUTO_SETTINGS_BLOB)
      const { opener, openedUrls } = createFakeOpener()
      const fake = createFakeAutoLogin()
      const {
        loginStart,
        loginStatus,
        setLoginUrlOpenerForTests,
        setClaudeAutoLoginRunnerForTests
      } = await importFresh()
      setLoginUrlOpenerForTests(opener)
      setClaudeAutoLoginRunnerForTests(fake.runner)

      const { loginId } = await loginStart('anthropic', 'User@Example.com')
      await pumpUntil(() => fake.inputs.length === 1)

      expect(openedUrls).toEqual([])
      const input = fake.inputs[0]
      expect(input.loginId).toBe(loginId)
      expect(input.email).toBe('User@Example.com')
      expect(input.authorizeUrl.startsWith('https://claude.ai/oauth/authorize')).toBe(true)
      expect(input.redirectUri).toBe(redirectUriOf(input.authorizeUrl))
      expect(input.settings).toEqual({
        enabled: true,
        codeServerUrl: 'http://claudit-dashboard:3000',
        apiToken: 'tok',
        codeTimeoutSeconds: 60
      })
      expect(loginStatus(loginId).state).toBe('waiting')

      // Stage reports flow into the status the renderer polls.
      input.onStage('waiting-for-code')
      expect(loginStatus(loginId)).toMatchObject({ stage: 'waiting-for-code', stageDetail: null })
      input.onStage('needs-human', 'Cloudflare verification is required')
      expect(loginStatus(loginId)).toMatchObject({
        stage: 'needs-human',
        stageDetail: 'Cloudflare verification is required'
      })
      expect(input.isResolved()).toBe(false)

      // The loopback callback still completes the login; the driven Chrome is closed after a beat.
      const reply = await hitCallback(input.authorizeUrl, {
        code: 'abc123',
        state: stateOf(input.authorizeUrl)
      })
      expect(reply.status).toBe(200)
      expect(input.isResolved()).toBe(true)
      await pumpUntil(() => loginStatus(loginId).state === 'done')
      expect(fake.close).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1500)
      expect(fake.close).toHaveBeenCalledTimes(1)
    })

    it('falls back to the user browser without an email, for OpenAI, or when disabled', async () => {
      mocks.db.getSetting.mockReturnValue(AUTO_SETTINGS_BLOB)
      const { opener, openedUrls } = createFakeOpener()
      const fake = createFakeAutoLogin()
      const {
        loginStart,
        loginCancel,
        setLoginUrlOpenerForTests,
        setClaudeAutoLoginRunnerForTests
      } = await importFresh()
      setLoginUrlOpenerForTests(opener)
      setClaudeAutoLoginRunnerForTests(fake.runner)

      const first = await loginStart('anthropic')
      await pumpUntil(() => openedUrls.length === 1)
      await loginCancel(first.loginId)

      const second = await loginStart('openai', 'user@example.com')
      await pumpUntil(() => openedUrls.length === 2)
      await loginCancel(second.loginId)

      mocks.db.getSetting.mockReturnValue(JSON.stringify({ autoSignIn: { enabled: false } }))
      const third = await loginStart('anthropic', 'user@example.com')
      await pumpUntil(() => openedUrls.length === 3)
      await loginCancel(third.loginId)

      expect(fake.inputs).toEqual([])
    })

    it('fails the login when the browser cannot be launched', async () => {
      mocks.db.getSetting.mockReturnValue(AUTO_SETTINGS_BLOB)
      const { loginStart, loginStatus, setClaudeAutoLoginRunnerForTests } = await importFresh()
      setClaudeAutoLoginRunnerForTests(async () => {
        throw new Error('Google Chrome is not installed')
      })

      const { loginId } = await loginStart('anthropic', 'user@example.com')
      await pumpUntil(() => loginStatus(loginId).state === 'failed')

      expect(loginStatus(loginId).error).toBe(
        'Could not start the automated sign-in: Google Chrome is not installed'
      )
    })

    it('fails with the reason of the launch when the browser goes away before the driver has handed over', async () => {
      mocks.db.getSetting.mockReturnValue(AUTO_SETTINGS_BLOB)
      const {
        loginStart,
        loginStatus,
        isLoginActive,
        onLoginChange,
        setClaudeAutoLoginRunnerForTests
      } = await importFresh()
      const seen: LoginStatusDTO[] = []
      onLoginChange((status) => seen.push(status))
      // As the real driver when Chrome starts but shows no page to attach to: its exit handler
      // reports the browser gone first, and the rejection with the reason comes after it.
      setClaudeAutoLoginRunnerForTests(async (input) => {
        input.onStage('opening-browser')
        input.onBrowserClosed()
        await Promise.resolve()
        throw new Error('Chrome opened but no page appeared')
      })

      const { loginId } = await loginStart('anthropic', 'user@example.com')
      await pumpUntil(() => !isLoginActive())

      // Nobody closed a window: it is a launch that failed, not a cancel.
      expect(loginStatus(loginId)).toMatchObject({
        state: 'failed',
        error: 'Could not start the automated sign-in: Chrome opened but no page appeared'
      })
      expect(seen.map((status) => status.state)).toEqual([
        'launching',
        'waiting',
        'waiting',
        'failed'
      ])
    })

    it('fails, and closes the handle, when the driver hands over a browser that is already gone', async () => {
      mocks.db.getSetting.mockReturnValue(AUTO_SETTINGS_BLOB)
      const { loginStart, loginStatus, isLoginActive, setClaudeAutoLoginRunnerForTests } =
        await importFresh()
      // Closing a browser that is gone may well fail: that must not escape either.
      const close = vi.fn(async () => {
        throw new Error('the browser is already gone')
      })
      setClaudeAutoLoginRunnerForTests(async (input) => {
        input.onBrowserClosed()
        return { finished: Promise.resolve(), close }
      })

      const { loginId } = await loginStart('anthropic', 'user@example.com')
      await pumpUntil(() => !isLoginActive())

      // Nothing would end this login but the 30-minute timeout, so it ends here.
      expect(loginStatus(loginId)).toMatchObject({
        state: 'failed',
        error: 'Could not start the automated sign-in: the browser closed while it was starting'
      })
      expect(close).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(50)
      expect(close).toHaveBeenCalledTimes(1)
    })

    it('keeps a cancel that landed while the browser was launching, whatever the browser did meanwhile', async () => {
      mocks.db.getSetting.mockReturnValue(AUTO_SETTINGS_BLOB)
      const { loginStart, loginStatus, loginCancel, setClaudeAutoLoginRunnerForTests } =
        await importFresh()
      const launch = createDeferred<void>()
      const close = vi.fn(async () => {})
      const inputs: AutoLoginInput[] = []
      setClaudeAutoLoginRunnerForTests(async (input) => {
        inputs.push(input)
        await launch.promise
        return { finished: Promise.resolve(), close }
      })

      const { loginId } = await loginStart('anthropic', 'user@example.com')
      await pumpUntil(() => inputs.length === 1)
      expect(await loginCancel(loginId)).toBe(true)
      // Cancelling closes Chrome, and the driver reports that it went.
      inputs[0].onBrowserClosed()
      launch.resolve()
      await vi.advanceTimersByTimeAsync(50)

      expect(loginStatus(loginId)).toMatchObject({ state: 'cancelled', error: null })
      expect(close).toHaveBeenCalledTimes(1)
    })

    it('closes the driven browser on cancel, and treats the user closing it as a cancel', async () => {
      mocks.db.getSetting.mockReturnValue(AUTO_SETTINGS_BLOB)
      const fake = createFakeAutoLogin()
      const { loginStart, loginStatus, loginCancel, setClaudeAutoLoginRunnerForTests } =
        await importFresh()
      setClaudeAutoLoginRunnerForTests(fake.runner)

      const first = await loginStart('anthropic', 'user@example.com')
      await pumpUntil(() => fake.inputs.length === 1)
      expect(await loginCancel(first.loginId)).toBe(true)
      expect(fake.close).toHaveBeenCalledTimes(1)
      expect(loginStatus(first.loginId).state).toBe('cancelled')

      const second = await loginStart('anthropic', 'user@example.com')
      await pumpUntil(() => fake.inputs.length === 2)
      fake.inputs[1].onBrowserClosed()
      expect(loginStatus(second.loginId).state).toBe('cancelled')
      // The browser is already gone — nothing to close a second time.
      expect(fake.close).toHaveBeenCalledTimes(1)
    })
  })

  // ─── Change listeners ─────────────────────────────────────────────────────

  describe('login-service change listeners', () => {
    beforeEach(() => {
      mocks.db.getSetting.mockReturnValue(null)
    })

    it('tells a listener every change of an automated login, in order, ending with the stored account', async () => {
      mocks.db.getSetting.mockReturnValue(AUTO_SETTINGS_BLOB)
      const fake = createFakeAutoLogin()
      const {
        loginStart,
        loginStatus,
        isLoginActive,
        onLoginChange,
        setClaudeAutoLoginRunnerForTests
      } = await importFresh()
      setClaudeAutoLoginRunnerForTests(fake.runner)
      const seen: LoginStatusDTO[] = []
      const activeWhenTold: boolean[] = []
      onLoginChange((status) => {
        seen.push(status)
        activeWhenTold.push(isLoginActive())
      })

      const starting = loginStart('anthropic', 'Sent@Example.com')
      // Announced from inside the call, before the caller has the id.
      expect(seen.map((status) => status.state)).toEqual(['launching'])
      const { loginId } = await starting
      await pumpUntil(() => fake.inputs.length === 1)
      const input = fake.inputs[0]
      input.onStage('entering-email')
      input.onStage('needs-human', 'Cloudflare verification is required')
      await hitCallback(input.authorizeUrl, {
        code: 'abc123',
        state: stateOf(input.authorizeUrl)
      })
      await pumpUntil(() => loginStatus(loginId).state === 'done')

      expect(seen.map((status) => [status.state, status.stage, status.email])).toEqual([
        ['launching', null, 'Sent@Example.com'],
        ['waiting', null, 'Sent@Example.com'],
        ['waiting', 'entering-email', 'Sent@Example.com'],
        ['waiting', 'needs-human', 'Sent@Example.com'],
        ['exchanging', 'needs-human', 'Sent@Example.com'],
        // The email of the account the exchange returned, not the one that was asked for.
        ['done', 'needs-human', 'user@example.com']
      ])
      expect(seen.every((status) => status.loginId === loginId)).toBe(true)
      expect(seen.every((status) => status.provider === 'anthropic')).toBe(true)
      expect(seen[3].stageDetail).toBe('Cloudflare verification is required')
      expect(seen[5]).toEqual(loginStatus(loginId))
      // The terminal state is announced once the session is torn down.
      expect(activeWhenTold).toEqual([true, true, true, true, true, false])
    })

    it('tells a listener the failure and the cancel that end a login', async () => {
      mocks.db.getSetting.mockReturnValue(AUTO_SETTINGS_BLOB)
      const { opener, openedUrls } = createFakeOpener()
      const fake = createFakeAutoLogin()
      const {
        loginStart,
        loginCancel,
        isLoginActive,
        onLoginChange,
        setLoginUrlOpenerForTests,
        setClaudeAutoLoginRunnerForTests
      } = await importFresh()
      setLoginUrlOpenerForTests(opener)
      setClaudeAutoLoginRunnerForTests(fake.runner)
      const seen: LoginStatusDTO[] = []
      const activeWhenTold: boolean[] = []
      onLoginChange((status) => {
        seen.push(status)
        activeWhenTold.push(isLoginActive())
      })
      const told = (loginId: string): Array<[string, string | null]> =>
        seen
          .filter((status) => status.loginId === loginId)
          .map((status) => [status.state, status.error])

      // Failed by the provider.
      const first = await loginStart('anthropic')
      await pumpUntil(() => openedUrls.length === 1)
      await hitCallback(openedUrls[0], { error: 'access_denied' })
      expect(told(first.loginId)).toEqual([
        ['launching', null],
        ['waiting', null],
        ['failed', 'Provider returned error: access_denied']
      ])

      // Failed after the redirect: the state did not match.
      const second = await loginStart('openai')
      await pumpUntil(() => openedUrls.length === 2)
      await hitCallback(openedUrls[1], { code: 'abc123', state: 'wrong-state' })
      expect(told(second.loginId)).toEqual([
        ['launching', null],
        ['waiting', null],
        ['exchanging', null],
        ['failed', 'State mismatch — please retry']
      ])

      // Cancelled from the app.
      const third = await loginStart('anthropic')
      await pumpUntil(() => openedUrls.length === 3)
      expect(await loginCancel(third.loginId)).toBe(true)
      expect(told(third.loginId)).toEqual([
        ['launching', null],
        ['waiting', null],
        ['cancelled', null]
      ])

      // Cancelled by closing the driven window.
      const fourth = await loginStart('anthropic', 'sent@example.com')
      await pumpUntil(() => fake.inputs.length === 1)
      fake.inputs[0].onBrowserClosed()
      expect(told(fourth.loginId)).toEqual([
        ['launching', null],
        ['waiting', null],
        ['cancelled', null]
      ])

      // Every end was announced with the slot already free.
      const ends = seen
        .map((status, index) => ({ status, active: activeWhenTold[index] }))
        .filter(({ status }) => status.state === 'failed' || status.state === 'cancelled')
      expect(ends).toHaveLength(4)
      expect(ends.every(({ active }) => active === false)).toBe(true)
    })

    it('tells a listener the timeout that fails a login', async () => {
      const { opener, openedUrls } = createFakeOpener()
      const { loginStart, onLoginChange, setLoginUrlOpenerForTests } = await importFresh()
      setLoginUrlOpenerForTests(opener)
      const seen: LoginStatusDTO[] = []
      onLoginChange((status) => seen.push(status))

      await loginStart('anthropic')
      await pumpUntil(() => openedUrls.length === 1)
      await vi.advanceTimersByTimeAsync(30 * 60 * 1000)

      expect(seen.map((status) => [status.state, status.error])).toEqual([
        ['launching', null],
        ['waiting', null],
        ['failed', 'Login timed out']
      ])
    })

    it('tells a released listener nothing more', async () => {
      const { opener, openedUrls } = createFakeOpener()
      const { loginStart, loginCancel, onLoginChange, setLoginUrlOpenerForTests } =
        await importFresh()
      setLoginUrlOpenerForTests(opener)
      const released = vi.fn()
      const kept = vi.fn()
      const release = onLoginChange(released)
      onLoginChange(kept)

      const { loginId } = await loginStart('anthropic')
      expect(released).toHaveBeenCalledTimes(1)
      release()
      await pumpUntil(() => openedUrls.length === 1)
      await loginCancel(loginId)

      expect(released).toHaveBeenCalledTimes(1)
      expect(kept.mock.calls.map(([status]) => status.state)).toEqual([
        'launching',
        'waiting',
        'cancelled'
      ])
      // Releasing twice is harmless.
      expect(() => release()).not.toThrow()
    })

    it('finishes the login and tells the other listeners when one listener throws', async () => {
      const { opener, openedUrls } = createFakeOpener()
      const { loginStart, loginStatus, onLoginChange, setLoginUrlOpenerForTests } =
        await importFresh()
      setLoginUrlOpenerForTests(opener)
      const broken = vi.fn(() => {
        throw new Error('listener broke')
      })
      const states: string[] = []
      onLoginChange(broken)
      onLoginChange((status) => states.push(status.state))

      const { loginId } = await loginStart('anthropic', 'user@example.com')
      await pumpUntil(() => openedUrls.length === 1)
      await hitCallback(openedUrls[0], { code: 'abc123', state: stateOf(openedUrls[0]) })
      await pumpUntil(() => loginStatus(loginId).state === 'done')

      expect(states).toEqual(['launching', 'waiting', 'exchanging', 'done'])
      expect(broken).toHaveBeenCalledTimes(4)
      expect(loginStatus(loginId).error).toBeNull()
      expect(mocks.addClaudeAccount).toHaveBeenCalledTimes(1)
    })

    it('opens no browser when a listener cancels the login as it starts to wait', async () => {
      const { opener, openedUrls } = createFakeOpener()
      const { loginStart, loginStatus, loginCancel, onLoginChange, setLoginUrlOpenerForTests } =
        await importFresh()
      setLoginUrlOpenerForTests(opener)
      onLoginChange((status) => {
        if (status.state === 'waiting') void loginCancel(status.loginId)
      })

      const { loginId } = await loginStart('anthropic')
      await pumpUntil(() => loginStatus(loginId).state === 'cancelled')
      await vi.advanceTimersByTimeAsync(50)

      expect(openedUrls).toEqual([])
    })

    it('keeps its listeners across the test reset and announces the cancel the reset makes', async () => {
      const { opener, openedUrls } = createFakeOpener()
      const { loginStart, onLoginChange, resetLoginServiceForTests, setLoginUrlOpenerForTests } =
        await importFresh()
      setLoginUrlOpenerForTests(opener)
      const seen: LoginStatusDTO[] = []
      onLoginChange((status) => seen.push(status))

      const first = await loginStart('anthropic')
      await pumpUntil(() => openedUrls.length === 1)
      resetLoginServiceForTests()

      expect(seen[seen.length - 1]).toMatchObject({ loginId: first.loginId, state: 'cancelled' })
      const second = await loginStart('openai')
      expect(seen[seen.length - 1]).toMatchObject({ loginId: second.loginId, state: 'launching' })
    })
  })

  // ─── requireAutomation ────────────────────────────────────────────────────

  describe('login-service requireAutomation', () => {
    const AUTO_OFF_BLOB = JSON.stringify({ autoSignIn: { enabled: false } })

    it('fails instead of opening the browser when auto sign-in is off', async () => {
      mocks.db.getSetting.mockReturnValue(AUTO_OFF_BLOB)
      const { opener, openedUrls } = createFakeOpener()
      const fake = createFakeAutoLogin()
      const {
        loginStart,
        loginStatus,
        isLoginActive,
        setLoginUrlOpenerForTests,
        setClaudeAutoLoginRunnerForTests
      } = await importFresh()
      setLoginUrlOpenerForTests(opener)
      setClaudeAutoLoginRunnerForTests(fake.runner)

      const { loginId } = await loginStart('anthropic', 'sent@example.com', {
        requireAutomation: true
      })
      await pumpUntil(() => loginStatus(loginId).state === 'failed')
      await vi.advanceTimersByTimeAsync(50)

      expect(loginStatus(loginId).error).toBe('Auto sign-in is turned off')
      expect(opener).not.toHaveBeenCalled()
      expect(openedUrls).toEqual([])
      expect(fake.inputs).toEqual([])
      expect(isLoginActive()).toBe(false)
    })

    it('fails the same way without an email to type, and for a provider it cannot drive', async () => {
      mocks.db.getSetting.mockReturnValue(AUTO_SETTINGS_BLOB)
      const { opener, openedUrls } = createFakeOpener()
      const fake = createFakeAutoLogin()
      const {
        loginStart,
        loginStatus,
        setLoginUrlOpenerForTests,
        setClaudeAutoLoginRunnerForTests
      } = await importFresh()
      setLoginUrlOpenerForTests(opener)
      setClaudeAutoLoginRunnerForTests(fake.runner)

      const noEmail = await loginStart('anthropic', undefined, { requireAutomation: true })
      await pumpUntil(() => loginStatus(noEmail.loginId).state === 'failed')
      expect(loginStatus(noEmail.loginId).error).toBe('Auto sign-in is turned off')

      const codex = await loginStart('openai', 'sent@example.com', { requireAutomation: true })
      await pumpUntil(() => loginStatus(codex.loginId).state === 'failed')
      expect(loginStatus(codex.loginId).error).toBe('Auto sign-in is turned off')

      await vi.advanceTimersByTimeAsync(50)
      expect(opener).not.toHaveBeenCalled()
      expect(openedUrls).toEqual([])
      expect(fake.inputs).toEqual([])
    })

    it('runs the automated sign-in as before when auto sign-in is on', async () => {
      mocks.db.getSetting.mockReturnValue(AUTO_SETTINGS_BLOB)
      const { opener, openedUrls } = createFakeOpener()
      const fake = createFakeAutoLogin()
      const {
        loginStart,
        loginStatus,
        setLoginUrlOpenerForTests,
        setClaudeAutoLoginRunnerForTests
      } = await importFresh()
      setLoginUrlOpenerForTests(opener)
      setClaudeAutoLoginRunnerForTests(fake.runner)

      const { loginId } = await loginStart('anthropic', 'sent@example.com', {
        requireAutomation: true
      })
      await pumpUntil(() => fake.inputs.length === 1)

      const input = fake.inputs[0]
      expect(input.loginId).toBe(loginId)
      expect(input.email).toBe('sent@example.com')
      expect(loginStatus(loginId).state).toBe('waiting')
      await hitCallback(input.authorizeUrl, {
        code: 'abc123',
        state: stateOf(input.authorizeUrl)
      })
      await pumpUntil(() => loginStatus(loginId).state === 'done')

      expect(loginStatus(loginId).email).toBe('user@example.com')
      expect(mocks.addClaudeAccount).toHaveBeenCalledTimes(1)
      expect(openedUrls).toEqual([])
    })
  })

  // ─── The sign-in queue on the real login-service ──────────────────────────
  //
  // Accounts whose sign-in is refreshed, signed in by claude-sign-in-queue.ts through the functions above. The queue's own cases are in
  // src/main/services/__tests__/claude-sign-in-queue.test.ts, against a fake login.

  describe('queued accounts on the real login-service', () => {
    type QueueModule = typeof import('../../src/main/services/claude-sign-in-queue')

    const AUTO_OFF_BLOB = JSON.stringify({ autoSignIn: { enabled: false } })
    const GAP_MS = 4_000

    const queues: SignInQueue[] = []
    const queueModules: QueueModule[] = []

    /** After `importFresh()`: the queue module that shares that fresh login-service. */
    async function importQueueModule(): Promise<QueueModule> {
      const mod = await import('../../src/main/services/claude-sign-in-queue')
      queueModules.push(mod)
      return mod
    }

    const tokensFor = (emailAddress: string, uuid: string): unknown => ({
      accessToken: `access-${uuid}`,
      refreshToken: `refresh-${uuid}`,
      expiresAt: 1_700_000_000_000,
      scope: 'user:inference',
      account: { uuid, emailAddress }
    })

    const itemOf = (queue: SignInQueue, email: string): SignInQueueItem => {
      const item = queue.snapshot().items.find((candidate) => candidate.email === email)
      if (!item) throw new Error(`no item for ${email}`)
      return item
    }

    beforeEach(() => {
      mocks.db.getSetting.mockReturnValue(AUTO_SETTINGS_BLOB)
      mocks.testCodeServer.mockResolvedValue({ ok: true, message: 'Code server reachable' })
    })

    // Runs before the reset of login-service above: a queue that is still alive would take
    // that reset's cancel as the end of its account and start the next one.
    afterEach(() => {
      for (const queue of queues.splice(0)) queue.dispose()
      for (const mod of queueModules.splice(0)) mod.resetSignInQueueForTests()
    })

    it('signs two queued accounts in one after the other, each added without becoming the live one', async () => {
      mocks.exchangeAnthropicCode
        .mockResolvedValueOnce(tokensFor('A@Example.com', 'uuid-a'))
        .mockResolvedValueOnce(tokensFor('b@example.com', 'uuid-b'))
      mocks.readClaudeLiveEmail.mockResolvedValue('live@example.com')
      const { opener, openedUrls } = createFakeOpener()
      const fake = createFakeAutoLogin()
      const login = await importFresh()
      login.setLoginUrlOpenerForTests(opener)
      login.setClaudeAutoLoginRunnerForTests(fake.runner)
      const { createSignInQueue } = await importQueueModule()
      const queue = createSignInQueue({
        login: {
          start: (email) => login.loginStart('anthropic', email, { requireAutomation: true }),
          cancel: login.loginCancel,
          isActive: login.isLoginActive,
          onChange: login.onLoginChange
        },
        unavailableReason: () => null
      })
      queues.push(queue)

      expect(queue.enqueue(['A@Example.com', 'b@example.com'])).toEqual({
        accepted: true,
        results: [
          { email: 'a@example.com', outcome: 'queued', position: 1 },
          { email: 'b@example.com', outcome: 'queued', position: 2 }
        ]
      })

      // The first account: driven, followed stage by stage, finished by the redirect.
      await pumpUntil(() => fake.inputs.length === 1)
      expect(fake.inputs[0].email).toBe('a@example.com')
      expect(itemOf(queue, 'a@example.com').state).toBe('running')
      expect(itemOf(queue, 'b@example.com').state).toBe('queued')
      fake.inputs[0].onStage('waiting-for-code')
      expect(itemOf(queue, 'a@example.com').stage).toBe('waiting-for-code')
      await hitCallback(fake.inputs[0].authorizeUrl, {
        code: 'code-a',
        state: stateOf(fake.inputs[0].authorizeUrl)
      })
      await pumpUntil(() => itemOf(queue, 'a@example.com').state === 'done')
      expect(itemOf(queue, 'a@example.com')).toMatchObject({
        signedInEmail: 'a@example.com',
        error: null
      })

      // The second one does not start beside it, nor right behind it: after the gap.
      expect(fake.inputs).toHaveLength(1)
      expect(itemOf(queue, 'b@example.com').state).toBe('queued')
      await vi.advanceTimersByTimeAsync(GAP_MS - 1_000)
      expect(fake.inputs).toHaveLength(1)
      await pumpUntil(() => fake.inputs.length === 2)
      expect(fake.inputs[1].email).toBe('b@example.com')
      expect(fake.inputs[1].loginId).not.toBe(fake.inputs[0].loginId)
      await hitCallback(fake.inputs[1].authorizeUrl, {
        code: 'code-b',
        state: stateOf(fake.inputs[1].authorizeUrl)
      })
      await pumpUntil(() => itemOf(queue, 'b@example.com').state === 'done')

      expect(mocks.addClaudeAccount).toHaveBeenCalledTimes(2)
      expect(mocks.addClaudeAccount).toHaveBeenNthCalledWith(
        1,
        'a@example.com',
        'uuid-a',
        expect.stringContaining('access-uuid-a')
      )
      expect(mocks.addClaudeAccount).toHaveBeenNthCalledWith(
        2,
        'b@example.com',
        'uuid-b',
        expect.stringContaining('access-uuid-b')
      )
      // Only added: the account that is live stays the live one.
      expect(mocks.switchClaudeAccount).not.toHaveBeenCalled()
      expect(openedUrls).toEqual([])
      expect(queue.snapshot()).toMatchObject({ available: true })
      expect(login.isLoginActive()).toBe(false)
    })

    it('renews the live credentials when the queued account is the one live ', async () => {
      mocks.exchangeAnthropicCode.mockResolvedValueOnce(tokensFor('A@Example.com', 'uuid-a'))
      mocks.readClaudeLiveEmail.mockResolvedValue('a@example.com')
      const { opener, openedUrls } = createFakeOpener()
      const fake = createFakeAutoLogin()
      const login = await importFresh()
      login.setLoginUrlOpenerForTests(opener)
      login.setClaudeAutoLoginRunnerForTests(fake.runner)
      const { getSignInQueue } = await importQueueModule()
      const queue = getSignInQueue()

      queue.enqueue(['a@example.com'])
      await pumpUntil(() => fake.inputs.length === 1)
      await hitCallback(fake.inputs[0].authorizeUrl, {
        code: 'code-a',
        state: stateOf(fake.inputs[0].authorizeUrl)
      })
      await pumpUntil(() => itemOf(queue, 'a@example.com').state !== 'running')

      expect(itemOf(queue, 'a@example.com')).toMatchObject({
        state: 'done',
        signedInEmail: 'a@example.com',
        error: null
      })
      expect(mocks.addClaudeAccount).toHaveBeenCalledTimes(1)
      expect(mocks.addClaudeAccount).toHaveBeenCalledWith(
        'a@example.com',
        'uuid-a',
        expect.stringContaining('access-uuid-a')
      )
      // The account stays the live one, and the new sign-in replaces its live credentials: the
      // old ones would otherwise keep being used and later be copied back over the new ones.
      expect(mocks.switchClaudeAccount).toHaveBeenCalledTimes(1)
      expect(mocks.switchClaudeAccount).toHaveBeenCalledWith('1', 'a@example.com')
      expect(openedUrls).toEqual([])
    })

    it('fails a queued account with the reason when Chrome starts but cannot be driven, and goes on', async () => {
      const { opener, openedUrls } = createFakeOpener()
      const fake = createFakeAutoLogin()
      const login = await importFresh()
      login.setLoginUrlOpenerForTests(opener)
      let launches = 0
      login.setClaudeAutoLoginRunnerForTests(async (input) => {
        launches += 1
        if (launches > 1) return fake.runner(input)
        // The first Chrome starts and shows no page: the driver reports the browser gone,
        // and only then rejects with the reason.
        input.onBrowserClosed()
        await Promise.resolve()
        throw new Error('Chrome opened but no page appeared')
      })
      const { getSignInQueue } = await importQueueModule()
      const queue = getSignInQueue()

      queue.enqueue(['a@example.com', 'b@example.com'])
      await pumpUntil(() => launches === 1 && !login.isLoginActive())

      // Not "Cancelled: The sign-in window was closed": nobody closed a window.
      expect(itemOf(queue, 'a@example.com')).toMatchObject({
        state: 'failed',
        error: 'Could not start the automated sign-in: Chrome opened but no page appeared'
      })
      await vi.advanceTimersByTimeAsync(GAP_MS - 1_000)
      expect(launches).toBe(1)
      await pumpUntil(() => fake.inputs.length === 1)
      expect(fake.inputs[0].email).toBe('b@example.com')
      expect(itemOf(queue, 'b@example.com').state).toBe('running')

      // A window that a person closes once the sign-in is being driven is still a cancel.
      fake.inputs[0].onBrowserClosed()
      expect(itemOf(queue, 'b@example.com')).toMatchObject({
        state: 'cancelled',
        error: 'The sign-in window was closed'
      })
      expect(openedUrls).toEqual([])
    })

    it('lets a sign-in the person started finish first and never cancels it', async () => {
      mocks.exchangeAnthropicCode
        .mockResolvedValueOnce(tokensFor('local@example.com', 'uuid-local'))
        .mockResolvedValueOnce(tokensFor('sent@example.com', 'uuid-sent'))
      const { opener, openedUrls } = createFakeOpener()
      const fake = createFakeAutoLogin()
      const login = await importFresh()
      login.setLoginUrlOpenerForTests(opener)
      login.setClaudeAutoLoginRunnerForTests(fake.runner)
      const { getSignInQueue } = await importQueueModule()
      const queue = getSignInQueue()

      // Someone clicked "Add account": the manual flow, in their own browser.
      const local = await login.loginStart('anthropic')
      await pumpUntil(() => openedUrls.length === 1)

      expect(queue.enqueue(['sent@example.com'])).toEqual({
        accepted: true,
        results: [{ email: 'sent@example.com', outcome: 'queued', position: 1 }]
      })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(queue.snapshot().waitingForLocalSignIn).toBe(true)
      expect(itemOf(queue, 'sent@example.com').state).toBe('queued')
      expect(login.loginStatus(local.loginId).state).toBe('waiting')
      expect(fake.inputs).toEqual([])

      await hitCallback(openedUrls[0], { code: 'code-local', state: stateOf(openedUrls[0]) })
      await pumpUntil(() => login.loginStatus(local.loginId).state === 'done')
      // The window that started it can still read how it ended: the session is not replaced yet.
      await vi.advanceTimersByTimeAsync(GAP_MS - 1_000)
      expect(login.loginStatus(local.loginId).state).toBe('done')
      expect(fake.inputs).toEqual([])

      await pumpUntil(() => fake.inputs.length === 1)
      expect(fake.inputs[0].email).toBe('sent@example.com')
      expect(itemOf(queue, 'sent@example.com').state).toBe('running')
      expect(queue.snapshot().waitingForLocalSignIn).toBe(false)
      await hitCallback(fake.inputs[0].authorizeUrl, {
        code: 'code-sent',
        state: stateOf(fake.inputs[0].authorizeUrl)
      })
      await pumpUntil(() => itemOf(queue, 'sent@example.com').state === 'done')

      // The one browser tab that was opened is the local sign-in's own.
      expect(openedUrls).toHaveLength(1)
      expect(mocks.testCodeServer).toHaveBeenCalledWith({
        baseUrl: 'http://claudit-dashboard:3000',
        apiToken: 'tok'
      })
    })

    it('fails the accounts that wait when auto sign-in is switched off, without a browser', async () => {
      const { opener, openedUrls } = createFakeOpener()
      const fake = createFakeAutoLogin()
      const login = await importFresh()
      login.setLoginUrlOpenerForTests(opener)
      login.setClaudeAutoLoginRunnerForTests(fake.runner)
      const { getSignInQueue } = await importQueueModule()
      const queue = getSignInQueue()

      queue.enqueue(['a@example.com', 'b@example.com', 'c@example.com'])
      await pumpUntil(() => fake.inputs.length === 1)
      mocks.db.getSetting.mockReturnValue(AUTO_OFF_BLOB)
      // Asking now is answered with that, and nothing is added.
      expect(queue.enqueue(['d@example.com'])).toEqual({
        accepted: false,
        reason: 'auto-sign-in-off'
      })

      // The one that runs keeps the settings it started with and finishes.
      await hitCallback(fake.inputs[0].authorizeUrl, {
        code: 'code-a',
        state: stateOf(fake.inputs[0].authorizeUrl)
      })
      await pumpUntil(() => itemOf(queue, 'a@example.com').state === 'done')
      await vi.advanceTimersByTimeAsync(GAP_MS + 1_000)

      for (const email of ['b@example.com', 'c@example.com']) {
        expect(itemOf(queue, email)).toMatchObject({
          state: 'failed',
          error: 'Auto sign-in was switched off'
        })
      }
      expect(fake.inputs).toHaveLength(1)
      expect(opener).not.toHaveBeenCalled()
      expect(openedUrls).toEqual([])
      expect(login.isLoginActive()).toBe(false)
    })

    it('never opens the browser for a queued account, even when auto sign-in goes off at the last moment', async () => {
      const { opener, openedUrls } = createFakeOpener()
      const fake = createFakeAutoLogin()
      const login = await importFresh()
      login.setLoginUrlOpenerForTests(opener)
      login.setClaudeAutoLoginRunnerForTests(fake.runner)
      const { getSignInQueue } = await importQueueModule()
      const queue = getSignInQueue()
      // Switched off after the queue looked and before login-service reads the settings.
      mocks.testCodeServer.mockImplementation(async () => {
        mocks.db.getSetting.mockReturnValue(AUTO_OFF_BLOB)
        return { ok: true, message: 'Code server reachable' }
      })

      queue.enqueue(['a@example.com', 'b@example.com'])
      await pumpUntil(() => itemOf(queue, 'a@example.com').state === 'failed')
      await vi.advanceTimersByTimeAsync(GAP_MS + 1_000)

      // login-service refused the first one itself; the second never got that far.
      expect(itemOf(queue, 'a@example.com').error).toBe('Auto sign-in is turned off')
      expect(itemOf(queue, 'b@example.com')).toMatchObject({
        state: 'failed',
        error: 'Auto sign-in was switched off'
      })
      expect(mocks.testCodeServer).toHaveBeenCalledTimes(1)
      expect(fake.inputs).toEqual([])
      expect(opener).not.toHaveBeenCalled()
      expect(openedUrls).toEqual([])
      expect(mocks.exchangeAnthropicCode).not.toHaveBeenCalled()
    })
  })
})
