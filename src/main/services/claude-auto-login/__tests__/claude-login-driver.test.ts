// @vitest-environment node
import { PassThrough } from 'stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LoginStage } from '@shared/types/usage'
import { PAGE_PROBE_EXPRESSION, type PageProbe } from '../page-scripts'

const mocks = vi.hoisted(() => ({ launchChrome: vi.fn() }))

vi.mock('../../logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() })
}))

vi.mock('../chrome-launcher', () => ({ launchChrome: mocks.launchChrome }))

const REDIRECT_URI = 'http://localhost:54545/callback'
const CONSENT_URL = 'https://claude.ai/oauth/authorize?x=1'
const SESSION_ID = 'session-1'

interface FakeChrome {
  /** What the page probe answers from now on; null = mid-navigation. */
  setProbe: (probe: PageProbe | null) => void
  /** The page navigates to the loopback callback. */
  navigateToCallback: () => void
  /** Where the Authorize button sits from now on. */
  setButton: (point: { x: number; y: number }) => void
  /** Every trusted pointer move the driver sent, with its `Date.now()`. */
  moves: MouseEvent[]
  /** Every trusted mouse press the driver sent, with its `Date.now()`. */
  presses: MouseEvent[]
}

interface MouseEvent {
  at: number
  x: number
  y: number
}

const BUTTON = { x: 240, y: 300 }

/** A Chrome that answers the CDP calls the driver makes, over the same NUL-framed pipes. */
function fakeChrome(): FakeChrome {
  const toChrome = new PassThrough()
  const fromChrome = new PassThrough()
  const moves: MouseEvent[] = []
  const presses: MouseEvent[] = []
  let probe: PageProbe | null = null
  let button = BUTTON
  let buffer = ''

  const emit = (message: Record<string, unknown>): void => {
    fromChrome.write(JSON.stringify(message) + '\0')
  }
  const navigateToCallback = (): void =>
    emit({
      method: 'Page.frameNavigated',
      sessionId: SESSION_ID,
      params: { frame: { url: `${REDIRECT_URI}?code=abc` } }
    })

  const answer = (request: {
    method: string
    params: { expression?: string; type?: string; x?: number; y?: number }
  }): unknown => {
    switch (request.method) {
      case 'Target.getTargets':
        return { targetInfos: [{ targetId: 'target-1', type: 'page', url: CONSENT_URL }] }
      case 'Target.attachToTarget':
        return { sessionId: SESSION_ID }
      case 'Runtime.evaluate': {
        if (request.params.expression === PAGE_PROBE_EXPRESSION) return { result: { value: probe } }
        // Anything else here is the lookup of the Authorize button.
        const armed = probe?.kind === 'consent' && probe.enabled === true
        const there = probe?.kind === 'consent'
        return { result: { value: there ? { ...button, disabled: !armed } : null } }
      }
      case 'Input.dispatchMouseEvent': {
        const event = { at: Date.now(), x: request.params.x ?? -1, y: request.params.y ?? -1 }
        if (request.params.type === 'mouseMoved') moves.push(event)
        if (request.params.type === 'mousePressed') presses.push(event)
        if (request.params.type === 'mouseReleased') navigateToCallback()
        return {}
      }
      default:
        return {}
    }
  }

  toChrome.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8')
    let end = buffer.indexOf('\0')
    while (end !== -1) {
      const request = JSON.parse(buffer.slice(0, end))
      buffer = buffer.slice(end + 1)
      emit({ id: request.id, sessionId: request.sessionId, result: answer(request) })
      end = buffer.indexOf('\0')
    }
  })

  mocks.launchChrome.mockResolvedValue({
    process: {},
    cdpWrite: toChrome,
    cdpRead: fromChrome,
    userDataDir: '/tmp/profile-test',
    exited: new Promise<void>(() => {}),
    kill: async () => {}
  })

  return {
    setProbe: (next) => {
      probe = next
    },
    navigateToCallback,
    setButton: (point) => {
      button = point
    },
    moves,
    presses
  }
}

const consent = (enabled: boolean): PageProbe => ({
  kind: 'consent',
  url: CONSENT_URL,
  title: 'Authorize',
  enabled
})

async function startDriver(): Promise<{
  stages: Array<[LoginStage, string | null]>
  finished: Promise<void>
  onBrowserClosed: ReturnType<typeof vi.fn>
}> {
  const { runClaudeAutoLogin } = await import('../claude-login-driver')
  const stages: Array<[LoginStage, string | null]> = []
  const onBrowserClosed = vi.fn()
  const handle = await runClaudeAutoLogin({
    loginId: 'login-1',
    authorizeUrl: CONSENT_URL,
    redirectUri: REDIRECT_URI,
    email: 'someone@example.com',
    settings: {
      enabled: true,
      codeServerUrl: 'http://code-server.invalid',
      apiToken: '',
      codeTimeoutSeconds: 60
    },
    onStage: (stage, detail) => stages.push([stage, detail ?? null]),
    onBrowserClosed,
    isResolved: () => false
  })
  return { stages, finished: handle.finished, onBrowserClosed }
}

/** The moves that ended on the button, i.e. the moments the pointer came to rest on it. */
const arrivals = (chrome: FakeChrome, point = BUTTON): MouseEvent[] =>
  chrome.moves.filter((move) => move.x === point.x && move.y === point.y)

describe('claude login driver: the consent page', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.resetModules()
    mocks.launchChrome.mockReset()
  })

  it('hovers Authorize 2 seconds after it becomes clickable and presses it a second later', async () => {
    const chrome = fakeChrome()
    chrome.setProbe(consent(false))
    const { stages, finished } = await startDriver()

    // Not armed yet: however long that takes, the pointer stays away.
    await vi.advanceTimersByTimeAsync(3_000)
    expect(chrome.moves).toEqual([])
    expect(chrome.presses).toEqual([])
    expect(stages.at(-1)).toEqual(['authorizing', null])

    chrome.setProbe(consent(true))
    const armedAt = Date.now()
    await vi.advanceTimersByTimeAsync(1_900)
    expect(chrome.moves).toEqual([])

    // The pointer travels to the button and rests on it, without pressing.
    await vi.advanceTimersByTimeAsync(800)
    const [hover] = arrivals(chrome)
    expect(hover.at - armedAt).toBeGreaterThanOrEqual(2_000)
    expect(chrome.moves.length).toBeGreaterThan(1)
    expect(chrome.moves.indexOf(hover)).toBe(chrome.moves.length - 1)
    expect(chrome.presses).toEqual([])

    await vi.advanceTimersByTimeAsync(1_200)
    expect(chrome.presses).toHaveLength(1)
    expect(chrome.presses[0]).toMatchObject(BUTTON)
    expect(chrome.presses[0].at - hover.at).toBeGreaterThanOrEqual(1_000)

    await vi.advanceTimersByTimeAsync(1_000)
    await finished
    expect(stages.map(([stage]) => stage)).not.toContain('needs-human')
  })

  it('does not hover or press when the page moves on during the wait', async () => {
    const chrome = fakeChrome()
    chrome.setProbe(consent(true))
    const { stages, finished, onBrowserClosed } = await startDriver()

    // The user presses Authorize themselves one second into the wait.
    await vi.advanceTimersByTimeAsync(1_000)
    chrome.setProbe(null)
    chrome.navigateToCallback()

    await vi.advanceTimersByTimeAsync(5_000)
    await finished
    expect(chrome.moves).toEqual([])
    expect(chrome.presses).toEqual([])
    expect(stages.map(([stage]) => stage)).not.toContain('needs-human')
    expect(onBrowserClosed).not.toHaveBeenCalled()
  })

  it('does not press when the page moves on while the pointer rests on Authorize', async () => {
    const chrome = fakeChrome()
    chrome.setProbe(consent(true))
    const { stages, finished, onBrowserClosed } = await startDriver()

    await vi.advanceTimersByTimeAsync(2_700)
    expect(arrivals(chrome)).toHaveLength(1)
    chrome.setProbe(null)
    chrome.navigateToCallback()

    await vi.advanceTimersByTimeAsync(5_000)
    await finished
    expect(chrome.presses).toEqual([])
    expect(stages.map(([stage]) => stage)).not.toContain('needs-human')
    expect(onBrowserClosed).not.toHaveBeenCalled()
  })

  it('waits for Authorize to be clickable again when it is disabled during the wait', async () => {
    const chrome = fakeChrome()
    chrome.setProbe(consent(true))
    await startDriver()

    await vi.advanceTimersByTimeAsync(1_000)
    chrome.setProbe(consent(false))
    await vi.advanceTimersByTimeAsync(4_000)
    expect(chrome.moves).toEqual([])
    expect(chrome.presses).toEqual([])

    // Back again: it is hovered first, and pressed only after the pointer has rested on it.
    chrome.setProbe(consent(true))
    await vi.advanceTimersByTimeAsync(700)
    const [hover] = arrivals(chrome)
    expect(hover).toBeDefined()
    expect(chrome.presses).toEqual([])

    await vi.advanceTimersByTimeAsync(1_200)
    expect(chrome.presses).toHaveLength(1)
    expect(chrome.presses[0].at - hover.at).toBeGreaterThanOrEqual(1_000)
  })

  it('hovers again instead of pressing when Authorize is disabled while the pointer rests on it', async () => {
    const chrome = fakeChrome()
    chrome.setProbe(consent(true))
    await startDriver()

    await vi.advanceTimersByTimeAsync(2_700)
    expect(arrivals(chrome)).toHaveLength(1)
    chrome.setProbe(consent(false))
    await vi.advanceTimersByTimeAsync(3_000)
    expect(chrome.presses).toEqual([])

    chrome.setProbe(consent(true))
    await vi.advanceTimersByTimeAsync(700)
    const hovers = arrivals(chrome)
    expect(hovers).toHaveLength(2)
    expect(chrome.presses).toEqual([])

    await vi.advanceTimersByTimeAsync(1_200)
    expect(chrome.presses).toHaveLength(1)
    expect(chrome.presses[0].at - hovers[1].at).toBeGreaterThanOrEqual(1_000)
  })

  it('follows Authorize and hovers it afresh when it moves while the pointer rests on it', async () => {
    const chrome = fakeChrome()
    chrome.setProbe(consent(true))
    await startDriver()

    await vi.advanceTimersByTimeAsync(2_700)
    expect(arrivals(chrome)).toHaveLength(1)
    const moved = { x: BUTTON.x, y: BUTTON.y + 140 }
    chrome.setButton(moved)

    // The first rest is over, but the button is no longer under the pointer.
    await vi.advanceTimersByTimeAsync(1_100)
    const [hover] = arrivals(chrome, moved)
    expect(hover).toBeDefined()
    expect(chrome.presses).toEqual([])

    await vi.advanceTimersByTimeAsync(1_500)
    expect(chrome.presses).toHaveLength(1)
    expect(chrome.presses[0]).toMatchObject(moved)
    expect(chrome.presses[0].at - hover.at).toBeGreaterThanOrEqual(1_000)
  })
})
