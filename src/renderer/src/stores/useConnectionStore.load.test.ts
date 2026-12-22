import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetRendererRpcClientForTests, setRendererRpcClient } from '@/api/rpc-client'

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

const worktreeStoreMocks = vi.hoisted(() => ({
  addWorktreeToProject: vi.fn(),
  removeWorktreeFromProject: vi.fn(),
  createWorktree: vi.fn(),
  fireSetupScript: vi.fn()
}))

vi.mock('./useWorktreeStore', () => ({
  useWorktreeStore: {
    getState: vi.fn(() => ({
      worktreesByProject: new Map(),
      loadWorktrees: vi.fn(),
      addWorktreeToProject: worktreeStoreMocks.addWorktreeToProject,
      removeWorktreeFromProject: worktreeStoreMocks.removeWorktreeFromProject,
      createWorktree: worktreeStoreMocks.createWorktree
    }))
  },
  fireSetupScript: worktreeStoreMocks.fireSetupScript
}))

vi.mock('./useKanbanStore', () => ({
  useKanbanStore: {
    getState: vi.fn(() => ({
      isPinnedBoardActive: false,
      togglePinnedBoard: vi.fn(),
      closePinnedBoard: vi.fn()
    }))
  }
}))

import { useConnectionStore } from './useConnectionStore'
import { usePinnedStore } from './usePinnedStore'
import { useProjectStore } from './useProjectStore'
import { toast } from '@/lib/toast'

vi.mock('@/lib/toast', () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn()
  }
}))

describe('useConnectionStore connection loading', () => {
  let request: ReturnType<typeof vi.fn>

  beforeEach(() => {
    request = vi.fn(async (method: string, params?: unknown) => {
      if (method === 'connectionOps.getAll') {
        return {
          success: true,
          connections: [
            {
              id: 'connection-1',
              name: 'Hive',
              custom_name: null,
              status: 'active',
              path: '/tmp/hive-connection',
              color: null,
              pinned: 0,
              created_at: '2026-05-28T00:00:00.000Z',
              updated_at: '2026-05-28T00:00:00.000Z',
              members: []
            }
          ]
        }
      }
      if (method === 'connectionOps.create') {
        return {
          success: true,
          connection: {
            id: 'connection-created',
            name: 'Created Connection',
            custom_name: null,
            status: 'active',
            path: '/tmp/created-connection',
            color: null,
            pinned: 0,
            created_at: '2026-05-28T00:00:00.000Z',
            updated_at: '2026-05-28T00:00:00.000Z',
            members: Array.isArray((params as { worktreeIds?: unknown }).worktreeIds)
              ? (params as { worktreeIds: string[] }).worktreeIds.map((worktreeId, index) => ({
                  id: `member-${index + 1}`,
                  connection_id: 'connection-created',
                  worktree_id: worktreeId,
                  project_id: `project-${index + 1}`,
                  symlink_name: `worktree-${index + 1}`,
                  added_at: '2026-05-28T00:00:00.000Z',
                  worktree_name: `Worktree ${index + 1}`,
                  worktree_branch: `branch-${index + 1}`,
                  worktree_path: `/tmp/worktree-${index + 1}`,
                  project_name: `Project ${index + 1}`
                }))
              : []
          }
        }
      }
      if (method === 'connectionOps.delete') {
        return { success: true }
      }
      if (method === 'connectionOps.addMember') {
        return {
          success: true,
          member: {
            id: 'member-2',
            connection_id: 'connection-1',
            worktree_id: 'worktree-2',
            project_id: 'project-2',
            symlink_name: 'worktree-2',
            added_at: '2026-05-28T00:00:00.000Z',
            worktree_name: 'Worktree 2',
            worktree_branch: 'branch-2',
            worktree_path: '/tmp/worktree-2',
            project_name: 'Project 2'
          }
        }
      }
      if (method === 'connectionOps.removeMember') {
        return { success: true, connectionDeleted: false }
      }
      if (method === 'connectionOps.get') {
        return {
          success: true,
          connection: {
            id: 'connection-1',
            name: 'Hive Updated',
            custom_name: null,
            status: 'active',
            path: '/tmp/hive-connection',
            color: null,
            pinned: 0,
            created_at: '2026-05-28T00:00:00.000Z',
            updated_at: '2026-05-28T00:00:00.000Z',
            members: [
              {
                id: 'member-1',
                connection_id: 'connection-1',
                worktree_id: 'worktree-1',
                project_id: 'project-1',
                symlink_name: 'worktree-1',
                added_at: '2026-05-28T00:00:00.000Z',
                worktree_name: 'Worktree 1',
                worktree_branch: 'branch-1',
                worktree_path: '/tmp/worktree-1',
                project_name: 'Project 1'
              },
              {
                id: 'member-2',
                connection_id: 'connection-1',
                worktree_id: 'worktree-2',
                project_id: 'project-2',
                symlink_name: 'worktree-2',
                added_at: '2026-05-28T00:00:00.000Z',
                worktree_name: 'Worktree 2',
                worktree_branch: 'branch-2',
                worktree_path: '/tmp/worktree-2',
                project_name: 'Project 2'
              }
            ]
          }
        }
      }
      if (method === 'connectionOps.rename') {
        return {
          success: true,
          connection: {
            id: 'connection-1',
            name: 'Hive',
            custom_name: 'Renamed Hive',
            status: 'active',
            path: '/tmp/hive-connection',
            color: null,
            pinned: 0,
            created_at: '2026-05-28T00:00:00.000Z',
            updated_at: '2026-05-28T00:00:00.000Z',
            members: []
          }
        }
      }
      return null
    })
    setRendererRpcClient({ request, subscribe: vi.fn() })
    useConnectionStore.setState({
      connections: [],
      isLoading: false,
      error: null,
      loaded: false
    })
    usePinnedStore.setState({
      pinnedWorktreeIds: new Set<string>(),
      pinnedConnectionIds: new Set<string>(),
      pinnedProjectIds: new Set<string>(),
      loaded: false
    })
    vi.mocked(toast.error).mockClear()
    vi.mocked(toast.success).mockClear()
    worktreeStoreMocks.addWorktreeToProject.mockClear()
    worktreeStoreMocks.removeWorktreeFromProject.mockClear()
    worktreeStoreMocks.createWorktree.mockClear()
    worktreeStoreMocks.fireSetupScript.mockClear()
  })

  afterEach(() => {
    resetRendererRpcClientForTests()
  })

  it('loads connections through connectionApi RPC', async () => {
    await useConnectionStore.getState().loadConnections()

    expect(request).toHaveBeenCalledWith('connectionOps.getAll', {})
    expect(useConnectionStore.getState().connections).toEqual([
      expect.objectContaining({ id: 'connection-1', name: 'Hive' })
    ])
    expect(useConnectionStore.getState()).toMatchObject({
      isLoading: false,
      loaded: true,
      error: null
    })
  })

  it('creates connections through connectionApi RPC', async () => {
    await expect(
      useConnectionStore.getState().createConnection(['worktree-1', 'worktree-2'])
    ).resolves.toBe('connection-created')

    expect(request).toHaveBeenCalledWith('connectionOps.create', {
      worktreeIds: ['worktree-1', 'worktree-2']
    })
    expect(useConnectionStore.getState()).toMatchObject({
      selectedConnectionId: 'connection-created'
    })
    expect(useConnectionStore.getState().connections).toEqual([
      expect.objectContaining({
        id: 'connection-created',
        name: 'Created Connection',
        members: [
          expect.objectContaining({ worktree_id: 'worktree-1' }),
          expect.objectContaining({ worktree_id: 'worktree-2' })
        ]
      })
    ])
    expect(toast.success).toHaveBeenCalledWith('Connection "Created Connection" created')
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('deletes connections through connectionApi RPC', async () => {
    useConnectionStore.setState({
      connections: [
        {
          id: 'connection-1',
          name: 'Hive',
          custom_name: null,
          status: 'active',
          path: '/tmp/hive-connection',
          color: null,
          created_at: '2026-05-28T00:00:00.000Z',
          updated_at: '2026-05-28T00:00:00.000Z',
          members: []
        },
        {
          id: 'connection-2',
          name: 'Other',
          custom_name: null,
          status: 'active',
          path: '/tmp/other-connection',
          color: null,
          created_at: '2026-05-28T00:00:00.000Z',
          updated_at: '2026-05-28T00:00:00.000Z',
          members: []
        }
      ],
      selectedConnectionId: 'connection-1'
    })
    usePinnedStore.setState({
      pinnedConnectionIds: new Set(['connection-1', 'connection-2'])
    })

    await useConnectionStore.getState().deleteConnection('connection-1')

    expect(request).toHaveBeenCalledWith('connectionOps.delete', {
      connectionId: 'connection-1'
    })
    expect(useConnectionStore.getState()).toMatchObject({
      selectedConnectionId: null
    })
    expect(useConnectionStore.getState().connections).toEqual([
      expect.objectContaining({ id: 'connection-2', name: 'Other' })
    ])
    expect(usePinnedStore.getState().pinnedConnectionIds).toEqual(new Set(['connection-2']))
    expect(toast.success).toHaveBeenCalledWith('Connection deleted')
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('adds a member and reloads the connection through connectionApi RPC', async () => {
    useConnectionStore.setState({
      connections: [
        {
          id: 'connection-1',
          name: 'Hive',
          custom_name: null,
          status: 'active',
          path: '/tmp/hive-connection',
          color: null,
          created_at: '2026-05-28T00:00:00.000Z',
          updated_at: '2026-05-28T00:00:00.000Z',
          members: [
            {
              id: 'member-1',
              connection_id: 'connection-1',
              worktree_id: 'worktree-1',
              project_id: 'project-1',
              symlink_name: 'worktree-1',
              added_at: '2026-05-28T00:00:00.000Z',
              worktree_name: 'Worktree 1',
              worktree_branch: 'branch-1',
              worktree_path: '/tmp/worktree-1',
              project_name: 'Project 1'
            }
          ]
        }
      ]
    })

    await useConnectionStore.getState().addMember('connection-1', 'worktree-2')

    expect(request).toHaveBeenCalledWith('connectionOps.addMember', {
      connectionId: 'connection-1',
      worktreeId: 'worktree-2'
    })
    expect(request).toHaveBeenCalledWith('connectionOps.get', {
      connectionId: 'connection-1'
    })
    expect(useConnectionStore.getState().connections).toEqual([
      expect.objectContaining({
        id: 'connection-1',
        name: 'Hive Updated',
        members: [
          expect.objectContaining({ worktree_id: 'worktree-1' }),
          expect.objectContaining({ worktree_id: 'worktree-2' })
        ]
      })
    ])
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('removes a member and reloads the connection through connectionApi RPC', async () => {
    request.mockImplementation(async (method: string) => {
      if (method === 'connectionOps.removeMember') {
        return { success: true, connectionDeleted: false }
      }
      if (method === 'connectionOps.get') {
        return {
          success: true,
          connection: {
            id: 'connection-1',
            name: 'Hive Removed',
            custom_name: null,
            status: 'active',
            path: '/tmp/hive-connection',
            color: null,
            pinned: 0,
            created_at: '2026-05-28T00:00:00.000Z',
            updated_at: '2026-05-28T00:00:00.000Z',
            members: [
              {
                id: 'member-1',
                connection_id: 'connection-1',
                worktree_id: 'worktree-1',
                project_id: 'project-1',
                symlink_name: 'worktree-1',
                added_at: '2026-05-28T00:00:00.000Z',
                worktree_name: 'Worktree 1',
                worktree_branch: 'branch-1',
                worktree_path: '/tmp/worktree-1',
                project_name: 'Project 1'
              }
            ]
          }
        }
      }
      return null
    })
    useConnectionStore.setState({
      connections: [
        {
          id: 'connection-1',
          name: 'Hive',
          custom_name: null,
          status: 'active',
          path: '/tmp/hive-connection',
          color: null,
          created_at: '2026-05-28T00:00:00.000Z',
          updated_at: '2026-05-28T00:00:00.000Z',
          members: [
            {
              id: 'member-1',
              connection_id: 'connection-1',
              worktree_id: 'worktree-1',
              project_id: 'project-1',
              symlink_name: 'worktree-1',
              added_at: '2026-05-28T00:00:00.000Z',
              worktree_name: 'Worktree 1',
              worktree_branch: 'branch-1',
              worktree_path: '/tmp/worktree-1',
              project_name: 'Project 1'
            },
            {
              id: 'member-2',
              connection_id: 'connection-1',
              worktree_id: 'worktree-2',
              project_id: 'project-2',
              symlink_name: 'worktree-2',
              added_at: '2026-05-28T00:00:00.000Z',
              worktree_name: 'Worktree 2',
              worktree_branch: 'branch-2',
              worktree_path: '/tmp/worktree-2',
              project_name: 'Project 2'
            }
          ]
        }
      ]
    })

    await useConnectionStore.getState().removeMember('connection-1', 'worktree-2')

    expect(request).toHaveBeenCalledWith('connectionOps.removeMember', {
      connectionId: 'connection-1',
      worktreeId: 'worktree-2'
    })
    expect(request).toHaveBeenCalledWith('connectionOps.get', {
      connectionId: 'connection-1'
    })
    expect(useConnectionStore.getState().connections).toEqual([
      expect.objectContaining({
        id: 'connection-1',
        name: 'Hive Removed',
        members: [expect.objectContaining({ worktree_id: 'worktree-1' })]
      })
    ])
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('updates connection members by adding new members through the batched connectionOps.updateMembers RPC', async () => {
    request.mockImplementation(async (method: string) => {
      if (method === 'connectionOps.updateMembers') {
        return {
          success: true,
          connection: {
            id: 'connection-1',
            name: 'Hive Updated',
            custom_name: null,
            status: 'active',
            path: '/tmp/hive-connection',
            color: null,
            pinned: 0,
            created_at: '2026-05-28T00:00:00.000Z',
            updated_at: '2026-05-28T00:00:00.000Z',
            members: [
              {
                id: 'member-1',
                connection_id: 'connection-1',
                worktree_id: 'worktree-1',
                project_id: 'project-1',
                symlink_name: 'worktree-1',
                added_at: '2026-05-28T00:00:00.000Z',
                worktree_name: 'Worktree 1',
                worktree_branch: 'branch-1',
                worktree_path: '/tmp/worktree-1',
                project_name: 'Project 1'
              },
              {
                id: 'member-2',
                connection_id: 'connection-1',
                worktree_id: 'worktree-2',
                project_id: 'project-2',
                symlink_name: 'worktree-2',
                added_at: '2026-05-28T00:00:00.000Z',
                worktree_name: 'Worktree 2',
                worktree_branch: 'branch-2',
                worktree_path: '/tmp/worktree-2',
                project_name: 'Project 2'
              }
            ]
          }
        }
      }
      return null
    })
    useConnectionStore.setState({
      connections: [
        {
          id: 'connection-1',
          name: 'Hive',
          custom_name: null,
          status: 'active',
          path: '/tmp/hive-connection',
          color: null,
          created_at: '2026-05-28T00:00:00.000Z',
          updated_at: '2026-05-28T00:00:00.000Z',
          members: [
            {
              id: 'member-1',
              connection_id: 'connection-1',
              worktree_id: 'worktree-1',
              project_id: 'project-1',
              symlink_name: 'worktree-1',
              added_at: '2026-05-28T00:00:00.000Z',
              worktree_name: 'Worktree 1',
              worktree_branch: 'branch-1',
              worktree_path: '/tmp/worktree-1',
              project_name: 'Project 1'
            }
          ]
        }
      ]
    })

    await expect(
      useConnectionStore
        .getState()
        .updateConnectionMembers('connection-1', ['worktree-1', 'worktree-2'])
    ).resolves.toBe(true)

    // Exactly one batched RPC call — no per-member add/remove or reload round-trips.
    expect(request).toHaveBeenCalledWith('connectionOps.updateMembers', {
      connectionId: 'connection-1',
      worktreeIds: ['worktree-1', 'worktree-2']
    })
    expect(
      request.mock.calls.filter(([method]) => method === 'connectionOps.updateMembers')
    ).toHaveLength(1)
    expect(request).not.toHaveBeenCalledWith('connectionOps.addMember', expect.anything())
    expect(request).not.toHaveBeenCalledWith('connectionOps.get', expect.anything())
    expect(useConnectionStore.getState().connections).toEqual([
      expect.objectContaining({
        id: 'connection-1',
        name: 'Hive Updated',
        members: [
          expect.objectContaining({ worktree_id: 'worktree-1' }),
          expect.objectContaining({ worktree_id: 'worktree-2' })
        ]
      })
    ])
    expect(toast.success).toHaveBeenCalledWith('Connection updated')
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('updates connection members by removing departing members through the batched connectionOps.updateMembers RPC', async () => {
    request.mockImplementation(async (method: string) => {
      if (method === 'connectionOps.updateMembers') {
        return {
          success: true,
          connection: {
            id: 'connection-1',
            name: 'Hive Removed',
            custom_name: null,
            status: 'active',
            path: '/tmp/hive-connection',
            color: null,
            pinned: 0,
            created_at: '2026-05-28T00:00:00.000Z',
            updated_at: '2026-05-28T00:00:00.000Z',
            members: [
              {
                id: 'member-1',
                connection_id: 'connection-1',
                worktree_id: 'worktree-1',
                project_id: 'project-1',
                symlink_name: 'worktree-1',
                added_at: '2026-05-28T00:00:00.000Z',
                worktree_name: 'Worktree 1',
                worktree_branch: 'branch-1',
                worktree_path: '/tmp/worktree-1',
                project_name: 'Project 1'
              }
            ]
          }
        }
      }
      return null
    })
    useConnectionStore.setState({
      connections: [
        {
          id: 'connection-1',
          name: 'Hive',
          custom_name: null,
          status: 'active',
          path: '/tmp/hive-connection',
          color: null,
          created_at: '2026-05-28T00:00:00.000Z',
          updated_at: '2026-05-28T00:00:00.000Z',
          members: [
            {
              id: 'member-1',
              connection_id: 'connection-1',
              worktree_id: 'worktree-1',
              project_id: 'project-1',
              symlink_name: 'worktree-1',
              added_at: '2026-05-28T00:00:00.000Z',
              worktree_name: 'Worktree 1',
              worktree_branch: 'branch-1',
              worktree_path: '/tmp/worktree-1',
              project_name: 'Project 1'
            },
            {
              id: 'member-2',
              connection_id: 'connection-1',
              worktree_id: 'worktree-2',
              project_id: 'project-2',
              symlink_name: 'worktree-2',
              added_at: '2026-05-28T00:00:00.000Z',
              worktree_name: 'Worktree 2',
              worktree_branch: 'branch-2',
              worktree_path: '/tmp/worktree-2',
              project_name: 'Project 2'
            }
          ]
        }
      ]
    })

    await expect(
      useConnectionStore.getState().updateConnectionMembers('connection-1', ['worktree-1'])
    ).resolves.toBe(true)

    expect(request).toHaveBeenCalledWith('connectionOps.updateMembers', {
      connectionId: 'connection-1',
      worktreeIds: ['worktree-1']
    })
    expect(request).not.toHaveBeenCalledWith('connectionOps.removeMember', expect.anything())
    expect(request).not.toHaveBeenCalledWith('connectionOps.get', expect.anything())
    expect(useConnectionStore.getState().connections).toEqual([
      expect.objectContaining({
        id: 'connection-1',
        name: 'Hive Removed',
        members: [expect.objectContaining({ worktree_id: 'worktree-1' })]
      })
    ])
    expect(toast.success).toHaveBeenCalledWith('Connection updated')
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('resyncs the connection from the server and returns false when the batched connectionOps.updateMembers RPC reports failure', async () => {
    request.mockImplementation(async (method: string) => {
      if (method === 'connectionOps.updateMembers') {
        return { success: false, error: 'partial failure applying members' }
      }
      if (method === 'connectionOps.get') {
        return {
          success: true,
          connection: {
            id: 'connection-1',
            name: 'Hive Resynced',
            custom_name: null,
            status: 'active',
            path: '/tmp/hive-connection',
            color: null,
            pinned: 0,
            created_at: '2026-05-28T00:00:00.000Z',
            updated_at: '2026-05-28T00:00:00.000Z',
            members: [
              {
                id: 'member-1',
                connection_id: 'connection-1',
                worktree_id: 'worktree-1',
                project_id: 'project-1',
                symlink_name: 'worktree-1',
                added_at: '2026-05-28T00:00:00.000Z',
                worktree_name: 'Worktree 1',
                worktree_branch: 'branch-1',
                worktree_path: '/tmp/worktree-1',
                project_name: 'Project 1'
              },
              {
                id: 'member-2',
                connection_id: 'connection-1',
                worktree_id: 'worktree-2',
                project_id: 'project-2',
                symlink_name: 'worktree-2',
                added_at: '2026-05-28T00:00:00.000Z',
                worktree_name: 'Worktree 2',
                worktree_branch: 'branch-2',
                worktree_path: '/tmp/worktree-2',
                project_name: 'Project 2'
              }
            ]
          }
        }
      }
      return null
    })
    useConnectionStore.setState({
      connections: [
        {
          id: 'connection-1',
          name: 'Hive',
          custom_name: null,
          status: 'active',
          path: '/tmp/hive-connection',
          color: null,
          created_at: '2026-05-28T00:00:00.000Z',
          updated_at: '2026-05-28T00:00:00.000Z',
          members: [
            {
              id: 'member-1',
              connection_id: 'connection-1',
              worktree_id: 'worktree-1',
              project_id: 'project-1',
              symlink_name: 'worktree-1',
              added_at: '2026-05-28T00:00:00.000Z',
              worktree_name: 'Worktree 1',
              worktree_branch: 'branch-1',
              worktree_path: '/tmp/worktree-1',
              project_name: 'Project 1'
            }
          ]
        }
      ]
    })

    await expect(
      useConnectionStore
        .getState()
        .updateConnectionMembers('connection-1', ['worktree-1', 'worktree-2'])
    ).resolves.toBe(false)

    expect(request).toHaveBeenCalledWith('connectionOps.updateMembers', {
      connectionId: 'connection-1',
      worktreeIds: ['worktree-1', 'worktree-2']
    })
    // Best-effort resync so stale renderer state (from a possibly-partial server-side
    // apply) doesn't linger after a reported failure.
    expect(request).toHaveBeenCalledWith('connectionOps.get', { connectionId: 'connection-1' })
    expect(useConnectionStore.getState().connections).toEqual([
      expect.objectContaining({
        id: 'connection-1',
        name: 'Hive Resynced',
        members: [
          expect.objectContaining({ worktree_id: 'worktree-1' }),
          expect.objectContaining({ worktree_id: 'worktree-2' })
        ]
      })
    ])
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Failed to update connection'))
    expect(toast.success).not.toHaveBeenCalled()
  })

  it('renames a connection through connectionApi RPC', async () => {
    useConnectionStore.setState({
      connections: [
        {
          id: 'connection-1',
          name: 'Hive',
          custom_name: null,
          status: 'active',
          path: '/tmp/hive-connection',
          color: null,
          created_at: '2026-05-28T00:00:00.000Z',
          updated_at: '2026-05-28T00:00:00.000Z',
          members: []
        }
      ]
    })

    await useConnectionStore.getState().renameConnection('connection-1', 'Renamed Hive')

    expect(request).toHaveBeenCalledWith('connectionOps.rename', {
      connectionId: 'connection-1',
      customName: 'Renamed Hive'
    })
    expect(useConnectionStore.getState().connections).toEqual([
      expect.objectContaining({
        id: 'connection-1',
        custom_name: 'Renamed Hive'
      })
    ])
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('applies the connection-mode name as a rename after creating the connection', async () => {
    const baseRequest = request.getMockImplementation()!
    request.mockImplementation(async (method: string, params?: unknown) => {
      if (method === 'connectionOps.rename') {
        const { connectionId, customName } = params as {
          connectionId: string
          customName: string | null
        }
        return { success: true, connection: { id: connectionId, custom_name: customName } }
      }
      return baseRequest(method, params)
    })

    const store = useConnectionStore.getState()
    store.enterConnectionMode('worktree-1')
    store.toggleConnectionModeWorktree('worktree-2')
    store.setConnectionModeName('  Checkout flow  ')
    await useConnectionStore.getState().finalizeConnection()

    expect(request).toHaveBeenCalledWith('connectionOps.create', {
      worktreeIds: ['worktree-1', 'worktree-2']
    })
    expect(request).toHaveBeenCalledWith('connectionOps.rename', {
      connectionId: 'connection-created',
      customName: 'Checkout flow'
    })
    expect(useConnectionStore.getState().connections).toEqual([
      expect.objectContaining({ id: 'connection-created', custom_name: 'Checkout flow' })
    ])
    expect(toast.success).toHaveBeenCalledWith('Connection "Checkout flow" created')
    // Leaving connection mode clears the typed name
    expect(useConnectionStore.getState()).toMatchObject({
      connectionModeActive: false,
      connectionModeName: ''
    })
  })

  it('skips the rename when no connection-mode name was typed', async () => {
    const store = useConnectionStore.getState()
    store.enterConnectionMode('worktree-1')
    store.toggleConnectionModeWorktree('worktree-2')
    await useConnectionStore.getState().finalizeConnection()

    expect(request).toHaveBeenCalledWith('connectionOps.create', expect.anything())
    expect(request).not.toHaveBeenCalledWith('connectionOps.rename', expect.anything())
    expect(toast.success).toHaveBeenCalledWith('Connection "Created Connection" created')
  })

  describe('quickCreateConnection', () => {
    const projects = [
      { id: 'project-1', path: '/tmp/project-1', name: 'Project 1' },
      { id: 'project-2', path: '/tmp/project-2', name: 'Project 2' }
    ]

    const worktreeFor = (projectId: string): Record<string, unknown> => ({
      id: `worktree-${projectId}`,
      project_id: projectId,
      name: `wt-${projectId}`,
      branch_name: `branch-${projectId}`,
      path: `/tmp/${projectId}/wt`,
      status: 'active',
      is_default: false,
      branch_renamed: 0,
      last_message_at: null,
      session_titles: '[]',
      last_model_provider_id: null,
      last_model_id: null,
      last_model_variant: null,
      attachments: '[]',
      pinned: 0,
      context: null,
      github_pr_number: null,
      github_pr_url: null,
      base_branch: null,
      created_at: '2026-05-28T00:00:00.000Z',
      last_accessed_at: '2026-05-28T00:00:00.000Z'
    })

    it('returns null without creating anything when fewer than two projects are given', async () => {
      const result = await useConnectionStore.getState().quickCreateConnection([projects[0]])

      expect(result).toBeNull()
      expect(request).not.toHaveBeenCalledWith('worktreeOps.create', expect.anything())
      expect(request).not.toHaveBeenCalledWith('connectionOps.create', expect.anything())
    })

    it('creates a worktree per project then a single connection, without touching worktree selection', async () => {
      request.mockImplementation(async (method: string, params?: unknown) => {
        if (method === 'worktreeOps.create') {
          const { projectId } = params as { projectId: string }
          return { success: true, worktree: worktreeFor(projectId) }
        }
        if (method === 'connectionOps.create') {
          const { worktreeIds } = params as { worktreeIds: string[] }
          return {
            success: true,
            connection: {
              id: 'connection-created',
              name: 'Created Connection',
              custom_name: null,
              status: 'active',
              path: '/tmp/created-connection',
              color: null,
              pinned: 0,
              created_at: '2026-05-28T00:00:00.000Z',
              updated_at: '2026-05-28T00:00:00.000Z',
              members: worktreeIds.map((worktreeId, index) => ({
                id: `member-${index + 1}`,
                connection_id: 'connection-created',
                worktree_id: worktreeId,
                project_id: `project-${index + 1}`,
                symlink_name: `worktree-${index + 1}`,
                added_at: '2026-05-28T00:00:00.000Z',
                worktree_name: `Worktree ${index + 1}`,
                worktree_branch: `branch-${index + 1}`,
                worktree_path: `/tmp/worktree-${index + 1}`,
                project_name: `Project ${index + 1}`
              }))
            }
          }
        }
        return null
      })

      const result = await useConnectionStore.getState().quickCreateConnection(projects)

      expect(result).toBe('connection-created')
      expect(request).toHaveBeenCalledWith('worktreeOps.create', {
        projectId: 'project-1',
        projectPath: '/tmp/project-1',
        projectName: 'Project 1'
      })
      expect(request).toHaveBeenCalledWith('worktreeOps.create', {
        projectId: 'project-2',
        projectPath: '/tmp/project-2',
        projectName: 'Project 2'
      })
      expect(request).toHaveBeenCalledWith('connectionOps.create', {
        worktreeIds: ['worktree-project-1', 'worktree-project-2']
      })

      expect(worktreeStoreMocks.addWorktreeToProject).toHaveBeenCalledTimes(2)
      expect(worktreeStoreMocks.addWorktreeToProject).toHaveBeenNthCalledWith(
        1,
        'project-1',
        expect.objectContaining({ id: 'worktree-project-1' })
      )
      expect(worktreeStoreMocks.addWorktreeToProject).toHaveBeenNthCalledWith(
        2,
        'project-2',
        expect.objectContaining({ id: 'worktree-project-2' })
      )
      expect(worktreeStoreMocks.fireSetupScript).toHaveBeenCalledTimes(2)
      expect(worktreeStoreMocks.fireSetupScript).toHaveBeenNthCalledWith(
        1,
        'project-1',
        'worktree-project-1',
        '/tmp/project-1/wt'
      )
      expect(worktreeStoreMocks.fireSetupScript).toHaveBeenNthCalledWith(
        2,
        'project-2',
        'worktree-project-2',
        '/tmp/project-2/wt'
      )
      // Setup scripts must only fire once every worktree create has succeeded — every
      // addWorktreeToProject call (one per successful create) happens before any fireSetupScript
      // call, never interleaved with the per-project create loop.
      const lastAddCallOrder = Math.max(
        ...worktreeStoreMocks.addWorktreeToProject.mock.invocationCallOrder
      )
      const firstFireCallOrder = Math.min(
        ...worktreeStoreMocks.fireSetupScript.mock.invocationCallOrder
      )
      expect(firstFireCallOrder).toBeGreaterThan(lastAddCallOrder)

      // Deliberately inserts WITHOUT selecting: no selecting createWorktree action, no rollback.
      expect(worktreeStoreMocks.createWorktree).not.toHaveBeenCalled()
      expect(worktreeStoreMocks.removeWorktreeFromProject).not.toHaveBeenCalled()
      expect(request).not.toHaveBeenCalledWith('worktreeOps.delete', expect.anything())
      expect(toast.error).not.toHaveBeenCalled()
    })

    describe('with autoPull: true', () => {
      const connectionOver = (worktreeIds: string[]): Record<string, unknown> => ({
        id: 'connection-created',
        name: 'Created Connection',
        custom_name: null,
        status: 'active',
        path: '/tmp/created-connection',
        color: null,
        pinned: 0,
        created_at: '2026-05-28T00:00:00.000Z',
        updated_at: '2026-05-28T00:00:00.000Z',
        members: worktreeIds.map((worktreeId, index) => ({
          id: `member-${index + 1}`,
          connection_id: 'connection-created',
          worktree_id: worktreeId
        }))
      })

      /** Project 2's pull answers `project2Pull`; everything else goes through. */
      const respond =
        (project2Pull: Record<string, unknown>) =>
        async (method: string, params?: unknown): Promise<unknown> => {
          if (method === 'gitOps.getBranchInfo') {
            return {
              success: true,
              branch: { name: 'main', tracking: 'origin/main', ahead: 0, behind: 0 }
            }
          }
          // The pull of the checkout's Pull button, not the fast-forward-only sync
          if (method === 'gitOps.pull') {
            const { worktreePath } = params as { worktreePath: string }
            return worktreePath === '/tmp/project-2'
              ? project2Pull
              : { success: true, updated: false }
          }
          if (method === 'gitOps.getFileStatuses') return { success: true, files: [] }
          if (method === 'worktreeOps.create') {
            const { projectId } = params as { projectId: string }
            return { success: true, worktree: worktreeFor(projectId) }
          }
          if (method === 'connectionOps.create') {
            const { worktreeIds } = params as { worktreeIds: string[] }
            return { success: true, connection: connectionOver(worktreeIds) }
          }
          return null
        }

      it('pulls every project, then creates the worktrees without a second pull, passing progress on', async () => {
        request.mockImplementation(respond({ success: true, updated: true }))
        const onProgress = vi.fn()

        const result = await useConnectionStore
          .getState()
          .quickCreateConnection(projects, { autoPull: true, onProgress })

        expect(result).toBe('connection-created')
        expect(request).toHaveBeenCalledWith(
          'gitOps.pull',
          expect.objectContaining({ worktreePath: '/tmp/project-1' })
        )
        expect(request).toHaveBeenCalledWith(
          'gitOps.pull',
          expect.objectContaining({ worktreePath: '/tmp/project-2' })
        )
        expect(request).not.toHaveBeenCalledWith('gitOps.syncBranchWithOrigin', expect.anything())
        expect(request).toHaveBeenCalledWith('worktreeOps.create', {
          projectId: 'project-1',
          projectPath: '/tmp/project-1',
          projectName: 'Project 1',
          autoPull: false
        })
        expect(request).toHaveBeenCalledWith('worktreeOps.create', {
          projectId: 'project-2',
          projectPath: '/tmp/project-2',
          projectName: 'Project 2',
          autoPull: false
        })
        expect(onProgress).toHaveBeenCalledWith({
          projectId: 'project-2',
          step: 'pull',
          status: 'done'
        })
        expect(onProgress).toHaveBeenLastCalledWith({
          projectId: 'project-2',
          step: 'worktree',
          status: 'done'
        })
        expect(toast.error).not.toHaveBeenCalled()
      })

      it('creates nothing and toasts the reason when a pull fails', async () => {
        request.mockImplementation(
          respond({
            success: false,
            error: 'error: Your local changes to the following files would be overwritten by merge:'
          })
        )
        useConnectionStore.setState({ selectedConnectionId: 'connection-other' })

        const result = await useConnectionStore
          .getState()
          .quickCreateConnection(projects, { autoPull: true })

        expect(result).toBeNull()
        expect(request).not.toHaveBeenCalledWith('worktreeOps.create', expect.anything())
        expect(request).not.toHaveBeenCalledWith('connectionOps.create', expect.anything())
        expect(toast.error).toHaveBeenCalledTimes(1)
        expect(toast.error).toHaveBeenCalledWith(
          expect.stringMatching(/^Could not pull "Project 2": uncommitted changes on main conflict/)
        )
        expect(useConnectionStore.getState().selectedConnectionId).toBe('connection-other')
      })

      it('hands the reason to onError in place of the toast', async () => {
        request.mockImplementation(
          respond({
            success: false,
            error: 'error: Your local changes to the following files would be overwritten by merge:'
          })
        )
        const onError = vi.fn()

        const result = await useConnectionStore
          .getState()
          .quickCreateConnection(projects, { autoPull: true, onError })

        expect(result).toBeNull()
        expect(onError).toHaveBeenCalledTimes(1)
        expect(onError).toHaveBeenCalledWith(expect.stringContaining('Could not pull "Project 2"'))
        expect(toast.error).not.toHaveBeenCalled()
      })
    })

    it('rolls back already-created worktrees and skips connection creation when a create fails, without ever firing setup scripts', async () => {
      request.mockImplementation(async (method: string, params?: unknown) => {
        if (method === 'worktreeOps.create') {
          const { projectId } = params as { projectId: string }
          if (projectId === 'project-2') {
            return { success: false, error: 'disk full' }
          }
          return { success: true, worktree: worktreeFor(projectId) }
        }
        if (method === 'worktreeOps.delete') {
          return { success: true }
        }
        return null
      })

      const result = await useConnectionStore.getState().quickCreateConnection(projects)

      expect(result).toBeNull()
      // The first (successful) worktree is deleted, non-archiving.
      expect(request).toHaveBeenCalledWith('worktreeOps.delete', {
        worktreeId: 'worktree-project-1',
        worktreePath: '/tmp/project-1/wt',
        branchName: 'branch-project-1',
        projectPath: '/tmp/project-1',
        archive: false
      })
      expect(worktreeStoreMocks.removeWorktreeFromProject).toHaveBeenCalledWith(
        'project-1',
        'worktree-project-1'
      )
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Project 2'))
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('disk full'))
      // No connection is created when a worktree create fails.
      expect(request).not.toHaveBeenCalledWith('connectionOps.create', expect.anything())
      // The setup script for the rolled-back worktree must never fire — a create failure
      // partway through must not race a setup script against the rollback deletion.
      expect(worktreeStoreMocks.fireSetupScript).not.toHaveBeenCalled()
    })

    it('does not remove a rolled-back worktree from the store when the rollback delete itself fails', async () => {
      request.mockImplementation(async (method: string, params?: unknown) => {
        if (method === 'worktreeOps.create') {
          const { projectId } = params as { projectId: string }
          if (projectId === 'project-2') {
            return { success: false, error: 'disk full' }
          }
          return { success: true, worktree: worktreeFor(projectId) }
        }
        if (method === 'worktreeOps.delete') {
          // Rollback's own delete call fails — the worktree still exists on disk.
          return { success: false, error: 'delete failed' }
        }
        return null
      })

      const result = await useConnectionStore.getState().quickCreateConnection(projects)

      expect(result).toBeNull()
      expect(request).toHaveBeenCalledWith('worktreeOps.delete', {
        worktreeId: 'worktree-project-1',
        worktreePath: '/tmp/project-1/wt',
        branchName: 'branch-project-1',
        projectPath: '/tmp/project-1',
        archive: false
      })
      // The delete failed, so the worktree still exists — it must not be hidden from the
      // sidebar by removing it from the store.
      expect(worktreeStoreMocks.removeWorktreeFromProject).not.toHaveBeenCalled()
      expect(worktreeStoreMocks.fireSetupScript).not.toHaveBeenCalled()
    })
  })

  describe('duplicateConnection', () => {
    const storeProjects = [
      { id: 'project-1', path: '/tmp/project-1', name: 'Project 1' },
      { id: 'project-2', path: '/tmp/project-2', name: 'Project 2' },
      { id: 'project-3', path: '/tmp/project-3', name: 'Project 3' }
    ]

    const memberOf = (projectId: string, worktreeId: string): Record<string, unknown> => ({
      id: `member-${worktreeId}`,
      connection_id: 'connection-source',
      worktree_id: worktreeId,
      project_id: projectId,
      symlink_name: projectId,
      added_at: '2026-05-28T00:00:00.000Z',
      worktree_name: worktreeId,
      worktree_branch: worktreeId,
      worktree_path: `/tmp/${projectId}/${worktreeId}`,
      project_name: projectId
    })

    const sourceConnection = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
      id: 'connection-source',
      name: 'Project 2 + Project 1',
      custom_name: 'My feature',
      status: 'active',
      path: '/tmp/connection-source',
      color: null,
      created_at: '2026-05-28T00:00:00.000Z',
      updated_at: '2026-05-28T00:00:00.000Z',
      members: [memberOf('project-2', 'wt-b'), memberOf('project-1', 'wt-a')],
      ...extra
    })

    let quickCreateConnection: ReturnType<typeof vi.fn>
    let originalQuickCreateConnection: ReturnType<
      typeof useConnectionStore.getState
    >['quickCreateConnection']

    beforeEach(() => {
      originalQuickCreateConnection = useConnectionStore.getState().quickCreateConnection
      quickCreateConnection = vi.fn().mockResolvedValue('connection-duplicate')
      useConnectionStore.setState({ quickCreateConnection } as never)
      useProjectStore.setState({ projects: storeProjects } as never)
    })

    afterEach(() => {
      useConnectionStore.setState({ quickCreateConnection: originalQuickCreateConnection })
      useProjectStore.setState({ projects: [] })
    })

    it("quick-creates a connection from the source connection's projects, in member order", async () => {
      useConnectionStore.setState({ connections: [sourceConnection()] } as never)

      const result = await useConnectionStore.getState().duplicateConnection('connection-source')

      expect(result).toBe('connection-duplicate')
      expect(quickCreateConnection).toHaveBeenCalledTimes(1)
      expect(quickCreateConnection).toHaveBeenCalledWith(
        [storeProjects[1], storeProjects[0]],
        undefined
      )
      expect(toast.error).not.toHaveBeenCalled()
    })

    it('uses each project once even when several members share a project', async () => {
      useConnectionStore.setState({
        connections: [
          sourceConnection({
            members: [
              memberOf('project-1', 'wt-a'),
              memberOf('project-2', 'wt-b'),
              memberOf('project-1', 'wt-c')
            ]
          })
        ]
      } as never)

      await useConnectionStore.getState().duplicateConnection('connection-source')

      expect(quickCreateConnection).toHaveBeenCalledWith(
        [storeProjects[0], storeProjects[1]],
        undefined
      )
    })

    it('keeps the duplicate of a connection-project instance under the same project', async () => {
      useConnectionStore.setState({
        connections: [sourceConnection({ saved_project_id: 'saved-project-1' })]
      } as never)

      await useConnectionStore.getState().duplicateConnection('connection-source')

      expect(quickCreateConnection).toHaveBeenCalledWith([storeProjects[1], storeProjects[0]], {
        savedProjectId: 'saved-project-1'
      })
    })

    it('errors without creating anything when a member project no longer exists', async () => {
      useConnectionStore.setState({
        connections: [
          sourceConnection({
            members: [memberOf('project-1', 'wt-a'), memberOf('project-gone', 'wt-x')]
          })
        ]
      } as never)

      const result = await useConnectionStore.getState().duplicateConnection('connection-source')

      expect(result).toBeNull()
      expect(quickCreateConnection).not.toHaveBeenCalled()
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('no longer exists'))
    })

    it('errors without creating anything when the connection spans fewer than two projects', async () => {
      useConnectionStore.setState({
        connections: [sourceConnection({ members: [memberOf('project-1', 'wt-a')] })]
      } as never)

      const result = await useConnectionStore.getState().duplicateConnection('connection-source')

      expect(result).toBeNull()
      expect(quickCreateConnection).not.toHaveBeenCalled()
      expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('at least 2 projects'))
    })

    it('errors when the connection is unknown', async () => {
      useConnectionStore.setState({ connections: [] })

      const result = await useConnectionStore.getState().duplicateConnection('missing')

      expect(result).toBeNull()
      expect(quickCreateConnection).not.toHaveBeenCalled()
      expect(toast.error).toHaveBeenCalledWith('Connection not found')
    })
  })
})
