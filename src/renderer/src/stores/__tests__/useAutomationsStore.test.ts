import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AutomationRun, AutomationWithLatestRun } from '@shared/automations/types'

const api = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  setEnabled: vi.fn(),
  delete: vi.fn(),
  runNow: vi.fn(),
  runs: vi.fn(),
  deleteRun: vi.fn()
}))
vi.mock('@/api/automations-api', () => ({ automationsApi: api }))

import { useConnectionStore } from '../useConnectionStore'
import { useWorktreeStore } from '../useWorktreeStore'
import { useAutomationsStore } from '../useAutomationsStore'

const run = (id: string, overrides: Partial<AutomationRun> = {}): AutomationRun => ({
  id,
  automation_id: 'a1',
  run_number: 1,
  title: 'Audit · run 1',
  trigger: 'manual',
  scheduled_for: 0,
  status: 'completed',
  worktree_id: null,
  connection_id: null,
  session_id: null,
  output_snapshot: null,
  error: null,
  error_code: null,
  occurrence_count: 1,
  created_at: 0,
  started_at: null,
  finished_at: null,
  ...overrides
})

const automation = (id: string, latest: AutomationRun | null = null): AutomationWithLatestRun =>
  ({ id, name: id, project_id: 'p1', latest_run: latest }) as AutomationWithLatestRun

describe('useAutomationsStore', () => {
  const loadWorktrees = vi.fn()
  beforeEach(() => {
    vi.clearAllMocks()
    useAutomationsStore.setState({
      automations: [],
      loaded: false,
      selectedId: null,
      runs: [],
      loadError: null
    })
    useWorktreeStore.setState({ worktreesByProject: new Map(), loadWorktrees } as never)
    api.runs.mockResolvedValue([])
    api.setEnabled.mockResolvedValue(null)
    api.runNow.mockResolvedValue(null)
    api.delete.mockResolvedValue(true)
    api.deleteRun.mockResolvedValue(true)
  })

  it('loads the list and marks the store loaded', async () => {
    api.list.mockResolvedValue([automation('a1')])
    await useAutomationsStore.getState().refresh()
    const state = useAutomationsStore.getState()
    expect(state.automations.map((a) => a.id)).toEqual(['a1'])
    expect(state.loaded).toBe(true)
    expect(state.loadError).toBeNull()
  })

  it('reports a load failure instead of throwing', async () => {
    api.list.mockRejectedValue(new Error('server down'))
    await useAutomationsStore.getState().refresh()
    expect(useAutomationsStore.getState()).toMatchObject({ loaded: true, loadError: 'server down' })
  })

  it('loads the runs of the selected automation', async () => {
    api.list.mockResolvedValue([automation('a1')])
    api.runs.mockResolvedValue([run('r1')])
    await useAutomationsStore.getState().refresh()
    useAutomationsStore.getState().select('a1')
    await vi.waitFor(() =>
      expect(useAutomationsStore.getState().runs.map((r) => r.id)).toEqual(['r1'])
    )
    expect(api.runs).toHaveBeenLastCalledWith('a1', 50)
  })

  it('keeps a selection made while a refresh was loading', async () => {
    useAutomationsStore.setState({ selectedId: 'a1' })
    api.list.mockResolvedValue([automation('a1'), automation('a2')])
    let finishOld!: (runs: AutomationRun[]) => void
    api.runs.mockImplementation((id: string) =>
      id === 'a1'
        ? new Promise((resolve) => (finishOld = resolve))
        : Promise.resolve([run('r2', { automation_id: 'a2' })])
    )
    const refreshing = useAutomationsStore.getState().refresh()
    await vi.waitFor(() => expect(finishOld).toBeTypeOf('function'))
    useAutomationsStore.getState().select('a2')
    finishOld([run('r1')])
    await refreshing
    await vi.waitFor(() =>
      expect(useAutomationsStore.getState().runs.map((r) => r.id)).toEqual(['r2'])
    )
    expect(useAutomationsStore.getState().selectedId).toBe('a2')
    expect(useAutomationsStore.getState().automations).toHaveLength(2)
  })

  it('clears the selection when the selected automation disappears', async () => {
    api.list.mockResolvedValueOnce([automation('a1')])
    await useAutomationsStore.getState().refresh()
    useAutomationsStore.setState({ selectedId: 'a1', runs: [run('r1')] })
    api.list.mockResolvedValueOnce([])
    await useAutomationsStore.getState().refresh()
    expect(useAutomationsStore.getState()).toMatchObject({ selectedId: null, runs: [] })
  })

  it('creates, then selects the new automation; updates by id', async () => {
    api.create.mockResolvedValue({ id: 'new' })
    api.list.mockResolvedValue([automation('new')])
    await useAutomationsStore.getState().save(null, {} as never)
    expect(api.create).toHaveBeenCalledOnce()
    expect(useAutomationsStore.getState().selectedId).toBe('new')

    api.update.mockResolvedValue({ id: 'new' })
    await useAutomationsStore.getState().save('new', {} as never)
    expect(api.update).toHaveBeenCalledWith('new', {})
  })

  it('lets the server validation message reach the caller', async () => {
    api.create.mockRejectedValue(new Error('Give the automation a name.'))
    await expect(useAutomationsStore.getState().save(null, {} as never)).rejects.toThrow(
      'Give the automation a name.'
    )
  })

  it('removes an automation and clears its detail pane', async () => {
    api.list.mockResolvedValue([])
    useAutomationsStore.setState({ selectedId: 'a1', runs: [run('r1')] })
    await useAutomationsStore.getState().remove('a1')
    expect(api.delete).toHaveBeenCalledWith('a1')
    expect(useAutomationsStore.getState()).toMatchObject({ selectedId: null, runs: [] })
  })

  it('runs, pauses and deletes runs through the API, refreshing each time', async () => {
    api.list.mockResolvedValue([automation('a1')])
    await useAutomationsStore.getState().runNow('a1')
    await useAutomationsStore.getState().setEnabled('a1', false)
    await useAutomationsStore.getState().deleteRun('r1')
    expect(api.runNow).toHaveBeenCalledWith('a1')
    expect(api.setEnabled).toHaveBeenCalledWith('a1', false)
    expect(api.deleteRun).toHaveBeenCalledWith('r1')
    expect(api.list).toHaveBeenCalledTimes(3)
  })

  it('loads worktrees the scheduler created behind the renderer’s back', async () => {
    api.list.mockResolvedValue([automation('a1', run('r1', { worktree_id: 'wt-new' }))])
    await useAutomationsStore.getState().refresh()
    expect(loadWorktrees).toHaveBeenCalledWith('p1', { force: true })
  })

  it('does not reload worktrees it already knows', async () => {
    useWorktreeStore.setState({
      worktreesByProject: new Map([['p1', [{ id: 'wt-known' }]]])
    } as never)
    api.list.mockResolvedValue([automation('a1', run('r1', { worktree_id: 'wt-known' }))])
    await useAutomationsStore.getState().refresh()
    expect(loadWorktrees).not.toHaveBeenCalled()
  })

  it('loads a connection a run created, and its member projects’ worktrees, once', async () => {
    const loadConnections = vi.fn(async () => {
      useConnectionStore.setState({
        connections: [
          {
            id: 'c-run',
            members: [{ project_id: 'pa' }, { project_id: 'pb' }, { project_id: 'pa' }]
          }
        ]
      } as never)
    })
    useConnectionStore.setState({ connections: [], loadConnections } as never)
    api.list.mockResolvedValue([automation('a1', run('r1', { connection_id: 'c-run' }))])

    await useAutomationsStore.getState().refresh()
    await Promise.resolve()
    expect(loadConnections).toHaveBeenCalledOnce()
    expect(loadWorktrees.mock.calls.map((c) => c[0]).sort()).toEqual(['pa', 'pb'])

    // The connection is known now, so another refresh asks for nothing.
    await useAutomationsStore.getState().refresh()
    expect(loadConnections).toHaveBeenCalledOnce()
  })

  it('does not keep asking for a run connection that was deleted', async () => {
    const loadConnections = vi.fn(async () => undefined)
    useConnectionStore.setState({ connections: [], loadConnections } as never)
    api.list.mockResolvedValue([automation('a1', run('r1', { connection_id: 'c-deleted' }))])
    await useAutomationsStore.getState().refresh()
    await useAutomationsStore.getState().refresh()
    expect(loadConnections).toHaveBeenCalledOnce()
  })
})
