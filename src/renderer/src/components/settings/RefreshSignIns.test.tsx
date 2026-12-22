// Settings › Accounts › "Refresh sign-ins": the button of the Claude card with its hours box, and
// the dialog it opens. Covers which accounts are listed for which number of hours, what starts
// ticked, what the server is asked for, what the person is told about its answer, and what
// stands in the way (auto sign-in off, an account the queue already has).
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SignInQueueItem } from '@shared/types/sign-in-queue'
import type { SavedAccountDTO } from '@shared/types/usage'
import { installRpcTestDouble, leaveQuietRpcClient } from '@/lib/rpc-test-double'
import { useAccountStore } from '@/stores/useAccountStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { resetSignInQueueStoreForTests, useSignInQueueStore } from '@/stores/useSignInQueueStore'
import { useUsageStore } from '@/stores/useUsageStore'
import { RefreshSignInsControl } from './RefreshSignIns'

const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn()
}))
vi.mock('@/lib/toast', () => ({ toast: toastMock }))

const HOUR_MS = 60 * 60 * 1000

const account = (id: string, overrides: Partial<SavedAccountDTO> = {}): SavedAccountDTO => ({
  id,
  provider: 'anthropic',
  email: `${id}@example.com`,
  last_usage: null,
  last_fetched_at: null,
  status: 'ok',
  last_error: null,
  created_at: '2026-01-01T00:00:00.000Z',
  plan: null,
  ...overrides
})

/** A sign-in with that many hours left, and a few minutes so that the test cannot outrun it. */
const endsIn = (hours: number): number => Date.now() + hours * HOUR_MS + 5 * 60_000

const queueItem = (overrides: Partial<SignInQueueItem> = {}): SignInQueueItem => ({
  id: 'i1',
  email: 'in-30h@example.com',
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

const showAccounts = (accounts: SavedAccountDTO[]): void => {
  useUsageStore.setState({ savedAccounts: { anthropic: accounts, openai: [] } })
}

const showQueue = (items: SignInQueueItem[]): void => {
  useSignInQueueStore.setState({
    snapshot: {
      epoch: 'run-1',
      revision: 1,
      available: true,
      unavailableReason: null,
      waitingForLocalSignIn: false,
      items
    }
  })
}

const queuedAnswer = (emails: string[]): unknown => ({
  accepted: true,
  results: emails.map((email, index) => ({ email, outcome: 'queued', position: index + 1 }))
})

const tickOf = (email: string): HTMLElement =>
  screen.getByRole('checkbox', { name: `Refresh the sign-in of ${email}` })

const listedEmails = (): string[] =>
  within(screen.getByTestId('refresh-sign-ins-list'))
    .getAllByRole('checkbox')
    .map((box) => (box.getAttribute('aria-label') ?? '').replace('Refresh the sign-in of ', ''))

describe('Refresh sign-ins', () => {
  let request: ReturnType<typeof vi.fn>
  let user: ReturnType<typeof userEvent.setup>

  const open = async (): Promise<void> => {
    await user.click(screen.getByTestId('refresh-sign-ins-open'))
  }

  const addCalls = (): unknown[][] =>
    request.mock.calls.filter(([method]) => method === 'accountOps.signInQueueAdd')

  beforeEach(() => {
    user = userEvent.setup()
    request = vi.fn(async (method: string, params: { emails?: string[] }) =>
      method === 'accountOps.signInQueueAdd' ? queuedAnswer(params.emails ?? []) : null
    )
    installRpcTestDouble({ request })
    resetSignInQueueStoreForTests()
    useAccountStore.setState({ anthropicEmail: 'in-30h@example.com', openaiEmail: null })
    useSettingsStore.setState({
      refreshSignInsThresholdHours: 48,
      autoSignIn: {
        enabled: true,
        codeServerUrl: 'http://codes.test:3000',
        apiToken: '',
        codeTimeoutSeconds: 90
      }
    })
    showAccounts([
      account('far', { session_expires_at: endsIn(20 * 24) }),
      account('in-30h', { session_expires_at: endsIn(30), plan: 'Max' }),
      account('unknown'),
      account('in-5h', { session_expires_at: endsIn(5) }),
      account('expired', { status: 'stale' })
    ])
  })

  afterEach(() => {
    cleanup()
    resetSignInQueueStoreForTests()
    leaveQuietRpcClient()
    vi.clearAllMocks()
  })

  it('counts the accounts under 48 hours on the button, 48 being where the box starts', () => {
    render(<RefreshSignInsControl />)

    expect((screen.getByTestId('refresh-sign-ins-hours') as HTMLInputElement).value).toBe('48')
    expect(screen.getByTestId('refresh-sign-ins-count').textContent).toBe('3')
    expect(screen.queryByTestId('refresh-sign-ins-dialog')).toBeNull()
  })

  it('lists those accounts soonest first, all ticked, and signs in to them again in that order', async () => {
    render(<RefreshSignInsControl />)
    await open()

    const dialog = screen.getByTestId('refresh-sign-ins-dialog')
    expect(within(dialog).getByText(/ends in less than 48 hours/)).toBeTruthy()
    expect(listedEmails()).toEqual([
      'expired@example.com',
      'in-5h@example.com',
      'in-30h@example.com'
    ])
    for (const email of listedEmails()) {
      expect(tickOf(email).getAttribute('aria-checked'), email).toBe('true')
    }
    expect(screen.getByTestId('refresh-sign-ins-left-expired').textContent).toBe('Expired')
    expect(screen.getByTestId('refresh-sign-ins-left-in-5h').textContent).toBe('Session ends in 5h')
    expect(screen.getByTestId('refresh-sign-ins-left-in-30h').textContent).toBe(
      'Session ends in 1d'
    )
    // The account in use is marked, as in the list of the card
    const active = within(screen.getByTestId('refresh-sign-ins-account-in-30h'))
    expect(active.getByText('Active')).toBeTruthy()
    expect(active.getByText('Max')).toBeTruthy()

    const submit = screen.getByTestId('refresh-sign-ins-submit')
    expect(submit.textContent).toBe('Refresh 3 sign-ins')
    await user.click(submit)

    expect(addCalls()).toEqual([
      [
        'accountOps.signInQueueAdd',
        { emails: ['expired@example.com', 'in-5h@example.com', 'in-30h@example.com'] }
      ]
    ])
    expect(toastMock.success).toHaveBeenCalledWith(
      'Signing in again to 3 Claude accounts, one at a time'
    )
    expect(toastMock.error).not.toHaveBeenCalled()
    // The sign-ins go on in the queue of the card: the dialog is done
    expect(screen.queryByTestId('refresh-sign-ins-dialog')).toBeNull()
  })

  it('signs in only to the accounts left ticked', async () => {
    render(<RefreshSignInsControl />)
    await open()

    await user.click(tickOf('expired@example.com'))
    // The row is one target with its checkbox
    await user.click(screen.getByText('in-30h@example.com'))
    expect(tickOf('expired@example.com').getAttribute('aria-checked')).toBe('false')
    expect(tickOf('in-30h@example.com').getAttribute('aria-checked')).toBe('false')
    const submit = screen.getByTestId('refresh-sign-ins-submit')
    expect(submit.textContent).toBe('Refresh sign-in')

    await user.click(submit)
    expect(addCalls()).toEqual([['accountOps.signInQueueAdd', { emails: ['in-5h@example.com'] }]])
    expect(toastMock.success).toHaveBeenCalledWith('Signing in again to in-5h@example.com')
  })

  it('asks for nothing while no account is ticked, or when the dialog is cancelled', async () => {
    render(<RefreshSignInsControl />)
    await open()

    for (const email of listedEmails()) await user.click(tickOf(email))
    const submit = screen.getByTestId('refresh-sign-ins-submit') as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    await user.click(submit)
    await user.click(screen.getByTestId('refresh-sign-ins-close'))

    expect(screen.queryByTestId('refresh-sign-ins-dialog')).toBeNull()
    expect(addCalls()).toEqual([])
  })

  it('lists by the number of hours in the box, and keeps that number', async () => {
    render(<RefreshSignInsControl />)
    const hours = screen.getByTestId('refresh-sign-ins-hours') as HTMLInputElement

    await user.clear(hours)
    await user.type(hours, '6')
    // What is typed counts at once
    expect(screen.getByTestId('refresh-sign-ins-count').textContent).toBe('2')
    await open()
    expect(useSettingsStore.getState().refreshSignInsThresholdHours).toBe(6)
    expect(
      within(screen.getByTestId('refresh-sign-ins-dialog')).getByText(/less than 6 hours/)
    ).toBeTruthy()
    expect(listedEmails()).toEqual(['expired@example.com', 'in-5h@example.com'])
    await user.click(screen.getByTestId('refresh-sign-ins-close'))

    // 30 days takes in every account whose end is known
    await user.clear(hours)
    await user.type(hours, '720')
    fireEvent.blur(hours)
    expect(useSettingsStore.getState().refreshSignInsThresholdHours).toBe(720)
    expect(screen.getByTestId('refresh-sign-ins-count').textContent).toBe('4')
  })

  it('goes back to the saved number of hours when the box is left with something else in it', async () => {
    render(<RefreshSignInsControl />)
    const hours = screen.getByTestId('refresh-sign-ins-hours') as HTMLInputElement

    for (const typed of ['0', '721', '-3', '1.5']) {
      await user.clear(hours)
      await user.type(hours, typed)
      fireEvent.blur(hours)
      expect(hours.value, typed).toBe('48')
      expect(useSettingsStore.getState().refreshSignInsThresholdHours, typed).toBe(48)
    }
    await user.clear(hours)
    fireEvent.blur(hours)
    expect(hours.value).toBe('48')
    expect(screen.getByTestId('refresh-sign-ins-count').textContent).toBe('3')
  })

  it('takes the number of hours the settings hold, and the default for one they cannot hold', () => {
    useSettingsStore.setState({ refreshSignInsThresholdHours: 6 })
    render(<RefreshSignInsControl />)
    const hours = screen.getByTestId('refresh-sign-ins-hours') as HTMLInputElement
    expect(hours.value).toBe('6')

    // A blob from before the setting, or one edited by hand
    act(() => {
      useSettingsStore.setState({
        refreshSignInsThresholdHours: undefined as unknown as number
      })
    })
    expect(hours.value).toBe('48')
  })

  it('says so when no sign-in ends that soon', async () => {
    showAccounts([account('far', { session_expires_at: endsIn(20 * 24) }), account('unknown')])
    render(<RefreshSignInsControl />)

    expect(screen.queryByTestId('refresh-sign-ins-count')).toBeNull()
    await open()
    expect(screen.getByTestId('refresh-sign-ins-empty').textContent).toBe(
      'No Claude account has a sign-in that ends in less than 48 hours.'
    )
    expect((screen.getByTestId('refresh-sign-ins-submit') as HTMLButtonElement).disabled).toBe(true)
  })

  it('starts nothing while auto sign-in is off, and says where to turn it on', async () => {
    useSettingsStore.setState({
      autoSignIn: { enabled: false, codeServerUrl: '', apiToken: '', codeTimeoutSeconds: 90 }
    })
    render(<RefreshSignInsControl />)
    await open()

    expect(listedEmails()).toHaveLength(3)
    expect(screen.getByTestId('refresh-sign-ins-blocked').textContent).toBe(
      'Auto sign-in is off. Turn it on in the Claude card of this page to refresh sign-ins.'
    )
    const submit = screen.getByTestId('refresh-sign-ins-submit') as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    await user.click(submit)
    expect(addCalls()).toEqual([])
  })

  it('does not ask twice for an account the queue already has', async () => {
    showQueue([
      queueItem({ state: 'running', stage: 'waiting-for-code' }),
      queueItem({ id: 'i2', email: 'in-5h@example.com' }),
      // One that has ended can be asked for again
      queueItem({ id: 'i0', email: 'expired@example.com', state: 'failed', error: 'No code' })
    ])
    render(<RefreshSignInsControl />)
    await open()

    expect(screen.getByTestId('refresh-sign-ins-waiting-in-30h').textContent).toBe('Signing in…')
    expect(screen.getByTestId('refresh-sign-ins-waiting-in-5h').textContent).toBe(
      'In the sign-in queue'
    )
    expect(screen.queryByTestId('refresh-sign-ins-waiting-expired')).toBeNull()
    for (const email of ['in-30h@example.com', 'in-5h@example.com']) {
      const tick = tickOf(email) as HTMLButtonElement
      expect(tick.disabled, email).toBe(true)
      expect(tick.getAttribute('aria-checked'), email).toBe('false')
    }

    const submit = screen.getByTestId('refresh-sign-ins-submit')
    expect(submit.textContent).toBe('Refresh sign-in')
    await user.click(submit)
    expect(addCalls()).toEqual([['accountOps.signInQueueAdd', { emails: ['expired@example.com'] }]])
  })

  it('leaves an account that is on hold at Anthropic unticked, and says why', async () => {
    showAccounts([
      account('held', {
        status: 'stale',
        last_error: 'Token refresh failed: {"error_description": "account_on_hold"}'
      }),
      account('in-5h', { session_expires_at: endsIn(5) })
    ])
    render(<RefreshSignInsControl />)
    await open()

    expect(tickOf('held@example.com').getAttribute('aria-checked')).toBe('false')
    expect(tickOf('in-5h@example.com').getAttribute('aria-checked')).toBe('true')
    expect(
      within(screen.getByTestId('refresh-sign-ins-account-held')).getByText(
        /signing in again will not help/
      )
    ).toBeTruthy()
    // It can still be ticked: the person may know that the hold is over
    await user.click(tickOf('held@example.com'))
    await user.click(screen.getByTestId('refresh-sign-ins-submit'))
    expect(addCalls()).toEqual([
      ['accountOps.signInQueueAdd', { emails: ['held@example.com', 'in-5h@example.com'] }]
    ])
  })

  it('says why when no sign-ins can be taken, and keeps the dialog', async () => {
    request.mockImplementation(async (method: string) =>
      method === 'accountOps.signInQueueAdd'
        ? { accepted: false, reason: 'auto-sign-in-off' }
        : null
    )
    render(<RefreshSignInsControl />)
    await open()
    await user.click(screen.getByTestId('refresh-sign-ins-submit'))

    expect(toastMock.error).toHaveBeenCalledWith('Auto sign-in is off')
    expect(toastMock.success).not.toHaveBeenCalled()
    expect(screen.getByTestId('refresh-sign-ins-dialog')).toBeTruthy()
    expect(tickOf('in-5h@example.com').getAttribute('aria-checked')).toBe('true')
  })

  it('says which accounts did not fit in the queue, and keeps the dialog for them', async () => {
    request.mockImplementation(async (method: string) =>
      method === 'accountOps.signInQueueAdd'
        ? {
            accepted: true,
            results: [
              { email: 'expired@example.com', outcome: 'queued', position: 20 },
              { email: 'in-5h@example.com', outcome: 'rejected', reason: 'queue-full' },
              { email: 'in-30h@example.com', outcome: 'rejected', reason: 'queue-full' }
            ]
          }
        : null
    )
    render(<RefreshSignInsControl />)
    await open()
    await user.click(screen.getByTestId('refresh-sign-ins-submit'))

    expect(toastMock.success).toHaveBeenCalledWith('Signing in again to expired@example.com')
    expect(toastMock.error).toHaveBeenCalledWith(
      '2 accounts were not started: the sign-in queue is full. Refresh them when the queue has room.'
    )
    expect(screen.getByTestId('refresh-sign-ins-dialog')).toBeTruthy()
  })

  it('says so when the request fails or is not answered as expected', async () => {
    request.mockRejectedValueOnce(new Error('socket closed'))
    render(<RefreshSignInsControl />)
    await open()
    await user.click(screen.getByTestId('refresh-sign-ins-submit'))
    expect(toastMock.error).toHaveBeenLastCalledWith('Could not start the sign-ins: socket closed')

    // A server from before the method answers nothing that reads as an answer
    request.mockResolvedValueOnce(null)
    await user.click(screen.getByTestId('refresh-sign-ins-submit'))
    expect(toastMock.error).toHaveBeenLastCalledWith(
      'Could not start the sign-ins: no answer to the request'
    )
    expect(toastMock.success).not.toHaveBeenCalled()
    expect(screen.getByTestId('refresh-sign-ins-dialog')).toBeTruthy()
  })
})
