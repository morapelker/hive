import { describe, expect, it } from 'vitest'
import { describeAwaitingCompletion } from './awaiting-completion'

// Local time, as the clock on the card is.
const at = (hour: number, minute: number): number => new Date(2026, 11, 21, hour, minute).getTime()

describe('describeAwaitingCompletion', () => {
  it('names the time of the one wake-up that holds the turn, and shows it beside the hourglass', () => {
    expect(
      describeAwaitingCompletion({
        completion: 'waiting',
        pendingTasks: 0,
        pendingWakeups: 1,
        nextWakeupAt: at(20, 10)
      })
    ).toEqual({
      title: 'Still waiting: the agent paused and will be woken by a scheduled wake-up at 20:10',
      label: '20:10'
    })
  })

  it('lists everything that holds the turn, and keeps the time off the card when it is not alone', () => {
    expect(
      describeAwaitingCompletion({
        completion: 'waiting',
        pendingTasks: 3,
        pendingMonitors: 1,
        monitors: ['CI checks'],
        pendingWakeups: 2,
        nextWakeupAt: at(9, 5)
      })
    ).toEqual({
      title:
        'Still waiting: the agent paused and will be woken by 2 background agents, a monitor (CI checks) and 2 scheduled wake-ups, the next at 09:05',
      label: null
    })
  })

  it('names a wake-up whose schedule could not be read without a time', () => {
    expect(
      describeAwaitingCompletion({ completion: 'waiting', pendingTasks: 0, pendingWakeups: 1 })
    ).toEqual({
      title: 'Still waiting: the agent paused and will be woken by a scheduled wake-up',
      label: null
    })
  })

  it('falls back to a plain pause when the Stop gave no counts', () => {
    expect(describeAwaitingCompletion({ completion: 'waiting' }).title).toBe(
      'Still waiting: the agent paused for background work and will be woken again'
    )
  })

  it('says a turn with no completion message will not finish by itself', () => {
    expect(describeAwaitingCompletion({ completion: 'none', reason: 'user_interrupt' }).title).toBe(
      'The turn was stopped before the agent finished. Send the session a prompt to continue, or move the ticket yourself'
    )
    expect(describeAwaitingCompletion({ completion: 'none', reason: 'pty_exit' }).title).toBe(
      "The agent's process ended before it finished. Open the session to resume it, or move the ticket yourself"
    )
    expect(describeAwaitingCompletion({ completion: 'none' }).title).toBe(
      "The agent's last turn ended without a completion message. Send the session a prompt to continue, or move the ticket yourself"
    )
  })

  it('says so when the app has heard nothing from the session since it started', () => {
    expect(describeAwaitingCompletion(null).title).toBe(
      'The agent stopped without saying it finished, and the app has not heard from its session since it started. Open the session to continue, or move the ticket yourself'
    )
  })

  it('keeps to what is known when the status does not say how the turn ended', () => {
    expect(describeAwaitingCompletion({})).toEqual({
      title:
        'Still waiting: the agent stopped without finishing (a subagent, workflow, monitor or scheduled wake-up may be pending)',
      label: null
    })
  })
})
