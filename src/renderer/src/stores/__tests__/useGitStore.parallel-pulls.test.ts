import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resetRendererRpcClientForTests, setRendererRpcClient } from '../../api/rpc-client'
import { useGitStore } from '../useGitStore'

type PullAnswer = { success: boolean; updated?: boolean; error?: string }

/** A server whose pulls answer when the test says so, by worktree. */
function servePulls(): { answer: (worktreePath: string, answer: PullAnswer) => void } {
  const waiting = new Map<string, (answer: PullAnswer) => void>()
  const request = vi.fn(async (method: string, params?: unknown): Promise<unknown> => {
    if (method !== 'gitOps.pull') return { success: true, files: [] }
    const { worktreePath } = params as { worktreePath: string }
    return new Promise<PullAnswer>((resolve) => waiting.set(worktreePath, resolve))
  })
  setRendererRpcClient({ request: request as never, subscribe: vi.fn() })
  return {
    answer: (worktreePath, answer) => {
      const resolve = waiting.get(worktreePath)
      if (!resolve) throw new Error(`no pull of ${worktreePath} is waiting`)
      waiting.delete(worktreePath)
      resolve(answer)
    }
  }
}

const isPulling = (): boolean => useGitStore.getState().isPulling

/**
 * A ticket's base-branch pull (lib/ticket-base-pull.ts) pulls the repositories of a connection
 * at once. The pull flag is one for all worktrees: it must hold, and with it the
 * spinners and the pull shortcut, until the last of them has ended.
 */
describe('useGitStore pulls of several worktrees at once', () => {
  beforeEach(() => {
    useGitStore.setState({ isPulling: false, error: null })
  })

  afterEach(() => {
    resetRendererRpcClientForTests()
  })

  it('stays pulling until the last one has ended, whichever ends first', async () => {
    const server = servePulls()

    const web = useGitStore.getState().pull('/web')
    const api = useGitStore.getState().pull('/api')
    await vi.waitFor(() => expect(() => server.answer('/api', { success: true })).not.toThrow())
    await expect(api).resolves.toMatchObject({ success: true })
    expect(isPulling()).toBe(true)

    server.answer('/web', { success: true })
    await expect(web).resolves.toMatchObject({ success: true })
    expect(isPulling()).toBe(false)
  })

  it('counts a pull that failed as ended', async () => {
    const server = servePulls()

    const web = useGitStore.getState().pull('/web')
    const api = useGitStore.getState().pull('/api')
    await vi.waitFor(() => expect(() => server.answer('/web', { success: false, error: 'offline' })).not.toThrow())
    await expect(web).resolves.toMatchObject({ success: false, error: 'offline' })
    expect(isPulling()).toBe(true)

    server.answer('/api', { success: true })
    await api
    expect(isPulling()).toBe(false)

    // And the next pull starts from a clean count
    const again = useGitStore.getState().pull('/web')
    expect(isPulling()).toBe(true)
    await vi.waitFor(() => expect(() => server.answer('/web', { success: true })).not.toThrow())
    await again
    expect(isPulling()).toBe(false)
  })
})
