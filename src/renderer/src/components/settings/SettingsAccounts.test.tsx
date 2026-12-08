import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resetRendererRpcClientForTests, setRendererRpcClient } from '@/api/rpc-client'
import { useUsageStore } from '@/stores/useUsageStore'
import { useAccountStore } from '@/stores/useAccountStore'
import { useLoginStore } from '@/stores/useLoginStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useAccountScheduleStore } from '@/stores/useAccountScheduleStore'
import { resetSignInQueueStoreForTests, useSignInQueueStore } from '@/stores/useSignInQueueStore'
import type { SignInQueueItem } from '@shared/types/sign-in-queue'
import { DEFAULT_AUTO_SIGN_IN_SETTINGS } from '@shared/types/settings'
import { SettingsAccounts } from './SettingsAccounts'
import type { SavedAccountDTO } from '@shared/types/usage'

vi.mock('@/lib/toast', () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn()
  }
}))

const platform = vi.hoisted(() => ({ mac: true }))
vi.mock('@/lib/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/platform')>()),
  isMac: () => platform.mac
}))

const anthropicAccounts: SavedAccountDTO[] = [
  {
    id: 'acc-active',
    provider: 'anthropic',
    email: 'active@example.com',
    last_usage: null,
    last_fetched_at: null,
    status: 'ok',
    last_error: null,
    created_at: '2026-01-01T00:00:00.000Z',
    plan: 'Max'
  },
  {
    id: 'acc-expired',
    provider: 'anthropic',
    email: 'expired@example.com',
    last_usage: null,
    last_fetched_at: null,
    status: 'stale',
    last_error: null,
    created_at: '2026-01-01T00:00:00.000Z',
    plan: null
  }
]

const showQueue = (item: Partial<SignInQueueItem>): void => {
  useSignInQueueStore.setState({
    snapshot: {
      epoch: 'run-1',
      revision: 1,
      available: true,
      unavailableReason: null,
      waitingForLocalSignIn: false,
      items: [
        {
          id: 'i1',
          email: 'queued@example.com',
          state: 'queued',
          queuedAt: 1_000,
          startedAt: null,
          endedAt: null,
          stage: null,
          stageDetail: null,
          error: null,
          signedInEmail: null,
          ...item
        }
      ]
    }
  })
}

// Render and flush the mount effect's async loadSavedAccounts/fetchEmail so
// their state updates land inside act().
async function renderSettingsAccounts(): Promise<void> {
  render(<SettingsAccounts />)
  await act(async () => {})
}

describe('SettingsAccounts', () => {
  let request: ReturnType<typeof vi.fn>

  beforeEach(() => {
    request = vi.fn(async (method: string) => {
      if (method === 'accountOps.listSaved') return anthropicAccounts
      if (method === 'accountOps.getClaudeEmail') return 'active@example.com'
      if (method === 'accountOps.getOpenAIEmail') return null
      if (method === 'accountOps.removeSaved') return true
      return null
    })
    setRendererRpcClient({ request, subscribe: vi.fn() })

    useUsageStore.setState({
      savedAccounts: { anthropic: anthropicAccounts, openai: [] },
      savedAccountLoadErrors: { anthropic: null, openai: null },
      refreshingAccountIds: new Set<string>(),
      removingAccountIds: new Set<string>(),
      switchingAccountIds: new Set<string>()
    } as Partial<ReturnType<typeof useUsageStore.getState>>)
    useAccountStore.setState({ anthropicEmail: 'active@example.com', openaiEmail: null })
    useLoginStore.setState({ activeLogin: null })
    useAccountScheduleStore.setState({ autoSwitchExcluded: {} })
    platform.mac = true
    resetSignInQueueStoreForTests()
  })

  afterEach(() => {
    cleanup()
    resetRendererRpcClientForTests()
  })

  it('renders account rows with Active, plan, and Expired badges', async () => {
    await renderSettingsAccounts()

    expect(screen.getByText('active@example.com')).not.toBeNull()
    expect(screen.getByText('expired@example.com')).not.toBeNull()
    expect(screen.getByText('Active')).not.toBeNull()
    expect(screen.getByText('Max')).not.toBeNull()
    expect(screen.getByText('Expired')).not.toBeNull()
  })

  it('offers Refresh sign-ins in the Claude card, with the accounts that are due counted', async () => {
    await renderSettingsAccounts()

    expect(screen.getAllByTestId('refresh-sign-ins')).toHaveLength(1)
    const control = screen.getByTestId('refresh-sign-ins')
    // The expired account is due; the working one says nothing of when its sign-in ends
    expect(within(control).getByTestId('refresh-sign-ins-count').textContent).toBe('1')
    expect((within(control).getByTestId('refresh-sign-ins-hours') as HTMLInputElement).value).toBe(
      '48'
    )
  })

  it('offers no Refresh sign-ins without an account to sign in to, or off macOS', async () => {
    useUsageStore.setState({ savedAccounts: { anthropic: [], openai: [] } })
    request.mockImplementation(async () => null)
    await renderSettingsAccounts()
    expect(screen.queryByTestId('refresh-sign-ins')).toBeNull()

    cleanup()
    platform.mac = false
    useUsageStore.setState({ savedAccounts: { anthropic: anthropicAccounts, openai: [] } })
    await renderSettingsAccounts()
    expect(screen.queryByTestId('refresh-sign-ins')).toBeNull()
  })

  it('holds the other sign-ins back, and says why, only while a queued one runs', async () => {
    showQueue({ state: 'running', stage: 'entering-email' })
    await renderSettingsAccounts()

    const reason = 'A sign-in refresh is running'
    const add = screen.getByTestId('add-account-anthropic') as HTMLButtonElement
    const again = screen.getByRole('button', { name: /sign in again/i }) as HTMLButtonElement
    expect(add.disabled).toBe(true)
    expect(add.title).toBe(reason)
    expect(again.disabled).toBe(true)
    expect(again.title).toBe(reason)
    expect(screen.getByTestId('sign-in-queue')).not.toBeNull()

    act(() => showQueue({ state: 'queued' }))
    expect(add.disabled).toBe(false)
    expect(again.disabled).toBe(false)
  })

  it('hides Switch on the active account and shows it on others', async () => {
    await renderSettingsAccounts()

    expect(screen.queryByRole('button', { name: /^switch to active@example.com$/i })).toBeNull()
    expect(
      screen.getByRole('button', { name: /^switch to expired@example.com$/i })
    ).not.toBeNull()
  })

  it('shows Sign in again only for expired accounts', async () => {
    await renderSettingsAccounts()

    const signInButtons = screen.getAllByRole('button', { name: /sign in again/i })
    expect(signInButtons).toHaveLength(1)
  })

  it('says why an account is signed out, and flags a sign-in that is about to end', async () => {
    const accounts: SavedAccountDTO[] = [
      {
        ...anthropicAccounts[1],
        last_error:
          'Token refresh failed: Anthropic refresh needs login (400): {"error": "invalid_grant", "error_description": "Refresh token expired"}'
      },
      {
        ...anthropicAccounts[0],
        id: 'acc-ending',
        email: 'ending@example.com',
        session_expires_at: Date.now() + 2 * 24 * 60 * 60 * 1000 + 60_000
      }
    ]
    request.mockImplementation(async (method: string) => {
      if (method === 'accountOps.listSaved') return accounts
      if (method === 'accountOps.getClaudeEmail') return 'active@example.com'
      return null
    })
    useUsageStore.setState({ savedAccounts: { anthropic: accounts, openai: [] } })

    await renderSettingsAccounts()

    expect(screen.getByText('Session expired')).not.toBeNull()
    expect(screen.queryByText('Expired')).toBeNull()
    expect(screen.getByText('Session ends in 2d')).not.toBeNull()
    // Both the ended and the about-to-end sign-in can be renewed.
    expect(screen.getAllByRole('button', { name: /sign in again/i })).toHaveLength(2)
  })

  it('removes an account from auto-switch and adds it back from its row, with a badge', async () => {
    const user = userEvent.setup()
    await renderSettingsAccounts()

    expect(screen.queryByTestId('account-auto-switch-excluded-acc-expired')).toBeNull()
    await user.click(
      screen.getByRole('button', { name: /^remove expired@example.com from auto-switch$/i })
    )

    expect(useAccountScheduleStore.getState().autoSwitchExcluded.anthropic).toEqual([
      'expired@example.com'
    ])
    expect(screen.getByTestId('account-auto-switch-excluded-acc-expired')).toHaveTextContent(
      'Not in auto-switch'
    )
    // The active account can be removed too (it affects future hops, not this one).
    expect(
      screen.getByRole('button', { name: /^remove active@example.com from auto-switch$/i })
    ).not.toBeNull()

    await user.click(
      screen.getByRole('button', { name: /^add expired@example.com back to auto-switch$/i })
    )
    expect(useAccountScheduleStore.getState().autoSwitchExcluded.anthropic).toEqual([])
    expect(screen.queryByTestId('account-auto-switch-excluded-acc-expired')).toBeNull()
  })

  it('requires confirmation before removing an account', async () => {
    const user = userEvent.setup()
    await renderSettingsAccounts()

    await user.click(screen.getByRole('button', { name: /^remove expired@example.com$/i }))

    // No RPC call before confirming
    expect(request).not.toHaveBeenCalledWith('accountOps.removeSaved', expect.anything())
    expect(screen.getByText('Remove account?')).not.toBeNull()

    await user.click(screen.getByRole('button', { name: 'Remove' }))

    expect(request).toHaveBeenCalledWith('accountOps.removeSaved', { accountId: 'acc-expired' })
    // Flush the store's post-remove reload chain inside act
    await act(async () => {})
  })

  it('disables Add account while a login is active', async () => {
    useLoginStore.setState({
      activeLogin: {
        loginId: 'login-1',
        provider: 'anthropic',
        email: null,
        state: 'waiting',
        error: null,
        stage: null,
        stageDetail: null
      }
    })

    await renderSettingsAccounts()

    const addButton = screen.getByTestId('add-account-anthropic') as HTMLButtonElement
    expect(addButton.disabled).toBe(true)
  })

  it('starts a login when Add account is clicked', async () => {
    const user = userEvent.setup()
    request.mockImplementation(async (method: string) => {
      if (method === 'accountOps.loginStart') return { loginId: 'login-2' }
      if (method === 'accountOps.listSaved') return anthropicAccounts
      if (method === 'accountOps.getClaudeEmail') return 'active@example.com'
      if (method === 'accountOps.getOpenAIEmail') return null
      return null
    })
    await renderSettingsAccounts()

    await user.click(screen.getByTestId('add-account-anthropic'))

    expect(request).toHaveBeenCalledWith('accountOps.loginStart', {
      provider: 'anthropic',
      email: undefined
    })
    // Clean up the poll the real store schedules
    await act(async () => {
      await useLoginStore.getState().cancelLogin()
    })
  })

  describe('SettingsAccounts auto sign-in', () => {
    beforeEach(() => {
      useSettingsStore.setState({
        autoSignIn: {
          enabled: true,
          codeServerUrl: 'http://claudit-dashboard:3000',
          apiToken: '',
          codeTimeoutSeconds: 90
        }
      })
    })

    afterEach(() => {
      useSettingsStore.setState({ autoSignIn: DEFAULT_AUTO_SIGN_IN_SETTINGS })
    })

    it('shows the auto sign-in settings under the Claude card only', async () => {
      await renderSettingsAccounts()

      const blocks = screen.getAllByTestId('auto-sign-in-settings')
      expect(blocks).toHaveLength(1)
      expect(screen.getByTestId('accounts-provider-anthropic')).toContainElement(blocks[0])
      expect((screen.getByTestId('auto-sign-in-url') as HTMLInputElement).value).toBe(
        'http://claudit-dashboard:3000'
      )
    })

    it('asks for the email before an automated Add account and starts the login with it', async () => {
      const user = userEvent.setup()
      request.mockImplementation(async (method: string) => {
        if (method === 'accountOps.loginStart') return { loginId: 'login-3' }
        if (method === 'accountOps.listSaved') return anthropicAccounts
        if (method === 'accountOps.getClaudeEmail') return 'active@example.com'
        if (method === 'accountOps.getOpenAIEmail') return null
        return null
      })
      await renderSettingsAccounts()

      await user.click(screen.getByTestId('add-account-anthropic'))
      expect(request).not.toHaveBeenCalledWith('accountOps.loginStart', expect.anything())

      const submit = screen.getByTestId('add-account-email-submit')
      expect(submit).toBeDisabled()
      await user.type(screen.getByTestId('add-account-email'), ' New.Person@Example.com ')
      expect(submit).toBeEnabled()
      await user.click(submit)

      expect(request).toHaveBeenCalledWith('accountOps.loginStart', {
        provider: 'anthropic',
        email: 'new.person@example.com'
      })
      await act(async () => {
        await useLoginStore.getState().cancelLogin()
      })
    })

    it('keeps the plain Add account flow for OpenAI', async () => {
      const user = userEvent.setup()
      request.mockImplementation(async (method: string) => {
        if (method === 'accountOps.loginStart') return { loginId: 'login-4' }
        if (method === 'accountOps.listSaved') return []
        return null
      })
      await renderSettingsAccounts()

      await user.click(screen.getByTestId('add-account-openai'))

      expect(request).toHaveBeenCalledWith('accountOps.loginStart', {
        provider: 'openai',
        email: undefined
      })
      await act(async () => {
        await useLoginStore.getState().cancelLogin()
      })
    })

    it('runs the connection test through the child and shows the verdict', async () => {
      const user = userEvent.setup()
      request.mockImplementation(async (method: string) => {
        if (method === 'accountOps.autoSignInTest')
          return { ok: true, message: 'Code server reachable' }
        if (method === 'accountOps.listSaved') return []
        return null
      })
      await renderSettingsAccounts()

      await user.click(screen.getByTestId('auto-sign-in-test'))

      expect(request).toHaveBeenCalledWith('accountOps.autoSignInTest', {
        codeServerUrl: 'http://claudit-dashboard:3000',
        apiToken: ''
      })
      expect((await screen.findByTestId('auto-sign-in-test-result')).textContent).toContain(
        'Code server reachable'
      )
    })
  })
})
