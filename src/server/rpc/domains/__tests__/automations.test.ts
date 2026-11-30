import { Effect } from 'effect'
import { describe, expect, it, vi } from 'vitest'
import type { Automation, AutomationInput } from '../../../../shared/automations/types'
import type { RpcContext } from '../../router'
import { makeAutomationsRpcHandlers, type AutomationsRpcService } from '../automations'

const context = { eventBus: null } as unknown as RpcContext

const input: AutomationInput = {
  name: 'Daily audit',
  project_id: 'p1',
  prompt: 'Audit the repo',
  agent_sdk: 'claude-code',
  model_provider_id: 'claude-code',
  model_id: 'sonnet',
  model_variant: 'medium',
  mode: 'build',
  workspace_mode: 'new_per_run',
  worktree_id: null,
  connection_id: null,
  base_branch: null,
  schedule: { preset: 'daily', time: '09:00', day: 1, cron: '0 9 * * *' },
  timezone: 'UTC',
  enabled: true,
  missed_grace_minutes: 720
}

const automation = { id: 'a1', name: 'Daily audit' } as Automation

function makeService(overrides: Partial<AutomationsRpcService> = {}): AutomationsRpcService {
  return {
    list: () => Effect.succeed([]),
    create: () => Effect.succeed(automation),
    update: () => Effect.succeed(automation),
    setEnabled: () => Effect.succeed(automation),
    delete: () => Effect.succeed(true),
    runNow: () => Effect.succeed(null),
    runs: () => Effect.succeed([]),
    deleteRun: () => Effect.succeed(true),
    ...overrides
  }
}

function run(service: AutomationsRpcService, method: string, params: unknown): Promise<unknown> {
  const handler = makeAutomationsRpcHandlers(service).get(method)
  if (!handler) throw new Error(`missing handler for ${method}`)
  return Effect.runPromise(handler(params, context) as Effect.Effect<unknown, never, never>)
}

describe('automations RPC handlers', () => {
  it('registers every method', () => {
    expect([...makeAutomationsRpcHandlers(makeService()).keys()].sort()).toEqual([
      'automations.create',
      'automations.delete',
      'automations.deleteRun',
      'automations.list',
      'automations.runNow',
      'automations.runs',
      'automations.setEnabled',
      'automations.update'
    ])
  })

  it('passes a valid create payload through unchanged', async () => {
    const create = vi.fn(() => Effect.succeed(automation))
    await run(makeService({ create }), 'automations.create', input)
    expect(create).toHaveBeenCalledWith(input)
  })

  it.each([
    ['unknown agent', { agent_sdk: 'claude-code-cli' }],
    ['unknown mode', { mode: 'super-build' }],
    ['unknown preset', { schedule: { ...input.schedule, preset: 'yearly' } }],
    ['day out of range', { schedule: { ...input.schedule, day: 9 } }],
    ['negative grace', { missed_grace_minutes: -5 }],
    ['extra field', { shell: 'rm -rf /' }],
    ['missing field', { prompt: undefined }]
  ])('rejects %s', async (_name, overrides) => {
    await expect(
      run(makeService(), 'automations.create', { ...input, ...overrides })
    ).rejects.toBeDefined()
  })

  it('updates, pauses and runs by id', async () => {
    const update = vi.fn(() => Effect.succeed(automation))
    const setEnabled = vi.fn(() => Effect.succeed(automation))
    const runNow = vi.fn(() => Effect.succeed(null))
    const service = makeService({ update, setEnabled, runNow })
    await run(service, 'automations.update', { id: 'a1', data: input })
    expect(update).toHaveBeenCalledWith('a1', input)
    await run(service, 'automations.setEnabled', { id: 'a1', enabled: false })
    expect(setEnabled).toHaveBeenCalledWith('a1', false)
    await run(service, 'automations.runNow', { id: 'a1' })
    expect(runNow).toHaveBeenCalledWith('a1')
    await expect(run(service, 'automations.runNow', {})).rejects.toBeDefined()
  })

  it('lists runs with an optional, bounded limit', async () => {
    const runs = vi.fn(() => Effect.succeed([]))
    const service = makeService({ runs })
    await run(service, 'automations.runs', { id: 'a1', limit: 20 })
    expect(runs).toHaveBeenCalledWith('a1', 20)
    await expect(run(service, 'automations.runs', { id: 'a1', limit: 5000 })).rejects.toBeDefined()
  })

  it('takes empty params for list and rejects stray ones', async () => {
    await expect(run(makeService(), 'automations.list', undefined)).resolves.toEqual([])
    await expect(run(makeService(), 'automations.list', { x: 1 })).rejects.toBeDefined()
  })
})
