import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resetRendererRpcClientForTests, setRendererRpcClient } from '../../api/rpc-client'
import { useGitStore } from '../useGitStore'
import { usePullStrategyPromptStore } from '../usePullStrategyPromptStore'
import { useSettingsStore } from '../useSettingsStore'

const REFUSAL = 'fatal: Need to specify how to reconcile divergent branches.'
const WORKTREE = '/repo/fresh'

type PullParams = { worktreePath: string; configureStrategy?: boolean }

/**
 * A repository with no pull strategy, as the server reports it: a pull is refused until one is
 * made with `configureStrategy`.
 */
function serveUnconfiguredRepository(): { pulls: PullParams[] } {
  const pulls: PullParams[] = []
  const request = vi.fn(async (method: string, params?: unknown): Promise<unknown> => {
    if (method !== 'gitOps.pull') return { success: true, files: [] }
    const pull = params as PullParams
    pulls.push(pull)
    return pull.configureStrategy
      ? { success: true, updated: true }
      : { success: false, error: REFUSAL, needsPullStrategy: true }
  })
  setRendererRpcClient({ request: request as never, subscribe: vi.fn() })
  return { pulls }
}

const waitingPulls = (): string[] =>
  usePullStrategyPromptStore.getState().requests.map((r) => r.worktreePath)

/** Lets the pull reach the point where it waits on the dialog. */
const untilAsked = (): Promise<void> => vi.waitFor(() => expect(waitingPulls()).toHaveLength(1))

describe('useGitStore pull on a repository with no pull strategy', () => {
  beforeEach(() => {
    useSettingsStore.setState({ autoConfigurePullStrategy: false })
    usePullStrategyPromptStore.setState({ requests: [] })
    useGitStore.setState({ isPulling: false, error: null })
  })

  afterEach(() => {
    resetRendererRpcClientForTests()
  })

  it('asks, then sets the strategy and pulls again when the user agrees', async () => {
    const { pulls } = serveUnconfiguredRepository()

    const pulling = useGitStore.getState().pull(WORKTREE)
    await untilAsked()
    expect(waitingPulls()).toEqual([WORKTREE])
    expect(pulls).toHaveLength(1)
    expect(pulls[0].configureStrategy).toBe(false)

    usePullStrategyPromptStore.getState().answer(true)

    await expect(pulling).resolves.toEqual({ success: true, updated: true })
    expect(pulls).toHaveLength(2)
    expect(pulls[1]).toMatchObject({ worktreePath: WORKTREE, configureStrategy: true })
    expect(waitingPulls()).toEqual([])
    expect(useGitStore.getState().isPulling).toBe(false)
  })

  it('reports the pull as cancelled, and pulls no more, when the user declines', async () => {
    const { pulls } = serveUnconfiguredRepository()

    const pulling = useGitStore.getState().pull(WORKTREE)
    await untilAsked()
    usePullStrategyPromptStore.getState().answer(false)

    await expect(pulling).resolves.toMatchObject({
      success: false,
      cancelled: true,
      error: REFUSAL
    })
    expect(pulls).toHaveLength(1)
    expect(useGitStore.getState().isPulling).toBe(false)
  })

  it('with the choice remembered, pulls in one go and never asks', async () => {
    const { pulls } = serveUnconfiguredRepository()
    useSettingsStore.setState({ autoConfigurePullStrategy: true })

    await expect(useGitStore.getState().pull(WORKTREE)).resolves.toEqual({
      success: true,
      updated: true
    })

    expect(pulls).toHaveLength(1)
    expect(pulls[0].configureStrategy).toBe(true)
    expect(waitingPulls()).toEqual([])
  })

  it('does not ask about any other failure', async () => {
    const request = vi.fn(
      async (method: string): Promise<unknown> =>
        method === 'gitOps.pull'
          ? { success: false, error: 'CONFLICT (content): Merge conflict in a.txt' }
          : { success: true, files: [] }
    )
    setRendererRpcClient({ request: request as never, subscribe: vi.fn() })

    const result = await useGitStore.getState().pull(WORKTREE)

    expect(result).toEqual({ success: false, error: 'CONFLICT (content): Merge conflict in a.txt' })
    expect(waitingPulls()).toEqual([])
  })
})

describe('usePullStrategyPromptStore', () => {
  beforeEach(() => {
    usePullStrategyPromptStore.setState({ requests: [] })
  })

  it('answers the waiting pulls one at a time, oldest first', async () => {
    const { ask, answer } = usePullStrategyPromptStore.getState()
    const first = ask('/repo/a')
    const second = ask('/repo/b')
    expect(waitingPulls()).toEqual(['/repo/a', '/repo/b'])

    answer(true)
    await expect(first).resolves.toBe(true)
    expect(waitingPulls()).toEqual(['/repo/b'])

    answer(false)
    await expect(second).resolves.toBe(false)
    expect(waitingPulls()).toEqual([])
  })

  it('answers every waiting pull at once when asked to', async () => {
    const { ask, answer } = usePullStrategyPromptStore.getState()
    const first = ask('/repo/a')
    const second = ask('/repo/b')

    answer(true, true)

    await expect(Promise.all([first, second])).resolves.toEqual([true, true])
    expect(waitingPulls()).toEqual([])
  })

  it('ignores an answer when nothing waits', () => {
    expect(() => usePullStrategyPromptStore.getState().answer(true)).not.toThrow()
  })
})
