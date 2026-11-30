/**
 * The agent's last reply, as plain text, from a session's message list.
 *
 * Message shapes differ between agent SDKs (OpenCode nests the role under `info` and keeps text
 * in `parts`; Claude Code messages carry `role` and `content` directly), so this reads
 * defensively and returns null rather than throwing on a shape it does not know.
 */

type Json = Record<string, unknown>

const isRecord = (value: unknown): value is Json => typeof value === 'object' && value !== null

function roleOf(message: Json): string | null {
  if (typeof message.role === 'string') return message.role
  if (isRecord(message.info) && typeof message.info.role === 'string') return message.info.role
  return null
}

function textOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return ''
  return value
    .map((part) => {
      if (typeof part === 'string') return part
      if (isRecord(part) && part.type === 'text' && typeof part.text === 'string') return part.text
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

function messageText(message: Json): string {
  return (textOf(message.parts) || textOf(message.content) || textOf(message.text)).trim()
}

export function extractFinalAssistantText(messages: readonly unknown[], max = 4000): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (!isRecord(message) || roleOf(message) !== 'assistant') continue
    const text = messageText(message)
    // An assistant message that only made tool calls has no text: keep looking back.
    if (text) return text.length > max ? `${text.slice(0, max)}…` : text
  }
  return null
}
