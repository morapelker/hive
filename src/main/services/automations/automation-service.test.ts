import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  Automation,
  AutomationRun,
  AutomationRunCreate,
  AutomationRunUpdate
} from '../../../shared/automations/types'
import {
  AutomationService,
  type AgentEventLike,
  type AutomationLauncher,
  type AutomationStore,
  type PreparedRun
} from './automation-service'

const MIN = 60_000
const T0 = Date.parse('2026-11-19T09:00:00Z')

function makeAutomation(overrides: Partial<Automation> = {}): Automation {
  return {
    id: 'a1',
    name: 'Daily audit',
    project_id: 'p1',
    prompt: 'Audit the repo',
    agent_sdk: 'claude-code',
    model_provider_id: null,
    model_id: null,
    model_variant: null,
    mode: 'build',
    workspace_mode: 'new_per_run',
    worktree_id: null,
    connection_id: null,
    base_branch: null,
    schedule_preset: 'hourly',
    schedule_time: '00:00',
    schedule_day: 1,
    schedule_cron: '0 * * * *',
    timezone: 'UTC',
    enabled: true,
    missed_grace_minutes: 720,
    next_run_at: T0,
    last_run_at: null,
    created_at: '2026-11-01T00:00:00Z',
    updated_at: '2026-11-01T00:00:00Z',
    ...overrides
  }
}

/** An in-memory store with the same compare-and-swap and claim semantics as SQLite. */
class FakeStore implements AutomationStore {
  automations = new Map<string, Automation>()
  runs: AutomationRun[] = []
  pruned: Array<[string, number]> = []
  private seq = 0
  private clock = T0

  setClock(now: number): void {
    this.clock = now
  }
  getAutomation(id: string): Automation | null {
    return this.automations.get(id) ?? null
  }
  listDueAutomations(now: number): Automation[] {
    return [...this.automations.values()].filter(
      (a) => a.enabled && a.next_run_at !== null && a.next_run_at <= now
    )
  }
  advanceAutomationNextRun(
    id: string,
    expected: number | null,
    next: number | null,
    last: number | null
  ): boolean {
    const a = this.automations.get(id)
    if (!a || a.next_run_at !== expected) return false
    a.next_run_at = next
    if (last !== null) a.last_run_at = last
    return true
  }
  createAutomationRun(data: AutomationRunCreate): AutomationRun {
    const number = this.runs.filter((r) => r.automation_id === data.automation_id).length + 1
    const run: AutomationRun = {
      id: `r${++this.seq}`,
      automation_id: data.automation_id,
      run_number: number,
      title: `${data.automation_name} · run ${number}`,
      trigger: data.trigger,
      scheduled_for: data.scheduled_for,
      status: data.status,
      worktree_id: null,
      connection_id: null,
      session_id: null,
      output_snapshot: null,
      error: data.error ?? null,
      error_code: data.error_code ?? null,
      occurrence_count: 1,
      created_at: this.clock + this.seq,
      started_at: null,
      finished_at: data.status === 'pending' ? null : this.clock
    }
    this.runs.push(run)
    return run
  }
  getLatestAutomationRun(automationId: string): AutomationRun | null {
    return [...this.runs].reverse().find((r) => r.automation_id === automationId) ?? null
  }
  incrementAutomationRunOccurrence(id: string): void {
    const run = this.runs.find((r) => r.id === id)
    if (run) run.occurrence_count++
  }
  hasActiveAutomationRun(automationId: string): boolean {
    return this.runs.some(
      (r) =>
        r.automation_id === automationId &&
        ['pending', 'dispatching', 'running', 'needs_input'].includes(r.status)
    )
  }
  listPendingAutomationRuns(limit: number): AutomationRun[] {
    return this.runs.filter((r) => r.status === 'pending').slice(0, limit)
  }
  claimAutomationRun(id: string, now: number): boolean {
    const run = this.runs.find((r) => r.id === id)
    if (!run || run.status !== 'pending') return false
    run.status = 'dispatching'
    run.started_at = now
    return true
  }
  updateAutomationRun(id: string, patch: AutomationRunUpdate): AutomationRun | null {
    const run = this.runs.find((r) => r.id === id)
    if (!run) return null
    Object.assign(run, patch)
    return run
  }
  lease: { owner: string; expiresAt: number } | null = null

  claimAutomationSchedulerLease(owner: string, now: number, ttlMs: number): boolean {
    if (this.lease && this.lease.owner !== owner && this.lease.expiresAt > now) return false
    this.lease = { owner, expiresAt: now + ttlMs }
    return true
  }

  releaseAutomationSchedulerLease(owner: string): void {
    if (this.lease?.owner === owner) this.lease = null
  }

  failInterruptedAutomationRuns(now: number, keepIds: string[] = []): number {
    let count = 0
    for (const run of this.runs) {
      if (keepIds.includes(run.id)) continue
      if (['dispatching', 'running', 'needs_input'].includes(run.status)) {
        run.status = 'failed'
        run.error_code = 'interrupted'
        run.finished_at = now
        count++
      }
    }
    return count
  }
  pruneAutomationRuns(automationId: string, keep: number): number {
    this.pruned.push([automationId, keep])
    return 0
  }
}

const PREPARED_LATE: PreparedRun = {
  hiveSessionId: 'session-late',
  worktreeId: 'wt-late',
  connectionId: null,
  worktreePath: '/tmp/wt-late',
  agentSessionId: 'agent-late',
  createdForRun: true
}

interface Harness {
  store: FakeStore
  service: AutomationService
  launcher: { [K in keyof AutomationLauncher]: ReturnType<typeof vi.fn> }
  emit: (event: AgentEventLike) => void
  onChanged: ReturnType<typeof vi.fn>
  notifyFailure: ReturnType<typeof vi.fn>
  setNow: (value: number) => void
}

function harness(
  options: { timeoutMs?: number; maxConcurrentRuns?: number; isEnabled?: () => boolean } = {}
): Harness {
  const store = new FakeStore()
  let now = T0
  const listeners = new Set<(event: AgentEventLike) => void>()
  const prepared: PreparedRun = {
    hiveSessionId: 'session-1',
    worktreeId: 'wt-1',
    connectionId: null,
    worktreePath: '/tmp/wt-1',
    agentSessionId: 'agent-1'
  }
  const launcher = {
    prepare: vi.fn(async () => prepared),
    execute: vi.fn(async () => ({ success: true })),
    readOutput: vi.fn(async () => 'All done.'),
    abort: vi.fn(async () => undefined),
    discard: vi.fn(async () => undefined)
  }
  const onChanged = vi.fn()
  const notifyFailure = vi.fn()
  const service = new AutomationService({
    store,
    launcher,
    now: () => now,
    subscribeEvents: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    onChanged,
    notifyFailure,
    tickMs: 30_000,
    ...options
  })
  return {
    store,
    service,
    launcher,
    emit: (event) => listeners.forEach((l) => l(event)),
    onChanged,
    notifyFailure,
    setNow: (value) => {
      now = value
      store.setClock(value)
    }
  }
}

describe('AutomationService.tick', () => {
  it('schedules and starts nothing while Automations is turned off', async () => {
    let enabled = false
    const h = harness({ isEnabled: () => enabled })
    h.store.automations.set('a1', makeAutomation())
    h.service.tick(T0 + 5_000)
    expect(h.store.runs).toHaveLength(0)

    h.store.createAutomationRun({
      automation_id: 'a1',
      automation_name: 'Daily audit',
      trigger: 'manual',
      scheduled_for: T0,
      status: 'pending'
    })
    await h.service.dispatchPending()
    expect(h.launcher.prepare).not.toHaveBeenCalled()

    enabled = true
    h.service.tick(T0 + 5_000)
    await h.service.dispatchPending()
    await h.service.idle()
    expect(h.launcher.prepare).toHaveBeenCalled()
  })

  it('turns a due slot into a pending run and schedules the next one', () => {
    const h = harness()
    h.store.automations.set('a1', makeAutomation())
    h.service.tick(T0 + 5_000)
    expect(h.store.runs).toHaveLength(1)
    expect(h.store.runs[0]).toMatchObject({
      status: 'pending',
      trigger: 'scheduled',
      scheduled_for: T0
    })
    expect(h.store.automations.get('a1')?.next_run_at).toBe(T0 + 60 * MIN)
    expect(h.store.automations.get('a1')?.last_run_at).toBe(T0)
    expect(h.onChanged).toHaveBeenCalled()
  })

  it('does nothing for a slot that is not due, a disabled automation or a lost race', () => {
    const h = harness()
    h.store.automations.set('a1', makeAutomation({ next_run_at: T0 + 10 * MIN }))
    h.store.automations.set('a2', makeAutomation({ id: 'a2', enabled: false }))
    h.service.tick(T0)
    expect(h.store.runs).toHaveLength(0)

    // Another instance advanced the slot between listing and updating: no duplicate run.
    const stale = makeAutomation({ id: 'a3' })
    h.store.automations.set('a3', { ...stale, next_run_at: T0 + 60 * MIN })
    const original = h.store.listDueAutomations.bind(h.store)
    h.store.listDueAutomations = (now) => [...original(now), stale]
    h.service.tick(T0)
    expect(h.store.runs).toHaveLength(0)
  })

  it('collapses several missed slots into one run within the grace period', () => {
    const h = harness()
    h.store.automations.set('a1', makeAutomation({ next_run_at: T0 }))
    h.service.tick(T0 + 3 * 60 * MIN + 30_000)
    expect(h.store.runs).toHaveLength(1)
    expect(h.store.runs[0]).toMatchObject({ status: 'pending', scheduled_for: T0 + 3 * 60 * MIN })
  })

  it('skips a slot that is older than the grace period and folds repeats into one row', () => {
    const h = harness()
    h.store.automations.set('a1', makeAutomation({ missed_grace_minutes: 30, next_run_at: T0 }))
    // Hourly schedule, app back 2h45m later: the latest slot (T0+2h) is 45m old, past the 30m grace.
    h.service.tick(T0 + 2 * 60 * MIN + 45 * MIN)
    expect(h.store.runs).toHaveLength(1)
    expect(h.store.runs[0]).toMatchObject({
      status: 'skipped_missed',
      error_code: 'missed',
      occurrence_count: 1,
      scheduled_for: T0 + 2 * 60 * MIN
    })

    // The next slot is also late: it folds into the same row instead of adding history.
    h.store.automations.get('a1')!.next_run_at = T0 + 3 * 60 * MIN
    h.service.tick(T0 + 5 * 60 * MIN + 45 * MIN)
    expect(h.store.runs).toHaveLength(1)
    expect(h.store.runs[0].occurrence_count).toBe(2)
  })

  it('never skips as "missed" when the latest slot is recent, however long the outage was', () => {
    const h = harness()
    h.store.automations.set('a1', makeAutomation({ missed_grace_minutes: 30, next_run_at: T0 }))
    h.service.tick(T0 + 10 * 60 * MIN + 5 * MIN)
    expect(h.store.runs[0]).toMatchObject({ status: 'pending', scheduled_for: T0 + 10 * 60 * MIN })
  })

  it('treats a slot as on time within grace plus two ticks', () => {
    const h = harness()
    h.store.automations.set('a1', makeAutomation({ missed_grace_minutes: 10, next_run_at: T0 }))
    h.service.tick(T0 + 10 * MIN + 59_000)
    expect(h.store.runs[0].status).toBe('pending')
  })

  it('records an overlap instead of piling a second run on a running one', () => {
    const h = harness()
    h.store.automations.set('a1', makeAutomation())
    // This instance already holds the lease, so the running run is its own, not an orphan.
    h.service.tick(T0 - 2 * MIN)
    h.store.createAutomationRun({
      automation_id: 'a1',
      automation_name: 'Daily audit',
      trigger: 'manual',
      scheduled_for: T0 - MIN,
      status: 'running'
    })
    h.service.tick(T0)
    expect(h.store.runs.map((r) => r.status)).toEqual(['running', 'skipped_overlap'])
  })

  it('stops an automation whose schedule cannot be evaluated and says why', () => {
    const h = harness()
    h.store.automations.set('a1', makeAutomation({ schedule_cron: 'not a cron' }))
    h.store.automations.set('a2', makeAutomation({ id: 'a2', timezone: 'Mars/Base' }))
    h.service.tick(T0)
    expect(h.store.runs.map((r) => [r.status, r.error_code])).toEqual([
      ['failed', 'invalid_schedule'],
      ['failed', 'invalid_schedule']
    ])
    expect(h.store.automations.get('a1')?.next_run_at).toBeNull()
    expect(h.store.runs[1].error).toContain('Mars/Base')
  })

  it('keeps evaluating the others when one automation throws', () => {
    const h = harness()
    h.store.automations.set('a1', makeAutomation())
    h.store.automations.set('a2', makeAutomation({ id: 'a2' }))
    const original = h.store.createAutomationRun.bind(h.store)
    let first = true
    h.store.createAutomationRun = (data) => {
      if (first) {
        first = false
        throw new Error('disk full')
      }
      return original(data)
    }
    h.service.tick(T0)
    expect(h.store.runs).toHaveLength(1)
  })
})

describe('AutomationService run lifecycle', () => {
  let h: Harness
  beforeEach(() => {
    h = harness()
    h.store.automations.set('a1', makeAutomation())
    h.store.createAutomationRun({
      automation_id: 'a1',
      automation_name: 'Daily audit',
      trigger: 'manual',
      scheduled_for: T0,
      status: 'pending'
    })
  })

  it('records the connection, not a worktree, for a run that used a connection', async () => {
    h.launcher.prepare.mockResolvedValueOnce({
      hiveSessionId: 'session-c',
      worktreeId: null,
      connectionId: 'conn-1',
      worktreePath: '/tmp/conn-1',
      agentSessionId: 'agent-c'
    })
    await h.service.dispatchPending()
    await h.service.idle()
    expect(h.store.runs[0]).toMatchObject({
      status: 'completed',
      worktree_id: null,
      connection_id: 'conn-1',
      session_id: 'session-c'
    })
  })

  it('runs a pending run to completion with its worktree, session and output', async () => {
    await h.service.dispatchPending()
    await h.service.idle()
    expect(h.launcher.prepare).toHaveBeenCalledOnce()
    expect(h.launcher.execute).toHaveBeenCalledOnce()
    expect(h.store.runs[0]).toMatchObject({
      status: 'completed',
      worktree_id: 'wt-1',
      session_id: 'session-1',
      output_snapshot: 'All done.'
    })
    expect(h.store.runs[0].finished_at).not.toBeNull()
    expect(h.store.pruned).toEqual([['a1', 100]])
    expect(h.notifyFailure).not.toHaveBeenCalled()
  })

  it('claims a run only once even if dispatch is triggered twice at the same time', async () => {
    await Promise.all([h.service.dispatchPending(), h.service.dispatchPending()])
    await h.service.idle()
    expect(h.launcher.prepare).toHaveBeenCalledOnce()
  })

  it('fails the run and notifies when the worktree or session cannot be created', async () => {
    h.launcher.prepare.mockRejectedValueOnce(new Error('git: branch main not found'))
    await h.service.dispatchPending()
    await h.service.idle()
    expect(h.store.runs[0]).toMatchObject({ status: 'failed', error_code: 'dispatch_failed' })
    expect(h.store.runs[0].error).toContain('branch main not found')
    expect(h.launcher.execute).not.toHaveBeenCalled()
    expect(h.notifyFailure).toHaveBeenCalledOnce()
  })

  it('fails the run when the agent reports an error (model error, API failure)', async () => {
    h.launcher.execute.mockResolvedValueOnce({
      success: false,
      error: 'There is an issue with the selected model'
    })
    await h.service.dispatchPending()
    await h.service.idle()
    expect(h.store.runs[0]).toMatchObject({
      status: 'failed',
      error_code: 'agent_error',
      worktree_id: 'wt-1',
      session_id: 'session-1'
    })
    expect(h.notifyFailure).toHaveBeenCalledOnce()
  })

  it('fails the run when the agent call throws, and still finishes if the output cannot be read', async () => {
    h.launcher.execute.mockRejectedValueOnce(new Error('connection lost'))
    h.launcher.readOutput.mockRejectedValueOnce(new Error('no messages'))
    await h.service.dispatchPending()
    await h.service.idle()
    expect(h.store.runs[0]).toMatchObject({
      status: 'failed',
      error: 'connection lost',
      output_snapshot: null
    })
  })

  it('fails a run whose automation was deleted', async () => {
    h.store.automations.delete('a1')
    await h.service.dispatchPending()
    await h.service.idle()
    expect(h.store.runs[0]).toMatchObject({ status: 'failed', error_code: 'automation_deleted' })
    expect(h.launcher.prepare).not.toHaveBeenCalled()
  })

  it('shows the run as needing input while the agent waits for a human, then resumes', async () => {
    let finish!: (value: { success: boolean }) => void
    h.launcher.execute.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    await h.service.dispatchPending()
    await vi.waitFor(() => expect(h.store.runs[0].status).toBe('running'))

    h.emit({ type: 'permission.asked', sessionId: 'someone-else' })
    expect(h.store.runs[0].status).toBe('running')
    h.emit({ type: 'permission.asked', sessionId: 'session-1' })
    expect(h.store.runs[0].status).toBe('needs_input')
    h.emit({ type: 'session.busy', sessionId: 'session-1' })
    expect(h.store.runs[0].status).toBe('running')

    finish({ success: true })
    await h.service.idle()
    expect(h.store.runs[0].status).toBe('completed')
  })

  it('aborts and fails a run that exceeds the time limit', async () => {
    vi.useFakeTimers()
    try {
      const slow = harness({ timeoutMs: 1000 })
      slow.store.automations.set('a1', makeAutomation())
      slow.store.createAutomationRun({
        automation_id: 'a1',
        automation_name: 'Daily audit',
        trigger: 'manual',
        scheduled_for: T0,
        status: 'pending'
      })
      let finish!: (value: { success: boolean }) => void
      slow.launcher.execute.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
      await slow.service.dispatchPending()
      await vi.advanceTimersByTimeAsync(1500)
      expect(slow.launcher.abort).toHaveBeenCalledOnce()
      finish({ success: true })
      await slow.service.idle()
      expect(slow.store.runs[0]).toMatchObject({ status: 'failed', error_code: 'timeout' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('fails a run whose setup hangs past the time limit', async () => {
    vi.useFakeTimers()
    try {
      const slow = harness({ timeoutMs: 1000 })
      slow.store.automations.set('a1', makeAutomation())
      slow.store.createAutomationRun({
        automation_id: 'a1',
        automation_name: 'Daily audit',
        trigger: 'manual',
        scheduled_for: T0,
        status: 'pending'
      })
      slow.launcher.prepare.mockReturnValueOnce(new Promise(() => undefined))
      await slow.service.dispatchPending()
      await vi.advanceTimersByTimeAsync(1500)
      await slow.service.idle()
      expect(slow.launcher.execute).not.toHaveBeenCalled()
      expect(slow.store.runs[0]).toMatchObject({ status: 'failed', error_code: 'timeout' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('undoes a setup that finishes after its run timed out', async () => {
    vi.useFakeTimers()
    try {
      const slow = harness({ timeoutMs: 1000 })
      slow.store.automations.set('a1', makeAutomation())
      slow.store.createAutomationRun({
        automation_id: 'a1',
        automation_name: 'Daily audit',
        trigger: 'manual',
        scheduled_for: T0,
        status: 'pending'
      })
      let finishSetup!: (value: PreparedRun) => void
      slow.launcher.prepare.mockReturnValueOnce(new Promise((resolve) => (finishSetup = resolve)))
      await slow.service.dispatchPending()
      await vi.advanceTimersByTimeAsync(1500)
      await slow.service.idle()
      expect(slow.store.runs[0]).toMatchObject({ status: 'failed', error_code: 'timeout' })
      const late = { ...PREPARED_LATE }
      finishSetup(late)
      await vi.advanceTimersByTimeAsync(0)
      expect(slow.launcher.discard).toHaveBeenCalledWith(late)
      expect(slow.launcher.execute).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('ends a timed-out run even when the agent never answers again', async () => {
    vi.useFakeTimers()
    try {
      const slow = harness({ timeoutMs: 1000 })
      slow.store.automations.set('a1', makeAutomation())
      slow.store.createAutomationRun({
        automation_id: 'a1',
        automation_name: 'Daily audit',
        trigger: 'manual',
        scheduled_for: T0,
        status: 'pending'
      })
      let signal: AbortSignal | undefined
      slow.launcher.execute.mockImplementationOnce((_p, _a, s?: AbortSignal) => {
        signal = s
        return new Promise(() => undefined)
      })
      slow.launcher.readOutput.mockReturnValueOnce(new Promise(() => undefined))
      await slow.service.dispatchPending()
      await vi.advanceTimersByTimeAsync(1000 + 6000)
      await slow.service.idle()
      expect(signal?.aborted).toBe(true)
      expect(slow.store.runs[0]).toMatchObject({ status: 'failed', error_code: 'timeout' })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('AutomationService concurrency', () => {
  const addPending = (h: Harness, automationId: string): void => {
    h.store.automations.set(automationId, makeAutomation({ id: automationId }))
    h.store.createAutomationRun({
      automation_id: automationId,
      automation_name: automationId,
      trigger: 'manual',
      scheduled_for: T0,
      status: 'pending'
    })
  }

  it('runs one at a time per automation and leaves the rest pending', async () => {
    const h = harness()
    addPending(h, 'a1')
    addPending(h, 'a1')
    let finish!: (value: { success: boolean }) => void
    h.launcher.execute.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    await h.service.dispatchPending()
    expect(h.launcher.prepare).toHaveBeenCalledTimes(1)
    await vi.waitFor(() =>
      expect(h.store.runs.map((r) => r.status)).toEqual(['running', 'pending'])
    )
    finish({ success: true })
    await h.service.idle()
    await h.service.dispatchPending()
    await h.service.idle()
    expect(h.store.runs.map((r) => r.status)).toEqual(['completed', 'completed'])
  })

  it('never exceeds the concurrency limit across automations', async () => {
    const h = harness({ maxConcurrentRuns: 2 })
    for (const id of ['a1', 'a2', 'a3']) addPending(h, id)
    const releases: Array<(value: { success: boolean }) => void> = []
    h.launcher.execute.mockImplementation(() => new Promise((resolve) => releases.push(resolve)))
    await h.service.dispatchPending()
    expect(h.launcher.prepare).toHaveBeenCalledTimes(2)
    await vi.waitFor(() => expect(releases).toHaveLength(2))
    releases.forEach((release) => release({ success: true }))
    await h.service.idle()
    await h.service.dispatchPending()
    expect(h.launcher.prepare).toHaveBeenCalledTimes(3)
    await vi.waitFor(() => expect(releases).toHaveLength(3))
    releases.forEach((release) => release({ success: true }))
    await h.service.idle()
  })
})

describe('AutomationService.start', () => {
  afterEach(() => vi.useRealTimers())

  it('fails runs left mid-flight by a previous process and catches up on due slots', () => {
    vi.useFakeTimers()
    const h = harness()
    h.store.automations.set('a1', makeAutomation())
    const stale = h.store.createAutomationRun({
      automation_id: 'a1',
      automation_name: 'Daily audit',
      trigger: 'scheduled',
      scheduled_for: T0 - 60 * MIN,
      status: 'running'
    })
    h.service.start()
    expect(h.store.runs.find((r) => r.id === stale.id)).toMatchObject({
      status: 'failed',
      error_code: 'interrupted'
    })
    // The due slot became a pending run during the startup catch-up.
    expect(h.store.runs.some((r) => r.status === 'pending' || r.status === 'dispatching')).toBe(
      true
    )
    h.service.stop()
  })

  it('lets only one instance sharing the database schedule and dispatch', async () => {
    const first = harness()
    const second = harness()
    // Share one database between the two services.
    ;(second as { store: FakeStore }).store = first.store
    const other = new AutomationService({
      store: first.store,
      launcher: second.launcher,
      now: () => T0,
      subscribeEvents: () => () => undefined,
      onChanged: vi.fn(),
      notifyFailure: vi.fn()
    })
    first.store.automations.set('a1', makeAutomation())
    const live = first.store.createAutomationRun({
      automation_id: 'a1',
      automation_name: 'Daily audit',
      trigger: 'manual',
      scheduled_for: T0,
      status: 'pending'
    })
    let finish!: (value: { success: boolean }) => void
    first.launcher.execute.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
    await first.service.dispatchPending()
    expect(first.store.runs.find((r) => r.id === live.id)?.status).not.toBe('pending')

    // A second instance starting up neither fails the live run nor dispatches anything.
    first.store.createAutomationRun({
      automation_id: 'a1',
      automation_name: 'Daily audit',
      trigger: 'manual',
      scheduled_for: T0 + MIN,
      status: 'pending'
    })
    other.tick()
    await other.dispatchPending()
    expect(first.store.runs.find((r) => r.id === live.id)?.status).not.toBe('failed')
    expect(second.launcher.prepare).not.toHaveBeenCalled()

    finish({ success: true })
    await first.service.idle()
    expect(first.store.runs.find((r) => r.id === live.id)?.status).toBe('completed')
  })

  it('takes over from an instance whose lease lapsed and fails the runs it left', () => {
    const h = harness()
    h.store.automations.set('a1', makeAutomation())
    const orphan = h.store.createAutomationRun({
      automation_id: 'a1',
      automation_name: 'Daily audit',
      trigger: 'manual',
      scheduled_for: T0,
      status: 'running'
    })
    h.store.lease = { owner: 'gone', expiresAt: T0 - 1 }
    h.service.tick()
    expect(h.store.lease?.owner).not.toBe('gone')
    expect(h.store.runs.find((r) => r.id === orphan.id)).toMatchObject({
      status: 'failed',
      error_code: 'interrupted'
    })
  })

  it('does not start twice', () => {
    vi.useFakeTimers()
    const h = harness()
    const spy = vi.spyOn(h.store, 'failInterruptedAutomationRuns')
    h.service.start()
    h.service.start()
    expect(spy).toHaveBeenCalledTimes(1)
    h.service.stop()
  })
})
