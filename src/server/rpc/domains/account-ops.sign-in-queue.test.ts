import { Effect, Either } from 'effect'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The sign-in queue as the window reaches it: the four `accountOps.signInQueue*` methods. The queue is a fake behind the
// module the live service loads; the router's error mapping is applied by hand (toRpcError),
// as makeRpcRouter does on a failed handler.

const queueModule = vi.hoisted(() => ({
  getSignInQueue: vi.fn(),
  snapshot: vi.fn(),
  cancel: vi.fn(),
  cancelAll: vi.fn(),
  enqueue: vi.fn()
}))

vi.mock('../../../main/services/account-service', () => ({
  getClaudeAccountEmail: vi.fn(),
  getOpenAIAccountEmail: vi.fn()
}))
// Three functions only, as the other account-ops tests mock it: nothing here may need more of
// login-service than that, because the queue is reached through its own module.
vi.mock('../../../main/services/login-service', () => ({
  loginCancel: vi.fn(),
  loginStart: vi.fn(),
  loginStatus: vi.fn()
}))
vi.mock('../../../main/services/saved-usage-orchestrator', () => ({
  listSavedAccounts: vi.fn(),
  removeSavedAccount: vi.fn(),
  switchAccount: vi.fn()
}))
vi.mock('../../../main/services/account-share-service', () => ({
  exportAccountShare: vi.fn(),
  importAccountShareFromLink: vi.fn()
}))
vi.mock('../../../main/services/claude-sign-in-queue', () => ({
  getSignInQueue: queueModule.getSignInQueue
}))

import { RPC_ERROR_CODES, toRpcError } from '../../../shared/rpc/errors'
import {
  SIGN_IN_QUEUE_LOCAL_METHODS,
  type SignInQueueSnapshot
} from '../../../shared/types/sign-in-queue'
import type { RpcContext } from '../router'
import {
  makeAccountOpsRpcHandlers,
  makeLiveAccountOpsRpcService,
  type AccountOpsRpcService
} from './account-ops'

const SNAPSHOT: SignInQueueSnapshot = {
  epoch: 'epoch-1',
  revision: 4,
  available: true,
  unavailableReason: null,
  waitingForLocalSignIn: false,
  items: [
    {
      id: 'item-1',
      email: 'first@example.com',
      state: 'running',
      queuedAt: 1_800_000_000_000,
      startedAt: 1_800_000_004_000,
      endedAt: null,
      stage: 'waiting-for-code',
      stageDetail: null,
      error: null,
      signedInEmail: null
    },
    {
      id: 'item-2',
      email: 'second@example.com',
      state: 'queued',
      queuedAt: 1_800_000_001_000,
      startedAt: null,
      endedAt: null,
      stage: null,
      stageDetail: null,
      error: null,
      signedInEmail: null
    }
  ]
}

const context = {} as RpcContext

type Handlers = ReadonlyMap<
  string,
  (params: unknown, context: RpcContext) => Effect.Effect<unknown, unknown, never>
>

const run = (handlers: Handlers, method: string, params: unknown): Promise<unknown> =>
  Effect.runPromise(handlers.get(method)!(params, context))

const rejection = async (handlers: Handlers, method: string, params: unknown): Promise<unknown> => {
  const outcome = await Effect.runPromise(Effect.either(handlers.get(method)!(params, context)))
  if (Either.isRight(outcome)) throw new Error('expected the handler to fail')
  return outcome.left
}

describe('accountOps sign-in queue RPC handlers', () => {
  let handlers: Handlers

  beforeEach(() => {
    queueModule.getSignInQueue.mockReset()
    queueModule.snapshot.mockReset()
    queueModule.cancel.mockReset()
    queueModule.cancelAll.mockReset()
    queueModule.enqueue.mockReset()
    queueModule.getSignInQueue.mockImplementation(() => ({
      snapshot: queueModule.snapshot,
      cancel: queueModule.cancel,
      cancelAll: queueModule.cancelAll,
      enqueue: queueModule.enqueue
    }))
    queueModule.snapshot.mockReturnValue(SNAPSHOT)
    handlers = makeAccountOpsRpcHandlers(makeLiveAccountOpsRpcService())
  })

  it("registers the four methods under the contract's names", () => {
    expect(Object.values(SIGN_IN_QUEUE_LOCAL_METHODS)).toEqual([
      'accountOps.signInQueue',
      'accountOps.signInQueueCancel',
      'accountOps.signInQueueCancelAll',
      'accountOps.signInQueueAdd'
    ])
    for (const method of Object.values(SIGN_IN_QUEUE_LOCAL_METHODS)) {
      expect(handlers.has(method), method).toBe(true)
    }
  })

  it('reaches the queue on first use, not when the service or the handlers are built', async () => {
    makeAccountOpsRpcHandlers()
    expect(queueModule.getSignInQueue).not.toHaveBeenCalled()

    await run(handlers, 'accountOps.signInQueue', {})
    expect(queueModule.getSignInQueue).toHaveBeenCalledTimes(1)
  })

  it('signInQueue answers the snapshot as the queue gives it, and takes no params', async () => {
    expect(await run(handlers, 'accountOps.signInQueue', {})).toEqual(SNAPSHOT)
    expect(await run(handlers, 'accountOps.signInQueue', undefined)).toEqual(SNAPSHOT)
    expect(queueModule.snapshot).toHaveBeenCalledTimes(2)

    queueModule.getSignInQueue.mockClear()
    const cause = await rejection(handlers, 'accountOps.signInQueue', { itemId: 'item-1' })
    expect(toRpcError(cause).code).toBe(RPC_ERROR_CODES.validationFailed)
    expect(queueModule.getSignInQueue).not.toHaveBeenCalled()
    expect(queueModule.snapshot).toHaveBeenCalledTimes(2)
  })

  it('signInQueueCancel hands the queue the item id and answers whether there was anything to do', async () => {
    queueModule.cancel.mockReturnValueOnce(true).mockReturnValueOnce(false)
    expect(await run(handlers, 'accountOps.signInQueueCancel', { itemId: 'item-2' })).toBe(true)
    expect(await run(handlers, 'accountOps.signInQueueCancel', { itemId: 'gone' })).toBe(false)
    expect(queueModule.cancel.mock.calls).toEqual([['item-2'], ['gone']])
    expect(queueModule.cancelAll).not.toHaveBeenCalled()
  })

  it('signInQueueCancel rejects malformed params before the queue is touched', async () => {
    const cases: unknown[] = [
      {},
      null,
      undefined,
      'item-1',
      { itemId: '' },
      { itemId: 7 },
      { itemId: 'x'.repeat(101) },
      { itemId: 'item-1', email: 'first@example.com' },
      { id: 'item-1' }
    ]
    for (const params of cases) {
      const error = toRpcError(await rejection(handlers, 'accountOps.signInQueueCancel', params))
      expect(error.code, JSON.stringify(params)).toBe(RPC_ERROR_CODES.validationFailed)
      expect(error.message).toBe('RPC parameters failed validation')
    }
    expect(queueModule.getSignInQueue).not.toHaveBeenCalled()
    expect(queueModule.cancel).not.toHaveBeenCalled()
  })

  it('signInQueueCancelAll answers how many accounts were cancelled, and takes no params', async () => {
    queueModule.cancelAll.mockReturnValue(3)
    expect(await run(handlers, 'accountOps.signInQueueCancelAll', {})).toBe(3)
    expect(await run(handlers, 'accountOps.signInQueueCancelAll', undefined)).toBe(3)
    expect(queueModule.cancelAll).toHaveBeenCalledTimes(2)
    expect(queueModule.cancel).not.toHaveBeenCalled()

    const cause = await rejection(handlers, 'accountOps.signInQueueCancelAll', {
      itemId: 'item-1'
    })
    expect(toRpcError(cause).code).toBe(RPC_ERROR_CODES.validationFailed)
    expect(queueModule.cancelAll).toHaveBeenCalledTimes(2)
  })

  it('signInQueueAdd queues the accounts in order and answers what the queue did', async () => {
    const answer = {
      accepted: true,
      results: [
        { email: 'first@example.com', outcome: 'duplicate', position: 1 },
        { email: 'third@example.com', outcome: 'queued', position: 3 }
      ]
    }
    queueModule.enqueue.mockReturnValue(answer)
    expect(
      await run(handlers, 'accountOps.signInQueueAdd', {
        emails: ['first@example.com', 'third@example.com']
      })
    ).toEqual(answer)
    expect(queueModule.enqueue.mock.calls).toEqual([[['first@example.com', 'third@example.com']]])

    // That no sign-ins can be taken is said as a value, not as an error
    queueModule.enqueue.mockReturnValue({ accepted: false, reason: 'auto-sign-in-off' })
    expect(
      await run(handlers, 'accountOps.signInQueueAdd', { emails: ['first@example.com'] })
    ).toEqual({ accepted: false, reason: 'auto-sign-in-off' })
  })

  it('signInQueueAdd rejects malformed params before the queue is touched', async () => {
    const cases: unknown[] = [
      {},
      null,
      undefined,
      'first@example.com',
      { emails: [] },
      { emails: ['not an address'] },
      { emails: [7] },
      { emails: Array.from({ length: 101 }, (_, index) => `account-${index}@example.com`) },
      { emails: ['first@example.com'], provider: 'anthropic' },
      { email: 'first@example.com' }
    ]
    for (const params of cases) {
      const error = toRpcError(await rejection(handlers, 'accountOps.signInQueueAdd', params))
      expect(error.code, JSON.stringify(params)).toBe(RPC_ERROR_CODES.validationFailed)
    }
    expect(queueModule.getSignInQueue).not.toHaveBeenCalled()
    expect(queueModule.enqueue).not.toHaveBeenCalled()
  })

  it('passes a failure of the queue through with its message', async () => {
    queueModule.cancel.mockImplementation(() => {
      throw new Error('The sign-in queue was stopped')
    })
    const cause = await rejection(handlers, 'accountOps.signInQueueCancel', { itemId: 'item-1' })
    expect(toRpcError(cause)).toEqual({
      code: RPC_ERROR_CODES.internalError,
      message: 'The sign-in queue was stopped'
    })
  })

  it('routes each method to its own member of an injected service', async () => {
    const calls: Array<[string, unknown]> = []
    const service = {
      signInQueue: () => {
        calls.push(['signInQueue', null])
        return Effect.succeed({ ...SNAPSHOT, revision: 9 })
      },
      signInQueueCancel: (itemId: string) => {
        calls.push(['signInQueueCancel', itemId])
        return Effect.succeed(true)
      },
      signInQueueCancelAll: () => {
        calls.push(['signInQueueCancelAll', null])
        return Effect.succeed(2)
      },
      signInQueueAdd: (emails: string[]) => {
        calls.push(['signInQueueAdd', emails])
        return Effect.succeed({ accepted: true, results: [] })
      }
    } as unknown as AccountOpsRpcService
    const injected = makeAccountOpsRpcHandlers(service)

    expect(await run(injected, 'accountOps.signInQueue', {})).toMatchObject({ revision: 9 })
    expect(await run(injected, 'accountOps.signInQueueCancel', { itemId: 'item-1' })).toBe(true)
    expect(await run(injected, 'accountOps.signInQueueCancelAll', {})).toBe(2)
    expect(
      await run(injected, 'accountOps.signInQueueAdd', { emails: ['first@example.com'] })
    ).toEqual({ accepted: true, results: [] })
    expect(calls).toEqual([
      ['signInQueue', null],
      ['signInQueueCancel', 'item-1'],
      ['signInQueueCancelAll', null],
      ['signInQueueAdd', ['first@example.com']]
    ])
    // The injected service is the whole of it: the process-wide queue is never loaded.
    expect(queueModule.getSignInQueue).not.toHaveBeenCalled()
  })
})
