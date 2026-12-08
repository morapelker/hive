import type { ConnectionWithMembers, RecentConnectionEntry } from '@shared/types/connection'
import type { Project } from '@shared/types/project'
import { getRendererRpcClient } from './rpc-client'

type ConnectionGetResult = {
  success: boolean
  connection?: ConnectionWithMembers
  error?: string
}

type ConnectionGetAllResult = {
  success: boolean
  connections?: ConnectionWithMembers[]
  error?: string
}

type ConnectionCreateResult = {
  success: boolean
  connection?: ConnectionWithMembers
  error?: string
}

type ConnectionAddMemberResult = {
  success: boolean
  member?: ConnectionWithMembers['members'][0]
  error?: string
}

type ConnectionRemoveMemberResult = {
  success: boolean
  connectionDeleted?: boolean
  error?: string
}

type ConnectionRenameResult = {
  success: boolean
  connection?: ConnectionWithMembers
  error?: string
}

type ConnectionUpdateMembersResult = {
  success: boolean
  connection?: ConnectionWithMembers
  connectionDeleted?: boolean
  error?: string
}

type RecentConnectionsResult = {
  success: boolean
  entries?: RecentConnectionEntry[]
  error?: string
}

type ConnectionMutationResult = {
  success: boolean
  error?: string
}

type ConnectionSaveAsProjectResult = {
  success: boolean
  project?: Project
  connection?: ConnectionWithMembers
  /** The new project's base instance (member default worktrees), when created. */
  baseConnection?: ConnectionWithMembers
  error?: string
}

type ConnectionCreateProjectResult = {
  success: boolean
  project?: Project
  /** The new project's base instance (member default worktrees), when created. */
  baseConnection?: ConnectionWithMembers
  error?: string
}

type ConnectionUpdateProjectMembersResult = {
  success: boolean
  project?: Project
  error?: string
}

export const connectionApi = {
  addMember: async (connectionId: string, worktreeId: string): Promise<ConnectionAddMemberResult> =>
    getRendererRpcClient().request<ConnectionAddMemberResult>('connectionOps.addMember', {
      connectionId,
      worktreeId
    }),
  create: async (
    worktreeIds: string[],
    opts?: { savedProjectId?: string }
  ): Promise<ConnectionCreateResult> =>
    getRendererRpcClient().request<ConnectionCreateResult>('connectionOps.create', {
      worktreeIds,
      ...(opts?.savedProjectId ? { savedProjectId: opts.savedProjectId } : {})
    }),
  saveAsProject: async (connectionId: string): Promise<ConnectionSaveAsProjectResult> =>
    getRendererRpcClient().request<ConnectionSaveAsProjectResult>('connectionOps.saveAsProject', {
      connectionId
    }),
  /** Create a connection project from git projects: no source connection, no new worktrees. */
  createProject: async (
    memberProjectIds: string[],
    name?: string
  ): Promise<ConnectionCreateProjectResult> =>
    getRendererRpcClient().request<ConnectionCreateProjectResult>('connectionOps.createProject', {
      memberProjectIds,
      ...(name ? { name } : {})
    }),
  delete: async (connectionId: string): Promise<{ success: boolean; error?: string }> =>
    getRendererRpcClient().request<{ success: boolean; error?: string }>('connectionOps.delete', {
      connectionId
    }),
  get: async (connectionId: string): Promise<ConnectionGetResult> =>
    getRendererRpcClient().request<ConnectionGetResult>('connectionOps.get', { connectionId }),
  getAll: async (): Promise<ConnectionGetAllResult> =>
    getRendererRpcClient().request<ConnectionGetAllResult>('connectionOps.getAll', {}),
  getPinned: async (): Promise<ConnectionWithMembers[]> =>
    getRendererRpcClient().request<ConnectionWithMembers[]>('connectionOps.getPinned', {}),
  getRecentConnections: async (): Promise<RecentConnectionsResult> =>
    getRendererRpcClient().request<RecentConnectionsResult>('connectionOps.getRecentConnections', {}),
  openInEditor: async (connectionPath: string): Promise<ConnectionMutationResult> =>
    getRendererRpcClient().request<ConnectionMutationResult>('connectionOps.openInEditor', {
      connectionPath
    }),
  openInTerminal: async (connectionPath: string): Promise<ConnectionMutationResult> =>
    getRendererRpcClient().request<ConnectionMutationResult>('connectionOps.openInTerminal', {
      connectionPath
    }),
  removeMember: async (
    connectionId: string,
    worktreeId: string
  ): Promise<ConnectionRemoveMemberResult> =>
    getRendererRpcClient().request<ConnectionRemoveMemberResult>('connectionOps.removeMember', {
      connectionId,
      worktreeId
    }),
  removeWorktreeFromAll: async (
    worktreeId: string
  ): Promise<{ success: boolean; error?: string }> =>
    getRendererRpcClient().request<{ success: boolean; error?: string }>(
      'connectionOps.removeWorktreeFromAll',
      { worktreeId }
    ),
  rename: async (
    connectionId: string,
    customName: string | null
  ): Promise<ConnectionRenameResult> =>
    getRendererRpcClient().request<ConnectionRenameResult>('connectionOps.rename', {
      connectionId,
      customName
    }),
  setPinned: async (
    connectionId: string,
    pinned: boolean
  ): Promise<{ success: boolean; error?: string }> =>
    getRendererRpcClient().request<{ success: boolean; error?: string }>(
      'connectionOps.setPinned',
      { connectionId, pinned }
    ),
  setRecentConnectionNote: async (
    entryId: string,
    note: string | null
  ): Promise<ConnectionMutationResult> =>
    getRendererRpcClient().request<ConnectionMutationResult>(
      'connectionOps.setRecentConnectionNote',
      { entryId, note }
    ),
  updateMembers: async (
    connectionId: string,
    worktreeIds: string[]
  ): Promise<ConnectionUpdateMembersResult> =>
    getRendererRpcClient().request<ConnectionUpdateMembersResult>('connectionOps.updateMembers', {
      connectionId,
      worktreeIds
    }),
  /** Replace a connection project's member projects; only future instances pick it up. */
  updateProjectMembers: async (
    projectId: string,
    memberProjectIds: string[]
  ): Promise<ConnectionUpdateProjectMembersResult> =>
    getRendererRpcClient().request<ConnectionUpdateProjectMembersResult>(
      'connectionOps.updateProjectMembers',
      { projectId, memberProjectIds }
    )
}
