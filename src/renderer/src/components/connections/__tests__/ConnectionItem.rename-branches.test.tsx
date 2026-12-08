import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import { resetRendererRpcClientForTests, setRendererRpcClient } from '@/api/rpc-client'
import { TooltipProvider } from '@/components/ui/tooltip'

vi.mock('@/api/settings-api', () => ({
  settingsApi: {
    onSettingsUpdated: vi.fn(() => vi.fn())
  }
}))

vi.mock('@/api/pet-api', () => ({
  petApi: {
    updateSettings: vi.fn()
  }
}))

vi.mock('@/lib/toast', () => ({
  toast: { error: vi.fn(), success: vi.fn(), loading: vi.fn(), dismiss: vi.fn() },
  clipboardToast: { copied: vi.fn() }
}))

import { ConnectionItem } from '../ConnectionItem'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useProjectStore } from '@/stores/useProjectStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'
import { toast } from '@/lib/toast'

type Connection = ReturnType<typeof useConnectionStore.getState>['connections'][number]

const member = (projectId: string, branch: string): Connection['members'][number] => ({
  id: `member-${projectId}`,
  connection_id: 'conn-1',
  worktree_id: `wt-${projectId}`,
  project_id: projectId,
  symlink_name: projectId,
  added_at: '2026-01-01',
  worktree_name: branch,
  worktree_branch: branch,
  worktree_path: `/tmp/${projectId}/wt`,
  project_name: projectId
})

const makeConnection = (overrides: Partial<Connection> = {}): Connection => ({
  id: 'conn-1',
  name: 'alpha + beta',
  custom_name: null,
  status: 'active',
  path: '/tmp/conn-1',
  color: null,
  saved_project_id: null,
  is_base: 0,
  created_at: '2026-01-01',
  updated_at: '2026-01-01',
  members: [member('alpha', 'corgi'), member('beta', 'pug')],
  ...overrides
})

function renderItem(connection: Connection): void {
  render(
    <TooltipProvider>
      <ConnectionItem connection={connection} />
    </TooltipProvider>
  )
}

const callsTo = (request: ReturnType<typeof vi.fn>, method: string): unknown[] =>
  request.mock.calls.filter(([m]) => m === method).map(([, params]) => params)

describe('ConnectionItem — Rename Branches', () => {
  let request: ReturnType<typeof vi.fn>
  /** `${projectPath}:${branch}` of every branch that exists. */
  let existingBranches: Set<string>
  /** worktree path → the remote branch its branch tracks. */
  let tracking: Map<string, string>

  beforeEach(() => {
    existingBranches = new Set()
    tracking = new Map()
    request = vi.fn(async (method: string, params?: unknown): Promise<unknown> => {
      if (method === 'gitOps.getBranchInfo') {
        const { worktreePath } = params as { worktreePath: string }
        const branch = worktreePath === '/tmp/alpha/wt' ? 'corgi' : 'pug'
        return {
          success: true,
          branch: {
            name: branch,
            tracking: tracking.get(worktreePath) ?? null,
            ahead: 0,
            behind: 0
          }
        }
      }
      if (method === 'worktreeOps.branchExists') {
        const { projectPath, branchName } = params as { projectPath: string; branchName: string }
        return existingBranches.has(`${projectPath}:${branchName}`)
      }
      if (method === 'worktreeOps.renameBranch') return { success: true }
      return null
    })
    setRendererRpcClient({ request: request as never, subscribe: vi.fn() })

    useProjectStore.setState({
      projects: [
        { id: 'alpha', path: '/tmp/alpha', name: 'alpha' },
        { id: 'beta', path: '/tmp/beta', name: 'beta' }
      ]
    } as never)
    useWorktreeStore.setState({
      worktreesByProject: new Map([
        [
          'alpha',
          [
            {
              id: 'wt-alpha',
              project_id: 'alpha',
              branch_name: 'corgi',
              name: 'corgi',
              is_default: false
            }
          ]
        ],
        [
          'beta',
          [
            {
              id: 'wt-beta',
              project_id: 'beta',
              branch_name: 'pug',
              name: 'pug',
              is_default: false
            }
          ]
        ]
      ])
    } as never)
    vi.mocked(toast.success).mockClear()
  })

  afterEach(() => {
    cleanup()
    useProjectStore.setState({ projects: [] })
    useWorktreeStore.setState({ worktreesByProject: new Map() })
    resetRendererRpcClientForTests()
  })

  const openDialog = async (): Promise<HTMLInputElement> => {
    fireEvent.contextMenu(screen.getByTestId('connection-item-conn-1'))
    fireEvent.click(screen.getByText('Rename Branches…'))
    await screen.findByTestId('rename-connection-branches-members')
    return screen.getByTestId('rename-connection-branches-input') as HTMLInputElement
  }

  it('renames the branch in every project to the typed name', async () => {
    renderItem(makeConnection())
    const input = await openDialog()

    fireEvent.change(input, { target: { value: 'Checkout Flow' } })
    expect(input.value).toBe('checkout-flow')
    expect(screen.getByTestId('rename-connection-branches-members')).toHaveTextContent(
      'corgi → checkout-flow'
    )
    fireEvent.click(screen.getByTestId('rename-connection-branches-save'))

    await waitFor(() =>
      expect(screen.queryByTestId('rename-connection-branches-dialog')).not.toBeInTheDocument()
    )
    expect(callsTo(request, 'worktreeOps.renameBranch')).toEqual([
      {
        worktreeId: 'wt-alpha',
        worktreePath: '/tmp/alpha/wt',
        oldBranch: 'corgi',
        newBranch: 'checkout-flow'
      },
      {
        worktreeId: 'wt-beta',
        worktreePath: '/tmp/beta/wt',
        oldBranch: 'pug',
        newBranch: 'checkout-flow'
      }
    ])
    expect(toast.success).toHaveBeenCalledWith('Branches renamed to checkout-flow')
    // The connection's own label is not touched
    expect(callsTo(request, 'connectionOps.rename')).toEqual([])
  })

  it('starts from the connection name, as a branch name', async () => {
    renderItem(makeConnection({ custom_name: 'Checkout Flow' }))

    const input = await openDialog()

    await waitFor(() => expect(input.value).toBe('checkout-flow'))
  })

  it('shows why nothing was renamed and keeps the dialog open', async () => {
    existingBranches.add('/tmp/beta:checkout-flow')
    renderItem(makeConnection())
    const input = await openDialog()

    fireEvent.change(input, { target: { value: 'checkout-flow' } })
    fireEvent.click(screen.getByTestId('rename-connection-branches-save'))

    expect(await screen.findByTestId('rename-connection-branches-error')).toHaveTextContent(
      '"beta" already has a branch named "checkout-flow".'
    )
    expect(callsTo(request, 'worktreeOps.renameBranch')).toEqual([])
    expect(screen.getByTestId('rename-connection-branches-dialog')).toBeInTheDocument()
  })

  it('warns about a branch that is already pushed', async () => {
    tracking.set('/tmp/beta/wt', 'origin/pug')
    renderItem(makeConnection())
    const input = await openDialog()

    fireEvent.change(input, { target: { value: 'checkout-flow' } })

    expect(screen.getByTestId('rename-connection-branches-pushed-warning')).toHaveTextContent(
      'Already pushed: beta.'
    )
  })

  it('cannot be saved without a name, or with the name the branches already share', async () => {
    renderItem(makeConnection({ members: [member('alpha', 'corgi'), member('beta', 'corgi')] }))
    request.mockImplementation(async (method: string): Promise<unknown> => {
      if (method === 'gitOps.getBranchInfo') {
        return { success: true, branch: { name: 'corgi', tracking: null, ahead: 0, behind: 0 } }
      }
      return null
    })
    const input = await openDialog()

    // Starts on the shared branch name: nothing to rename yet
    await waitFor(() => expect(input.value).toBe('corgi'))
    expect(screen.getByTestId('rename-connection-branches-save')).toBeDisabled()

    fireEvent.change(input, { target: { value: '' } })
    expect(screen.getByTestId('rename-connection-branches-save')).toBeDisabled()

    fireEvent.change(input, { target: { value: 'beagle' } })
    expect(screen.getByTestId('rename-connection-branches-save')).not.toBeDisabled()
  })

  it('is not offered on the base instance of a connection project', () => {
    renderItem(makeConnection({ saved_project_id: 'proj-1', is_base: 1 }))

    fireEvent.contextMenu(screen.getByTestId('connection-item-conn-1'))

    expect(screen.queryByText('Rename Branches…')).not.toBeInTheDocument()
  })
})
