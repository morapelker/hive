import { Effect } from 'effect'
import { z } from 'zod'
import {
  AGENT_STATUS_VALUES,
  type AgentStatusHistoryRow,
  type AgentStatusSync
} from '../../../shared/agent-status-history'
import type { RpcHandler } from '../router'

export interface AgentStatusRpcService {
  readonly sync: (sync: AgentStatusSync) => Effect.Effect<null, unknown, never>
  readonly history: () => Effect.Effect<AgentStatusHistoryRow[], unknown, never>
}

const emptyParamsSchema = z.union([z.object({}).strict(), z.undefined(), z.null()])

const syncParamsSchema = z
  .object({
    upserts: z
      .array(
        z
          .object({
            session_id: z.string().min(1),
            status: z.enum(AGENT_STATUS_VALUES),
            updated_at: z.number().int().nonnegative()
          })
          .strict()
      )
      .max(500),
    removes: z.array(z.string().min(1)).max(500)
  })
  .strict() satisfies z.ZodType<AgentStatusSync>

export const makeLiveAgentStatusRpcService = (): AgentStatusRpcService => ({
  sync: (sync) =>
    Effect.tryPromise({
      try: async () => {
        const { getDatabase } = await import('../../../main/db')
        getDatabase().syncAgentStatuses(sync)
        return null
      },
      catch: (cause) => cause
    }),
  history: () =>
    Effect.tryPromise({
      try: async () => {
        const { getDatabase } = await import('../../../main/db')
        return getDatabase().listAgentStatusHistory()
      },
      catch: (cause) => cause
    })
})

export const makeAgentStatusRpcHandlers = (
  service: AgentStatusRpcService = makeLiveAgentStatusRpcService()
): ReadonlyMap<string, RpcHandler> =>
  new Map<string, RpcHandler>([
    [
      'agentStatus.sync',
      (params) =>
        Effect.gen(function* () {
          const data = yield* Effect.try({
            try: () => syncParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.sync(data)
        })
    ],
    [
      'agentStatus.history',
      (params) =>
        Effect.gen(function* () {
          yield* Effect.try({
            try: () => emptyParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.history()
        })
    ]
  ])
