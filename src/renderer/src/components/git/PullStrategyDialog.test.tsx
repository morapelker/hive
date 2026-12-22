import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { PullStrategyDialog } from './PullStrategyDialog'
import { usePullStrategyPromptStore } from '@/stores/usePullStrategyPromptStore'
import { useSettingsStore } from '@/stores/useSettingsStore'

const updateSetting = vi.fn()

const ask = (worktreePath: string): Promise<boolean> =>
  usePullStrategyPromptStore.getState().ask(worktreePath)

describe('PullStrategyDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    usePullStrategyPromptStore.setState({ requests: [] })
    useSettingsStore.setState({ autoConfigurePullStrategy: false, updateSetting })
  })

  it('shows nothing while no pull waits', () => {
    render(<PullStrategyDialog />)
    expect(screen.queryByTestId('pull-strategy-dialog')).toBeNull()
  })

  it('names the repository and the command it would run', async () => {
    render(<PullStrategyDialog />)
    void ask('/Users/dev/projects/shop-api')

    expect(await screen.findByTestId('pull-strategy-dialog')).toBeTruthy()
    expect(screen.getByText('shop-api')).toBeTruthy()
    expect(screen.getByTestId('pull-strategy-command').textContent).toBe(
      'git config pull.rebase false'
    )
    expect(screen.getByTestId('pull-strategy-remember').getAttribute('aria-checked')).toBe('false')
  })

  it('opens with "Run and pull" focused, so Enter runs it', async () => {
    render(<PullStrategyDialog />)
    void ask('/repo/a')

    const confirm = await screen.findByTestId('pull-strategy-confirm')
    await waitFor(() => expect(document.activeElement).toBe(confirm))
  })

  it('"Run and pull" agrees for this pull only, remembering nothing', async () => {
    render(<PullStrategyDialog />)
    const first = ask('/repo/a')
    const second = ask('/repo/b')

    fireEvent.click(await screen.findByTestId('pull-strategy-confirm'))

    await expect(first).resolves.toBe(true)
    expect(updateSetting).not.toHaveBeenCalled()
    // The pull behind it is asked about in its turn, not answered by the same tap.
    expect(usePullStrategyPromptStore.getState().requests.map((r) => r.worktreePath)).toEqual([
      '/repo/b'
    ])
    expect(await screen.findByText('b')).toBeTruthy()

    fireEvent.click(screen.getByTestId('pull-strategy-cancel'))
    await expect(second).resolves.toBe(false)
  })

  it('"Remember my choice" saves the setting and agrees for every waiting pull', async () => {
    render(<PullStrategyDialog />)
    const first = ask('/repo/a')
    const second = ask('/repo/b')

    fireEvent.click(await screen.findByTestId('pull-strategy-remember'))
    expect(screen.getByTestId('pull-strategy-remember').getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByTestId('pull-strategy-confirm'))

    await expect(Promise.all([first, second])).resolves.toEqual([true, true])
    expect(updateSetting).toHaveBeenCalledWith('autoConfigurePullStrategy', true)
    expect(screen.queryByTestId('pull-strategy-dialog')).toBeNull()
  })

  it('cancelling declines, and remembers nothing even with the box ticked', async () => {
    render(<PullStrategyDialog />)
    const pull = ask('/repo/a')

    fireEvent.click(await screen.findByTestId('pull-strategy-remember'))
    fireEvent.click(screen.getByTestId('pull-strategy-cancel'))

    await expect(pull).resolves.toBe(false)
    expect(updateSetting).not.toHaveBeenCalled()
  })

  it('Escape declines', async () => {
    render(<PullStrategyDialog />)
    const pull = ask('/repo/a')

    fireEvent.keyDown(await screen.findByTestId('pull-strategy-dialog'), { key: 'Escape' })

    await expect(pull).resolves.toBe(false)
  })

  it('starts the next pull with the box unticked', async () => {
    render(<PullStrategyDialog />)
    void ask('/repo/a')
    void ask('/repo/b')

    fireEvent.click(await screen.findByTestId('pull-strategy-remember'))
    fireEvent.click(screen.getByTestId('pull-strategy-cancel'))

    expect(await screen.findByText('b')).toBeTruthy()
    expect(screen.getByTestId('pull-strategy-remember').getAttribute('aria-checked')).toBe('false')
  })
})
