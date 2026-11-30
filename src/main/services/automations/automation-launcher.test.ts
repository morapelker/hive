import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Automation, AutomationRun } from '../../../shared/automations/types'

const commands = vi.hoisted(() => ({
  connectOpenCodeSession: vi.fn(),
  promptOpenCodeSession: vi.fn(),
  getOpenCodeSessionMessages: vi.fn(),
  abortOpenCodeSession: vi.fn()
}))
vi.mock('../opencode-session-commands', () => commands)

const worktreeOps = vi.hoisted(() => ({
  createWorktreeFromBranchOp: vi.fn(),
  deleteWorktreeOp: vi.fn()
}))
vi.mock('../worktree-ops', () => worktreeOps)

const baseRef = vi.hoisted(() => ({
  latestDefaultBase: vi.fn(async (_path: string, _fallback: string) => ({
    branch: 'main',
    ref: 'origin/main'
  }))
}))
vi.mock('./fresh-base-ref', () => baseRef)

const connectionOps = vi.hoisted(() => ({
  createConnectionOp: vi.fn(),
  deleteConnectionOp: vi.fn(async () => ({ success: true })),
  renameConnectionOp: vi.fn()
}))
vi.mock('../connection-ops', () => connectionOps)

const fsState = vi.hoisted(() => ({ existing: new Set<string>() }))
vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  existsSync: (p: string) => fsState.existing.has(p)
}))

import type { AgentEventLike } from './automation-service'
import { automationWorktreeName, makeAutomationLauncher } from './automation-launcher'

/** An event bus the test can fire events into. */
function makeBus(): {
  subscribe: (listener: (event: AgentEventLike) => void) => () => void
  emit: (event: AgentEventLike) => void
  listenerCount: () => number
} {
  const listeners = new Set<(event: AgentEventLike) => void>()
  return {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    emit: (event) => listeners.forEach((l) => l(event)),
    listenerCount: () => listeners.size
  }
}
const launcherWith = (db: never, bus = makeBus()) => ({
  bus,
  launcher: makeAutomationLauncher({ db, sdkManager: {} as never, subscribeEvents: bus.subscribe })
})

const automation = (overrides: Partial<Automation> = {}): Automation =>
  ({
    id: 'a1',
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
    ...overrides
  }) as Automation

const run = {
  id: 'r1',
  title: 'Daily audit · run 1',
  scheduled_for: Date.parse('2026-11-19T09:00:00Z')
} as AutomationRun

function makeDb(overrides: Record<string, unknown> = {}): never {
  return {
    getProject: vi.fn(() => ({ id: 'p1', name: 'Hive', path: '/repo' })),
    getWorktree: vi.fn(() => ({ id: 'wt-existing', path: '/repo-wt' })),
    getWorktreesByProject: vi.fn(() => [{ is_default: true, branch_name: 'trunk' }]),
    createSession: vi.fn(() => ({ id: 'session-1' })),
    updateSession: vi.fn(),
    getSession: vi.fn(() => ({ opencode_session_id: 'real-claude-id' })),
    ...overrides
  } as never
}

describe('automationWorktreeName', () => {
  it('names the worktree after the automation and the scheduled slot', () => {
    expect(automationWorktreeName('Daily Audit!', Date.parse('2026-11-19T09:05:00Z'))).toBe(
      'auto-daily-audit-20261119T0905'
    )
    expect(automationWorktreeName('???', Date.parse('2026-11-19T09:05:00Z'))).toBe(
      'auto-run-20261119T0905'
    )
  })
})

describe('makeAutomationLauncher', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fsState.existing = new Set(['/repo', '/repo-wt', '/repo/new-wt'])
    worktreeOps.createWorktreeFromBranchOp.mockResolvedValue({
      success: true,
      worktree: { id: 'wt-new', path: '/repo/new-wt' }
    })
    commands.connectOpenCodeSession.mockResolvedValue({ success: true, sessionId: 'pending::abc' })
    commands.promptOpenCodeSession.mockResolvedValue({ success: true })
    commands.getOpenCodeSessionMessages.mockResolvedValue({
      success: true,
      messages: [{ role: 'assistant', content: 'all good' }]
    })
    commands.abortOpenCodeSession.mockResolvedValue({ success: true })
  })

  it('creates a worktree from the default branch, a session, and connects the agent', async () => {
    const db = makeDb()
    const prepared = await launcherWith(db).launcher.prepare(automation(), run)
    expect(worktreeOps.createWorktreeFromBranchOp).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        projectId: 'p1',
        projectPath: '/repo',
        branchName: 'main',
        nameHint: 'auto-daily-audit-20261119T0900'
      })
    )
    expect((db as { createSession: ReturnType<typeof vi.fn> }).createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        worktree_id: 'wt-new',
        agent_sdk: 'claude-code',
        mode: 'build',
        name: 'Daily audit · run 1'
      })
    )
    expect((db as { updateSession: ReturnType<typeof vi.fn> }).updateSession).toHaveBeenCalledWith(
      'session-1',
      {
        opencode_session_id: 'pending::abc'
      }
    )
    expect(prepared).toEqual({
      hiveSessionId: 'session-1',
      worktreeId: 'wt-new',
      connectionId: null,
      worktreePath: '/repo/new-wt',
      agentSessionId: 'pending::abc',
      createdForRun: true
    })
  })

  it('starts every run from the latest default branch, ignoring an old base branch', async () => {
    const db = makeDb()
    await launcherWith(db).launcher.prepare(automation({ base_branch: 'release' }), run)
    expect(worktreeOps.createWorktreeFromBranchOp).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ branchName: 'main', baseRef: 'origin/main' })
    )
    // The checked-out branch is only the last-resort fallback.
    expect(baseRef.latestDefaultBase).toHaveBeenCalledWith('/repo', 'trunk')
  })

  it('discards a late setup: stops the agent, drops the session and its new worktree', async () => {
    const deleteSession = vi.fn()
    const db = makeDb({
      deleteSession,
      getWorktree: vi.fn(() => ({
        id: 'wt-new',
        project_id: 'p1',
        path: '/repo/new-wt',
        branch_name: 'auto-x'
      }))
    })
    worktreeOps.deleteWorktreeOp.mockResolvedValue({ success: true })
    await launcherWith(db).launcher.discard({
      hiveSessionId: 'session-1',
      worktreeId: 'wt-new',
      connectionId: null,
      worktreePath: '/repo/new-wt',
      agentSessionId: 'real-claude-id',
      createdForRun: true
    })
    expect(commands.abortOpenCodeSession).toHaveBeenCalled()
    expect(deleteSession).toHaveBeenCalledWith('session-1')
    expect(worktreeOps.deleteWorktreeOp).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ worktreeId: 'wt-new', projectPath: '/repo', archive: false })
    )
  })

  it('keeps a worktree the user already had when discarding a late setup', async () => {
    const db = makeDb({ deleteSession: vi.fn() })
    await launcherWith(db).launcher.discard({
      hiveSessionId: 'session-1',
      worktreeId: 'wt-existing',
      connectionId: null,
      worktreePath: '/repo-wt',
      agentSessionId: 'real-claude-id',
      createdForRun: false
    })
    expect(worktreeOps.deleteWorktreeOp).not.toHaveBeenCalled()
  })

  it('uses an existing worktree without creating one', async () => {
    const db = makeDb()
    const prepared = await launcherWith(db).launcher.prepare(
      automation({ workspace_mode: 'existing', worktree_id: 'wt-existing' }),
      run
    )
    expect(worktreeOps.createWorktreeFromBranchOp).not.toHaveBeenCalled()
    expect(prepared.worktreeId).toBe('wt-existing')
  })

  it.each([
    ['missing project', { getProject: vi.fn(() => null) }, {}, 'project no longer exists'],
    [
      'missing project folder',
      { getProject: vi.fn(() => ({ id: 'p1', name: 'Hive', path: '/gone' })) },
      {},
      'folder is missing'
    ],
    [
      'deleted worktree',
      { getWorktree: vi.fn(() => null) },
      { workspace_mode: 'existing', worktree_id: 'x' },
      'no longer exists'
    ]
  ] as const)('refuses to start: %s', async (_name, dbOverrides, autoOverrides, message) => {
    const launcher = launcherWith(makeDb(dbOverrides)).launcher
    await expect(
      launcher.prepare(automation(autoOverrides as Partial<Automation>), run)
    ).rejects.toThrow(message)
    expect(commands.connectOpenCodeSession).not.toHaveBeenCalled()
  })

  it('surfaces worktree and connection failures', async () => {
    worktreeOps.createWorktreeFromBranchOp.mockResolvedValueOnce({
      success: false,
      error: 'branch trunk not found'
    })
    const launcher = launcherWith(makeDb()).launcher
    await expect(launcher.prepare(automation(), run)).rejects.toThrow('branch trunk not found')
    commands.connectOpenCodeSession.mockResolvedValueOnce({
      success: false,
      error: 'binary not found'
    })
    await expect(launcher.prepare(automation(), run)).rejects.toThrow('binary not found')
  })

  describe('execute (a turn ends on agent events, not when the prompt call returns)', () => {
    const prepared = {
      hiveSessionId: 'session-1',
      worktreeId: 'w',
      connectionId: null,
      worktreePath: '/wt',
      agentSessionId: 'pending::abc'
    }
    const busy: AgentEventLike = {
      type: 'session.status',
      sessionId: 'session-1',
      statusPayload: { type: 'busy' }
    }
    const idle: AgentEventLike = {
      type: 'session.status',
      sessionId: 'session-1',
      statusPayload: { type: 'idle' }
    }
    const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 20))

    it('prompts with the mode prefix and the configured model', async () => {
      const { launcher, bus } = launcherWith(makeDb())
      const pending = launcher.execute(prepared, automation({ mode: 'plan' }))
      await vi.waitFor(() => expect(commands.promptOpenCodeSession).toHaveBeenCalled())
      bus.emit(busy)
      bus.emit(idle)
      await pending
      const [path, id, parts, model] = commands.promptOpenCodeSession.mock.calls[0]
      expect(path).toBe('/wt')
      expect(id).toBe('pending::abc')
      expect(parts[0].text).toContain('Audit the repo')
      expect(model).toEqual({ providerID: 'claude-code', modelID: 'sonnet', variant: 'medium' })
    })

    it('does not resolve when the prompt call returns, only when the turn goes idle', async () => {
      const { launcher, bus } = launcherWith(makeDb())
      let settled = false
      const pending = launcher.execute(prepared, automation()).then((r) => {
        settled = true
        return r
      })
      await vi.waitFor(() => expect(commands.promptOpenCodeSession).toHaveBeenCalled())
      await tick()
      expect(settled).toBe(false)
      bus.emit(busy)
      await tick()
      expect(settled).toBe(false)
      bus.emit(idle)
      expect(await pending).toEqual({ success: true })
    })

    describe('a successful result that is not followed by idle', () => {
      const result: AgentEventLike = {
        type: 'message.updated',
        sessionId: 'session-1',
        data: { role: 'assistant', content: 'ok', isError: false }
      }
      const backgroundWork = (runningSubagents: number): AgentEventLike => ({
        type: 'session.background_work',
        sessionId: 'session-1',
        data: { runningShells: 0, runningMonitors: 0, runningSubagents }
      })
      const quick = (): ReturnType<typeof launcherWith> => {
        const bus = makeBus()
        return {
          bus,
          launcher: makeAutomationLauncher({
            db: makeDb(),
            sdkManager: {} as never,
            subscribeEvents: bus.subscribe,
            resultSettleMs: 60
          })
        }
      }
      const start = async (
        harness: ReturnType<typeof launcherWith>
      ): Promise<{ pending: Promise<unknown>; settled: () => boolean }> => {
        let done = false
        const pending = harness.launcher.execute(prepared, automation()).then((r) => {
          done = true
          return r
        })
        await vi.waitFor(() => expect(commands.promptOpenCodeSession).toHaveBeenCalled())
        harness.bus.emit(busy)
        return { pending, settled: () => done }
      }
      const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

      it('ends the run once the agent stays quiet, and stops the lingering agent', async () => {
        const harness = quick()
        const { pending, settled } = await start(harness)
        harness.bus.emit(result)
        await wait(20)
        expect(settled()).toBe(false)
        expect(await pending).toEqual({ success: true })
        expect(commands.abortOpenCodeSession).toHaveBeenCalledOnce()
        expect(harness.bus.listenerCount()).toBe(0)
      })

      it('does not stop the agent when the session goes idle on its own first', async () => {
        const harness = quick()
        const { pending } = await start(harness)
        harness.bus.emit(result)
        harness.bus.emit(idle)
        expect(await pending).toEqual({ success: true })
        await wait(90)
        expect(commands.abortOpenCodeSession).not.toHaveBeenCalled()
      })

      it('keeps waiting while the agent starts a follow-up turn', async () => {
        const harness = quick()
        const { pending, settled } = await start(harness)
        harness.bus.emit(result)
        harness.bus.emit({ type: 'message.part.updated', sessionId: 'session-1', data: {} })
        await wait(120)
        expect(settled()).toBe(false)
        harness.bus.emit(result)
        expect(await pending).toEqual({ success: true })
      })

      it('keeps waiting while the agent has background work running', async () => {
        const harness = quick()
        const { pending, settled } = await start(harness)
        harness.bus.emit(backgroundWork(1))
        harness.bus.emit(result)
        await wait(120)
        expect(settled()).toBe(false)
        harness.bus.emit(backgroundWork(0))
        expect(await pending).toEqual({ success: true })
      })

      it('ignores a result from a sub-agent', async () => {
        const harness = quick()
        const { pending, settled } = await start(harness)
        harness.bus.emit({ ...result, childSessionId: 'child-1' })
        await wait(120)
        expect(settled()).toBe(false)
        harness.bus.emit(idle)
        await pending
      })
    })

    it('ignores an idle that arrives before the turn went busy', async () => {
      const { launcher, bus } = launcherWith(makeDb())
      let settled = false
      const pending = launcher.execute(prepared, automation()).then(() => (settled = true))
      await vi.waitFor(() => expect(commands.promptOpenCodeSession).toHaveBeenCalled())
      bus.emit(idle)
      await tick()
      expect(settled).toBe(false)
      bus.emit(busy)
      bus.emit(idle)
      await pending
    })

    it('fails the run on a session error, with the agent’s message', async () => {
      const { launcher, bus } = launcherWith(makeDb())
      const pending = launcher.execute(prepared, automation())
      await vi.waitFor(() => expect(commands.promptOpenCodeSession).toHaveBeenCalled())
      bus.emit(busy)
      bus.emit({
        type: 'session.error',
        sessionId: 'session-1',
        data: { error: 'Claude exited unexpectedly', stderr: 'bad model' }
      })
      bus.emit(idle)
      expect(await pending).toEqual({
        success: false,
        error: 'Claude exited unexpectedly: bad model'
      })
    })

    it('fails immediately on an error result, without waiting for an idle that may never come', async () => {
      const { launcher, bus } = launcherWith(makeDb())
      const pending = launcher.execute(prepared, automation())
      await vi.waitFor(() => expect(commands.promptOpenCodeSession).toHaveBeenCalled())
      bus.emit(busy)
      bus.emit({
        type: 'message.updated',
        sessionId: 'session-1',
        data: {
          role: 'assistant',
          isError: true,
          content: "There's an issue with the selected model (x)."
        }
      })
      expect(await pending).toEqual({
        success: false,
        error: "There's an issue with the selected model (x)."
      })
      // The lingering CLI is stopped, using the real session id.
      expect(commands.abortOpenCodeSession).toHaveBeenCalledWith(
        '/wt',
        'real-claude-id',
        expect.anything(),
        expect.anything()
      )
    })

    it('reads error text from content blocks and ignores non-error results', async () => {
      const { launcher, bus } = launcherWith(makeDb())
      let settled = false
      const pending = launcher.execute(prepared, automation()).then((r) => {
        settled = true
        return r
      })
      await vi.waitFor(() => expect(commands.promptOpenCodeSession).toHaveBeenCalled())
      bus.emit(busy)
      bus.emit({
        type: 'message.updated',
        sessionId: 'session-1',
        data: { role: 'assistant', isError: false, content: 'fine' }
      })
      await tick()
      expect(settled).toBe(false)
      bus.emit({
        type: 'message.updated',
        sessionId: 'session-1',
        data: { isError: true, content: [{ type: 'text', text: 'Credit balance too low' }] }
      })
      expect(await pending).toEqual({ success: false, error: 'Credit balance too low' })
    })

    it('does not abort a turn that succeeded', async () => {
      const { launcher, bus } = launcherWith(makeDb())
      const pending = launcher.execute(prepared, automation())
      await vi.waitFor(() => expect(commands.promptOpenCodeSession).toHaveBeenCalled())
      bus.emit(busy)
      bus.emit(idle)
      await pending
      expect(commands.abortOpenCodeSession).not.toHaveBeenCalled()
    })

    it('ignores other sessions and sub-agent events', async () => {
      const { launcher, bus } = launcherWith(makeDb())
      let settled = false
      const pending = launcher.execute(prepared, automation()).then(() => (settled = true))
      await vi.waitFor(() => expect(commands.promptOpenCodeSession).toHaveBeenCalled())
      bus.emit({ ...busy, sessionId: 'someone-else' })
      bus.emit({ ...idle, sessionId: 'someone-else' })
      bus.emit(busy)
      bus.emit({ ...idle, childSessionId: 'sub-agent' })
      bus.emit({
        type: 'session.error',
        sessionId: 'session-1',
        childSessionId: 'sub-agent',
        data: { error: 'x' }
      })
      await tick()
      expect(settled).toBe(false)
      bus.emit(idle)
      await pending
    })

    it('fails immediately when the prompt could not be sent, and always unsubscribes', async () => {
      commands.promptOpenCodeSession.mockResolvedValueOnce({
        success: false,
        error: 'No agent SDK'
      })
      const { launcher, bus } = launcherWith(makeDb())
      expect(await launcher.execute(prepared, automation())).toEqual({
        success: false,
        error: 'No agent SDK'
      })
      expect(bus.listenerCount()).toBe(0)
      const finished = launcher.execute(prepared, automation())
      await vi.waitFor(() => expect(bus.listenerCount()).toBe(1))
      bus.emit(busy)
      bus.emit(idle)
      await finished
      expect(bus.listenerCount()).toBe(0)
    })
  })

  it('reads the output and aborts with the real session id, not the pending one', async () => {
    // Regression: after the first prompt a Claude session lives under its real id (stored on the
    // session row); the pending id returned by connect no longer resolves to anything.
    const db = makeDb()
    const launcher = launcherWith(db).launcher
    const prepared = {
      hiveSessionId: 'session-1',
      worktreeId: 'w',
      connectionId: null,
      worktreePath: '/wt',
      agentSessionId: 'pending::abc'
    }
    expect(await launcher.readOutput(prepared)).toBe('all good')
    expect(commands.getOpenCodeSessionMessages).toHaveBeenCalledWith(
      '/wt',
      'real-claude-id',
      expect.anything(),
      db
    )
    await launcher.abort(prepared)
    expect(commands.abortOpenCodeSession).toHaveBeenCalledWith(
      '/wt',
      'real-claude-id',
      expect.anything(),
      db
    )
  })

  it('falls back to the connect id when the session row has none, and tolerates read failures', async () => {
    const db = makeDb({ getSession: vi.fn(() => ({ opencode_session_id: null })) })
    const launcher = launcherWith(db).launcher
    const prepared = {
      hiveSessionId: 's',
      worktreeId: 'w',
      connectionId: null,
      worktreePath: '/wt',
      agentSessionId: 'pending::abc'
    }
    await launcher.readOutput(prepared)
    expect(commands.getOpenCodeSessionMessages).toHaveBeenCalledWith(
      '/wt',
      'pending::abc',
      expect.anything(),
      db
    )
    commands.getOpenCodeSessionMessages.mockResolvedValueOnce({ success: false, messages: [] })
    expect(await launcher.readOutput(prepared)).toBeNull()
  })
})

describe('makeAutomationLauncher on a connection', () => {
  const connection = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    id: 'c1',
    name: 'alpha + beta',
    path: '/conn/c1',
    status: 'active',
    saved_project_id: null,
    members: [
      { project_id: 'pa', worktree_id: 'wa' },
      { project_id: 'pb', worktree_id: 'wb' }
    ],
    ...overrides
  })
  const connectionDb = (overrides: Record<string, unknown> = {}): never =>
    makeDb({
      getConnection: vi.fn(() => connection()),
      getProject: vi.fn((id: string) => ({ id, name: id, path: `/repos/${id}` })),
      ...overrides
    })
  const onConnection = (overrides: Partial<Automation> = {}): Automation =>
    automation({ connection_id: 'c1', workspace_mode: 'existing', ...overrides })
  const created = (db: never): ReturnType<typeof vi.fn> =>
    (db as { createSession: ReturnType<typeof vi.fn> }).createSession

  beforeEach(() => {
    vi.clearAllMocks()
    fsState.existing = new Set(['/conn/c1', '/conn/new', '/repos/pa', '/repos/pb'])
    commands.connectOpenCodeSession.mockResolvedValue({ success: true, sessionId: 'pending::abc' })
    worktreeOps.createWorktreeFromBranchOp.mockImplementation(
      async (_db: unknown, params: { projectId: string }) => ({
        success: true,
        worktree: {
          id: `wt-${params.projectId}`,
          path: `/wt/${params.projectId}`,
          branch_name: 'auto-branch'
        }
      })
    )
    worktreeOps.deleteWorktreeOp.mockResolvedValue({ success: true })
    connectionOps.createConnectionOp.mockResolvedValue({
      success: true,
      connection: connection({ id: 'c-new', path: '/conn/new' })
    })
    connectionOps.renameConnectionOp.mockImplementation(async (_db: unknown, id: string) => ({
      success: true,
      connection: connection({ id, path: '/conn/new', custom_name: 'renamed' })
    }))
  })

  it('runs in the existing connection: a connection session in the connection folder', async () => {
    const db = connectionDb()
    const prepared = await launcherWith(db).launcher.prepare(onConnection(), run)
    expect(worktreeOps.createWorktreeFromBranchOp).not.toHaveBeenCalled()
    expect(connectionOps.createConnectionOp).not.toHaveBeenCalled()
    expect(created(db)).toHaveBeenCalledWith(
      expect.objectContaining({ worktree_id: null, connection_id: 'c1', project_id: 'pa' })
    )
    expect(commands.connectOpenCodeSession).toHaveBeenCalledWith(
      '/conn/c1',
      'session-1',
      expect.anything(),
      db
    )
    expect(prepared).toEqual({
      hiveSessionId: 'session-1',
      worktreeId: null,
      connectionId: 'c1',
      worktreePath: '/conn/c1',
      agentSessionId: 'pending::abc',
      createdForRun: false
    })
  })

  it('files the session under the saved connection project when there is one', async () => {
    const db = connectionDb({
      getConnection: vi.fn(() => connection({ saved_project_id: 'saved' }))
    })
    await launcherWith(db).launcher.prepare(onConnection(), run)
    expect(created(db)).toHaveBeenCalledWith(expect.objectContaining({ project_id: 'saved' }))
  })

  it('fails when the connection is gone, archived, empty or missing on disk', async () => {
    for (const value of [
      null,
      connection({ status: 'archived' }),
      connection({ members: [] }),
      connection({ path: '/conn/missing' })
    ]) {
      const db = connectionDb({ getConnection: vi.fn(() => value) })
      await expect(launcherWith(db).launcher.prepare(onConnection(), run)).rejects.toThrow(
        /connection/i
      )
    }
  })

  it('makes a fresh worktree in every member project and connects them for each run', async () => {
    const db = connectionDb({
      getConnection: vi.fn(() => connection({ saved_project_id: 'saved' }))
    })
    const prepared = await launcherWith(db).launcher.prepare(
      onConnection({ workspace_mode: 'new_per_run' }),
      run
    )
    expect(
      worktreeOps.createWorktreeFromBranchOp.mock.calls.map((call) => {
        const p = call[1] as { projectId: string; branchName: string; nameHint: string }
        return `${p.projectId}:${p.branchName}:${p.nameHint}`
      })
    ).toEqual(['pa:main:auto-daily-audit-20261119T0900', 'pb:main:auto-daily-audit-20261119T0900'])
    expect(connectionOps.createConnectionOp).toHaveBeenCalledWith(db, ['wt-pa', 'wt-pb'], 'saved')
    expect(connectionOps.renameConnectionOp).toHaveBeenCalledWith(
      db,
      'c-new',
      'auto-daily-audit-20261119T0900'
    )
    expect(created(db)).toHaveBeenCalledWith(expect.objectContaining({ connection_id: 'c-new' }))
    expect(prepared).toMatchObject({
      worktreeId: null,
      connectionId: 'c-new',
      worktreePath: '/conn/new'
    })
  })

  it('removes the worktrees it made when a later member project fails', async () => {
    worktreeOps.createWorktreeFromBranchOp.mockImplementation(
      async (_db: unknown, params: { projectId: string }) =>
        params.projectId === 'pb'
          ? { success: false, error: 'branch is checked out' }
          : {
              success: true,
              worktree: { id: 'wt-pa', path: '/wt/pa', branch_name: 'auto-branch' }
            }
    )
    const db = connectionDb()
    await expect(
      launcherWith(db).launcher.prepare(onConnection({ workspace_mode: 'new_per_run' }), run)
    ).rejects.toThrow('Could not create a worktree in "pb": branch is checked out')
    expect(worktreeOps.deleteWorktreeOp).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ worktreeId: 'wt-pa', projectPath: '/repos/pa', archive: false })
    )
    expect(connectionOps.createConnectionOp).not.toHaveBeenCalled()
    expect(created(db)).not.toHaveBeenCalled()
  })

  it('removes the worktrees when the connection itself cannot be created', async () => {
    connectionOps.createConnectionOp.mockResolvedValue({ success: false, error: 'disk full' })
    const db = connectionDb()
    await expect(
      launcherWith(db).launcher.prepare(onConnection({ workspace_mode: 'new_per_run' }), run)
    ).rejects.toThrow('disk full')
    expect(worktreeOps.deleteWorktreeOp).toHaveBeenCalledTimes(2)
  })
})
