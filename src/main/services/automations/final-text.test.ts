import { describe, expect, it } from 'vitest'
import { extractFinalAssistantText } from './final-text'

describe('extractFinalAssistantText', () => {
  it('reads Claude-style messages (role + content string or blocks)', () => {
    expect(
      extractFinalAssistantText([
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'done' }
      ])
    ).toBe('done')
    expect(
      extractFinalAssistantText([
        {
          role: 'assistant',
          content: [
            { type: 'text', text: 'first' },
            { type: 'tool_use' },
            { type: 'text', text: 'second' }
          ]
        }
      ])
    ).toBe('first\nsecond')
  })

  it('reads OpenCode-style messages (info.role + parts)', () => {
    expect(
      extractFinalAssistantText([
        { info: { role: 'user' }, parts: [{ type: 'text', text: 'q' }] },
        { info: { role: 'assistant' }, parts: [{ type: 'text', text: 'answer' }] }
      ])
    ).toBe('answer')
  })

  it('skips tool-only assistant messages and finds the last one with text', () => {
    expect(
      extractFinalAssistantText([
        { role: 'assistant', content: [{ type: 'text', text: 'earlier' }] },
        { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash' }] }
      ])
    ).toBe('earlier')
  })

  it('returns null when there is nothing to show or the shape is unknown', () => {
    expect(extractFinalAssistantText([])).toBeNull()
    expect(extractFinalAssistantText([{ role: 'user', content: 'x' }])).toBeNull()
    expect(extractFinalAssistantText([null, 5, 'str', { weird: true }])).toBeNull()
  })

  it('truncates long replies', () => {
    const out = extractFinalAssistantText([{ role: 'assistant', content: 'x'.repeat(9000) }], 100)
    expect(out).toHaveLength(101)
    expect(out?.endsWith('…')).toBe(true)
  })
})
