import { Effect } from 'effect'
import { describe, expect, it, vi } from 'vitest'

import type { EventBus } from '../../../events/event-bus'

// The live service against a stand-in database: which calls tell clients the inbox changed.

const db = vi.hoisted(() => ({ deleteSessionNotifications: vi.fn(), clearNotifications: vi.fn() }))
vi.mock('../../../../main/db', () => ({ getDatabase: () => db }))

import { makeLiveNotificationsRpcService } from '../notifications'

function makeBus(): { bus: EventBus; publish: ReturnType<typeof vi.fn> } {
  const publish = vi.fn(() => Effect.void)
  return { bus: { publish } as unknown as EventBus, publish }
}

describe('live notifications service', () => {
  it('announces a change after deleting a session entry', async () => {
    db.deleteSessionNotifications.mockReturnValue(2)
    const { bus, publish } = makeBus()
    await Effect.runPromise(makeLiveNotificationsRpcService(bus).deleteForSession('s1'))
    expect(db.deleteSessionNotifications).toHaveBeenCalledWith('s1')
    expect(publish).toHaveBeenCalledTimes(1)
  })

  it('stays quiet when the session had no entry (sent on every prompt and closed chat)', async () => {
    db.deleteSessionNotifications.mockReturnValue(0)
    const { bus, publish } = makeBus()
    await Effect.runPromise(makeLiveNotificationsRpcService(bus).deleteForSession('s1'))
    expect(publish).not.toHaveBeenCalled()
  })

  it('still announces other changes unconditionally', async () => {
    db.clearNotifications.mockReturnValue(0)
    const { bus, publish } = makeBus()
    await Effect.runPromise(makeLiveNotificationsRpcService(bus).clear())
    expect(publish).toHaveBeenCalledTimes(1)
  })
})
