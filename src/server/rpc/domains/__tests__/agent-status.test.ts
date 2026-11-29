import { Effect } from 'effect'
import { describe, expect, it, vi } from 'vitest'

import type { AgentStatusHistoryRow } from '../../../../shared/agent-status-history'
import type { RpcContext } from '../../router'
import { makeAgentStatusRpcHandlers, type AgentStatusRpcService } from '../agent-status'

const context = { eventBus: null } as unknown as RpcContext

function makeService(overrides: Partial<AgentStatusRpcService> = {}): AgentStatusRpcService {
  return {
    sync: () => Effect.succeed(null),
    history: () => Effect.succeed([]),
    ...overrides
  }
}

function run(service: AgentStatusRpcService, method: string, params: unknown): Promise<unknown> {
  const handler = makeAgentStatusRpcHandlers(service).get(method)
  if (!handler) throw new Error(`missing handler for ${method}`)
  return Effect.runPromise(handler(params, context) as Effect.Effect<unknown, never, never>)
}

describe('agentStatus RPC handlers', () => {
  it('registers every method', () => {
    expect([...makeAgentStatusRpcHandlers(makeService()).keys()].sort()).toEqual([
      'agentStatus.history',
      'agentStatus.sync'
    ])
  })

  it('passes a valid sync batch to the service', async () => {
    const sync = vi.fn(() => Effect.succeed(null))
    const batch = {
      upserts: [{ session_id: 's1', status: 'completed', updated_at: 1700000000000 }],
      removes: ['s2']
    }
    await run(makeService({ sync }), 'agentStatus.sync', batch)
    expect(sync).toHaveBeenCalledWith(batch)
  })

  it('rejects an unknown status, a missing field and extra keys', async () => {
    const service = makeService()
    const bad = [
      { upserts: [{ session_id: 's1', status: 'bogus', updated_at: 1 }], removes: [] },
      { upserts: [], removes: undefined },
      { upserts: [], removes: [], extra: true }
    ]
    for (const params of bad) {
      await expect(run(service, 'agentStatus.sync', params)).rejects.toBeDefined()
    }
  })

  it('returns the saved history', async () => {
    const rows: AgentStatusHistoryRow[] = [
      {
        session_id: 's1',
        status: 'completed',
        updated_at: 1,
        name: 'Fix login',
        worktree_id: 'w1',
        project_id: 'p1',
        connection_id: null,
        model_id: 'sonnet',
        agent_sdk: 'claude-code',
        session_type: 'default'
      }
    ]
    expect(
      await run(makeService({ history: () => Effect.succeed(rows) }), 'agentStatus.history', {})
    ).toEqual(rows)
  })
})
