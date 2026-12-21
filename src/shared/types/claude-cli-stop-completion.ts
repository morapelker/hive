/**
 * Completion detection for Claude CLI `Stop` hooks.
 *
 * Claude fires `Stop` every time the main agent ends a turn — including turns
 * where it deliberately pauses to wait for something it started that will wake
 * it again later: a Monitor watch, a background subagent or Workflow, or a
 * scheduled wakeup (ScheduleWakeup / CronCreate / `/loop`). In those turns the
 * final assistant message is an intermediate status update ("waiting for the
 * build…"), not the completion message, so treating every Stop as "done"
 * reports completion too early.
 *
 * Since claude 2.1.2xx the Stop body carries two arrays that settle it
 * (validated against claude 2.1.269 with the claude-playground prototype):
 *
 * - `background_tasks`: every in-flight background task (shell, subagent,
 *   monitor, workflow, teammate, cloud session, MCP task). A Monitor watch is
 *   reported as `type: "shell"`, indistinguishable from a Bash
 *   `run_in_background` shell by the body alone.
 * - `session_crons`: every session-scoped scheduled wakeup.
 *
 * Rule: the turn is a completion unless something is pending that will
 * re-invoke the agent soon — a non-shell background task (subagent, workflow,
 * …), a Monitor watch, or a scheduled wakeup that is due within the hour (see
 * WAKEUP_HOLD_HORIZON_MS). Background *shells* are ignored: a
 * shell is just as often a dev server, a watcher, or a `tail -f` the agent
 * started for its own verification and left running after saying "Done" as
 * it is a wait loop, and the body cannot tell the two apart. Counting them
 * left tickets stuck "waiting" forever behind a Metro or cargo server. A
 * shell that really is a wait loop still resumes the agent when it exits,
 * and that resume flips the ticket back to in progress, so the cost of
 * ignoring it is a brief early trip to review — not a missed completion.
 *
 * Scheduled wakeups that are not due soon are ignored the same way. A check
 * the agent booked for tonight, a cron that runs every morning, or a wakeup
 * whose time passed without it firing says nothing about the turn that just
 * ended: the agent is done for now and most often waits for the person.
 * Counting those kept a ticket on the hourglass for hours (for good behind a
 * daily cron) with nothing on its card to say why. When such a wakeup fires,
 * its prompt puts the ticket back in progress.
 *
 * Monitors are told apart from shells by id: the caller passes the task ids
 * it saw start as Monitors (from their PostToolUse). A body that carries
 * neither array predates the feature and cannot be told apart from a pause.
 *
 * The wording of `last_assistant_message` is never used as a signal here. The
 * document run's final-message classifier (shared/document-flow/classification.ts)
 * does read it: a message that says it waits for the agent's own background
 * shells can hold a run item as waiting on that evidence, gated by the
 * tracker's live counts and bounded by a timeout (see the runner's
 * WAIT_FOR_WORK_MS).
 */

export type ClaudeCliStopCompletionKind = 'completed' | 'waiting' | 'unknown'

/**
 * Why a Claude CLI session's `completed` status was published, as far as the
 * ticket board is concerned:
 * - `completed`: a Stop hook with nothing pending that would wake the agent
 *   again soon — the real completion message (background shells may still
 *   run, and a wakeup may be scheduled for later).
 * - `waiting`: a Stop hook while a subagent, workflow, Monitor watch, or a
 *   scheduled wakeup that is due soon is still pending — the agent will be
 *   woken again.
 * - `unknown`: a Stop hook from an older claude that reports neither array.
 * - `none`: the status did not come from a Stop hook at all (user interrupt,
 *   PTY exit, SessionEnd, …) — no completion message was ever produced.
 */
export type ClaudeCliCompletion = ClaudeCliStopCompletionKind | 'none'

export interface ClaudeCliStopCompletion {
  kind: ClaudeCliStopCompletionKind
  /**
   * Background tasks reported on the Stop body that hold the session open
   * (everything except plain background shells).
   */
  pendingTasks: number
  /** Of `pendingTasks`, the Monitor watches (told apart by the caller's ids). */
  pendingMonitors: number
  /**
   * Scheduled wakeups reported on the Stop body that hold the session open: the ones due
   * within WAKEUP_HOLD_HORIZON_MS, and the ones whose schedule could not be read.
   */
  pendingWakeups: number
  /**
   * Scheduled wakeups reported on the Stop body that were ignored for the classification:
   * they fire later than WAKEUP_HOLD_HORIZON_MS from now, or their time has passed. Still
   * alive in the CLI process, so whoever decides whether that process can be stopped must
   * count them.
   */
  laterWakeups: number
  /**
   * When the first of `pendingWakeups` is scheduled to fire (epoch ms). Null when none holds
   * the session, or when none of their schedules could be read.
   */
  nextWakeupAt: number | null
  /**
   * Background shells reported on the Stop body that were ignored for the
   * classification (dev servers, watchers, wait loops — indistinguishable).
   */
  ignoredShells: number
}

/** The subset of a Stop hook body the classifier reads. */
export interface ClaudeCliStopCompletionInput {
  background_tasks?: unknown
  session_crons?: unknown
}

export interface ClaudeCliStopCompletionOptions {
  /**
   * Task ids known to be Monitor watches. Monitors appear as `type: "shell"`
   * in the body, so without this every Monitor would be ignored like a shell.
   */
  monitorTaskIds?: ReadonlySet<string>
  /** The time of the Stop (epoch ms), which wakeup schedules are read against. Default: now. */
  now?: number
}

/**
 * How close a scheduled wakeup must be to hold the turn open. One hour is the longest delay
 * ScheduleWakeup accepts, so every wait the agent paces itself ("check again in 20 minutes",
 * a `/loop`) falls inside it, and so does any cron that runs at least hourly. What lies
 * further out is an appointment, not a pause.
 */
export const WAKEUP_HOLD_HORIZON_MS = 60 * 60 * 1000

const MINUTE_MS = 60 * 1000

function taskField(task: unknown, field: 'id' | 'type'): string | undefined {
  if (typeof task !== 'object' || task === null) return undefined
  const value = (task as Record<string, unknown>)[field]
  return typeof value === 'string' ? value : undefined
}

interface CronField {
  /** Null for a plain `*`: every value. */
  values: ReadonlySet<number> | null
  /** The field starts with `*` (`*` or `*\/n`): it does not restrict the day (see cronMatches). */
  star: boolean
}

/** One field of a cron expression (`*`, `n`, `a-b`, lists and `/step`), or null when unreadable. */
function parseCronField(text: string, min: number, max: number): CronField | null {
  if (text === '*') return { values: null, star: true }
  const values = new Set<number>()
  for (const part of text.split(',')) {
    const match = /^(\*|\d+(?:-(\d+))?)(?:\/(\d+))?$/.exec(part)
    if (!match) return null
    const step = match[3] === undefined ? 1 : Number(match[3])
    if (step < 1) return null
    let from = min
    let to = max
    if (match[1] !== '*') {
      from = parseInt(match[1], 10)
      // `n/step` runs from n to the end of the range, as in cron.
      to = match[2] !== undefined ? Number(match[2]) : match[3] !== undefined ? max : from
    }
    if (from < min || to > max || from > to) return null
    for (let value = from; value <= to; value += step) values.add(value)
  }
  return { values, star: text.startsWith('*') }
}

type ParsedCron = readonly [CronField, CronField, CronField, CronField, CronField]

/** A five-field cron expression (minute hour day-of-month month day-of-week), numbers only. */
function parseCron(schedule: unknown): ParsedCron | null {
  if (typeof schedule !== 'string') return null
  const fields = schedule.trim().split(/\s+/)
  if (fields.length !== 5) return null
  const minute = parseCronField(fields[0], 0, 59)
  const hour = parseCronField(fields[1], 0, 23)
  const dayOfMonth = parseCronField(fields[2], 1, 31)
  const month = parseCronField(fields[3], 1, 12)
  // 0 and 7 are both Sunday.
  const dayOfWeek = parseCronField(fields[4], 0, 7)
  if (!minute || !hour || !dayOfMonth || !month || !dayOfWeek) return null
  return [minute, hour, dayOfMonth, month, dayOfWeek]
}

function fieldHas(field: CronField, value: number): boolean {
  return field.values === null || field.values.has(value)
}

/** Whether the schedule fires in the minute that starts at `at`, in this machine's time zone. */
function cronMatches(cron: ParsedCron, at: number): boolean {
  const [minute, hour, dayOfMonth, month, dayOfWeek] = cron
  const date = new Date(at)
  if (!fieldHas(minute, date.getMinutes()) || !fieldHas(hour, date.getHours())) return false
  if (!fieldHas(month, date.getMonth() + 1)) return false
  const onDayOfMonth = fieldHas(dayOfMonth, date.getDate())
  const weekday = date.getDay()
  const onDayOfWeek = fieldHas(dayOfWeek, weekday) || (weekday === 0 && fieldHas(dayOfWeek, 7))
  // As in cron: when both day fields are restricted, either one is enough.
  if (!dayOfMonth.star && !dayOfWeek.star) return onDayOfMonth || onDayOfWeek
  return onDayOfMonth && onDayOfWeek
}

type WakeupDue =
  | { kind: 'soon'; at: number }
  | { kind: 'later' }
  /** The schedule could not be read: nothing says the wakeup is far off. */
  | { kind: 'unknown' }

/**
 * Whether a scheduled wakeup fires within WAKEUP_HOLD_HORIZON_MS after `now`, counted from
 * the next full minute.
 *
 * Never looked for behind `now`, or in the minute that is running. A wakeup whose time has
 * come is not a promise that the agent wakes: one that was missed (the process was not up,
 * the Mac slept) stays listed for hours without firing, and a cron that started this very
 * turn is listed with the minute it fired in. Holding a turn for those is the endless wait
 * this rule is here to end. One that does fire right after the Stop puts the ticket back in
 * progress with its prompt, as a background shell's wake-up does.
 */
function wakeupDue(cron: unknown, now: number): WakeupDue {
  const record = typeof cron === 'object' && cron !== null ? (cron as Record<string, unknown>) : {}
  const parsed = parseCron(record.schedule)
  if (!parsed) return { kind: 'unknown' }
  const nextMinute = (Math.floor(now / MINUTE_MS) + 1) * MINUTE_MS
  for (let at = nextMinute; at <= now + WAKEUP_HOLD_HORIZON_MS; at += MINUTE_MS) {
    if (cronMatches(parsed, at)) return { kind: 'soon', at }
  }
  return { kind: 'later' }
}

/**
 * Classify a Stop hook body as a completion or an intermediate pause. Pure:
 * reads only `background_tasks` / `session_crons` plus the monitor ids and
 * the time the caller supplies.
 */
export function classifyClaudeCliStopCompletion(
  hook: ClaudeCliStopCompletionInput,
  options: ClaudeCliStopCompletionOptions = {}
): ClaudeCliStopCompletion {
  const tasks = Array.isArray(hook.background_tasks) ? hook.background_tasks : null
  const wakeups = Array.isArray(hook.session_crons) ? hook.session_crons : null

  if (tasks === null && wakeups === null) {
    return {
      kind: 'unknown',
      pendingTasks: 0,
      pendingMonitors: 0,
      pendingWakeups: 0,
      laterWakeups: 0,
      nextWakeupAt: null,
      ignoredShells: 0
    }
  }

  let pendingTasks = 0
  let pendingMonitors = 0
  let ignoredShells = 0
  for (const task of tasks ?? []) {
    const id = taskField(task, 'id')
    const isShell = taskField(task, 'type') === 'shell'
    const isMonitor = id !== undefined && options.monitorTaskIds?.has(id) === true
    if (isShell && !isMonitor) {
      ignoredShells += 1
    } else {
      pendingTasks += 1
      if (isMonitor) pendingMonitors += 1
    }
  }
  const now = options.now ?? Date.now()
  let pendingWakeups = 0
  let laterWakeups = 0
  let nextWakeupAt: number | null = null
  for (const wakeup of wakeups ?? []) {
    const due = wakeupDue(wakeup, now)
    if (due.kind === 'later') {
      laterWakeups += 1
      continue
    }
    pendingWakeups += 1
    if (due.kind === 'soon' && (nextWakeupAt === null || due.at < nextWakeupAt)) {
      nextWakeupAt = due.at
    }
  }
  return {
    kind: pendingTasks === 0 && pendingWakeups === 0 ? 'completed' : 'waiting',
    pendingTasks,
    pendingMonitors,
    pendingWakeups,
    laterWakeups,
    nextWakeupAt,
    ignoredShells
  }
}

/**
 * What holds a paused Claude CLI session open, as the ticket board and a document run see it
 * on a `waiting` Stop: the monitors by description, the scheduled wakeups, and the agents
 * (subagents, workflows and other tasks) that resume the main agent on their own.
 */
export interface ClaudeCliPendingWork {
  /** The running Monitor watches, each as the agent described it ('' when it did not). */
  monitors: string[]
  /** The scheduled wakeups (ScheduleWakeup / CronCreate / `/loop`) that are due soon. */
  wakeups: number
  /** Pending tasks that are neither shells nor monitors: subagents, workflows, … */
  agents: number
}

/** A pause that only monitors and scheduled wakeups hold: a wrap-up can be asked for. */
export function isHeldByWatchesOnly(pending: ClaudeCliPendingWork): boolean {
  return pending.agents === 0 && (pending.monitors.length > 0 || pending.wakeups > 0)
}

/**
 * Whether a Claude CLI completion signal counts as "the work is done" for the
 * ticket board. `unknown` fails open (an older claude cannot report pending
 * work, and flagging every one of its tickets as unfinished would be noise);
 * everything else that is not a clean Stop — a pause, or no Stop at all —
 * leaves the ticket awaiting completion.
 */
export function isClaudeCliCompletionDetected(completion: ClaudeCliCompletion): boolean {
  return completion === 'completed' || completion === 'unknown'
}
