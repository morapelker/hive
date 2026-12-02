/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { mockQuery } = vi.hoisted(() => ({ mockQuery: vi.fn() }))
vi.mock('../../../src/main/services/claude-sdk-loader', () => ({
  loadClaudeSDK: vi.fn().mockResolvedValue({ query: mockQuery })
}))

vi.mock('../../../src/main/services/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() })
}))

vi.mock('../../../src/main/services/agent-event-bus', () => ({
  agentEventBus: { publish: vi.fn() }
}))

vi.mock('../../../src/main/desktop/backend-event-publisher', () => ({
  publishDesktopBackendEvent: vi.fn()
}))

import { ClaudeCodeImplementer } from '../../../src/main/services/claude-code-implementer'
import { agentEventBus } from '../../../src/main/services/agent-event-bus'

const PNG_DATA = 'iVBORw0KGgo'

function createMockQueryIterator(messages: Array<Record<string, unknown>>) {
  let index = 0
  const iterator = {
    interrupt: vi.fn().mockResolvedValue(undefined),
    close: vi.fn(),
    next: vi.fn().mockImplementation(async () =>
      index < messages.length
        ? { done: false, value: messages[index++] }
        : { done: true, value: undefined }
    ),
    return: vi.fn().mockResolvedValue({ done: true, value: undefined }),
    [Symbol.asyncIterator]: () => iterator
  }
  return iterator
}

async function waitForIdle() {
  await vi.waitFor(() => {
    const events = (agentEventBus.publish as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0])
    expect(
      events.some((e: any) => e.type === 'session.status' && e.statusPayload?.type === 'idle')
    ).toBe(true)
  })
}

/** The CLI echoes the user's message back (--replay-user-messages), images included. */
function userEcho(content: Array<Record<string, unknown>>) {
  return {
    type: 'user',
    uuid: 'sdk-user-1',
    session_id: 'sdk-real-1',
    message: { role: 'user', content }
  }
}

const assistantReply = {
  type: 'assistant',
  uuid: 'sdk-assistant-1',
  session_id: 'sdk-real-1',
  message: { role: 'assistant', content: [{ type: 'text', text: 'A pink dot.' }] }
}

async function sendAndCollectUserMessages(
  parts: Array<Record<string, unknown>>,
  echo: Array<Record<string, unknown>>
) {
  const impl = new ClaudeCodeImplementer()
  const { sessionId } = await impl.connect('/proj', 'hive-1')
  mockQuery.mockReturnValue(createMockQueryIterator([userEcho(echo), assistantReply]))
  await impl.prompt('/proj', sessionId, parts as any)
  await waitForIdle()
  // The session is re-keyed to the SDK's real id during the turn.
  const session = [...(impl as any).sessions.values()].find((s: any) => s.hiveSessionId === 'hive-1')
  const messages = (await impl.getMessages('/proj', session.claudeSessionId)) as any[]
  return messages.filter((m) => m.role === 'user')
}

const imageBlock = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_DATA } }
const filePart = {
  type: 'file',
  mime: 'image/png',
  url: `data:image/png;base64,${PNG_DATA}`,
  filename: 'dot.png'
}

describe('ClaudeCodeImplementer – user message with an image is not shown twice', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('replaces the placeholder with the echo, keeping the image and its name', async () => {
    const users = await sendAndCollectUserMessages(
      [filePart, { type: 'text', text: 'what color is this' }],
      [imageBlock, { type: 'text', text: 'what color is this' }]
    )

    expect(users).toHaveLength(1)
    expect(users[0].id).toBe('sdk-user-1')
    expect(users[0].parts).toEqual([
      { ...filePart },
      { type: 'text', text: 'what color is this' }
    ])
  })

  it('works for an image sent with no text', async () => {
    const users = await sendAndCollectUserMessages([filePart], [imageBlock])

    expect(users).toHaveLength(1)
    expect(users[0].parts).toEqual([{ ...filePart }])
  })

  it('still merges a plain text message as before', async () => {
    const users = await sendAndCollectUserMessages(
      [{ type: 'text', text: 'hello' }],
      [{ type: 'text', text: 'hello' }]
    )

    expect(users).toHaveLength(1)
    expect(users[0].id).toBe('sdk-user-1')
  })
})
