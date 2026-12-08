import { Effect } from 'effect'
import { z } from 'zod'
import { getDatabase } from '../../../main/db'
import {
  addConnectionMemberOp,
  createConnectionOp,
  createConnectionProjectOp,
  deleteConnectionOp,
  ensureConnectionProjectBaseInstancesOp,
  getAllConnectionsOp,
  getConnectionOp,
  getPinnedConnectionsOp,
  getRecentConnectionsOp,
  removeConnectionMemberOp,
  removeWorktreeFromAllConnectionsOp,
  renameConnectionOp,
  saveConnectionAsProjectOp,
  setConnectionPinnedOp,
  setRecentConnectionNoteOp,
  updateConnectionMembersOp,
  updateConnectionProjectMembersOp
} from '../../../main/services/connection-ops'
import { telemetryService } from '../../../main/services/telemetry-service'
import type { ConnectionWithMembers, RecentConnectionEntry } from '../../../shared/types/connection'
import type { Project } from '../../../shared/types/project'
import type { RpcHandler } from '../router'

export interface ConnectionOpsCreateResult {
  readonly success: boolean
  readonly connection?: ConnectionWithMembers
  readonly error?: string
}

export interface ConnectionOpsGetAllResult {
  readonly success: boolean
  readonly connections?: ConnectionWithMembers[]
  readonly error?: string
}

export interface ConnectionOpsGetResult {
  readonly success: boolean
  readonly connection?: ConnectionWithMembers
  readonly error?: string
}

export interface ConnectionOpsDeleteResult {
  readonly success: boolean
  readonly error?: string
}

export interface ConnectionOpsAddMemberResult {
  readonly success: boolean
  readonly member?: ConnectionWithMembers['members'][0]
  readonly error?: string
}

export interface ConnectionOpsRemoveMemberResult {
  readonly success: boolean
  readonly connectionDeleted?: boolean
  readonly error?: string
}

export interface ConnectionOpsOpenInTerminalResult {
  readonly success: boolean
  readonly error?: string
}

export interface ConnectionOpsOpenInEditorResult {
  readonly success: boolean
  readonly error?: string
}

export interface ConnectionOpsRemoveWorktreeFromAllResult {
  readonly success: boolean
  readonly error?: string
}

export interface ConnectionOpsRenameResult {
  readonly success: boolean
  readonly connection?: ConnectionWithMembers
  readonly error?: string
}

export interface ConnectionOpsSetPinnedResult {
  readonly success: boolean
  readonly error?: string
}

export interface ConnectionOpsUpdateMembersResult {
  readonly success: boolean
  readonly connection?: ConnectionWithMembers
  readonly connectionDeleted?: boolean
  readonly error?: string
}

export interface ConnectionOpsGetRecentResult {
  readonly success: boolean
  readonly entries?: RecentConnectionEntry[]
  readonly error?: string
}

export interface ConnectionOpsSetRecentNoteResult {
  readonly success: boolean
  readonly error?: string
}

export interface ConnectionOpsSaveAsProjectResult {
  readonly success: boolean
  readonly project?: Project
  readonly connection?: ConnectionWithMembers
  /** The new project's base instance (member default worktrees), when created. */
  readonly baseConnection?: ConnectionWithMembers
  readonly error?: string
}

export interface ConnectionOpsCreateProjectResult {
  readonly success: boolean
  readonly project?: Project
  /** The new project's base instance (member default worktrees), when created. */
  readonly baseConnection?: ConnectionWithMembers
  readonly error?: string
}

export interface ConnectionOpsUpdateProjectMembersResult {
  readonly success: boolean
  readonly project?: Project
  readonly error?: string
}

export interface ConnectionOpsRpcService {
  readonly create: (
    worktreeIds: string[],
    savedProjectId?: string | null
  ) => Effect.Effect<ConnectionOpsCreateResult, unknown, never>
  /** Optional so fully-enumerated test mocks keep compiling (same pattern as WorktreeOps getContext?). */
  readonly saveAsProject?: (
    connectionId: string
  ) => Effect.Effect<ConnectionOpsSaveAsProjectResult, unknown, never>
  /** Create a connection project from git projects, with no source connection. Optional like saveAsProject. */
  readonly createProject?: (
    memberProjectIds: string[],
    name?: string
  ) => Effect.Effect<ConnectionOpsCreateProjectResult, unknown, never>
  /** Replace a connection project's member projects (future instances only). Optional like saveAsProject. */
  readonly updateProjectMembers?: (
    projectId: string,
    memberProjectIds: string[]
  ) => Effect.Effect<ConnectionOpsUpdateProjectMembersResult, unknown, never>
  readonly addMember: (
    connectionId: string,
    worktreeId: string
  ) => Effect.Effect<ConnectionOpsAddMemberResult, unknown, never>
  readonly removeMember: (
    connectionId: string,
    worktreeId: string
  ) => Effect.Effect<ConnectionOpsRemoveMemberResult, unknown, never>
  readonly openInTerminal: (
    connectionPath: string
  ) => Effect.Effect<ConnectionOpsOpenInTerminalResult, unknown, never>
  readonly openInEditor: (
    connectionPath: string
  ) => Effect.Effect<ConnectionOpsOpenInEditorResult, unknown, never>
  readonly removeWorktreeFromAll: (
    worktreeId: string
  ) => Effect.Effect<ConnectionOpsRemoveWorktreeFromAllResult, unknown, never>
  readonly rename: (
    connectionId: string,
    customName: string | null
  ) => Effect.Effect<ConnectionOpsRenameResult, unknown, never>
  readonly setPinned: (
    connectionId: string,
    pinned: boolean
  ) => Effect.Effect<ConnectionOpsSetPinnedResult, unknown, never>
  readonly getPinned: () => Effect.Effect<ConnectionWithMembers[], unknown, never>
  readonly getAll: () => Effect.Effect<ConnectionOpsGetAllResult, unknown, never>
  readonly get: (connectionId: string) => Effect.Effect<ConnectionOpsGetResult, unknown, never>
  readonly delete: (
    connectionId: string
  ) => Effect.Effect<ConnectionOpsDeleteResult, unknown, never>
  readonly updateMembers: (
    connectionId: string,
    worktreeIds: string[]
  ) => Effect.Effect<ConnectionOpsUpdateMembersResult, unknown, never>
  readonly getRecentConnections: () => Effect.Effect<ConnectionOpsGetRecentResult, unknown, never>
  readonly setRecentConnectionNote: (
    entryId: string,
    note: string | null
  ) => Effect.Effect<ConnectionOpsSetRecentNoteResult, unknown, never>
}

const emptyParamsSchema = z.union([z.object({}).strict(), z.undefined(), z.null()])
const createParamsSchema = z
  .object({
    worktreeIds: z.array(z.string().min(1)),
    savedProjectId: z.string().min(1).optional()
  })
  .strict()
const connectionIdParamsSchema = z.object({ connectionId: z.string().min(1) }).strict()
const connectionPathParamsSchema = z.object({ connectionPath: z.string().min(1) }).strict()
const worktreeIdParamsSchema = z.object({ worktreeId: z.string().min(1) }).strict()
const renameParamsSchema = z
  .object({
    connectionId: z.string().min(1),
    customName: z.string().nullable()
  })
  .strict()
const setPinnedParamsSchema = z
  .object({
    connectionId: z.string().min(1),
    pinned: z.boolean()
  })
  .strict()
const connectionMemberParamsSchema = z
  .object({
    connectionId: z.string().min(1),
    worktreeId: z.string().min(1)
  })
  .strict()
const updateMembersParamsSchema = z
  .object({
    connectionId: z.string().min(1),
    worktreeIds: z.array(z.string().min(1)).min(1)
  })
  .strict()
const createProjectParamsSchema = z
  .object({
    memberProjectIds: z.array(z.string().min(1)).min(2),
    name: z.string().optional()
  })
  .strict()
const updateProjectMembersParamsSchema = z
  .object({
    projectId: z.string().min(1),
    memberProjectIds: z.array(z.string().min(1)).min(2)
  })
  .strict()
const setRecentNoteParamsSchema = z
  .object({
    entryId: z.string().min(1),
    note: z.string().nullable()
  })
  .strict()

export const makeLiveConnectionOpsRpcService = (): ConnectionOpsRpcService => ({
  create: (worktreeIds, savedProjectId) =>
    Effect.tryPromise({
      try: async () => {
        const db = getDatabase()
        const result = await createConnectionOp(db, worktreeIds, savedProjectId)
        if (result.success) {
          telemetryService.track('connection_created')
        }
        return result
      },
      catch: (cause) => cause
    }),
  saveAsProject: (connectionId) =>
    Effect.tryPromise({
      try: async () => {
        const db = getDatabase()
        const result = await saveConnectionAsProjectOp(db, connectionId)
        if (result.success) {
          telemetryService.track('connection_saved_as_project')
        }
        return result
      },
      catch: (cause) => cause
    }),
  createProject: (memberProjectIds, name) =>
    Effect.tryPromise({
      try: async () => {
        const db = getDatabase()
        const result = await createConnectionProjectOp(db, memberProjectIds, name)
        if (result.success) {
          telemetryService.track('connection_project_created')
        }
        return result
      },
      catch: (cause) => cause
    }),
  updateProjectMembers: (projectId, memberProjectIds) =>
    Effect.tryPromise({
      try: async () => {
        const db = getDatabase()
        const result = await updateConnectionProjectMembersOp(db, projectId, memberProjectIds)
        if (result.success) {
          telemetryService.track('connection_project_members_updated')
        }
        return result
      },
      catch: (cause) => cause
    }),
  addMember: (connectionId, worktreeId) =>
    Effect.tryPromise({
      try: async () => {
        const db = getDatabase()
        return addConnectionMemberOp(db, connectionId, worktreeId)
      },
      catch: (cause) => cause
    }),
  removeMember: (connectionId, worktreeId) =>
    Effect.tryPromise({
      try: async () => {
        const db = getDatabase()
        return removeConnectionMemberOp(db, connectionId, worktreeId)
      },
      catch: (cause) => cause
    }),
  openInTerminal: (connectionPath) =>
    Effect.tryPromise({
      try: async () => {
        const { openPathWithPreferredTerminal } =
          await import('../../../main/services/settings-openers')
        return openPathWithPreferredTerminal(connectionPath)
      },
      catch: (cause) => cause
    }),
  openInEditor: (connectionPath) =>
    Effect.tryPromise({
      try: async () => {
        const { openPathWithPreferredEditor } =
          await import('../../../main/services/settings-openers')
        return openPathWithPreferredEditor(connectionPath)
      },
      catch: (cause) => cause
    }),
  removeWorktreeFromAll: (worktreeId) =>
    Effect.tryPromise({
      try: async () => {
        const db = getDatabase()
        return removeWorktreeFromAllConnectionsOp(db, worktreeId)
      },
      catch: (cause) => cause
    }),
  rename: (connectionId, customName) =>
    Effect.tryPromise({
      try: async () => {
        const db = getDatabase()
        return renameConnectionOp(db, connectionId, customName)
      },
      catch: (cause) => cause
    }),
  setPinned: (connectionId, pinned) =>
    Effect.sync(() => {
      const db = getDatabase()
      return setConnectionPinnedOp(db, connectionId, pinned)
    }),
  getPinned: () =>
    Effect.try({
      try: () => {
        const db = getDatabase()
        return getPinnedConnectionsOp(db)
      },
      catch: (cause) => cause
    }),
  getAll: () =>
    Effect.tryPromise({
      try: async () => {
        const db = getDatabase()
        // Self-heal: connection projects saved before base instances existed
        // (or whose base creation failed) get their base on the next listing.
        await ensureConnectionProjectBaseInstancesOp(db)
        return getAllConnectionsOp(db)
      },
      catch: (cause) => cause
    }),
  get: (connectionId) =>
    Effect.sync(() => {
      const db = getDatabase()
      return getConnectionOp(db, connectionId)
    }),
  delete: (connectionId) =>
    Effect.tryPromise({
      try: async () => {
        const db = getDatabase()
        return deleteConnectionOp(db, connectionId)
      },
      catch: (cause) => cause
    }),
  updateMembers: (connectionId, worktreeIds) =>
    Effect.tryPromise({
      try: async () => updateConnectionMembersOp(getDatabase(), connectionId, worktreeIds),
      catch: (cause) => cause
    }),
  getRecentConnections: () =>
    Effect.try({
      try: () => getRecentConnectionsOp(getDatabase()),
      catch: (cause) => cause
    }),
  setRecentConnectionNote: (entryId, note) =>
    Effect.try({
      try: () => setRecentConnectionNoteOp(getDatabase(), entryId, note),
      catch: (cause) => cause
    })
})

export const makeConnectionOpsRpcHandlers = (
  service: ConnectionOpsRpcService = makeLiveConnectionOpsRpcService()
): ReadonlyMap<string, RpcHandler> =>
  new Map<string, RpcHandler>([
    [
      'connectionOps.create',
      (params) =>
        Effect.gen(function* () {
          const { worktreeIds, savedProjectId } = yield* Effect.try({
            try: () => createParamsSchema.parse(params),
            catch: (cause) => cause
          })
          // Only pass savedProjectId when present so existing single-arg
          // call-shape expectations (test spies) stay intact.
          return yield* (savedProjectId !== undefined
            ? service.create(worktreeIds, savedProjectId)
            : service.create(worktreeIds))
        })
    ],
    [
      'connectionOps.saveAsProject',
      (params) =>
        Effect.gen(function* () {
          const { connectionId } = yield* Effect.try({
            try: () => connectionIdParamsSchema.parse(params),
            catch: (cause) => cause
          })
          const saveAsProject = service.saveAsProject
          if (!saveAsProject) {
            return yield* Effect.fail(new Error('saveAsProject not supported'))
          }
          return yield* saveAsProject(connectionId)
        })
    ],
    [
      'connectionOps.createProject',
      (params) =>
        Effect.gen(function* () {
          const { memberProjectIds, name } = yield* Effect.try({
            try: () => createProjectParamsSchema.parse(params),
            catch: (cause) => cause
          })
          const createProject = service.createProject
          if (!createProject) {
            return yield* Effect.fail(new Error('createProject not supported'))
          }
          return yield* createProject(memberProjectIds, name)
        })
    ],
    [
      'connectionOps.updateProjectMembers',
      (params) =>
        Effect.gen(function* () {
          const { projectId, memberProjectIds } = yield* Effect.try({
            try: () => updateProjectMembersParamsSchema.parse(params),
            catch: (cause) => cause
          })
          const updateProjectMembers = service.updateProjectMembers
          if (!updateProjectMembers) {
            return yield* Effect.fail(new Error('updateProjectMembers not supported'))
          }
          return yield* updateProjectMembers(projectId, memberProjectIds)
        })
    ],
    [
      'connectionOps.addMember',
      (params) =>
        Effect.gen(function* () {
          const { connectionId, worktreeId } = yield* Effect.try({
            try: () => connectionMemberParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.addMember(connectionId, worktreeId)
        })
    ],
    [
      'connectionOps.removeMember',
      (params) =>
        Effect.gen(function* () {
          const { connectionId, worktreeId } = yield* Effect.try({
            try: () => connectionMemberParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.removeMember(connectionId, worktreeId)
        })
    ],
    [
      'connectionOps.openInTerminal',
      (params) =>
        Effect.gen(function* () {
          const { connectionPath } = yield* Effect.try({
            try: () => connectionPathParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.openInTerminal(connectionPath)
        })
    ],
    [
      'connectionOps.openInEditor',
      (params) =>
        Effect.gen(function* () {
          const { connectionPath } = yield* Effect.try({
            try: () => connectionPathParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.openInEditor(connectionPath)
        })
    ],
    [
      'connectionOps.removeWorktreeFromAll',
      (params) =>
        Effect.gen(function* () {
          const { worktreeId } = yield* Effect.try({
            try: () => worktreeIdParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.removeWorktreeFromAll(worktreeId)
        })
    ],
    [
      'connectionOps.rename',
      (params) =>
        Effect.gen(function* () {
          const { connectionId, customName } = yield* Effect.try({
            try: () => renameParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.rename(connectionId, customName)
        })
    ],
    [
      'connectionOps.setPinned',
      (params) =>
        Effect.gen(function* () {
          const { connectionId, pinned } = yield* Effect.try({
            try: () => setPinnedParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.setPinned(connectionId, pinned)
        })
    ],
    [
      'connectionOps.getAll',
      (params) =>
        Effect.gen(function* () {
          yield* Effect.try({
            try: () => emptyParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.getAll()
        })
    ],
    [
      'connectionOps.getPinned',
      (params) =>
        Effect.gen(function* () {
          yield* Effect.try({
            try: () => emptyParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.getPinned()
        })
    ],
    [
      'connectionOps.get',
      (params) =>
        Effect.gen(function* () {
          const { connectionId } = yield* Effect.try({
            try: () => connectionIdParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.get(connectionId)
        })
    ],
    [
      'connectionOps.delete',
      (params) =>
        Effect.gen(function* () {
          const { connectionId } = yield* Effect.try({
            try: () => connectionIdParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.delete(connectionId)
        })
    ],
    [
      'connectionOps.updateMembers',
      (params) =>
        Effect.gen(function* () {
          const { connectionId, worktreeIds } = yield* Effect.try({
            try: () => updateMembersParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.updateMembers(connectionId, worktreeIds)
        })
    ],
    [
      'connectionOps.getRecentConnections',
      (params) =>
        Effect.gen(function* () {
          yield* Effect.try({
            try: () => emptyParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.getRecentConnections()
        })
    ],
    [
      'connectionOps.setRecentConnectionNote',
      (params) =>
        Effect.gen(function* () {
          const { entryId, note } = yield* Effect.try({
            try: () => setRecentNoteParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.setRecentConnectionNote(entryId, note)
        })
    ]
  ])
