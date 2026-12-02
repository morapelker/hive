/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../claude-sdk-loader', () => ({
  loadClaudeSDK: vi.fn()
}))

vi.mock('../logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() })
}))

vi.mock('../../desktop/backend-event-publisher', () => ({
  publishDesktopBackendEvent: vi.fn()
}))

vi.mock('../agent-event-bus', () => ({
  agentEventBus: { publish: vi.fn() }
}))

import { loadClaudeSDK } from '../claude-sdk-loader'
import { ClaudeCodeImplementer } from '../claude-code-implementer'

const WT = '/tmp/fresh-worktree'

function mockSdk(supportedCommands: () => Promise<unknown>) {
  const close = vi.fn()
  const query = vi.fn((_args: any) => ({ supportedCommands, close }))
  vi.mocked(loadClaudeSDK).mockResolvedValue({ query } as any)
  return { query, close }
}

describe('ClaudeCodeImplementer.listCommands — new worktree probe', () => {
  let impl: ClaudeCodeImplementer

  beforeEach(() => {
    vi.clearAllMocks()
    impl = new ClaudeCodeImplementer()
  })

  it('asks the CLI for commands when nothing is cached, without sending a prompt', async () => {
    const { query, close } = mockSdk(async () => [
      { name: 'check-review', description: 'Triage PR comments', argumentHint: '' },
      { name: 'graphify', description: '', argumentHint: '<path>' }
    ])

    const commands = await impl.listCommands(WT)

    expect(commands).toEqual([
      { name: 'check-review', description: 'Triage PR comments', template: '/check-review' },
      { name: 'graphify', description: undefined, template: '/graphify <path>' }
    ])
    expect(query).toHaveBeenCalledTimes(1)
    const args = query.mock.calls[0][0]
    expect(args.options.cwd).toBe(WT)
    expect(args.options.settingSources).toEqual(['user', 'project', 'local'])
    // The prompt is a stream that never yields a message (no API turn).
    expect(typeof args.prompt[Symbol.asyncIterator]).toBe('function')
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('caches the probed list, so the next session does not probe again', async () => {
    const { query } = mockSdk(async () => [{ name: 'a', description: '', argumentHint: '' }])

    await impl.listCommands(WT)
    const second = await impl.listCommands(WT)

    expect(second).toEqual([{ name: 'a', description: undefined, template: '/a' }])
    expect(query).toHaveBeenCalledTimes(1)
  })

  it('shares one probe between sessions opened at the same time', async () => {
    let resolve!: (v: unknown) => void
    const { query } = mockSdk(() => new Promise((r) => (resolve = r)))

    const first = impl.listCommands(WT)
    const second = impl.listCommands(WT)
    await vi.waitFor(() => expect(query).toHaveBeenCalled())
    resolve([{ name: 'a', description: '', argumentHint: '' }])

    expect(await first).toHaveLength(1)
    expect(await second).toHaveLength(1)
    expect(query).toHaveBeenCalledTimes(1)
  })

  it('returns an empty list when the probe fails, and closes the CLI', async () => {
    const { close } = mockSdk(async () => {
      throw new Error('not logged in')
    })

    expect(await impl.listCommands(WT)).toEqual([])
    expect(close).toHaveBeenCalledTimes(1)
  })

  it('does not probe when the worktree already has cached commands', async () => {
    const { query } = mockSdk(async () => [])
    ;(impl as any).cachedSlashCommands.set(WT, [{ name: 'x', description: '', argumentHint: '' }])

    expect(await impl.listCommands(WT)).toEqual([{ name: 'x', description: undefined, template: '/x' }])
    expect(query).not.toHaveBeenCalled()
  })
})
