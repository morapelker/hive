// The usage popover's "Sign in again" waits while the sign-in queue signs in to an account, as
// the buttons in Settings › Accounts do. There is one sign-in slot for the whole app, so a
// sign-in started meanwhile would only be refused.
//
// In a file of its own: opening the popover is slow in jsdom.
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SignInQueueItem, SignInQueueSnapshot } from '@shared/types/sign-in-queue'
import type { SavedAccountDTO } from '@shared/types/usage'
import { TooltipProvider } from '@/components/ui/tooltip'
import { installRpcTestDouble, leaveQuietRpcClient } from '@/lib/rpc-test-double'
import { useAccountStore } from '@/stores/useAccountStore'
import { useLoginStore } from '@/stores/useLoginStore'
import { resetSignInQueueStoreForTests, useSignInQueueStore } from '@/stores/useSignInQueueStore'
import { useUsageStore } from '@/stores/useUsageStore'
import { ProviderUsageBlock } from './UsageIndicator'

const initialUsage = useUsageStore.getState()
const initialAccounts = useAccountStore.getState()

const saved = (overrides: Partial<SavedAccountDTO>): SavedAccountDTO => ({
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

const queueItem = (overrides: Partial<SignInQueueItem> = {}): SignInQueueItem => ({
  id: 'i1',
  email: 'sent@example.com',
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

const showQueue = (revision: number, items: SignInQueueItem[]): void => {
  const snapshot: SignInQueueSnapshot = {
    epoch: 'run-1',
    revision,
    available: true,
    unavailableReason: null,
    waitingForLocalSignIn: false,
    items
  }
  act(() => useSignInQueueStore.setState({ snapshot }))
}

describe("the usage popover's Sign in again and the sign-in queue", () => {
  let request: ReturnType<typeof vi.fn>

  const openPopover = async (): Promise<ReturnType<typeof userEvent.setup>> => {
    const user = userEvent.setup()
    render(
      <TooltipProvider>
        <ProviderUsageBlock
          provider="anthropic"
          isExplicitlySelected
          toggleProviders={['anthropic']}
        />
      </TooltipProvider>
    )
    await user.hover(screen.getByTestId('usage-trigger-anthropic'))
    await screen.findByText('Claude API Usage')
    return user
  }
  const signInAgain = (): HTMLButtonElement =>
    screen.getByRole('button', {
      name: 'Sign in again as expired@example.com'
    }) as HTMLButtonElement

  beforeEach(() => {
    request = vi.fn(async (method: string) =>
      method === 'accountOps.loginStart' ? { loginId: 'login-1' } : null
    )
    installRpcTestDouble({ request })
    resetSignInQueueStoreForTests()
    useLoginStore.setState({ activeLogin: null })
    useAccountStore.setState({ anthropicEmail: 'active@example.com', openaiEmail: null })
    useUsageStore.setState({
      savedAccounts: {
        anthropic: [
          saved({ id: 'acc-active', email: 'active@example.com' }),
          saved({ id: 'acc-expired', email: 'expired@example.com', status: 'stale' })
        ],
        openai: []
      },
      loadSavedAccounts: vi.fn(async () => {})
    })
  })

  afterEach(async () => {
    // Unmount first: the popover follows these stores
    cleanup()
    await act(async () => {
      await useLoginStore.getState().cancelLogin()
    })
    resetSignInQueueStoreForTests()
    useUsageStore.setState(initialUsage, true)
    useAccountStore.setState(initialAccounts, true)
    leaveQuietRpcClient()
    vi.clearAllMocks()
  })

  it('waits while a queued sign-in runs, and is offered again when that one has ended', async () => {
    showQueue(1, [queueItem({ state: 'running', stage: 'waiting-for-code' })])
    const user = await openPopover()

    expect(signInAgain()).toBeDisabled()
    await user.click(signInAgain())
    expect(request).not.toHaveBeenCalledWith('accountOps.loginStart', expect.anything())

    showQueue(2, [queueItem({ state: 'done', signedInEmail: 'sent@example.com' })])
    expect(signInAgain()).toBeEnabled()
    await user.click(signInAgain())
    expect(request).toHaveBeenCalledWith('accountOps.loginStart', {
      provider: 'anthropic',
      email: 'expired@example.com'
    })
  })

  it('is offered while queued accounts only wait, and waits for a sign-in started here as before', async () => {
    await openPopover()
    // The queue is empty
    expect(signInAgain()).toBeEnabled()

    // The gap between two queued accounts is how a sign-in started here gets in
    showQueue(1, [
      queueItem({ id: 'i0', state: 'done', signedInEmail: 'sent@example.com' }),
      queueItem({ id: 'i1', email: 'next@example.com' })
    ])
    expect(signInAgain()).toBeEnabled()

    act(() =>
      useLoginStore.setState({
        activeLogin: {
          loginId: 'login-0',
          provider: 'anthropic',
          email: null,
          state: 'waiting',
          error: null,
          stage: null,
          stageDetail: null
        }
      })
    )
    expect(signInAgain()).toBeDisabled()
    // Not a sign-in the store polls or the server knows of: nothing to cancel afterwards
    act(() => useLoginStore.setState({ activeLogin: null }))
    expect(signInAgain()).toBeEnabled()
  })
})
