/**
 * Interactive OAuth login in the user's own browser: opens the provider's
 * authorize URL in the user's regular Google Chrome (a new tab in the running
 * instance, via `open -a "Google Chrome"`), captures the resulting
 * `code`/`state` on a loopback HTTP callback server, exchanges it for tokens,
 * and stores the account. This is the same shape as Claude Code's and Codex
 * CLI's own sign-in flows — no automation-driven Chrome, no per-account
 * profile directories, no email autofill: the user signs in with whatever
 * account they like in their everyday browser.
 *
 * Runs in-process (in the spawned server process) rather than as a sidecar.
 *
 * Callback ports:
 *   - Anthropic accepts a loopback `http://localhost:<port>/callback`
 *     redirect. We prefer Claude Code's port (54545) and fall back to an
 *     OS-assigned one if it's busy.
 *   - OpenAI's redirect is pinned to `http://localhost:1455/auth/callback`
 *     (Codex CLI's port); if that port is busy the login fails with a clear
 *     message rather than silently redirecting somewhere we can't hear.
 *
 * State machine (module-scope, one login at a time):
 *   launching -> waiting -> exchanging -> done
 *                        \-> failed
 *   (any non-terminal state) -> cancelled
 *
 * Unlike the old automation-driven flow, closing the browser tab is
 * invisible to us — the user cancels from the app (or the 30-minute timeout
 * fires).
 *
 * Terminal sessions (`done`/`failed`/`cancelled`) are retained until the next
 * `loginStart` (which replaces `currentSession`) or 5 minutes, whichever comes
 * first, so a renderer's final status poll always lands.
 *
 * `onLoginChange` tells a listener about every change of the current session.
 * Its one user is the sign-in queue (claude-sign-in-queue.ts): an account whose
 * sign-in is being refreshed is signed in by that queue, which starts it here
 * with `requireAutomation` so that the user's own browser is never opened for it.
 */
import { execFile } from 'child_process'
import { randomUUID } from 'crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import { getDatabase } from '../db'
import { accountLockKey, withAccountLock } from './account-lock'
import { addClaudeAccount, readClaudeLiveEmail, switchClaudeAccount } from './account-store-claude'
import { addCodexAccount } from './account-store-codex'
import { readAutoSignInSettings } from './auto-sign-in-settings'
import {
  runClaudeAutoLogin,
  type ClaudeAutoLoginHandle,
  type ClaudeAutoLoginRunner
} from './claude-auto-login'
import { createLogger } from './logger'
import { buildAnthropicAuthorizeUrl, exchangeAnthropicCode } from './oauth-anthropic'
import { buildOpenAIAuthorizeUrl, exchangeOpenAICode } from './oauth-openai'
import { generatePkce, type Pkce } from './oauth-pkce'
import { fetchForSavedAccount, listSavedAccounts } from './saved-usage-orchestrator'
import { isAutoSignInUsable } from '@shared/types/settings'
import type { LoginStage, LoginState, LoginStatusDTO, UsageProvider } from '@shared/types/usage'
import type { SavedUsageProvider } from '../db/types'

const log = createLogger({ component: 'LoginService' })

const GC_DELAY_MS = 5 * 60 * 1000
const LOGIN_TIMEOUT_MS = 30 * 60 * 1000
/** Grace period for in-flight callback responses to flush before their sockets are destroyed. */
const CLOSE_DELAY_MS = 1500
const OPEN_TIMEOUT_MS = 15_000
/** The callback server only ever listens on the loopback interface. */
const LOOPBACK_HOST = '127.0.0.1'

// ─── Browser opener ──────────────────────────────────────────────────────

export type LoginUrlOpener = (url: string) => Promise<void>

function execFileAsync(file: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: OPEN_TIMEOUT_MS }, (error, _stdout, stderr) => {
      if (!error) {
        resolve()
        return
      }
      const detail =
        typeof stderr === 'string' && stderr.trim().length > 0 ? stderr.trim() : error.message
      reject(new Error(detail))
    })
  })
}

function isChromeMissingError(message: string): boolean {
  return /unable to find application/i.test(message) || /can't be opened/i.test(message)
}

/**
 * `open -a "Google Chrome" <url>` hands the URL to the running Chrome (new tab
 * in the frontmost window) or launches Chrome if it isn't running — either
 * way it's the user's own profile. Falls back to the default browser when
 * Chrome isn't installed: the loopback callback works from any browser.
 */
async function defaultLoginUrlOpener(url: string): Promise<void> {
  try {
    await execFileAsync('open', ['-a', 'Google Chrome', url])
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (!isChromeMissingError(message)) throw error
    log.warn('Google Chrome not found — opening sign-in in the default browser', { error: message })
    await execFileAsync('open', [url])
  }
}

let openLoginUrl: LoginUrlOpener = defaultLoginUrlOpener

/** Test-only seam: inject a fake URL opener, or pass `null` to restore the real one. */
export function setLoginUrlOpenerForTests(opener: LoginUrlOpener | null): void {
  openLoginUrl = opener ?? defaultLoginUrlOpener
}

// ─── Automated sign-in (Claude only) ──────────────────────────────────────
//
// With "auto sign-in" enabled in Settings › Accounts and an email to sign in
// as, the Claude flow does not hand the authorize URL to the user's browser:
// it launches a throwaway Chrome and drives claude.ai's email + code form,
// fetching the code from the configured code server. The loopback callback
// below is still what completes the login — the driver only moves the page.

let runAutoLogin: ClaudeAutoLoginRunner = runClaudeAutoLogin

/** Test-only seam: inject a fake automated-sign-in driver, or pass `null` to restore the real one. */
export function setClaudeAutoLoginRunnerForTests(runner: ClaudeAutoLoginRunner | null): void {
  runAutoLogin = runner ?? runClaudeAutoLogin
}

// ─── Provider config ──────────────────────────────────────────────────────

interface ProviderConfig {
  /** Path of the loopback redirect URI (everything after the port). */
  callbackPath: string
  /** Port we try first. */
  preferredPort: number
  /** Whether a busy preferred port may fall back to an OS-assigned one. */
  allowEphemeralPort: boolean
  /** Shown when the preferred port is busy and no fallback is allowed. */
  portBusyMessage: string
  buildAuthorizeUrl: (pkce: Pkce, redirectUri: string) => string
}

const PROVIDER_CONFIG: Record<UsageProvider, ProviderConfig> = {
  anthropic: {
    callbackPath: '/callback',
    preferredPort: 54545,
    allowEphemeralPort: true,
    portBusyMessage: 'Port 54545 is in use',
    buildAuthorizeUrl: buildAnthropicAuthorizeUrl
  },
  openai: {
    callbackPath: '/auth/callback',
    preferredPort: 1455,
    allowEphemeralPort: false,
    portBusyMessage:
      'Port 1455 is in use (another Codex sign-in may be running). Close it and try again.',
    buildAuthorizeUrl: buildOpenAIAuthorizeUrl
  }
}

let preferredPortOverrides: Partial<Record<UsageProvider, number>> | null = null

/**
 * Test-only seam: override the port tried first per provider (0 = OS-assigned),
 * or pass `null` to restore the defaults. The fallback rules are unchanged.
 */
export function setLoginCallbackPortsForTests(
  overrides: Partial<Record<UsageProvider, number>> | null
): void {
  preferredPortOverrides = overrides
}

function preferredPortFor(provider: UsageProvider): number {
  return preferredPortOverrides?.[provider] ?? PROVIDER_CONFIG[provider].preferredPort
}

function buildRedirectUri(config: ProviderConfig, port: number): string {
  return `http://localhost:${port}${config.callbackPath}`
}

// ─── Callback pages ───────────────────────────────────────────────────────

function renderPage(title: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Hive</title>
<style>body{font-family:-apple-system,system-ui,sans-serif;background:#0b0e14;color:#e6e6e6;
display:flex;align-items:center;justify-content:center;height:100vh;margin:0}
.card{text-align:center;max-width:32rem;padding:0 1rem}h1{font-size:22px}p{color:#9aa5b1}</style></head>
<body><div class="card"><h1>${title}</h1><p>${body}</p></div></body></html>`
}

const SIGNED_IN_HTML = renderPage(
  '&#9989; Signed in',
  'You can close this tab and return to Hive.'
)

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

// ─── Session state ────────────────────────────────────────────────────────

interface LoginSession {
  loginId: string
  provider: UsageProvider
  state: LoginState
  email: string | null
  error: string | null
  pkce: Pkce
  /** Loopback server waiting for the provider's redirect; null until it's listening and after teardown. */
  server: Server | null
  /** The exact redirect URI the authorize URL was built with (the exchange must echo it). */
  redirectUri: string | null
  /** Guards the capture so only the first callback wins. */
  resolved: boolean
  timeoutTimer: NodeJS.Timeout | null
  gcTimer: NodeJS.Timeout | null
  /** Automated sign-in progress; null for the manual flow. */
  stage: LoginStage | null
  stageDetail: string | null
  /** The driven Chrome, when this login is automated; closed on any terminal state. */
  autoLogin: ClaudeAutoLoginHandle | null
  /** Set for an account the sign-in queue starts: automated, or failed. Never the manual flow. */
  requireAutomation: boolean
}

let currentSession: LoginSession | null = null

function isTerminal(state: LoginState): boolean {
  return state === 'done' || state === 'failed' || state === 'cancelled'
}

function statusOf(session: LoginSession): LoginStatusDTO {
  const { loginId, provider, state, email, error, stage, stageDetail } = session
  return { loginId, provider, state, email, error, stage, stageDetail }
}

// ─── Change listeners ─────────────────────────────────────────────────────
//
// The renderer polls `loginStatus` for the login it started. The sign-in queue
// cannot poll: it has to hear the end of a sign-in it did not start, whose id it
// never learns, and `loginStatus` forgets a session as soon as the next one
// replaces it.

export type LoginChangeListener = (status: LoginStatusDTO) => void

const loginChangeListeners = new Set<LoginChangeListener>()

/**
 * Calls `listener` with the session's status (what `loginStatus` answers) after
 * every change: created (`launching`), `waiting`, each stage of the automated
 * sign-in, `exchanging`, and the terminal state, which is announced once the
 * session is fully torn down. Returns the release.
 */
export function onLoginChange(listener: LoginChangeListener): () => void {
  loginChangeListeners.add(listener)
  return () => {
    loginChangeListeners.delete(listener)
  }
}

/** Over a copy, each call on its own: a listener can neither break a login nor another listener. */
function notifyLoginChange(session: LoginSession): void {
  if (loginChangeListeners.size === 0) return
  for (const listener of [...loginChangeListeners]) {
    try {
      listener(statusOf(session))
    } catch (error) {
      log.warn('A login change listener threw', {
        loginId: session.loginId,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }
}

function clearActiveTimers(session: LoginSession): void {
  if (session.timeoutTimer) {
    clearTimeout(session.timeoutTimer)
    session.timeoutTimer = null
  }
}

function scheduleGc(session: LoginSession): void {
  if (session.gcTimer) clearTimeout(session.gcTimer)
  const timer = setTimeout(() => {
    if (currentSession === session) currentSession = null
  }, GC_DELAY_MS)
  timer.unref()
  session.gcTimer = timer
}

/**
 * Stops the callback server. Idle keep-alive sockets go immediately; a
 * connection still streaming a callback response gets a short grace period
 * before it's destroyed.
 */
function closeServer(server: Server | null): void {
  if (!server) return
  server.close()
  server.closeIdleConnections()
  const timer = setTimeout(() => server.closeAllConnections(), CLOSE_DELAY_MS)
  timer.unref()
}

function teardownServer(session: LoginSession): void {
  const server = session.server
  session.server = null
  closeServer(server)
}

/**
 * Closes the driven Chrome of an automated login, if any. `delayMs` lets the
 * loopback "Signed in" page show for a moment after success before the window
 * goes away; failures and cancels close it at once.
 */
function closeAutoLogin(session: LoginSession, delayMs = 0): void {
  const handle = session.autoLogin
  if (!handle) return
  session.autoLogin = null
  const close = (): void => {
    handle.close().catch((error) => {
      log.warn('Failed to close the sign-in browser', {
        loginId: session.loginId,
        error: error instanceof Error ? error.message : String(error)
      })
    })
  }
  if (delayMs <= 0) {
    close()
    return
  }
  const timer = setTimeout(close, delayMs)
  timer.unref()
}

function failSession(session: LoginSession, message: string): void {
  if (isTerminal(session.state)) return
  session.state = 'failed'
  session.error = message
  clearActiveTimers(session)
  teardownServer(session)
  closeAutoLogin(session)
  scheduleGc(session)
  log.warn('Login failed', { loginId: session.loginId, provider: session.provider, error: message })
  notifyLoginChange(session)
}

/** Moves a non-terminal session to `cancelled` and tears down its callback server. Callers check the state first. */
function cancelSession(session: LoginSession): void {
  session.state = 'cancelled'
  clearActiveTimers(session)
  teardownServer(session)
  closeAutoLogin(session)
  scheduleGc(session)
  notifyLoginChange(session)
}

/** Public status snapshot for the renderer's poller. */
export type LoginStatus = LoginStatusDTO

export function isLoginActive(): boolean {
  return currentSession !== null && !isTerminal(currentSession.state)
}

export function loginStatus(loginId: string): LoginStatusDTO {
  if (!currentSession || currentSession.loginId !== loginId) {
    throw new Error('login session not found')
  }
  return statusOf(currentSession)
}

/**
 * Test-only seam: cancels any in-flight login (freeing its callback port) and forgets the session.
 *
 * The change listeners are kept, and the cancel is announced to them like any other. A
 * listener belongs to whoever subscribed: the sign-in queue subscribes once for its whole
 * life, and dropping it here would leave a queue under test waiting for the end of a sign-in
 * that never comes. The other side of that choice: a queue that is still alive takes the
 * cancel as the end of its account and goes on to the next one, so a test disposes its queue
 * (or releases its listener) before it resets this module.
 */
export function resetLoginServiceForTests(): void {
  const session = currentSession
  currentSession = null
  if (!session) return
  if (!isTerminal(session.state)) cancelSession(session)
  if (session.gcTimer) clearTimeout(session.gcTimer)
}

export async function loginCancel(loginId: string): Promise<boolean> {
  const session = currentSession
  if (!session || session.loginId !== loginId) return false
  if (isTerminal(session.state)) return false

  cancelSession(session)
  return true
}

export interface LoginStartOptions {
  /**
   * The sign-in must be the automated one. When it cannot be (auto sign-in is off, or there
   * is no email to type) the login fails instead of opening the user's own browser.
   */
  requireAutomation?: boolean
}

export async function loginStart(
  provider: UsageProvider,
  emailHint?: string,
  options?: LoginStartOptions
): Promise<{ loginId: string }> {
  if (process.platform !== 'darwin') {
    throw new Error('Account sign-in is only supported on macOS')
  }
  if (currentSession && !isTerminal(currentSession.state)) {
    throw new Error('A login is already in progress')
  }

  const session: LoginSession = {
    loginId: randomUUID(),
    provider,
    state: 'launching',
    email: emailHint ?? null,
    error: null,
    pkce: generatePkce(),
    server: null,
    redirectUri: null,
    resolved: false,
    timeoutTimer: null,
    gcTimer: null,
    stage: null,
    stageDetail: null,
    autoLogin: null,
    requireAutomation: options?.requireAutomation === true
  }
  currentSession = session

  // Start the overall timeout at session creation so it also covers the
  // 'launching' state: a hung server start or browser launch would otherwise
  // leave a non-terminal 'launching' session forever, blocking every future
  // login. failSession tears down whatever server exists by then.
  const timeoutTimer = setTimeout(() => {
    failSession(session, 'Login timed out')
  }, LOGIN_TIMEOUT_MS)
  timeoutTimer.unref()
  session.timeoutTimer = timeoutTimer

  // Announced from inside this call, before the caller has the id: a listener
  // that starts logins itself has to expect its own `launching` here.
  notifyLoginChange(session)

  // Fire-and-forget: the whole flow lives in the background so loginStart
  // never blocks the RPC caller. Every failure lands in session.state — this
  // never throws out of the background flow.
  void runLoginFlow(session).catch((error) => {
    failSession(session, error instanceof Error ? error.message : String(error))
  })

  return { loginId: session.loginId }
}

// ─── Background flow ──────────────────────────────────────────────────────

async function runLoginFlow(session: LoginSession): Promise<void> {
  const config = PROVIDER_CONFIG[session.provider]

  let server: Server
  try {
    server = await startCallbackServer(session, config)
  } catch (error) {
    failSession(session, error instanceof Error ? error.message : String(error))
    return
  }

  // A cancel (or the timeout) could have landed while the server was starting.
  if (isTerminal(session.state)) {
    closeServer(server)
    return
  }

  session.server = server
  const port = (server.address() as AddressInfo).port
  const redirectUri = buildRedirectUri(config, port)
  session.redirectUri = redirectUri
  const authorizeUrl = config.buildAuthorizeUrl(session.pkce, redirectUri)

  // The server is ready to receive the redirect before the browser is even
  // asked to open — so flip to 'waiting' now. A fast redirect (profile still
  // signed in) can then never race the state transition.
  session.state = 'waiting'
  notifyLoginChange(session)
  // A listener may have cancelled the login from inside that call: no browser then.
  if (isTerminal(session.state)) return

  if (session.provider === 'anthropic' && session.email) {
    const settings = readAutoSignInSettings()
    if (isAutoSignInUsable(settings)) {
      await startAutoLogin(session, authorizeUrl, redirectUri, settings)
      return
    }
  }

  // A queued account is signed in by the automation or not at all. The settings are read above,
  // after the callback server came up, so auto sign-in can have been switched
  // off since the queue last looked: this is the one place that cannot be late.
  if (session.requireAutomation) {
    failSession(session, 'Auto sign-in is turned off')
    return
  }

  try {
    await openLoginUrl(authorizeUrl)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    failSession(session, `Could not open the browser for sign-in: ${message}`)
    return
  }

  log.info('Sign-in opened in the browser', {
    loginId: session.loginId,
    provider: session.provider,
    redirectUri
  })
}

/**
 * Drives the sign-in in a throwaway Chrome. Only a browser that cannot be
 * launched, or that goes away before the driver has handed over its handle,
 * fails the login here; anything the driver cannot get past is reported as
 * the `needs-human` stage with the window left open, and the loopback
 * callback still completes the login when the user finishes.
 */
async function startAutoLogin(
  session: LoginSession,
  authorizeUrl: string,
  redirectUri: string,
  settings: ReturnType<typeof readAutoSignInSettings>
): Promise<void> {
  const email = session.email
  if (!email) return
  // True once the driver has handed over its handle. Until then a browser that
  // goes away is a launch that failed, not a window a person closed. The driver
  // listens for Chrome's exit and for the end of its pipe before it attaches to
  // the page, and when attaching fails it waits for Chrome to be killed before
  // it rejects, so `onBrowserClosed` arrives here ahead of the rejection. Taken
  // as a cancel it would end the login `cancelled`, and the reason the
  // rejection carries ("Chrome opened but no page appeared") would be lost.
  let launched = false
  let goneWhileLaunching = false
  let handle: ClaudeAutoLoginHandle
  try {
    handle = await runAutoLogin({
      loginId: session.loginId,
      authorizeUrl,
      redirectUri,
      email,
      settings,
      onStage: (stage, detail) => {
        if (currentSession !== session || isTerminal(session.state)) return
        session.stage = stage
        session.stageDetail = detail ?? null
        notifyLoginChange(session)
      },
      onBrowserClosed: () => {
        if (session.resolved || isTerminal(session.state)) return
        if (!launched) {
          // Only remembered: the rejection that follows says why the launch failed.
          goneWhileLaunching = true
          return
        }
        // The user closed the window before the redirect: that is a cancel,
        // as it was with the previous driven-browser flow.
        session.autoLogin = null
        cancelSession(session)
      },
      isResolved: () => session.resolved || isTerminal(session.state)
    })
    launched = true
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    failSession(session, `Could not start the automated sign-in: ${message}`)
    return
  }

  // A cancel could have landed while Chrome was launching.
  if (isTerminal(session.state)) {
    handle.close().catch(() => {})
    return
  }
  // The driver handed over a handle for a browser that is already gone. Nothing
  // would report that again, and the login would sit in `waiting` until the
  // 30-minute timeout: it ends here.
  if (goneWhileLaunching) {
    handle.close().catch(() => {})
    failSession(
      session,
      'Could not start the automated sign-in: the browser closed while it was starting'
    )
    return
  }
  session.autoLogin = handle
  log.info('Automated sign-in started', {
    loginId: session.loginId,
    redirectUri,
    codeServerUrl: settings.codeServerUrl
  })
}

/** Listens on the provider's preferred port, falling back to an OS-assigned one when allowed. */
async function startCallbackServer(session: LoginSession, config: ProviderConfig): Promise<Server> {
  const preferred = preferredPortFor(session.provider)
  try {
    return await listen(session, config, preferred)
  } catch (error) {
    if (!isAddressInUse(error)) throw error
    if (!config.allowEphemeralPort) throw new Error(config.portBusyMessage)
    log.info('Preferred callback port busy — using an OS-assigned port', {
      loginId: session.loginId,
      provider: session.provider,
      port: preferred
    })
    return listen(session, config, 0)
  }
}

function isAddressInUse(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'EADDRINUSE'
}

function listen(session: LoginSession, config: ProviderConfig, port: number): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer((req, res) => handleCallbackRequest(session, config, req, res))
    server.once('error', reject)
    server.listen(port, LOOPBACK_HOST, () => {
      server.off('error', reject)
      // A stray error later (e.g. the socket being torn down) must never crash the process.
      server.on('error', (error) => {
        log.warn('Login callback server error', {
          loginId: session.loginId,
          error: error instanceof Error ? error.message : String(error)
        })
      })
      resolve(server)
    })
  })
}

function respondHtml(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'close'
  })
  res.end(html)
}

function handleCallbackRequest(
  session: LoginSession,
  config: ProviderConfig,
  req: IncomingMessage,
  res: ServerResponse
): void {
  let url: URL
  try {
    url = new URL(req.url ?? '/', `http://${LOOPBACK_HOST}`)
  } catch {
    res.writeHead(400).end()
    return
  }
  if (req.method !== 'GET' || url.pathname !== config.callbackPath) {
    res.writeHead(404).end()
    return
  }

  const outcome = extractAndHandle(session, url)
  switch (outcome.kind) {
    case 'captured':
    case 'duplicate':
      respondHtml(res, 200, SIGNED_IN_HTML)
      return
    case 'error':
      respondHtml(
        res,
        200,
        renderPage('Sign-in failed', `${escapeHtml(outcome.message)}. You can close this tab.`)
      )
      return
    case 'ignored':
      respondHtml(
        res,
        400,
        renderPage('Sign-in not completed', 'This sign-in is no longer active. Start again from Hive.')
      )
      return
  }
}

type CaptureOutcome =
  | { kind: 'captured' }
  /** A repeat of an already-captured redirect (e.g. a reloaded tab). */
  | { kind: 'duplicate' }
  | { kind: 'error'; message: string }
  /** Nothing usable, or the session is no longer waiting for a code. */
  | { kind: 'ignored' }

function extractAndHandle(session: LoginSession, url: URL): CaptureOutcome {
  // A callback can still arrive after the session went terminal (e.g. the
  // user cancelled). `resolved` doesn't guard that — a cancel never sets it —
  // so without this check a late callback could set 'exchanging' and complete
  // to 'done' post-cancel.
  if (isTerminal(session.state)) return { kind: 'ignored' }
  if (session.resolved) return { kind: 'duplicate' }

  const errorParam = url.searchParams.get('error')
  if (errorParam) {
    session.resolved = true
    const message = `Provider returned error: ${errorParam}`
    failSession(session, message)
    return { kind: 'error', message }
  }

  const code = url.searchParams.get('code')
  if (!code) return { kind: 'ignored' }

  const state = url.searchParams.get('state')
  session.resolved = true
  void exchange(session, code, state)
  return { kind: 'captured' }
}

async function exchange(session: LoginSession, code: string, state: string | null): Promise<void> {
  session.state = 'exchanging'
  notifyLoginChange(session)

  if (state !== session.pkce.state) {
    failSession(session, 'State mismatch — please retry')
    return
  }

  try {
    const email =
      session.provider === 'anthropic'
        ? await exchangeAndStoreAnthropic(session, code)
        : await exchangeAndStoreOpenAI(session, code)

    if (email === null) return // failSession already called by the store helper

    session.email = email
    await refreshCacheForNewAccount(session.provider, email)

    // A cancel could have landed while the exchange/store/cache-refresh above
    // was in flight — don't clobber the terminal state it already set. The
    // account may already be stored (the code was consumed; that's fine),
    // but only loginCancel gets to decide the final state in that race, and
    // it already tore down the server and scheduled its own GC.
    if (isTerminal(session.state)) return

    session.state = 'done'
    clearActiveTimers(session) // the 30-min timeout no longer applies once we've succeeded
    teardownServer(session)
    // Let the "Signed in" callback page show for a moment, then take the window away.
    closeAutoLogin(session, CLOSE_DELAY_MS)
    scheduleGc(session)
    notifyLoginChange(session)
  } catch (error) {
    failSession(session, error instanceof Error ? error.message : String(error))
  }
}

/** Returns the stored account's email, or null if `failSession` was already called. */
async function exchangeAndStoreAnthropic(
  session: LoginSession,
  code: string
): Promise<string | null> {
  const tokens = await exchangeAnthropicCode(
    code,
    session.pkce.state,
    session.pkce,
    session.redirectUri ?? undefined
  )
  const email = tokens.account?.emailAddress?.toLowerCase()
  if (!email) {
    failSession(session, 'Login succeeded but no account email was returned')
    return null
  }
  const uuid = tokens.account?.uuid ?? ''
  const scopes = tokens.scope?.split(' ') ?? [
    'org:create_api_key',
    'user:profile',
    'user:inference'
  ]
  const blob = JSON.stringify({
    claudeAiOauth: {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: tokens.expiresAt,
      refreshTokenExpiresAt: tokens.refreshTokenExpiresAt,
      scopes
    }
  })
  await withAccountLock(accountLockKey('anthropic', email), async () => {
    const num = await addClaudeAccount(email, uuid, blob)
    // Signing in again as the account that is live right now: the live
    // credentials are the ones in use, and the next switch away copies them
    // back over this account's slot — so the new sign-in has to replace them
    // too, or the old (expired) session keeps being used and then overwrites it.
    if ((await readClaudeLiveEmail()) === email) {
      await switchClaudeAccount(num, email)
    }
  })
  return email
}

async function exchangeAndStoreOpenAI(session: LoginSession, code: string): Promise<string | null> {
  const tokens = await exchangeOpenAICode(code, session.pkce, session.redirectUri ?? undefined)
  const { email } = await addCodexAccount(tokens.idToken, tokens.accessToken, tokens.refreshToken)
  return email
}

/** Best-effort: populating the usage cache never blocks or fails a completed login. */
async function refreshCacheForNewAccount(provider: UsageProvider, email: string): Promise<void> {
  try {
    await listSavedAccounts(provider)
    const savedProvider: SavedUsageProvider = provider
    // The orchestrator upserts rows with lowercased emails — match that here,
    // since the email returned by the account-store helpers isn't guaranteed
    // to be lowercased (e.g. Codex's id_token claim is verbatim).
    const row = getDatabase().getSavedUsageAccountByProviderEmail(
      savedProvider,
      email.toLowerCase()
    )
    if (row) {
      void fetchForSavedAccount(row.id).catch(() => {})
    }
  } catch (error) {
    log.warn('Failed to refresh saved-account cache after login', {
      provider,
      error: error instanceof Error ? error.message : String(error)
    })
  }
}
