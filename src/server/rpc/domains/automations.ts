import { Effect } from 'effect'
import { z } from 'zod'
import {
  parseCron,
  nextOccurrenceAfter,
  SCHEDULE_PRESETS
} from '../../../shared/automations/schedule'
import {
  AUTOMATIONS_CHANGED_CHANNEL,
  AUTOMATION_AGENT_SDKS,
  AUTOMATION_MODES,
  AUTOMATION_NAME_MAX,
  AUTOMATION_PROMPT_MAX,
  AUTOMATION_WORKSPACE_MODES,
  type Automation,
  type AutomationInput,
  type AutomationRun,
  type AutomationWithLatestRun
} from '../../../shared/automations/types'
import { buildAutomationWrite } from '../../../main/services/automations/automation-input'
import type { EventBus } from '../../events/event-bus'
import type { RpcHandler } from '../router'

export interface AutomationsRpcService {
  readonly list: () => Effect.Effect<AutomationWithLatestRun[], unknown, never>
  readonly create: (input: AutomationInput) => Effect.Effect<Automation, unknown, never>
  readonly update: (
    id: string,
    input: AutomationInput
  ) => Effect.Effect<Automation | null, unknown, never>
  readonly setEnabled: (
    id: string,
    enabled: boolean
  ) => Effect.Effect<Automation | null, unknown, never>
  readonly delete: (id: string) => Effect.Effect<boolean, unknown, never>
  readonly runNow: (id: string) => Effect.Effect<AutomationRun | null, unknown, never>
  readonly runs: (id: string, limit?: number) => Effect.Effect<AutomationRun[], unknown, never>
  readonly deleteRun: (runId: string) => Effect.Effect<boolean, unknown, never>
}

const emptyParamsSchema = z.union([z.object({}).strict(), z.undefined(), z.null()])

const scheduleSchema = z
  .object({
    preset: z.enum(SCHEDULE_PRESETS),
    time: z.string().max(10),
    day: z.number().int().min(0).max(6),
    cron: z.string().max(200)
  })
  .strict()

const inputSchema = z
  .object({
    name: z.string().max(AUTOMATION_NAME_MAX + 40),
    project_id: z.string().min(1),
    prompt: z.string().max(AUTOMATION_PROMPT_MAX + 1000),
    agent_sdk: z.enum(AUTOMATION_AGENT_SDKS),
    model_provider_id: z.string().max(100).nullable(),
    model_id: z.string().max(100).nullable(),
    model_variant: z.string().max(100).nullable(),
    mode: z.enum(AUTOMATION_MODES),
    workspace_mode: z.enum(AUTOMATION_WORKSPACE_MODES),
    worktree_id: z.string().max(100).nullable(),
    connection_id: z.string().max(100).nullable(),
    base_branch: z.string().max(200).nullable(),
    schedule: scheduleSchema,
    timezone: z.string().max(80),
    enabled: z.boolean(),
    missed_grace_minutes: z.number().min(0).max(100000)
  })
  .strict() satisfies z.ZodType<AutomationInput>

const idSchema = z.object({ id: z.string().min(1) }).strict()
const updateSchema = z.object({ id: z.string().min(1), data: inputSchema }).strict()
const enabledSchema = z.object({ id: z.string().min(1), enabled: z.boolean() }).strict()
const runsSchema = z
  .object({ id: z.string().min(1), limit: z.number().int().min(1).max(200).optional() })
  .strict()
const runIdSchema = z.object({ runId: z.string().min(1) }).strict()

const loadDb = async (): Promise<ReturnType<typeof import('../../../main/db').getDatabase>> => {
  const { getDatabase } = await import('../../../main/db')
  return getDatabase()
}

export const makeLiveAutomationsRpcService = (eventBus?: EventBus): AutomationsRpcService => {
  const changed = (): void => {
    if (eventBus) {
      void Effect.runPromise(
        eventBus.publish({ channel: AUTOMATIONS_CHANGED_CHANNEL, payload: {} })
      )
    }
  }
  const run = <T>(work: () => Promise<T> | T): Effect.Effect<T, unknown, never> =>
    Effect.tryPromise({ try: async () => work(), catch: (cause) => cause })

  const lookups = (db: Awaited<ReturnType<typeof loadDb>>) => ({
    projectExists: (id: string) => db.getProject(id) !== null,
    worktreeProjectId: (id: string) => db.getWorktree(id)?.project_id ?? null,
    connectionProjectId: (id: string) => {
      const connection = db.getConnection(id)
      if (!connection || connection.status !== 'active' || connection.members.length === 0) {
        return null
      }
      return connection.saved_project_id ?? connection.members[0].project_id
    }
  })

  return {
    list: () =>
      run(async () => {
        const db = await loadDb()
        const latest = new Map(db.listLatestAutomationRuns().map((r) => [r.automation_id, r]))
        return db.listAutomations().map((a) => ({ ...a, latest_run: latest.get(a.id) ?? null }))
      }),
    create: (input) =>
      run(async () => {
        const db = await loadDb()
        const built = buildAutomationWrite(input, Date.now(), lookups(db))
        if (!built.ok) throw new Error(built.error)
        const created = db.createAutomation(built.write)
        changed()
        return created
      }),
    update: (id, input) =>
      run(async () => {
        const db = await loadDb()
        if (!db.getAutomation(id)) return null
        const built = buildAutomationWrite(input, Date.now(), lookups(db))
        if (!built.ok) throw new Error(built.error)
        const updated = db.updateAutomation(id, built.write)
        changed()
        return updated
      }),
    setEnabled: (id, enabled) =>
      run(async () => {
        const db = await loadDb()
        const automation = db.getAutomation(id)
        if (!automation) return null
        let nextRunAt: number | null = null
        if (enabled) {
          const parsed = parseCron(automation.schedule_cron)
          if (!parsed.ok) throw new Error(parsed.error)
          // Resuming never fires for slots that passed while paused.
          nextRunAt = nextOccurrenceAfter(parsed.spec, Date.now(), automation.timezone)
          if (nextRunAt === null) throw new Error('That schedule never fires.')
        }
        const updated = db.setAutomationEnabled(id, enabled, nextRunAt)
        changed()
        return updated
      }),
    delete: (id) =>
      run(async () => {
        const deleted = (await loadDb()).deleteAutomation(id)
        if (deleted) changed()
        return deleted
      }),
    runNow: (id) =>
      run(async () => {
        const db = await loadDb()
        const automation = db.getAutomation(id)
        if (!automation) return null
        // The scheduler in the main process picks pending rows up within a couple of seconds.
        const created = db.createAutomationRun({
          automation_id: id,
          automation_name: automation.name,
          trigger: 'manual',
          scheduled_for: Date.now(),
          status: 'pending'
        })
        changed()
        return created
      }),
    runs: (id, limit) => run(async () => (await loadDb()).listAutomationRuns(id, limit)),
    deleteRun: (runId) =>
      run(async () => {
        const deleted = (await loadDb()).deleteAutomationRun(runId)
        if (deleted) changed()
        return deleted
      })
  }
}

const parse = <S extends z.ZodTypeAny>(
  schema: S,
  params: unknown
): Effect.Effect<z.infer<S>, unknown> =>
  Effect.try({ try: () => schema.parse(params), catch: (cause) => cause })

export const makeAutomationsRpcHandlers = (
  service: AutomationsRpcService = makeLiveAutomationsRpcService()
): ReadonlyMap<string, RpcHandler> =>
  new Map<string, RpcHandler>([
    [
      'automations.list',
      (params) =>
        Effect.gen(function* () {
          yield* parse(emptyParamsSchema, params)
          return yield* service.list()
        })
    ],
    [
      'automations.create',
      (params) =>
        Effect.gen(function* () {
          return yield* service.create(yield* parse(inputSchema, params))
        })
    ],
    [
      'automations.update',
      (params) =>
        Effect.gen(function* () {
          const { id, data } = yield* parse(updateSchema, params)
          return yield* service.update(id, data)
        })
    ],
    [
      'automations.setEnabled',
      (params) =>
        Effect.gen(function* () {
          const { id, enabled } = yield* parse(enabledSchema, params)
          return yield* service.setEnabled(id, enabled)
        })
    ],
    [
      'automations.delete',
      (params) =>
        Effect.gen(function* () {
          return yield* service.delete((yield* parse(idSchema, params)).id)
        })
    ],
    [
      'automations.runNow',
      (params) =>
        Effect.gen(function* () {
          return yield* service.runNow((yield* parse(idSchema, params)).id)
        })
    ],
    [
      'automations.runs',
      (params) =>
        Effect.gen(function* () {
          const { id, limit } = yield* parse(runsSchema, params)
          return yield* service.runs(id, limit)
        })
    ],
    [
      'automations.deleteRun',
      (params) =>
        Effect.gen(function* () {
          return yield* service.deleteRun((yield* parse(runIdSchema, params)).runId)
        })
    ]
  ])
