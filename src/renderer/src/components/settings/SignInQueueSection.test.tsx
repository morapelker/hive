// The sign-in queue as Settings › Accounts lists it. Covers what each state reads as (with the
// reasons in the words the queue gives), the limit said under an account that needs a person,
// which rows can be cancelled and what Cancel and Cancel all ask the server.
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SignInQueueItem, SignInQueueSnapshot } from '@shared/types/sign-in-queue'
import { installRpcTestDouble, leaveQuietRpcClient } from '@/lib/rpc-test-double'
import { resetSignInQueueStoreForTests, useSignInQueueStore } from '@/stores/useSignInQueueStore'
import { SignInQueueSection } from './SignInQueueSection'

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn()
}))
vi.mock('@/lib/toast', () => ({ toast: toastMock }))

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

const show = (items: SignInQueueItem[], overrides: Partial<SignInQueueSnapshot> = {}): void => {
  useSignInQueueStore.setState({
    snapshot: {
      epoch: 'run-1',
      revision: 1,
      available: true,
      unavailableReason: null,
      waitingForLocalSignIn: false,
      items,
      ...overrides
    }
  })
  render(<SignInQueueSection />)
}

const stateOf = (id: string): HTMLElement => screen.getByTestId(`sign-in-queue-item-state-${id}`)
const hintOf = (id: string): HTMLElement | null =>
  screen.queryByTestId(`sign-in-queue-item-hint-${id}`)

describe('SignInQueueSection', () => {
  let request: ReturnType<typeof vi.fn>

  beforeEach(() => {
    request = vi.fn(async () => null)
    installRpcTestDouble({ request })
    resetSignInQueueStoreForTests()
  })

  afterEach(() => {
    cleanup()
    resetSignInQueueStoreForTests()
    leaveQuietRpcClient()
    vi.clearAllMocks()
  })

  it('renders nothing while the queue is empty', () => {
    const { container } = render(<SignInQueueSection />)
    expect(container).toBeEmptyDOMElement()
    cleanup()

    show([])
    expect(screen.queryByTestId('sign-in-queue')).toBeNull()
  })

  it('heads the list and says what it is', () => {
    show([item()])
    const section = screen.getByTestId('sign-in-queue')
    expect(within(section).getByText('Sign-in queue')).toBeTruthy()
    expect(
      within(section).getByText('The sign-ins you asked to refresh, one at a time.')
    ).toBeTruthy()
  })

  it('numbers a waiting account by its place among the ones that have not ended', () => {
    show([
      item({ id: 'd1', email: 'done@x.com', state: 'done', signedInEmail: 'done@x.com' }),
      item({ id: 'f1', email: 'failed@x.com', state: 'failed', error: 'No code arrived' }),
      item({ id: 'r1', email: 'running@x.com', state: 'running', stage: 'entering-email' }),
      item({ id: 'q1', email: 'next@x.com' }),
      item({ id: 'q2', email: 'later@x.com' })
    ])

    // The one signing in is first in line: the two that wait are second and third
    expect(stateOf('q1')).toHaveTextContent('Waiting · #2')
    expect(stateOf('q2')).toHaveTextContent('Waiting · #3')
  })

  it('says where a running sign-in is, in the words of the sign-in stages', () => {
    show([
      item({ id: 'a', state: 'running', stage: 'opening-browser' }),
      item({ id: 'b', state: 'running', stage: 'entering-email' }),
      item({ id: 'c', state: 'running', stage: 'waiting-for-code' }),
      item({ id: 'd', state: 'running', stage: 'entering-code' }),
      item({ id: 'e', state: 'running', stage: 'authorizing' }),
      item({ id: 'f', state: 'running', stage: 'redirecting' }),
      // Not started on a stage yet, or a stage from a newer build
      item({ id: 'g', state: 'running', stage: null }),
      item({ id: 'h', state: 'running', stage: 'counting-sheep' as never })
    ])

    expect(stateOf('a')).toHaveTextContent('Opening a sign-in window…')
    expect(stateOf('b')).toHaveTextContent('Entering your email…')
    expect(stateOf('c')).toHaveTextContent('Waiting for the sign-in code…')
    expect(stateOf('d')).toHaveTextContent('Entering the sign-in code…')
    expect(stateOf('e')).toHaveTextContent('Authorizing…')
    expect(stateOf('f')).toHaveTextContent('Finishing sign-in…')
    expect(stateOf('g')).toHaveTextContent('Signing in…')
    expect(stateOf('h')).toHaveTextContent('Signing in…')
    expect(stateOf('a').dataset.tone).toBe('muted')
  })

  it('calls for a person, in amber, when the sign-in cannot go on by itself', () => {
    show([
      item({
        id: 'a',
        state: 'running',
        stage: 'needs-human',
        stageDetail: 'Claude asked for a captcha'
      }),
      item({ id: 'b', state: 'running', stage: 'needs-human' })
    ])

    expect(stateOf('a')).toHaveTextContent('Needs a person: Claude asked for a captcha')
    expect(stateOf('a').dataset.tone).toBe('attention')
    expect(stateOf('a').className).toContain('text-amber-500')
    // Without a detail from the driver: what a person can do
    expect(stateOf('b')).toHaveTextContent(
      'Needs a person: finish the sign-in in the Chrome window'
    )
  })

  it('says under an account that needs a person how long the window stays', () => {
    show([
      item({
        id: 'a',
        state: 'running',
        stage: 'needs-human',
        stageDetail: 'SMS verification code required — enter it in the Chrome window'
      }),
      item({ id: 'b', email: 'b@x.com' })
    ])

    // While it runs the window is open, so the instruction for it stands
    expect(stateOf('a').textContent).toBe(
      'Needs a person: SMS verification code required — enter it in the Chrome window'
    )
    const hint = hintOf('a')
    expect(hint?.textContent).toBe('The window closes after about 2 minutes if nobody steps in')
    // A second line, muted: under the standing, inside the same row
    expect(hint?.className).toContain('text-muted-foreground')
    expect(screen.getByTestId('sign-in-queue-item-a')).toContainElement(hint)
    expect(
      stateOf('a').compareDocumentPosition(hint as HTMLElement) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(stateOf('a')).not.toContainElement(hint)
  })

  it('says that limit for an account that needs a person, and for no other', () => {
    show([
      item({ id: 'done', state: 'done', signedInEmail: 'a@x.com' }),
      item({ id: 'failed', state: 'failed', error: 'Nobody stepped in in time: a captcha' }),
      item({ id: 'cancelled', state: 'cancelled' }),
      item({ id: 'needs', state: 'running', stage: 'needs-human' }),
      item({ id: 'opening', state: 'running', stage: 'opening-browser' }),
      item({ id: 'code', state: 'running', stage: 'waiting-for-code' }),
      item({ id: 'starting', state: 'running', stage: null }),
      // A stage of a sign-in that is not running says nothing about a window
      item({ id: 'queued', state: 'queued', stage: 'needs-human' }),
      item({ id: 'waiting' })
    ])

    expect(hintOf('needs')).not.toBeNull()
    expect(screen.getAllByTestId(/^sign-in-queue-item-hint-/)).toHaveLength(1)
    for (const id of ['done', 'failed', 'cancelled', 'opening', 'code', 'starting', 'queued']) {
      expect(hintOf(id), id).toBeNull()
    }
    expect(hintOf('waiting')).toBeNull()
  })

  it('reads well with the reasons the queue gives', () => {
    show([
      // Nobody stepped in within the limit: what was needed, without the instruction for a
      // window that is closed by then
      item({
        id: 'a',
        state: 'failed',
        error: 'Nobody stepped in in time: SMS verification code required'
      }),
      item({ id: 'b', state: 'failed', error: 'The sign-in needs a person and nobody stepped in' }),
      item({ id: 'c', state: 'cancelled', error: 'The sign-in window was closed' }),
      item({ id: 'd', state: 'failed', error: 'Auto sign-in was switched off' })
    ])

    expect(stateOf('a').textContent).toBe(
      'Failed: Nobody stepped in in time: SMS verification code required'
    )
    expect(stateOf('a').dataset.tone).toBe('error')
    expect(stateOf('b').textContent).toBe(
      'Failed: The sign-in needs a person and nobody stepped in'
    )
    expect(stateOf('c').textContent).toBe('Cancelled: The sign-in window was closed')
    expect(stateOf('c').dataset.tone).toBe('muted')
    expect(stateOf('d').textContent).toBe('Failed: Auto sign-in was switched off')
    // None of them runs: nothing is said about a window
    expect(screen.queryAllByTestId(/^sign-in-queue-item-hint-/)).toHaveLength(0)
    expect(screen.queryByText(/Chrome window/)).toBeNull()
  })

  it('says how each ended account ended', () => {
    show([
      item({ id: 'a', state: 'done', signedInEmail: 'a@x.com' }),
      item({ id: 'b', state: 'done', signedInEmail: 'other@x.com' }),
      item({ id: 'c', state: 'done', signedInEmail: null }),
      item({ id: 'd', state: 'failed', error: 'Nobody finished the sign-in in time' }),
      item({ id: 'e', state: 'failed', error: null }),
      item({ id: 'f', state: 'cancelled' }),
      item({ id: 'g', state: 'cancelled', error: 'Auto sign-in was switched off' })
    ])

    expect(stateOf('a').textContent).toBe('Signed in')
    expect(stateOf('a').dataset.tone).toBe('ok')
    // A person stepped in and signed in with another account
    expect(stateOf('b').textContent).toBe('Signed in as other@x.com')
    expect(stateOf('c').textContent).toBe('Signed in')
    expect(stateOf('d').textContent).toBe('Failed: Nobody finished the sign-in in time')
    expect(stateOf('d').dataset.tone).toBe('error')
    expect(stateOf('d').className).toContain('text-destructive')
    expect(stateOf('e').textContent).toBe('Failed')
    expect(stateOf('f').textContent).toBe('Cancelled')
    expect(stateOf('g').textContent).toBe('Cancelled: Auto sign-in was switched off')
  })

  it('offers Cancel for the accounts that wait or run, and not for the ended ones', () => {
    show([
      item({ id: 'd1', email: 'done@x.com', state: 'done' }),
      item({ id: 'f1', email: 'failed@x.com', state: 'failed' }),
      item({ id: 'c1', email: 'cancelled@x.com', state: 'cancelled' }),
      item({ id: 'r1', email: 'running@x.com', state: 'running' }),
      item({ id: 'q1', email: 'queued@x.com' })
    ])

    expect(screen.getByRole('button', { name: 'Cancel sign-in for running@x.com' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Cancel sign-in for queued@x.com' })).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /^Cancel sign-in for / })).toHaveLength(2)
  })

  it('cancels one account by its id', async () => {
    const user = userEvent.setup()
    show([item({ id: 'r1', email: 'running@x.com', state: 'running' }), item({ id: 'q1' })])

    await user.click(screen.getByRole('button', { name: 'Cancel sign-in for a@x.com' }))

    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith('accountOps.signInQueueCancel', { itemId: 'q1' })
  })

  it('offers Cancel all from two accounts on, and cancels them all with one request', async () => {
    const user = userEvent.setup()
    show([item({ id: 'r1', email: 'running@x.com', state: 'running' }), item({ id: 'q1' })])

    await user.click(screen.getByTestId('sign-in-queue-cancel-all'))

    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith('accountOps.signInQueueCancelAll', {})
  })

  it('offers no Cancel all for a single account, or when only ended ones are left', () => {
    show([item({ id: 'd1', state: 'done' }), item({ id: 'f1', state: 'failed' }), item()])
    expect(screen.queryByTestId('sign-in-queue-cancel-all')).toBeNull()
    cleanup()

    show([item({ id: 'd1', state: 'done' }), item({ id: 'c1', state: 'cancelled' })])
    expect(screen.queryByTestId('sign-in-queue-cancel-all')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Cancel/ })).toBeNull()
  })

  it('says when the accounts wait for a sign-in that is already open', () => {
    show([item()], { waitingForLocalSignIn: true })
    expect(screen.getByText('Waiting for the sign-in that is already open to finish')).toBeTruthy()
    cleanup()

    show([item()])
    expect(screen.queryByTestId('sign-in-queue-waiting-local')).toBeNull()
  })

  it('follows the queue as it changes', () => {
    show([item()])
    expect(stateOf('i1')).toHaveTextContent('Waiting · #1')

    // What a change from the server does to the store
    const held = useSignInQueueStore.getState().snapshot!
    act(() => {
      useSignInQueueStore.setState({
        snapshot: {
          ...held,
          revision: 2,
          items: [item({ state: 'running', stage: 'authorizing' })]
        }
      })
    })

    expect(stateOf('i1')).toHaveTextContent('Authorizing…')
    expect(screen.getByRole('button', { name: 'Cancel sign-in for a@x.com' })).toBeTruthy()
  })
})
