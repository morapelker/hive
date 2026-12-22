import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DocumentRunItem, SessionFinalMessage } from '@shared/types/document-flow'
import { DocumentFlowRunner, MAX_NUDGES, SETTLE_MS } from './runner'
import { TEST_NOW, advance, createWorld, makeVerdict, type RunnerWorld } from './runner-fakes'

// A ticket the run gave up on (`needs_attention`) whose session is taken up again by hand: the
// person sends it a message, and the flag no longer says where the ticket stands. It goes back
// to working, and the turn that ends next is judged like any other.

const SESSION = 's-A'
/** After the fake server started (09:00), a minute before the test clock. */
const PROMPTED_AT = '2026-05-04T09:59:00.000Z'
/** The turn the ticket was flagged on: it ended, and was judged, half a minute after the prompt. */
const JUDGED_AT = '2026-05-04T09:59:30.000Z'
/** When the ticket was flagged: ten seconds after that turn ended. */
const FLAGGED_AT = '2026-05-04T09:59:40.000Z'
const REASON = 'The staging database is unreachable.'

const flaggedItem = (overrides: Partial<DocumentRunItem> = {}): Partial<DocumentRunItem> => ({
  key: 'A',
  status: 'needs_attention',
  status_detail: REASON,
  session_id: SESSION,
  worktree_id: 'wt-A',
  branch_name: 'a-task-a',
  started_at: PROMPTED_AT,
  last_prompt_at: PROMPTED_AT,
  last_checked_at: JUDGED_AT,
  updated_at: FLAGGED_AT,
  ...overrides
})

/** What the server recorded of the session, for a window that holds no status of it. */
const recorded = (overrides: Partial<SessionFinalMessage> = {}): SessionFinalMessage => ({
  session_id: SESSION,
  state: 'working',
  text: '',
  completion: null,
  api_error: null,
  hook_event: 'Working',
  detail: null,
  background_work: null,
  updated_at: JUDGED_AT,
  ...overrides
})

describe('DocumentFlowRunner: a flagged ticket whose session is taken up again', () => {
  let runner: DocumentFlowRunner | null = null

  const start = (world: RunnerWorld): void => {
    runner = new DocumentFlowRunner(world.ports)
    runner.start()
  }

  const statusWrites = (world: RunnerWorld): string[] =>
    world.ports.updateItem.mock.calls.flatMap(([, , patch]) => (patch.status ? [patch.status] : []))

  /** A world whose only ticket is flagged, with the turn it was flagged on still standing. */
  const flaggedWorld = (item: Partial<DocumentRunItem> = {}): RunnerWorld => {
    const world = createWorld({ items: [flaggedItem(item)] })
    world.endTurn(SESSION, { at: Date.parse(JUDGED_AT) })
    return world
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(TEST_NOW))
  })

  afterEach(() => {
    runner?.stop()
    runner = null
    vi.useRealTimers()
  })

  it('is left alone for as long as its session rests', async () => {
    const world = flaggedWorld()
    start(world)

    await advance(10 * 60_000)

    expect(world.ports.updateItem).not.toHaveBeenCalled()
    expect(world.api.classify).not.toHaveBeenCalled()
    expect(world.followups).toEqual([])
    expect(world.notices).toEqual([])
  })

  it('does not judge again the turn it was flagged on, also when no check is on record', async () => {
    // Marked done by the user, then flagged by a merge that failed: no turn was judged.
    const world = flaggedWorld({ last_checked_at: null, status_detail: 'The merge failed.' })
    start(world)

    await advance(10 * 60_000)

    expect(world.api.classify).not.toHaveBeenCalled()
    expect(world.item('A')).toMatchObject({
      status: 'needs_attention',
      status_detail: 'The merge failed.'
    })
  })

  it('is no longer flagged once its session is sent a message, and says so without a notice', async () => {
    const world = flaggedWorld()
    // Hold the judging of the next turn, so the ticket can be seen at work.
    world.api.classify.mockReturnValue(new Promise(() => {}))
    start(world)
    await advance(60_000)

    world.setSignal(SESSION, { kind: 'working' })
    await advance(500)

    expect(world.item('A')).toMatchObject({ status: 'running', status_detail: null })
    expect(world.followups).toEqual([])
    expect(world.notices).toEqual([])
    expect(world.events.filter((event) => event.type === 'resumed')).toEqual([
      {
        itemId: 'item-A',
        type: 'resumed',
        message:
          'A is no longer flagged: its session is at work again. Its next result is judged anew.'
      }
    ])
  })

  it('judges the turn that ends next, and merges a ticket that is done now', async () => {
    const world = flaggedWorld()
    start(world)
    await advance(60_000)

    world.setSignal(SESSION, { kind: 'working' })
    await advance(5 * 60_000)
    expect(world.item('A').status).toBe('running')
    expect(world.api.classify).not.toHaveBeenCalled()

    world.endTurn(SESSION)
    await advance(SETTLE_MS + 1000)

    expect(world.api.classify).toHaveBeenCalledTimes(1)
    expect(statusWrites(world)).toEqual(['running', 'checking', 'ready', 'merging', 'merged'])
  })

  it('is flagged again, once, when the new turn ends no better', async () => {
    const world = flaggedWorld()
    world.api.classify.mockResolvedValue(
      makeVerdict({ status: 'blocked', reason: 'The credentials are still missing.' })
    )
    start(world)
    await advance(60_000)

    world.setSignal(SESSION, { kind: 'working' })
    await advance(500)
    world.endTurn(SESSION)
    await advance(SETTLE_MS + 1000)

    expect(world.item('A')).toMatchObject({
      status: 'needs_attention',
      status_detail: 'The credentials are still missing.'
    })
    expect(world.notices).toEqual([
      { level: 'warning', message: 'A needs attention: The credentials are still missing.' }
    ])

    // The turn it is flagged on now stands, and is not judged a second time.
    await advance(10 * 60_000)
    expect(world.api.classify).toHaveBeenCalledTimes(1)
    expect(statusWrites(world)).toEqual(['running', 'checking', 'needs_attention'])
  })

  it('gets all of its attempts again, as with Retry, and keeps which turn was judged', async () => {
    const world = flaggedWorld({
      nudge_count: MAX_NUDGES,
      continue_attempts: 3,
      wait_timeouts: 1,
      conflict_attempts: 2,
      conflict_head: 'abc123',
      fix_attempts: 2
    })
    world.api.classify.mockReturnValue(new Promise(() => {}))
    start(world)

    world.setSignal(SESSION, { kind: 'working' })
    await advance(500)

    expect(world.item('A')).toMatchObject({
      status: 'running',
      status_detail: null,
      nudge_count: 0,
      continue_attempts: 0,
      wait_timeouts: 0,
      conflict_attempts: 0,
      conflict_head: null,
      fix_attempts: 0,
      last_checked_at: JUDGED_AT
    })
  })

  it('judges at once a turn that ended since the flag while nobody watched', async () => {
    const world = createWorld({ items: [flaggedItem()] })
    // The person wrote to the session and it finished, ten seconds ago: after the flag.
    world.endTurn(SESSION, { at: Date.now() - 10_000 })
    start(world)

    await advance(2000)

    expect(world.api.classify).toHaveBeenCalledTimes(1)
    expect(statusWrites(world)).toEqual(['checking', 'ready', 'merging', 'merged'])
  })

  it('waits for the user when its session stopped to ask them something', async () => {
    const world = flaggedWorld()
    start(world)
    await advance(60_000)

    world.setSignal(SESSION, { kind: 'blocked', reason: 'question', detail: 'Which currency?' })
    await advance(500)

    expect(world.item('A')).toMatchObject({
      status: 'needs_input',
      status_detail: 'Waiting for you: Which currency?'
    })
    expect(world.notices).toEqual([
      { level: 'info', message: 'A is waiting for you: Waiting for you: Which currency?' }
    ])

    // Answered: it works again, as any ticket that waited for an answer.
    world.setSignal(SESSION, { kind: 'working' })
    await advance(500)
    expect(world.item('A')).toMatchObject({ status: 'running', status_detail: null })
  })

  it('stays flagged when its session was closed, or stopped by the user', async () => {
    const world = flaggedWorld()
    start(world)
    await advance(60_000)

    world.endTurn(SESSION, { completion: 'none', reason: 'user_interrupt' })
    await advance(60_000)
    world.closedSessions.add(SESSION)
    world.setSignal(SESSION, { kind: 'unknown' })
    await advance(60_000)

    expect(world.ports.updateItem).not.toHaveBeenCalled()
    expect(world.followups).toEqual([])
  })

  describe('in a window that holds no status of the session', () => {
    it('does not take what the server recorded before the flag for a session back at work', async () => {
      // The process died without a hook: its record says "working" for good.
      const world = createWorld({ items: [flaggedItem()] })
      world.turns.set(SESSION, recorded())
      start(world)

      await advance(60_000)

      expect(world.api.sessionTurn).toHaveBeenCalledWith(SESSION)
      expect(world.ports.updateItem).not.toHaveBeenCalled()
    })

    it('follows what the server recorded after the flag', async () => {
      const world = createWorld({ items: [flaggedItem()] })
      world.turns.set(SESSION, recorded({ updated_at: '2026-05-04T09:59:50.000Z' }))
      start(world)

      await advance(2000)

      expect(world.item('A')).toMatchObject({ status: 'running', status_detail: null })
    })

    it('flags nothing anew when the session cannot be looked at', async () => {
      const world = createWorld({ items: [flaggedItem()] })
      world.api.sessionTurn.mockRejectedValue(new Error('no such session'))
      start(world)

      await advance(60_000)

      expect(world.ports.updateItem).not.toHaveBeenCalled()
      expect(world.notices).toEqual([])
      expect(world.item('A').status_detail).toBe(REASON)
    })
  })

  it('leaves a ticket without a session alone: its launch is what failed', async () => {
    const world = createWorld({
      items: [flaggedItem({ session_id: null, status_detail: 'Could not launch: no worktree' })]
    })
    start(world)

    await advance(60_000)

    expect(world.api.sessionTurn).not.toHaveBeenCalled()
    expect(world.ports.updateItem).not.toHaveBeenCalled()
  })

  it('follows nothing while the run is paused, and judges what ended meanwhile once it runs again', async () => {
    const world = flaggedWorld()
    world.setRun({ status: 'paused' })
    start(world)

    world.setSignal(SESSION, { kind: 'working' })
    await advance(60_000)
    world.endTurn(SESSION)
    await advance(60_000)
    expect(world.ports.updateItem).not.toHaveBeenCalled()

    world.setRun({ status: 'running' })
    await advance(2000)

    expect(world.api.classify).toHaveBeenCalledTimes(1)
    expect(statusWrites(world)).toEqual(['checking', 'ready', 'merging', 'merged'])
  })
})
