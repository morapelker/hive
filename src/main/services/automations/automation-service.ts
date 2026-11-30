import { randomUUID } from 'crypto'
import {
  isValidTimezone,
  latestOccurrenceAtOrBefore,
  nextOccurrenceAfter,
  parseCron
} from '../../../shared/automations/schedule'
import {
  MAX_RUNS_PER_AUTOMATION,
  OUTPUT_SNAPSHOT_MAX,
  RUN_TIMEOUT_MS,
  type Automation,
  type AutomationRun,
  type AutomationRunCreate,
  type AutomationRunStatus,
  type AutomationRunUpdate
} from '../../../shared/automations/types'

/** The slice of the database the scheduler needs (DatabaseService implements it). */
export interface AutomationStore {
  getAutomation(id: string): Automation | null
  listDueAutomations(now: number): Automation[]
  advanceAutomationNextRun(
    id: string,
    expected: number | null,
    next: number | null,
    lastRunAt: number | null
  ): boolean
  createAutomationRun(data: AutomationRunCreate): AutomationRun
  getLatestAutomationRun(automationId: string): AutomationRun | null
  incrementAutomationRunOccurrence(id: string, now: number): void
  hasActiveAutomationRun(automationId: string): boolean
  listPendingAutomationRuns(limit: number): AutomationRun[]
  claimAutomationRun(id: string, now: number): boolean
  updateAutomationRun(id: string, patch: AutomationRunUpdate): AutomationRun | null
  failInterruptedAutomationRuns(now: number, keepIds?: string[]): number
  claimAutomationSchedulerLease(owner: string, now: number, ttlMs: number): boolean
  releaseAutomationSchedulerLease(owner: string): void
  pruneAutomationRuns(automationId: string, keep: number): number
}

export interface PreparedRun {
  hiveSessionId: string
  /** The worktree the run uses; null when it runs on a connection. */
  worktreeId: string | null
  /** The connection the run uses; null when it runs in a single worktree. */
  connectionId: string | null
  /** The agent's working directory: the worktree, or the connection folder. */
  worktreePath: string
  agentSessionId: string
  /** The worktree or connection was created for this run (not one the user already had). */
  createdForRun?: boolean
}

/** How long to wait for the output snapshot of a run that timed out. */
const OUTPUT_READ_AFTER_TIMEOUT_MS = 5_000

/** What actually starts an agent: worktree, session and prompt (see automation-launcher). */
export interface AutomationLauncher {
  prepare(automation: Automation, run: AutomationRun): Promise<PreparedRun>
  /**
   * Send the prompt and resolve when the agent's turn ENDS. Starting a turn returns at once: the
   * turn runs in the background and reports through agent events. `signal` aborts when the run
   * hits its time limit: stop waiting and drop any event listeners.
   */
  execute(
    prepared: PreparedRun,
    automation: Automation,
    signal?: AbortSignal
  ): Promise<{ success: boolean; error?: string }>
  readOutput(prepared: PreparedRun): Promise<string | null>
  abort(prepared: PreparedRun): Promise<void>
  /**
   * Undo a setup that finished after its run had already failed: stop the agent, remove the
   * session, and remove the worktree or connection when it was created for the run.
   */
  discard(prepared: PreparedRun): Promise<void>
}

export interface AgentEventLike {
  type: string
  /** The Hive session id the event belongs to. */
  sessionId: string
  /** Set on events of a sub-agent's session; they never end the parent turn. */
  childSessionId?: string
  /** `session.status` events: `{ type: 'busy' | 'idle' | 'retry' }`. */
  statusPayload?: { type?: string }
  data?: unknown
}

export interface AutomationServiceDeps {
  store: AutomationStore
  launcher: AutomationLauncher
  now?: () => number
  /**
   * Whether Automations is turned on (Settings → General). While off, nothing new is
   * scheduled or started; a run already in progress finishes.
   */
  isEnabled?: () => boolean
  /** Listen to agent stream events; returns an unsubscribe. */
  subscribeEvents: (listener: (event: AgentEventLike) => void) => () => void
  /** Tell clients that automations or runs changed. */
  onChanged: () => void
  /** A run failed: surface it to the user (inbox). */
  notifyFailure: (automation: Automation, run: AutomationRun) => void
  tickMs?: number
  dispatchMs?: number
  maxConcurrentRuns?: number
  timeoutMs?: number
  log?: {
    info: (message: string, data?: Record<string, unknown>) => void
    warn: (message: string, data?: Record<string, unknown>) => void
  }
}

export const DEFAULT_TICK_MS = 30_000
export const DEFAULT_DISPATCH_MS = 2_000
/**
 * How long the scheduler lease lasts without renewal. Renewed on every tick and dispatch, so it
 * only lapses when the owning process has quit or hung; another process then takes over.
 */
export const SCHEDULER_LEASE_MS = 90_000
export const DEFAULT_MAX_CONCURRENT_RUNS = 3

/** Agent events that mean the run is waiting for a human. */
const BLOCKED_EVENTS: ReadonlySet<string> = new Set([
  'question.asked',
  'permission.asked',
  'command.approval_needed',
  'plan.ready'
])

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

export class AutomationService {
  private readonly now: () => number
  private readonly tickMs: number
  private readonly dispatchMs: number
  private readonly maxConcurrent: number
  private readonly timeoutMs: number
  private tickTimer: ReturnType<typeof setInterval> | null = null
  private dispatchTimer: ReturnType<typeof setInterval> | null = null
  private ticking = false
  /** Identifies this process in the shared scheduler lease. */
  private readonly ownerId = randomUUID()
  private ownsLease = false
  /** Run id -> its execution; also the per-automation serialization lock. */
  private readonly inFlight = new Map<string, { automationId: string; promise: Promise<void> }>()

  constructor(private readonly deps: AutomationServiceDeps) {
    this.now = deps.now ?? Date.now
    this.tickMs = deps.tickMs ?? DEFAULT_TICK_MS
    this.dispatchMs = deps.dispatchMs ?? DEFAULT_DISPATCH_MS
    this.maxConcurrent = deps.maxConcurrentRuns ?? DEFAULT_MAX_CONCURRENT_RUNS
    this.timeoutMs = deps.timeoutMs ?? RUN_TIMEOUT_MS
  }

  /**
   * Begin scheduling. Only the process holding the database lease schedules and dispatches, so
   * several Hive instances sharing one database never run the same automation twice.
   */
  start(): void {
    if (this.tickTimer) return
    this.tickTimer = setInterval(() => this.tick(), this.tickMs)
    this.dispatchTimer = setInterval(() => void this.dispatchPending(), this.dispatchMs)
    this.tickTimer.unref?.()
    this.dispatchTimer.unref?.()
    // Catch up on anything that came due while the app was closed.
    this.tick()
    void this.dispatchPending()
  }

  stop(): void {
    if (this.tickTimer) clearInterval(this.tickTimer)
    if (this.dispatchTimer) clearInterval(this.dispatchTimer)
    this.tickTimer = null
    this.dispatchTimer = null
    if (this.ownsLease) {
      this.ownsLease = false
      try {
        this.deps.store.releaseAutomationSchedulerLease(this.ownerId)
      } catch {
        // The lease lapses on its own.
      }
    }
  }

  /**
   * Take or renew the scheduler lease. On taking it over, runs the previous owner left mid-flight
   * are failed: that process has quit or hung (its lease lapsed). This process's own runs stay.
   */
  private holdLease(now: number): boolean {
    const held = this.deps.store.claimAutomationSchedulerLease(
      this.ownerId,
      now,
      SCHEDULER_LEASE_MS
    )
    if (held && !this.ownsLease) {
      const interrupted = this.deps.store.failInterruptedAutomationRuns(now, [
        ...this.inFlight.keys()
      ])
      if (interrupted > 0) {
        this.deps.log?.info('Failed interrupted automation runs', { count: interrupted })
        this.deps.onChanged()
      }
    }
    this.ownsLease = held
    return held
  }

  /** Wait for runs in flight (tests, graceful shutdown). */
  async idle(): Promise<void> {
    await Promise.all([...this.inFlight.values()].map((entry) => entry.promise))
  }

  // ── Scheduling ───────────────────────────────────────────────────────────

  /** Create run rows for every automation whose slot has arrived. */
  tick(now: number = this.now()): void {
    if (this.ticking || this.deps.isEnabled?.() === false || !this.holdLease(now)) return
    this.ticking = true
    try {
      let changed = false
      for (const automation of this.deps.store.listDueAutomations(now)) {
        try {
          changed = this.evaluate(automation, now) || changed
        } catch (error) {
          // One broken automation must not stop the others in the same tick.
          this.deps.log?.warn('Automation evaluation failed', {
            automationId: automation.id,
            error: errorMessage(error)
          })
        }
      }
      if (changed) this.deps.onChanged()
    } finally {
      this.ticking = false
    }
  }

  /** @returns whether anything was written. */
  private evaluate(automation: Automation, now: number): boolean {
    const store = this.deps.store
    const expected = automation.next_run_at
    if (expected === null) return false

    const parsed = parseCron(automation.schedule_cron)
    if (!parsed.ok || !isValidTimezone(automation.timezone)) {
      // A schedule that cannot be evaluated stops firing, with the reason recorded.
      if (!store.advanceAutomationNextRun(automation.id, expected, null, null)) return false
      store.createAutomationRun({
        automation_id: automation.id,
        automation_name: automation.name,
        trigger: 'scheduled',
        scheduled_for: expected,
        status: 'failed',
        error: parsed.ok ? `Unknown time zone "${automation.timezone}"` : parsed.error,
        error_code: 'invalid_schedule'
      })
      return true
    }

    // Several missed slots collapse into the latest one.
    const scheduledFor = latestOccurrenceAtOrBefore(parsed.spec, expected, now, automation.timezone)
    const next = nextOccurrenceAfter(parsed.spec, now, automation.timezone)
    // Compare-and-swap: only one app instance gets to turn this slot into a run.
    if (!store.advanceAutomationNextRun(automation.id, expected, next, scheduledFor)) return false

    const lateMs = now - scheduledFor
    const graceMs = automation.missed_grace_minutes * 60_000 + 2 * this.tickMs
    if (lateMs > graceMs) {
      this.recordSkipped(
        automation,
        'skipped_missed',
        scheduledFor,
        now,
        'The app was closed or asleep and the grace period passed.',
        'missed'
      )
      return true
    }
    if (store.hasActiveAutomationRun(automation.id)) {
      this.recordSkipped(
        automation,
        'skipped_overlap',
        scheduledFor,
        now,
        'The previous run was still in progress.',
        'overlap'
      )
      return true
    }
    store.createAutomationRun({
      automation_id: automation.id,
      automation_name: automation.name,
      trigger: 'scheduled',
      scheduled_for: scheduledFor,
      status: 'pending'
    })
    return true
  }

  /** Repeated identical skips fold into one row so they cannot push real history out. */
  private recordSkipped(
    automation: Automation,
    status: 'skipped_missed' | 'skipped_overlap',
    scheduledFor: number,
    now: number,
    reason: string,
    code: string
  ): void {
    const latest = this.deps.store.getLatestAutomationRun(automation.id)
    if (latest && latest.status === status) {
      this.deps.store.incrementAutomationRunOccurrence(latest.id, now)
      return
    }
    this.deps.store.createAutomationRun({
      automation_id: automation.id,
      automation_name: automation.name,
      trigger: 'scheduled',
      scheduled_for: scheduledFor,
      status,
      error: reason,
      error_code: code
    })
  }

  // ── Dispatch ─────────────────────────────────────────────────────────────

  /** Start pending runs, within the concurrency limit and one at a time per automation. */
  async dispatchPending(): Promise<void> {
    if (this.deps.isEnabled?.() === false || !this.holdLease(this.now())) return
    const capacity = this.maxConcurrent - this.inFlight.size
    if (capacity <= 0) return
    const busyAutomations = new Set([...this.inFlight.values()].map((entry) => entry.automationId))
    // Look at more rows than free slots: some may be held back by their automation's lock.
    for (const run of this.deps.store.listPendingAutomationRuns(this.maxConcurrent * 3)) {
      if (this.inFlight.size >= this.maxConcurrent) break
      if (busyAutomations.has(run.automation_id)) continue
      if (!this.deps.store.claimAutomationRun(run.id, this.now())) continue
      busyAutomations.add(run.automation_id)
      const promise = this.execute(run)
        .catch((error) =>
          this.deps.log?.warn('Automation run crashed', {
            runId: run.id,
            error: errorMessage(error)
          })
        )
        .finally(() => {
          this.inFlight.delete(run.id)
        })
      this.inFlight.set(run.id, { automationId: run.automation_id, promise })
      this.deps.onChanged()
    }
  }

  private finish(
    run: AutomationRun,
    status: AutomationRunStatus,
    patch: AutomationRunUpdate
  ): AutomationRun {
    const updated =
      this.deps.store.updateAutomationRun(run.id, { ...patch, status, finished_at: this.now() }) ??
      run
    this.deps.store.pruneAutomationRuns(run.automation_id, MAX_RUNS_PER_AUTOMATION)
    this.deps.onChanged()
    return updated
  }

  private fail(
    run: AutomationRun,
    automation: Automation | null,
    error: string,
    code: string,
    extra: AutomationRunUpdate = {}
  ): void {
    const updated = this.finish(run, 'failed', {
      ...extra,
      error: error.slice(0, 500),
      error_code: code
    })
    if (automation) this.deps.notifyFailure(automation, updated)
  }

  private async execute(run: AutomationRun): Promise<void> {
    const store = this.deps.store
    const automation = store.getAutomation(run.automation_id)
    if (!automation) {
      this.fail(
        run,
        null,
        'The automation was deleted before the run started.',
        'automation_deleted'
      )
      return
    }

    // The deadline covers the whole run, setup included, and settles it on its own: a hung git
    // command or a provider that stops answering must not hold the run's slot forever.
    let timedOut = false
    let prepared: PreparedRun | null = null
    const deadline = new AbortController()
    let timer: ReturnType<typeof setTimeout> | null = null
    const expired = new Promise<{ success: boolean; error?: string }>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true
        deadline.abort()
        if (prepared) void this.deps.launcher.abort(prepared).catch(() => undefined)
        resolve({ success: false })
      }, this.timeoutMs)
      timer.unref?.()
    })
    const clearDeadline = (): void => {
      if (timer) clearTimeout(timer)
    }

    try {
      const setup = this.deps.launcher.prepare(automation, run)
      prepared = await Promise.race([setup, expired.then(() => null)])
      if (!prepared) {
        // Setup may still finish later: nothing links what it made to the failed run, so undo it.
        setup
          .then((late) => this.deps.launcher.discard(late))
          .catch((error) =>
            this.deps.log?.warn('Could not clean up a late automation setup', {
              runId: run.id,
              error: errorMessage(error)
            })
          )
      }
    } catch (error) {
      clearDeadline()
      this.fail(run, automation, errorMessage(error), 'dispatch_failed')
      return
    }
    if (!prepared) {
      this.fail(run, automation, 'The run could not be set up within its time limit.', 'timeout')
      return
    }
    const ready: PreparedRun = prepared
    store.updateAutomationRun(run.id, {
      status: 'running',
      worktree_id: ready.worktreeId,
      connection_id: ready.connectionId,
      session_id: ready.hiveSessionId
    })
    this.deps.onChanged()

    // Unattended runs cannot answer questions or permissions: show the run as waiting for you.
    let blocked = false
    const unsubscribe = this.deps.subscribeEvents((event) => {
      if (event.sessionId !== ready.hiveSessionId) return
      if (BLOCKED_EVENTS.has(event.type) && !blocked) {
        blocked = true
        store.updateAutomationRun(run.id, { status: 'needs_input' })
        this.deps.onChanged()
      } else if (
        blocked &&
        (event.type === 'session.busy' || event.type === 'message.part.updated')
      ) {
        blocked = false
        store.updateAutomationRun(run.id, { status: 'running' })
        this.deps.onChanged()
      }
    })

    let outcome: { success: boolean; error?: string }
    try {
      outcome = await Promise.race([
        this.deps.launcher.execute(ready, automation, deadline.signal),
        expired
      ])
    } catch (error) {
      outcome = { success: false, error: errorMessage(error) }
    } finally {
      clearDeadline()
      unsubscribe()
    }

    let output: string | null = null
    try {
      // After a timeout the provider may be unresponsive: do not wait long for the snapshot.
      const read = this.deps.launcher.readOutput(ready)
      const text = timedOut
        ? await Promise.race([
            read,
            new Promise<null>((resolve) => {
              setTimeout(() => resolve(null), OUTPUT_READ_AFTER_TIMEOUT_MS).unref?.()
            })
          ])
        : await read
      output = text?.slice(0, OUTPUT_SNAPSHOT_MAX) ?? null
    } catch {
      // The snapshot is a convenience; the run result stands without it.
    }

    const links = {
      worktree_id: ready.worktreeId,
      connection_id: ready.connectionId,
      session_id: ready.hiveSessionId
    }
    if (timedOut) {
      this.fail(run, automation, 'The run exceeded its time limit and was stopped.', 'timeout', {
        ...links,
        output_snapshot: output
      })
    } else if (outcome.success) {
      this.finish(run, 'completed', { ...links, output_snapshot: output })
    } else {
      this.fail(run, automation, outcome.error || 'The agent reported an error.', 'agent_error', {
        ...links,
        output_snapshot: output
      })
    }
  }
}
