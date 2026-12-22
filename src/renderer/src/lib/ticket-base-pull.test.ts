import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface TestWorktree {
  id: string
  name: string
  branch_name: string
  path: string
  is_default: boolean
}

const git = vi.hoisted(() => ({
  isPulling: false,
  branchInfoByWorktree: new Map<string, { name: string; tracking: string | null }>(),
  loadBranchInfo: vi.fn(async () => undefined),
  pull: vi.fn()
}))
const projects = vi.hoisted(() => ({
  projects: [] as { id: string; name: string; path: string; kind?: 'git' | 'connection' }[]
}))
const worktrees = vi.hoisted(() => {
  const state = {
    worktreesByProject: new Map<string, TestWorktree[]>(),
    loadWorktrees: vi.fn(async (_projectId: string) => undefined),
    getDefaultWorktree: (projectId: string): TestWorktree | null =>
      state.worktreesByProject.get(projectId)?.find((w) => w.is_default) ?? null
  }
  return state
})
const connections = vi.hoisted(() => ({
  loaded: true,
  connections: [] as unknown[],
  loadConnections: vi.fn(async () => undefined)
}))
const connectionProject = vi.hoisted(() => ({ loadBaseInstanceConnection: vi.fn() }))
const connectionGit = vi.hoisted(() => ({
  busy: { push: false, pull: false },
  setConnectionGitBusy: vi.fn()
}))
const toastMocks = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn() }))

vi.mock('@/stores/useGitStore', () => ({
  useGitStore: { getState: () => git }
}))
vi.mock('@/stores/useProjectStore', () => ({ useProjectStore: { getState: () => projects } }))
vi.mock('@/stores/useWorktreeStore', () => ({ useWorktreeStore: { getState: () => worktrees } }))
vi.mock('@/stores/useConnectionStore', () => ({
  useConnectionStore: { getState: () => connections }
}))
vi.mock('@/lib/connection-project', () => connectionProject)
vi.mock('@/lib/connection-push-pull', () => ({
  setConnectionGitBusy: connectionGit.setConnectionGitBusy,
  useConnectionGitBusyStore: { getState: () => connectionGit.busy }
}))
vi.mock('@/lib/toast', () => ({ toast: toastMocks }))

import {
  TICKET_BASE_PULL_CONCURRENCY,
  TICKET_BASE_PULL_HOLD_MS,
  TICKET_BASE_PULL_LEAVE_MS,
  TICKET_BASE_PULL_MAX_HOLD_MS,
  TICKET_BASE_PULL_RELEASE_MS,
  holdTicketBasePull,
  pullTicketBase,
  resetTicketBasePullsForTests,
  ticketBasePullKey,
  useTicketBasePullStore,
  type TicketBasePull,
  type TicketBasePullSource
} from './ticket-base-pull'

type PullAnswer = {
  success: boolean
  updated?: boolean
  error?: string
  cancelled?: boolean
  summary?: { commits: number; fileCount: number; insertions: number; deletions: number }
}

const KEY = ticketBasePullKey({ project_id: 'proj-web', id: 'ticket-1' })
const source = (overrides: Partial<TicketBasePullSource> = {}): TicketBasePullSource => ({
  ticketKey: KEY,
  projectId: 'proj-web',
  connectionId: null,
  onWorktree: false,
  ...overrides
})

const baseWorktree = (path: string, branch = 'main'): TestWorktree => ({
  id: `wt:${path}`,
  name: branch,
  branch_name: branch,
  path,
  is_default: true
})
const member = (projectId: string, projectName: string, path: string, branch: string) => ({
  id: `m:${path}`,
  connection_id: 'conn',
  worktree_id: `wt:${path}`,
  project_id: projectId,
  symlink_name: projectName.toLowerCase(),
  added_at: '',
  worktree_name: branch,
  worktree_branch: branch,
  worktree_path: path,
  project_name: projectName
})

const upToDate: PullAnswer = { success: true, updated: false }
const brought = (commits: number, fileCount: number, insertions: number, deletions: number): PullAnswer => ({
  success: true,
  updated: true,
  summary: { commits, fileCount, insertions, deletions }
})

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

const shown = (key = KEY): TicketBasePull | undefined => useTicketBasePullStore.getState().pulls[key]
const statuses = (key = KEY): string[] => shown(key)?.repos.map((repo) => repo.status) ?? []
const settleAsync = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0)

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  resetTicketBasePullsForTests()
  git.isPulling = false
  git.branchInfoByWorktree = new Map()
  git.pull.mockResolvedValue(upToDate)
  projects.projects = [{ id: 'proj-web', name: 'Web', path: '/web', kind: 'git' }]
  worktrees.worktreesByProject = new Map([['proj-web', [baseWorktree('/web')]]])
  connections.loaded = true
  connections.connections = []
  connectionGit.busy = { push: false, pull: false }
  connectionProject.loadBaseInstanceConnection.mockResolvedValue(null)
})

afterEach(() => {
  resetTicketBasePullsForTests()
  vi.useRealTimers()
})

describe('pullTicketBase', () => {
  it("pulls the base checkout of the ticket's project and shows what came in", async () => {
    const answer = deferred<PullAnswer>()
    git.pull.mockReturnValueOnce(answer.promise)

    const pulling = pullTicketBase(source())
    await settleAsync()

    expect(git.pull).toHaveBeenCalledExactlyOnceWith('/web')
    expect(shown()).toEqual({
      phase: 'pulling',
      repos: [{ worktreePath: '/web', name: 'Web', branch: 'main', status: 'pulling' }]
    })

    answer.resolve(brought(3, 12, 214, 38))
    await pulling

    expect(shown()).toEqual({
      phase: 'done',
      repos: [
        {
          worktreePath: '/web',
          name: 'Web',
          branch: 'main',
          status: 'updated',
          commits: 3,
          fileCount: 12,
          insertions: 214,
          deletions: 38
        }
      ]
    })
    expect(toastMocks.error).not.toHaveBeenCalled()
    // One repository is no "Pull all"
    expect(connectionGit.setConnectionGitBusy).not.toHaveBeenCalled()
  })

  it('takes the result away after its time, closing the band first', async () => {
    git.pull.mockResolvedValueOnce(brought(1, 1, 2, 0))
    await pullTicketBase(source())

    await vi.advanceTimersByTimeAsync(TICKET_BASE_PULL_HOLD_MS.updated - 1)
    expect(shown()?.phase).toBe('done')
    await vi.advanceTimersByTimeAsync(1)
    expect(shown()?.phase).toBe('leaving')
    await vi.advanceTimersByTimeAsync(TICKET_BASE_PULL_LEAVE_MS)
    expect(shown()).toBeUndefined()
  })

  it('says "up to date" for a shorter time than a summary', async () => {
    await pullTicketBase(source())

    expect(statuses()).toEqual(['up-to-date'])
    await vi.advanceTimersByTimeAsync(TICKET_BASE_PULL_HOLD_MS.upToDate)
    expect(shown()?.phase).toBe('leaving')
  })

  it('reads an answer without a summary by whether it moved the branch', async () => {
    git.pull.mockResolvedValueOnce({ success: true, updated: true })
    await pullTicketBase(source())

    expect(shown()?.repos[0]).toMatchObject({ status: 'updated' })
    expect(shown()?.repos[0].commits).toBeUndefined()
  })

  it("falls back to the project's own folder, and names the branch the checkout is on", async () => {
    worktrees.worktreesByProject = new Map()
    git.branchInfoByWorktree.set('/web', { name: 'develop', tracking: 'origin/develop' })

    await pullTicketBase(source())

    expect(worktrees.loadWorktrees).toHaveBeenCalledWith('proj-web')
    expect(git.pull).toHaveBeenCalledExactlyOnceWith('/web')
    expect(shown()?.repos[0]).toMatchObject({ worktreePath: '/web', branch: 'develop' })
  })

  it('pulls every member of a connection project at once, each row finishing on its own', async () => {
    projects.projects = [{ id: 'proj-store', name: 'Storefront', path: '', kind: 'connection' }]
    connectionProject.loadBaseInstanceConnection.mockResolvedValue({
      id: 'base',
      members: [
        member('proj-web', 'Web', '/web', 'main'),
        member('proj-api', 'Api', '/api', 'main'),
        member('proj-types', 'Types', '/types', 'develop')
      ]
    })
    const web = deferred<PullAnswer>()
    const api = deferred<PullAnswer>()
    const types = deferred<PullAnswer>()
    git.pull
      .mockReturnValueOnce(web.promise)
      .mockReturnValueOnce(api.promise)
      .mockReturnValueOnce(types.promise)

    const pulling = pullTicketBase(source({ projectId: 'proj-store' }))
    await settleAsync()

    expect(connectionProject.loadBaseInstanceConnection).toHaveBeenCalledWith('proj-store')
    expect(shown()?.repos.map((repo) => [repo.name, repo.branch])).toEqual([
      ['Web', 'main'],
      ['Api', 'main'],
      ['Types', 'develop']
    ])
    expect(statuses()).toEqual(['pulling', 'pulling', 'pulling'])
    // None waits for another
    expect(git.pull.mock.calls).toEqual([['/web'], ['/api'], ['/types']])
    // "Pull all" is held while it runs
    expect(connectionGit.setConnectionGitBusy).toHaveBeenLastCalledWith('pull', true)

    // The last one answers first: its row alone changes
    types.resolve(brought(1, 2, 14, 3))
    await settleAsync()
    expect(statuses()).toEqual(['pulling', 'pulling', 'updated'])
    expect(shown()?.phase).toBe('pulling')

    web.resolve(brought(4, 9, 180, 22))
    await settleAsync()
    expect(statuses()).toEqual(['updated', 'pulling', 'updated'])
    expect(shown()?.phase).toBe('pulling')

    api.resolve(upToDate)
    await pulling
    expect(statuses()).toEqual(['updated', 'up-to-date', 'updated'])
    expect(shown()?.phase).toBe('done')
    expect(connectionGit.setConnectionGitBusy).toHaveBeenLastCalledWith('pull', false)
  })

  it('pulls no more than a few repositories at a time, starting the next as one ends', async () => {
    const paths = ['/r1', '/r2', '/r3', '/r4', '/r5', '/r6']
    projects.projects = [{ id: 'proj-store', name: 'Storefront', path: '', kind: 'connection' }]
    connectionProject.loadBaseInstanceConnection.mockResolvedValue({
      id: 'base',
      members: paths.map((path, i) => member(`proj-${i}`, `Repo ${i + 1}`, path, 'main'))
    })
    const answers = paths.map(() => deferred<PullAnswer>())
    for (const answer of answers) git.pull.mockReturnValueOnce(answer.promise)

    const pulling = pullTicketBase(source({ projectId: 'proj-store' }))
    await settleAsync()

    expect(TICKET_BASE_PULL_CONCURRENCY).toBe(4)
    expect(git.pull.mock.calls).toEqual([['/r1'], ['/r2'], ['/r3'], ['/r4']])
    // The ones that wait their turn spin like the rest
    expect(statuses()).toEqual(Array(6).fill('pulling'))

    answers[2].resolve(upToDate)
    await settleAsync()
    expect(git.pull.mock.calls).toEqual([['/r1'], ['/r2'], ['/r3'], ['/r4'], ['/r5']])
    expect(statuses()).toEqual(['pulling', 'pulling', 'up-to-date', 'pulling', 'pulling', 'pulling'])

    answers[0].resolve(upToDate)
    await settleAsync()
    expect(git.pull).toHaveBeenCalledTimes(6)

    for (const answer of answers) answer.resolve(upToDate)
    await pulling
    expect(statuses()).toEqual(Array(6).fill('up-to-date'))
    expect(shown()?.phase).toBe('done')
  })

  it("pulls the base checkouts of the member projects for a ticket that runs on a connection", async () => {
    projects.projects.push({ id: 'proj-api', name: 'Api', path: '/api', kind: 'git' })
    connections.connections = [
      {
        id: 'conn',
        members: [
          member('proj-web', 'Web', '/web/feature', 'feature'),
          member('proj-api', 'Api', '/api/feature', 'feature')
        ]
      }
    ]
    // The other member's project was never selected: its worktrees are read first
    worktrees.loadWorktrees.mockImplementation(async (projectId: string) => {
      if (projectId === 'proj-api') worktrees.worktreesByProject.set('proj-api', [baseWorktree('/api', 'develop')])
      return undefined
    })

    await pullTicketBase(source({ connectionId: 'conn' }))

    expect(worktrees.loadWorktrees).toHaveBeenCalledExactlyOnceWith('proj-api')
    expect(git.pull.mock.calls).toEqual([['/web'], ['/api']])
    expect(shown()?.repos.map((repo) => [repo.name, repo.branch])).toEqual([
      ['Web', 'main'],
      ['Api', 'develop']
    ])
  })

  it("pulls only its own project's base for a ticket on a worktree, whatever board it is on", async () => {
    connections.connections = [
      { id: 'conn', members: [member('proj-web', 'Web', '/web/feature', 'feature'), member('proj-api', 'Api', '/api/feature', 'feature')] }
    ]

    await pullTicketBase(source({ connectionId: 'conn', onWorktree: true }))

    expect(git.pull.mock.calls).toEqual([['/web']])
  })

  it('says a failed pull on the card and gives the reason in a toast', async () => {
    git.pull.mockResolvedValueOnce({ success: false, error: 'fatal: Not possible to fast-forward' })

    await pullTicketBase(source())

    expect(shown()?.repos[0]).toMatchObject({
      status: 'failed',
      error: 'fatal: Not possible to fast-forward'
    })
    expect(toastMocks.error).toHaveBeenCalledExactlyOnceWith('Could not pull main', {
      description: 'fatal: Not possible to fast-forward'
    })
    await vi.advanceTimersByTimeAsync(TICKET_BASE_PULL_HOLD_MS.failed - 1)
    expect(shown()?.phase).toBe('done')
    await vi.advanceTimersByTimeAsync(1)
    expect(shown()?.phase).toBe('leaving')
  })

  it('goes on with the other members when one fails, and names it in the toast', async () => {
    projects.projects = [{ id: 'proj-store', name: 'Storefront', path: '', kind: 'connection' }]
    connectionProject.loadBaseInstanceConnection.mockResolvedValue({
      id: 'base',
      members: [member('proj-web', 'Web', '/web', 'main'), member('proj-api', 'Api', '/api', 'main')]
    })
    git.pull.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(brought(1, 1, 1, 0))

    await pullTicketBase(source({ projectId: 'proj-store' }))

    expect(statuses()).toEqual(['failed', 'updated'])
    expect(toastMocks.error).toHaveBeenCalledExactlyOnceWith('Pull failed for 1 of 2 repos', {
      description: 'Web: offline'
    })
  })

  it('does not toast a pull the user left at the pull-setup dialog', async () => {
    git.pull.mockResolvedValueOnce({ success: false, cancelled: true, error: 'hint: ...' })

    await pullTicketBase(source())

    expect(shown()?.repos[0]).toMatchObject({ status: 'failed', error: 'pull setup cancelled' })
    expect(toastMocks.error).not.toHaveBeenCalled()
  })

  it('leaves a branch without an upstream alone and says so', async () => {
    git.branchInfoByWorktree.set('/web', { name: 'main', tracking: null })

    await pullTicketBase(source())

    expect(git.pull).not.toHaveBeenCalled()
    expect(statuses()).toEqual(['no-upstream'])
    expect(toastMocks.error).not.toHaveBeenCalled()
  })

  it('starts nothing for a ticket whose project is gone', async () => {
    projects.projects = []

    await pullTicketBase(source())

    expect(git.pull).not.toHaveBeenCalled()
    expect(shown()).toBeUndefined()
    expect(toastMocks.error).toHaveBeenCalledExactlyOnceWith('This ticket has no base branch to pull')
  })

  it('changes nothing when asked again while its pull runs', async () => {
    const answer = deferred<PullAnswer>()
    git.pull.mockReturnValueOnce(answer.promise)

    const first = pullTicketBase(source())
    await settleAsync()
    await pullTicketBase(source())

    expect(git.pull).toHaveBeenCalledTimes(1)
    answer.resolve(upToDate)
    await first
    expect(shown()?.phase).toBe('done')
  })

  it('shows one pull on both cards when a second ticket of the project asks meanwhile', async () => {
    const other = ticketBasePullKey({ project_id: 'proj-web', id: 'ticket-2' })
    const answer = deferred<PullAnswer>()
    git.pull.mockReturnValueOnce(answer.promise)

    const first = pullTicketBase(source())
    await settleAsync()
    await pullTicketBase(source({ ticketKey: other }))

    expect(git.pull).toHaveBeenCalledTimes(1)
    expect(statuses(other)).toEqual(['pulling'])

    answer.resolve(brought(2, 3, 10, 4))
    await first
    expect(shown()?.phase).toBe('done')
    expect(shown(other)).toEqual(shown())
  })

  it('says so and starts nothing while another pull holds git', async () => {
    git.isPulling = true

    await pullTicketBase(source())

    expect(git.pull).not.toHaveBeenCalled()
    expect(shown()).toBeUndefined()
    expect(toastMocks.info).toHaveBeenCalledExactlyOnceWith('A pull is already running')
  })

  it('pulls again for a ticket whose earlier result is still on show', async () => {
    await pullTicketBase(source())
    expect(shown()?.phase).toBe('done')

    git.pull.mockResolvedValueOnce(brought(1, 1, 1, 1))
    await pullTicketBase(source())

    expect(git.pull).toHaveBeenCalledTimes(2)
    expect(statuses()).toEqual(['updated'])
    // The first result's timer does not take the second away early
    await vi.advanceTimersByTimeAsync(TICKET_BASE_PULL_HOLD_MS.upToDate)
    expect(shown()?.phase).toBe('done')
  })
})

describe('holdTicketBasePull', () => {
  it('keeps the result while the pointer is on the card, and lets it go shortly after it left', async () => {
    await pullTicketBase(source({ held: true }))

    await vi.advanceTimersByTimeAsync(TICKET_BASE_PULL_HOLD_MS.upToDate + 5_000)
    expect(shown()?.phase).toBe('done')

    holdTicketBasePull(KEY, false)
    await vi.advanceTimersByTimeAsync(TICKET_BASE_PULL_RELEASE_MS - 1)
    expect(shown()?.phase).toBe('done')
    await vi.advanceTimersByTimeAsync(1)
    expect(shown()?.phase).toBe('leaving')
  })

  it('keeps it again when the pointer is back before it went', async () => {
    await pullTicketBase(source({ held: true }))
    await vi.advanceTimersByTimeAsync(TICKET_BASE_PULL_HOLD_MS.upToDate)

    holdTicketBasePull(KEY, false)
    holdTicketBasePull(KEY, true)
    await vi.advanceTimersByTimeAsync(TICKET_BASE_PULL_RELEASE_MS)
    expect(shown()?.phase).toBe('done')

    holdTicketBasePull(KEY, false)
    await vi.advanceTimersByTimeAsync(TICKET_BASE_PULL_RELEASE_MS)
    expect(shown()?.phase).toBe('leaving')
  })

  it('goes on time when the pointer left before the time was up', async () => {
    await pullTicketBase(source({ held: true }))
    holdTicketBasePull(KEY, false)

    await vi.advanceTimersByTimeAsync(TICKET_BASE_PULL_HOLD_MS.upToDate)
    expect(shown()?.phase).toBe('leaving')
  })

  it('does not keep a result for ever under a pointer that never leaves', async () => {
    await pullTicketBase(source({ held: true }))

    await vi.advanceTimersByTimeAsync(TICKET_BASE_PULL_MAX_HOLD_MS)
    expect(shown()?.phase).toBe('leaving')
  })

  it('does nothing for a card that shows no pull', () => {
    expect(() => holdTicketBasePull('nobody', true)).not.toThrow()
    expect(shown('nobody')).toBeUndefined()
  })
})
