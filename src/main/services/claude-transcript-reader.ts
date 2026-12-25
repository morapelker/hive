import { createHash } from 'crypto'
import { readFile, readdir, realpath } from 'fs/promises'
import { join } from 'path'
import { homedir } from 'os'
import { createLogger } from './logger'
import { STOPPED_TOOL_OUTPUT, isPermissionAbortArtifact } from './claude-abort'

const log = createLogger({ component: 'ClaudeTranscriptReader' })
const ENCODED_PATH_MAX_LEN = 200

/**
 * Encode a worktree path the same way the Claude Agent SDK stores project transcripts.
 */
export function encodePath(worktreePath: string): string {
  const normalizedPath = worktreePath.normalize('NFC')
  const encoded = normalizedPath.replace(/[^a-zA-Z0-9]/g, '-')
  if (encoded.length <= ENCODED_PATH_MAX_LEN) return encoded

  const hashSuffix = createHash('sha256').update(normalizedPath).digest('hex').slice(0, 8)
  return `${encoded.slice(0, ENCODED_PATH_MAX_LEN)}-${hashSuffix}`
}

export function resolveProjectsDir(): string {
  const configuredDir = process.env.CLAUDE_CONFIG_DIR
  const configRoot =
    typeof configuredDir === 'string' && configuredDir.trim().length > 0
      ? configuredDir
      : join(homedir(), '.claude')

  return join(configRoot.normalize('NFC'), 'projects')
}

export async function readClaudeTranscriptRaw(
  worktreePath: string,
  claudeSessionId: string
): Promise<string | null> {
  const projectsRoot = resolveProjectsDir()
  const candidates = await getTranscriptCandidates(projectsRoot, worktreePath, claudeSessionId)

  for (const candidate of candidates) {
    try {
      return await readFile(candidate.filePath, 'utf-8')
    } catch (err) {
      if (!isErrnoCode(err, 'ENOENT')) {
        logTranscriptReadFailure(err, {
          projectsRoot,
          encoded: candidate.encoded,
          primaryFilePath: candidate.filePath,
          attemptedFilePaths: candidates.map((c) => c.filePath),
          claudeSessionId
        })
        return null
      }
    }
  }

  const firstCandidate = candidates[0]
  logTranscriptReadFailure({ code: 'ENOENT' }, {
    projectsRoot,
    encoded: firstCandidate?.encoded ?? encodePath(worktreePath),
    primaryFilePath:
      firstCandidate?.filePath ?? join(projectsRoot, encodePath(worktreePath), `${claudeSessionId}.jsonl`),
    attemptedFilePaths: candidates.map((c) => c.filePath),
    claudeSessionId
  })
  return null
}

async function getTranscriptCandidates(
  projectsRoot: string,
  worktreePath: string,
  claudeSessionId: string
): Promise<Array<{ encoded: string; filePath: string }>> {
  const candidatePaths = [worktreePath]

  try {
    const resolvedPath = await realpath(worktreePath)
    if (resolvedPath !== worktreePath) {
      candidatePaths.push(resolvedPath)
    }
  } catch {
    // If the worktree vanished, keep the original path so the caller gets the usual not-found result.
  }

  const seen = new Set<string>()
  return candidatePaths.flatMap((candidatePath) => {
    const encoded = encodePath(candidatePath)
    if (seen.has(encoded)) return []
    seen.add(encoded)
    return [{ encoded, filePath: join(projectsRoot, encoded, `${claudeSessionId}.jsonl`) }]
  })
}

function isErrnoCode(err: unknown, code: string): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as NodeJS.ErrnoException).code === code
  )
}

function logTranscriptReadFailure(
  err: unknown,
  fields: {
    projectsRoot: string
    encoded: string
    primaryFilePath: string
    attemptedFilePaths?: string[]
    claudeSessionId: string
  }
): void {
  const errCode = isErrnoCode(err, 'ENOENT') ? 'ENOENT' : (err as NodeJS.ErrnoException)?.code
  const logFields = { ...fields, errCode }

  if (isErrnoCode(err, 'ENOENT')) {
    if (fields.claudeSessionId.startsWith('pending::')) {
      log.debug('Claude transcript file not found', logFields)
    } else {
      log.warn('Claude transcript file not found', logFields)
    }
    return
  }

  log.error(
    'Claude transcript file unreadable',
    err instanceof Error ? err : new Error(String(err)),
    logFields
  )
}

interface ClaudeContentBlock {
  type: string
  text?: string
  thinking?: string
  id?: string
  name?: string
  input?: Record<string, unknown>
  // tool_result fields
  tool_use_id?: string
  is_error?: boolean
  content?: string | { type: string; text?: string }[]
  // Resolved output/error attached during two-pass correlation
  _resolvedOutput?: string
  _resolvedError?: string
  [key: string]: unknown
}

interface ClaudeJsonlEntry {
  type: string
  uuid?: string
  requestId?: string
  timestamp?: string
  message?: {
    role?: string
    content?: ClaudeContentBlock[] | string
    usage?: Record<string, unknown>
    model?: unknown
  }
  isSidechain?: boolean
  /** Written by the CLI itself, not typed by the user */
  isMeta?: boolean
}

const IMAGE_SOURCE_NOTE_RE = /^\[Image: source: [^\]]*\]$/

/**
 * After a message with an image, the CLI writes a note saying where it saved
 * the image ("[Image: source: /tmp/.../images/1.png]") as its own user entry.
 * The image is already shown with the message, so the note is not.
 */
function isImageSourceNote(entry: ClaudeJsonlEntry): boolean {
  if (entry.type !== 'user' || entry.isMeta !== true) return false
  const content = entry.message?.content
  const texts =
    typeof content === 'string'
      ? [content]
      : Array.isArray(content)
        ? content.map((block) => (block.type === 'text' ? block.text : undefined))
        : []
  return (
    texts.length > 0 &&
    texts.every((text) => typeof text === 'string' && IMAGE_SOURCE_NOTE_RE.test(text.trim()))
  )
}

function extractTextFromContent(content: ClaudeContentBlock[] | string | undefined): string {
  if (!content) return ''
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''

  return content
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('')
}

function parseTimestamp(timestamp: string | undefined): number {
  if (!timestamp) return 0
  const ms = new Date(timestamp).getTime()
  return Number.isNaN(ms) ? 0 : ms
}

function translateContentBlock(
  block: ClaudeContentBlock,
  index: number,
  timestamp: string | undefined
): Record<string, unknown> | null {
  switch (block.type) {
    case 'text':
      return typeof block.text === 'string' ? { type: 'text', text: block.text } : null

    case 'tool_use': {
      const toolUse: Record<string, unknown> = {
        id: block.id ?? `tool-${index}`,
        name: block.name ?? 'Unknown',
        input: block.input ?? {},
        status: 'success',
        startTime: parseTimestamp(timestamp)
      }
      // output/error may be attached by mergeToolResults() after initial translation
      if (block._resolvedOutput !== undefined) {
        toolUse.output = block._resolvedOutput
      }
      if (block._resolvedError !== undefined) {
        toolUse.error = block._resolvedError
        toolUse.status = 'error'
      }
      return { type: 'tool_use', toolUse }
    }

    case 'thinking':
      return typeof block.thinking === 'string' ? { type: 'reasoning', text: block.thinking } : null

    case 'tool_result':
      return null

    case 'image':
    case 'document':
      return translateAttachmentBlock(block)

    default:
      return null
  }
}

/**
 * An image or PDF the user attached, as a file part with a data URL (the shape
 * Hive sends and the renderer draws). The transcript does not keep the file's
 * name, so it gets a generic one.
 */
function translateAttachmentBlock(block: ClaudeContentBlock): Record<string, unknown> | null {
  const source = block.source as { type?: string; media_type?: string; data?: string } | undefined
  if (source?.type !== 'base64' || !source.media_type || !source.data) return null
  const mime = source.media_type
  const extension = mime.split('/')[1]?.split('+')[0] || 'bin'
  return {
    type: 'file',
    mime,
    url: `data:${mime};base64,${source.data}`,
    filename: `${block.type === 'image' ? 'image' : 'document'}.${extension}`
  }
}

function translateEntry(entry: ClaudeJsonlEntry, index: number): Record<string, unknown> | null {
  if (entry.type !== 'user' && entry.type !== 'assistant') return null
  if (entry.isSidechain === true) return null
  if (isImageSourceNote(entry)) return null

  const content = Array.isArray(entry.message?.content) ? entry.message.content : []
  const parts = content
    .map((block, i) => translateContentBlock(block, i, entry.timestamp))
    .filter((p): p is Record<string, unknown> => p !== null)

  const translated: Record<string, unknown> = {
    id: entry.uuid ?? `entry-${index}`,
    role: entry.message?.role ?? entry.type,
    timestamp: entry.timestamp ?? new Date(0).toISOString(),
    content: extractTextFromContent(entry.message?.content),
    parts
  }

  if (typeof entry.requestId === 'string' && entry.requestId.length > 0) {
    translated.requestId = entry.requestId
  }

  if (entry.type === 'assistant') {
    if (entry.message?.usage && typeof entry.message.usage === 'object') {
      translated.usage = entry.message.usage
    }

    if (entry.message?.model !== undefined) {
      translated.model = entry.message.model
    }
  }

  return translated
}

/**
 * Read a Claude CLI transcript JSONL file and translate it into the format
 * expected by `mapOpencodeMessagesToSessionViewMessages()`.
 *
 * Returns `[]` if the file doesn't exist or can't be parsed.
 */
export async function readClaudeTranscript(
  worktreePath: string,
  claudeSessionId: string
): Promise<unknown[]> {
  const projectsRoot = resolveProjectsDir()
  const encoded = encodePath(worktreePath)
  const primaryFilePath = join(projectsRoot, encoded, `${claudeSessionId}.jsonl`)
  const logFields = { projectsRoot, encoded, primaryFilePath, claudeSessionId }

  let raw: string | undefined
  let filePath = primaryFilePath
  let matchedProjectDir = encoded
  let readError: unknown
  try {
    raw = await readFile(primaryFilePath, 'utf-8')
  } catch (err) {
    readError = err
    if (isErrnoCode(err, 'ENOENT')) {
      const prefix = encoded.slice(0, ENCODED_PATH_MAX_LEN)
      let candidates: string[] = []
      try {
        candidates = (await readdir(projectsRoot)).filter((entry) => entry.startsWith(prefix))
      } catch (readdirErr) {
        if (!isErrnoCode(readdirErr, 'ENOENT')) {
          readError = readdirErr
        }
      }

      for (const candidate of candidates) {
        const candidateFilePath = join(projectsRoot, candidate, `${claudeSessionId}.jsonl`)
        try {
          raw = await readFile(candidateFilePath, 'utf-8')
          filePath = candidateFilePath
          matchedProjectDir = candidate
          readError = undefined
          break
        } catch (candidateErr) {
          readError = candidateErr
          if (!isErrnoCode(candidateErr, 'ENOENT')) {
            break
          }
        }
      }
    }

    if (readError !== undefined) {
      logTranscriptReadFailure(readError, logFields)
      return []
    }
  }
  if (raw === undefined) return []

  const lines = raw.split('\n')

  // Pass 1: Parse all JSONL entries
  const entries: ClaudeJsonlEntry[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      entries.push(JSON.parse(trimmed) as ClaudeJsonlEntry)
    } catch {
      log.debug('Skipping malformed JSONL line', { line: trimmed.slice(0, 100) })
    }
  }

  // Pass 2: For each user entry with tool_result blocks, merge output into
  // the preceding assistant entry's tool_use blocks so they survive translation.
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if (entry.type !== 'user') continue
    const content = Array.isArray(entry.message?.content) ? entry.message!.content : []
    const toolResults = content.filter((b) => b.type === 'tool_result')
    if (toolResults.length === 0) continue

    // Find the preceding assistant entry
    for (let j = i - 1; j >= 0; j--) {
      if (entries[j].type !== 'assistant') continue
      const assistantContent = Array.isArray(entries[j].message?.content)
        ? entries[j].message!.content!
        : []
      if (!Array.isArray(assistantContent)) break
      for (const tr of toolResults) {
        const toolUseBlock = (assistantContent as ClaudeContentBlock[]).find(
          (b) => b.type === 'tool_use' && b.id === tr.tool_use_id
        )
        if (!toolUseBlock) continue
        // Extract text output from tool_result content
        let output: string | undefined
        if (typeof tr.content === 'string') {
          output = tr.content
        } else if (Array.isArray(tr.content)) {
          output = (tr.content as { type: string; text?: string }[])
            .filter((c) => c.type === 'text')
            .map((c) => c.text ?? '')
            .join('\n')
        }
        // A stopped turn leaves the CLI's own permission failure in the
        // transcript. Without this it comes back as a red card on every reload.
        if (tr.is_error && !isPermissionAbortArtifact(output)) {
          toolUseBlock._resolvedError = output
        } else {
          toolUseBlock._resolvedOutput = tr.is_error ? STOPPED_TOOL_OUTPUT : output
        }
      }
      break
    }
  }

  // Pass 3: Translate entries, skipping tool_result-only and subagent messages
  const messages: unknown[] = []
  for (const entry of entries) {
    // Skip subagent messages — they have parent_tool_use_id set and belong
    // to child session transcripts, not the main conversation.
    const rawEntry = entry as unknown as Record<string, unknown>
    if (rawEntry.parent_tool_use_id) {
      continue
    }

    // Skip user messages that only contain tool_result blocks
    if (entry.type === 'user') {
      const content = Array.isArray(entry.message?.content) ? entry.message!.content : []
      if (content.length > 0 && content.every((b) => b.type === 'tool_result')) {
        continue
      }
    }

    const translated = translateEntry(entry, messages.length)
    if (translated) {
      messages.push(translated)
    }
  }

  log.info('Read Claude transcript', {
    filePath,
    matchedProjectDir,
    totalLines: lines.length,
    parsedEntries: entries.length,
    messageCount: messages.length
  })

  return messages
}

// Export helpers for testing
export { translateEntry, translateContentBlock, extractTextFromContent }
export type { ClaudeJsonlEntry, ClaudeContentBlock }
