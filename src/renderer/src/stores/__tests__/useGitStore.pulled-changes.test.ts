import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitPullSummary } from '@shared/git-pull-summary'
import { resetRendererRpcClientForTests, setRendererRpcClient } from '../../api/rpc-client'
import { useGitStore } from '../useGitStore'
import { resetPulledChangesForTests, usePulledChangesStore } from '../usePulledChangesStore'
import { usePullStrategyPromptStore } from '../usePullStrategyPromptStore'
import { useSettingsStore } from '../useSettingsStore'

const WORKTREE = '/repo/main'

const SUMMARY: GitPullSummary = {
  from: 'a'.repeat(40),
  to: 'b'.repeat(40),
  commits: 3,
  fileCount: 2,
  insertions: 10,
  deletions: 4,
  files: [
    { path: 'src/a.ts', status: 'M', additions: 6, deletions: 4, binary: false },
    { path: 'src/b.ts', status: 'A', additions: 4, deletions: 0, binary: false }
  ]
}

/** A server whose every pull answers `answer`. */
function servePull(answer: Record<string, unknown>): void {
  const request = vi.fn(async (method: string): Promise<unknown> =>
    method === 'gitOps.pull' ? answer : { success: true, files: [] }
  )
  setRendererRpcClient({ request: request as never, subscribe: vi.fn() })
}

const pulled = (): ReturnType<typeof usePulledChangesStore.getState>['byWorktree'][string] =>
  usePulledChangesStore.getState().byWorktree[WORKTREE]

/**
 * Every way of pulling a worktree (the button, the shortcut, the command palette, the menu,
 * each member of a Pull all) goes through this one store action, so this is where the
 * Changes panel learns what a pull brought in.
 */
describe('useGitStore pull and what the Changes panel shows of it', () => {
  beforeEach(() => {
    useSettingsStore.setState({
      autoConfigurePullStrategy: false,
      pulledChangesDisplay: 'auto-hide'
    })
    usePullStrategyPromptStore.setState({ requests: [] })
    useGitStore.setState({ isPulling: false, error: null })
    resetPulledChangesForTests()
  })

  afterEach(() => {
    resetPulledChangesForTests()
    resetRendererRpcClientForTests()
  })

  it('hands what the pull brought in to the Changes panel, and back to its caller', async () => {
    servePull({ success: true, updated: true, summary: SUMMARY })

    const result = await useGitStore.getState().pull(WORKTREE)

    expect(result).toEqual({ success: true, updated: true, summary: SUMMARY })
    expect(pulled()).toMatchObject({ summary: SUMMARY, view: 'list', autoHide: true })
  })

  it('shows nothing of a pull that was already up to date', async () => {
    servePull({ success: true, updated: false })

    await useGitStore.getState().pull(WORKTREE)

    expect(pulled()).toBeUndefined()
  })

  it('leaves what the last pull brought in when the next one brings nothing', async () => {
    servePull({ success: true, updated: true, summary: SUMMARY })
    await useGitStore.getState().pull(WORKTREE)

    servePull({ success: true, updated: false })
    await useGitStore.getState().pull(WORKTREE)

    expect(pulled()?.summary).toEqual(SUMMARY)
  })

  it('shows nothing of a pull that failed', async () => {
    servePull({ success: false, error: 'CONFLICT (content): Merge conflict in a.txt' })

    await useGitStore.getState().pull(WORKTREE)

    expect(pulled()).toBeUndefined()
  })

  it('shows nothing when the answer carries no summary (a Mac on an older version)', async () => {
    servePull({ success: true, updated: true })

    const result = await useGitStore.getState().pull(WORKTREE)

    expect(result).toEqual({ success: true, updated: true })
    expect(pulled()).toBeUndefined()
  })

  it('keeps the list up when the setting says so', async () => {
    useSettingsStore.setState({ pulledChangesDisplay: 'keep' })
    servePull({ success: true, updated: true, summary: SUMMARY })

    await useGitStore.getState().pull(WORKTREE)

    expect(pulled()).toMatchObject({ view: 'list', autoHide: false })
  })

  it('remembers nothing with the setting on the toast alone', async () => {
    useSettingsStore.setState({ pulledChangesDisplay: 'off' })
    servePull({ success: true, updated: true, summary: SUMMARY })

    const result = await useGitStore.getState().pull(WORKTREE)

    expect(result.success).toBe(true)
    expect(pulled()).toBeUndefined()
  })
})
