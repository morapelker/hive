import { describe, expect, it } from 'vitest'
import {
  classifyClaudeCliStopCompletion,
  isClaudeCliCompletionDetected,
  isHeldByWatchesOnly
} from './claude-cli-stop-completion'

// Monday 21 December 2026, in this machine's time zone: cron schedules are local time.
const local = (hour: number, minute: number, second = 0): number =>
  new Date(2026, 11, 21, hour, minute, second).getTime()

describe('classifyClaudeCliStopCompletion', () => {
  it('is a completion when both arrays are present and empty', () => {
    expect(
      classifyClaudeCliStopCompletion({
        background_tasks: [],
        session_crons: []
      })
    ).toEqual({
      kind: 'completed',
      pendingTasks: 0,
      pendingMonitors: 0,
      pendingWakeups: 0,
      laterWakeups: 0,
      nextWakeupAt: null,
      ignoredShells: 0
    })
  })

  it('ignores background shells: a dev server left running is not a pause', () => {
    // The body cannot tell a wait loop from a Metro/cargo server the agent
    // started for its own verification; both are `type: 'shell'`. Counting
    // them stranded finished tickets on the hourglass forever.
    expect(
      classifyClaudeCliStopCompletion({
        background_tasks: [
          { id: 'b8ut5wblu', type: 'shell', status: 'running', command: 'sleep 40' },
          { id: 'bmetro', type: 'shell', status: 'running', command: 'npx expo start' }
        ],
        session_crons: []
      })
    ).toEqual({
      kind: 'completed',
      pendingTasks: 0,
      pendingMonitors: 0,
      pendingWakeups: 0,
      laterWakeups: 0,
      nextWakeupAt: null,
      ignoredShells: 2
    })
  })

  it('is waiting while a Monitor watch is reported (a shell whose id the caller knows as a monitor)', () => {
    // A Monitor watch is reported as type 'shell' on 2.1.269 — only the
    // caller-supplied monitor ids tell it apart from an ignored shell.
    expect(
      classifyClaudeCliStopCompletion(
        {
          background_tasks: [
            { id: 'bmon1', type: 'shell', status: 'running' },
            { id: 'bmetro', type: 'shell', status: 'running' }
          ],
          session_crons: []
        },
        { monitorTaskIds: new Set(['bmon1']) }
      )
    ).toEqual({
      kind: 'waiting',
      pendingTasks: 1,
      pendingMonitors: 1,
      pendingWakeups: 0,
      laterWakeups: 0,
      nextWakeupAt: null,
      ignoredShells: 1
    })
  })

  it('is waiting while a subagent or workflow is reported', () => {
    expect(
      classifyClaudeCliStopCompletion({
        background_tasks: [
          { id: 'a1', type: 'subagent', status: 'running', agent_type: 'Explore' },
          { id: 'w1', type: 'workflow', status: 'running', name: 'review-changes' }
        ],
        session_crons: []
      })
    ).toEqual({
      kind: 'waiting',
      pendingTasks: 2,
      pendingMonitors: 0,
      pendingWakeups: 0,
      laterWakeups: 0,
      nextWakeupAt: null,
      ignoredShells: 0
    })

    // Any other (or missing) task type holds the session open too — only
    // shells are singled out.
    expect(
      classifyClaudeCliStopCompletion({
        background_tasks: [{ id: 'x1', status: 'running' }, 'junk'],
        session_crons: []
      })
    ).toMatchObject({ kind: 'waiting', pendingTasks: 2 })
  })

  it('is waiting while a scheduled wakeup is due soon even with no background tasks', () => {
    expect(
      classifyClaudeCliStopCompletion(
        {
          background_tasks: [],
          session_crons: [
            { id: '0512d868', schedule: '4 15 * * *', recurring: false, prompt: 'say WOKE' }
          ]
        },
        { now: local(14, 50) }
      )
    ).toEqual({
      kind: 'waiting',
      pendingTasks: 0,
      pendingMonitors: 0,
      pendingWakeups: 1,
      laterWakeups: 0,
      nextWakeupAt: local(15, 4),
      ignoredShells: 0
    })
  })

  it('is a completion when the only wakeup is scheduled for later: the agent is done for now', () => {
    // The check an agent books for tonight while it goes on talking to the person. Every turn
    // that ended before it fired was held as a pause, and its ticket never reached review.
    expect(
      classifyClaudeCliStopCompletion(
        {
          background_tasks: [],
          session_crons: [
            { id: 'c1', schedule: '10 20 21 12 *', recurring: false, prompt: 'check the hosts' }
          ]
        },
        { now: local(18, 28) }
      )
    ).toEqual({
      kind: 'completed',
      pendingTasks: 0,
      pendingMonitors: 0,
      pendingWakeups: 0,
      laterWakeups: 1,
      nextWakeupAt: null,
      ignoredShells: 0
    })
  })

  it('holds the turn from one hour before a wakeup fires, and not a minute earlier', () => {
    const crons = [{ id: 'c1', schedule: '10 20 21 12 *', recurring: false }]
    const classify = (now: number): string =>
      classifyClaudeCliStopCompletion({ background_tasks: [], session_crons: crons }, { now }).kind
    expect(classify(local(19, 9))).toBe('completed')
    expect(classify(local(19, 10))).toBe('waiting')
    expect(classify(local(20, 9, 59))).toBe('waiting')
  })

  it('never holds a turn behind a cron that runs once a day, except in the hour before it', () => {
    const crons = [{ id: 'c1', schedule: '0 9 * * 1-5', recurring: true, prompt: 'check the build' }]
    const classify = (now: number): string =>
      classifyClaudeCliStopCompletion({ background_tasks: [], session_crons: crons }, { now }).kind
    // 21 Dec 2026 is a Monday. The turn the cron itself started at 09:00 ends a completion.
    expect(classify(local(9, 5))).toBe('completed')
    expect(classify(local(14, 0))).toBe('completed')
    expect(classify(local(8, 30))).toBe('waiting')
    // Saturday morning: the weekday cron does not run.
    expect(classify(new Date(2026, 11, 26, 8, 30).getTime())).toBe('completed')
  })

  it('holds the turn behind a loop that fires at least hourly', () => {
    for (const schedule of ['*/5 * * * *', '7 * * * *', '0,30 * * * *', '15-45/15 * * * *']) {
      expect(
        classifyClaudeCliStopCompletion(
          { background_tasks: [], session_crons: [{ id: 'c1', schedule, recurring: true }] },
          { now: local(11, 58) }
        ),
        schedule
      ).toMatchObject({ kind: 'waiting', pendingWakeups: 1, laterWakeups: 0 })
    }
  })

  it('does not hold the turn for a wakeup whose time has passed', () => {
    // Seen in a real session: a one-shot wakeup still listed an hour and a half after it was
    // due, without firing. Nothing says it ever wakes the agent.
    const overdue = [{ id: 'c1', schedule: '10 16 21 12 *', recurring: false }]
    for (const now of [local(16, 10, 30), local(16, 25), local(17, 40)]) {
      expect(
        classifyClaudeCliStopCompletion({ background_tasks: [], session_crons: overdue }, { now })
      ).toMatchObject({ kind: 'completed', pendingWakeups: 0, laterWakeups: 1, nextWakeupAt: null })
    }
    // Nor for the cron that started this very turn, listed with the minute it fired in.
    expect(
      classifyClaudeCliStopCompletion(
        {
          background_tasks: [],
          session_crons: [{ id: 'c1', schedule: '10 20 * * *', recurring: true }]
        },
        { now: local(20, 10, 40) }
      )
    ).toMatchObject({ kind: 'completed', pendingWakeups: 0, laterWakeups: 1 })
  })

  it('counts wakeups apart: the ones due soon hold the turn, the rest are only reported', () => {
    expect(
      classifyClaudeCliStopCompletion(
        {
          background_tasks: [],
          session_crons: [
            { id: 'far', schedule: '10 20 21 12 *', recurring: false },
            { id: 'near', schedule: '40 18 21 12 *', recurring: false },
            { id: 'nearer', schedule: '35 18 * * *', recurring: true }
          ]
        },
        { now: local(18, 28) }
      )
    ).toEqual({
      kind: 'waiting',
      pendingTasks: 0,
      pendingMonitors: 0,
      pendingWakeups: 2,
      laterWakeups: 1,
      nextWakeupAt: local(18, 35),
      ignoredShells: 0
    })
  })

  it('holds the turn for a wakeup whose schedule it cannot read', () => {
    // Nothing says it is far off, and a missed wake-up is worse than a ticket that waits.
    for (const schedule of ['@hourly', '0 9 * * MON', '61 * * * *', '* * *', '', undefined]) {
      expect(
        classifyClaudeCliStopCompletion(
          { background_tasks: [], session_crons: [{ id: 'c1', schedule, recurring: true }] },
          { now: local(11, 58) }
        ),
        String(schedule)
      ).toMatchObject({ kind: 'waiting', pendingWakeups: 1, laterWakeups: 0, nextWakeupAt: null })
    }
    expect(
      classifyClaudeCliStopCompletion({ session_crons: ['junk'] }, { now: local(11, 58) })
    ).toMatchObject({ kind: 'waiting', pendingWakeups: 1 })
  })

  it('still waits for a subagent or monitor when the only wakeup is scheduled for later', () => {
    expect(
      classifyClaudeCliStopCompletion(
        {
          background_tasks: [{ id: 'a1', type: 'subagent', status: 'running' }],
          session_crons: [{ id: 'c1', schedule: '10 20 21 12 *', recurring: false }]
        },
        { now: local(18, 28) }
      )
    ).toMatchObject({ kind: 'waiting', pendingTasks: 1, pendingWakeups: 0, laterWakeups: 1 })
  })

  it('treats a single present-and-empty array as a completion', () => {
    expect(classifyClaudeCliStopCompletion({ background_tasks: [] }).kind).toBe('completed')
    expect(classifyClaudeCliStopCompletion({ session_crons: [] }).kind).toBe('completed')
  })

  it('is unknown when the body predates both arrays', () => {
    expect(classifyClaudeCliStopCompletion({})).toEqual({
      kind: 'unknown',
      pendingTasks: 0,
      pendingMonitors: 0,
      pendingWakeups: 0,
      laterWakeups: 0,
      nextWakeupAt: null,
      ignoredShells: 0
    })
    // Non-array junk is treated as absent, not as pending work.
    expect(
      classifyClaudeCliStopCompletion({ background_tasks: 'nope', session_crons: null }).kind
    ).toBe('unknown')
  })
})

describe('isHeldByWatchesOnly', () => {
  it('is true for monitors and wakeups alone, false once an agent is pending or nothing is', () => {
    expect(isHeldByWatchesOnly({ monitors: ['CI checks'], wakeups: 0, agents: 0 })).toBe(true)
    expect(isHeldByWatchesOnly({ monitors: [], wakeups: 1, agents: 0 })).toBe(true)
    expect(isHeldByWatchesOnly({ monitors: ['CI checks'], wakeups: 0, agents: 1 })).toBe(false)
    expect(isHeldByWatchesOnly({ monitors: [], wakeups: 0, agents: 0 })).toBe(false)
  })
})

describe('isClaudeCliCompletionDetected', () => {
  it('counts a clean Stop and a legacy Stop as done, a pause or no Stop as not done', () => {
    expect(isClaudeCliCompletionDetected('completed')).toBe(true)
    expect(isClaudeCliCompletionDetected('unknown')).toBe(true)
    expect(isClaudeCliCompletionDetected('waiting')).toBe(false)
    expect(isClaudeCliCompletionDetected('none')).toBe(false)
  })
})
