/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const mocks = vi.hoisted(() => {
  const handlers = new Map<string, (...args: any[]) => any>()
  const exitCallbacks = new Map<string, (code: number | null) => void>()
  const dataCallbacks = new Map<string, (data: string) => void>()
  const claudeSessionWatchCallbacks = new Map<string, (claudeSessionId: string) => boolean | void>()
  const hookSubscribers = new Set<(event: unknown) => void>()

  return {
    handlers,
    exitCallbacks,
    dataCallbacks,
    claudeSessionWatchCallbacks,
    hookSubscribers,
    resolveCodexBinaryPath: vi.fn(() => '/usr/local/bin/codex'),
    watchForCodexSessionId: vi.fn(() => ({ close: vi.fn() })),
    reassertSessionFolderTrust: vi.fn(async () => ({ wasMissing: true })),
    publishDesktopBackendEvent: vi.fn(),
    getDatabase: vi.fn(),
    getClaudeHookServer: vi.fn(),
    buildClaudeCliHookSettings: vi.fn(),
    getLastClaudeCliStatus: vi.fn(),
    publishClaudeCliStatus: vi.fn(),
    resetClaudeCliBackgroundWork: vi.fn(),
    subscribeClaudeCliStatus: vi.fn(() => vi.fn()),
    clearClaudeCliInteractions: vi.fn(),
    clearAllClaudeCliInteractions: vi.fn(),
    clearClaudeCliSubagentTracking: vi.fn(),
    clearAllClaudeCliSubagentTracking: vi.fn(),
    noteClaudeCliSessionGoneForRecovery: vi.fn(),
    ensureProjectTrustCheck: vi.fn(async () => {}),
    ptyService: {
      has: vi.fn(() => false),
      create: vi.fn(() => ({ cols: 120, rows: 40 })),
      onData: vi.fn((terminalId: string, callback: (data: string) => void) => {
        dataCallbacks.set(terminalId, callback)
        return vi.fn(() => dataCallbacks.delete(terminalId))
      }),
      onExit: vi.fn((terminalId: string, callback: (code: number | null) => void) => {
        exitCallbacks.set(terminalId, callback)
        return vi.fn(() => exitCallbacks.delete(terminalId))
      }),
      write: vi.fn(),
      resize: vi.fn(),
      destroy: vi.fn(),
      destroyAll: vi.fn(),
      destroyAllAndReap: vi.fn(async () => {})
    }
  }
})

vi.mock('electron', () => ({
  BrowserWindow: class {},
  app: { getPath: vi.fn(() => '/tmp') }
}))

vi.mock('./logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  LoggerService: class {},
  LogLevel: { DEBUG: 0, INFO: 1, WARN: 2, ERROR: 3 }
}))

vi.mock('./pty-service', () => ({
  ptyService: mocks.ptyService
}))

vi.mock('./ghostty-service', () => ({
  ghosttyService: {
    setMainWindow: vi.fn(),
    init: vi.fn(),
    loadAddon: vi.fn(),
    isAvailable: vi.fn(() => false),
    isInitialized: vi.fn(() => false),
    createSurface: vi.fn(),
    setFrame: vi.fn(),
    setSize: vi.fn(),
    keyEvent: vi.fn(),
    mouseButton: vi.fn(),
    mousePos: vi.fn(),
    mouseScroll: vi.fn(),
    setFocus: vi.fn(),
    pasteText: vi.fn(),
    focusDiagnostics: vi.fn(),
    destroySurface: vi.fn(),
    shutdown: vi.fn()
  }
}))

vi.mock('./ghostty-config', () => ({
  parseGhosttyConfig: vi.fn(() => ({}))
}))

vi.mock('../db', () => ({
  getDatabase: mocks.getDatabase
}))

vi.mock('./claude-binary-resolver', () => ({
  resolveClaudeBinaryPath: vi.fn(() => '/usr/local/bin/claude'),
  logClaudeBinaryVersion: vi.fn()
}))

vi.mock('./claude-cli-plan-handoff', () => ({
  externalizeGoalHandoffPlan: vi.fn((prompt: string) => prompt)
}))

vi.mock('./claude-trust', () => ({
  ensureProjectTrustCheck: mocks.ensureProjectTrustCheck,
  reassertSessionFolderTrust: mocks.reassertSessionFolderTrust
}))

// Keep the real writeClaudeCliPrompt (bracketed paste) but stub the timer-based
// submit re-assert with a spy so no real setTimeout leaks across tests.
vi.mock('./claude-cli-pty-prompt', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./claude-cli-pty-prompt')>()),
  reassertClaudeCliPromptSubmit: vi.fn()
}))

vi.mock('./claude-session-watcher', () => ({
  watchForClaudeSessionId: vi.fn(
    (worktreePath: string, callback: (claudeSessionId: string) => boolean | void) => {
      mocks.claudeSessionWatchCallbacks.set(worktreePath, callback)
      return { close: vi.fn(() => mocks.claudeSessionWatchCallbacks.delete(worktreePath)) }
    }
  )
}))

// A codex row reaches the same entry point; its binary and its rollout watcher are stubbed so
// that one can be started here without a codex install.
vi.mock('./codex-binary-resolver', () => ({
  resolveCodexBinaryPath: mocks.resolveCodexBinaryPath
}))

vi.mock('./codex-cli-rollout', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./codex-cli-rollout')>()),
  watchForCodexSessionId: mocks.watchForCodexSessionId
}))

vi.mock('./claude-hook-server', () => ({
  getClaudeHookServer: mocks.getClaudeHookServer,
  buildClaudeCliHookSettings: mocks.buildClaudeCliHookSettings,
  getLastClaudeCliStatus: mocks.getLastClaudeCliStatus,
  publishClaudeCliStatus: mocks.publishClaudeCliStatus,
  resetClaudeCliBackgroundWork: mocks.resetClaudeCliBackgroundWork,
  subscribeClaudeCliStatus: mocks.subscribeClaudeCliStatus,
  subscribeCliHookEvents: vi.fn((subscriber: (event: unknown) => void) => {
    mocks.hookSubscribers.add(subscriber)
    return () => mocks.hookSubscribers.delete(subscriber)
  })
}))

vi.mock('../desktop/backend-event-publisher', () => ({
  publishDesktopBackendEvent: mocks.publishDesktopBackendEvent
}))

vi.mock('./claude-cli-interaction-ledger', () => ({
  clearClaudeCliInteractions: mocks.clearClaudeCliInteractions,
  clearAllClaudeCliInteractions: mocks.clearAllClaudeCliInteractions
}))

// Spread the real module so transitive importers (claude-cli-background-work-tracker
// named-imports isTaskNotificationPrompt from here) keep their exports working.
vi.mock('./claude-cli-subagent-tracker', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./claude-cli-subagent-tracker')>()),
  clearClaudeCliSubagentTracking: mocks.clearClaudeCliSubagentTracking,
  clearAllClaudeCliSubagentTracking: mocks.clearAllClaudeCliSubagentTracking
}))

// The real builder, wrapped so that one test can hand the bridge a launch off the API proxy
// (nothing asks the builder for one yet).
vi.mock('./claude-cli-spawner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./claude-cli-spawner')>()
  return { ...actual, buildClaudeCliPtySpawn: vi.fn(actual.buildClaudeCliPtySpawn) }
})

vi.mock('./claude-cli-session-recovery', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./claude-cli-session-recovery')>()),
  noteClaudeCliSessionGoneForRecovery: mocks.noteClaudeCliSessionGoneForRecovery
}))

import type { Session } from '../db/types'
import {
  cleanupTerminals,
  destroyNodePtyTerminal,
  createClaudeCliTerminal,
  ensureCliPromptSubmitted,
  handleClaudeCliTerminalInput,
  isAgentCliTerminal,
  isClaudeCliTurnPaused,
  reapCliTerminal
} from './terminal-pty-bridge'
import { externalizeGoalHandoffPlan } from './claude-cli-plan-handoff'
import { CLAUDE_CLI_LAUNCH_TIMEOUT_MS } from './claude-cli-launch-watch'
import { reassertClaudeCliPromptSubmit } from './claude-cli-pty-prompt'
import { __resetRuntimeRegistryForTests } from '../effect/_shared/runtime'
import { CLAUDE_CLI_FULLSCREEN_ENV, buildClaudeCliPtySpawn } from './claude-cli-spawner'

/**
 * The `--settings` JSON a Claude spawn carries for the hook settings the hook server built: the
 * same object with the fullscreen renderer pinned in its `env` block.
 */
const spawnSettings = (hookSettingsJson: string): string =>
  JSON.stringify({ ...JSON.parse(hookSettingsJson), env: CLAUDE_CLI_FULLSCREEN_ENV })

function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    id: 'hive-session-1',
    worktree_id: 'worktree-1',
    project_id: 'project-1',
    connection_id: null,
    name: 'Session 1',
    status: 'active',
    opencode_session_id: null,
    claude_session_id: 'claude-session-1',
    agent_sdk: 'claude-code-cli',
    mode: 'build',
    session_type: 'default',
    model_provider_id: 'anthropic',
    model_id: 'sonnet',
    model_variant: 'high',
    remote_launch: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    completed_at: null,
    pinned_to_board: false,
    ...overrides
  }
}

function setupDb(session: Session = makeSession()): void {
  mocks.getDatabase.mockReturnValue({
    getSession: vi.fn(() => session),
    getWorktree: vi.fn(() => ({ path: '/repo/worktree' })),
    getConnection: vi.fn(() => ({ path: '/repo/connection' })),
    getProject: vi.fn(() => ({ id: session.project_id, path: '/repo', kind: 'git' })),
    getSetting: vi.fn(() => null),
    getSessionByClaudeSessionId: vi.fn(() => null),
    updateSession: vi.fn(),
    updateProjectTrustCheck: vi.fn()
  })
}

const waitImmediate = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

describe('Claude CLI terminal hook status wiring', () => {
  beforeEach(() => {
    mocks.handlers.clear()
    mocks.exitCallbacks.clear()
    mocks.dataCallbacks.clear()
    mocks.claudeSessionWatchCallbacks.clear()
    vi.clearAllMocks()
    __resetRuntimeRegistryForTests()

    setupDb()
    mocks.ptyService.has.mockReturnValue(false)
    mocks.getClaudeHookServer.mockResolvedValue({ port: 45678 })
    mocks.buildClaudeCliHookSettings.mockReturnValue('{"hooks":{"mock":true}}')
    mocks.publishDesktopBackendEvent.mockResolvedValue(true)
  })

  afterEach(() => {
    cleanupTerminals()
  })

  it('starts the hook server and passes inline settings into the Claude PTY argv before the prompt', async () => {
    const result = await createClaudeCliTerminal('hive-session-1', {
      pendingPrompt: 'Implement the plan'
    })

    expect(result).toEqual({
      success: true,
      cols: 120,
      rows: 40
    })
    expect(mocks.getClaudeHookServer).toHaveBeenCalledWith()
    expect(mocks.buildClaudeCliHookSettings).toHaveBeenCalledWith(45678, 'hive-session-1')

    const [, options] = mocks.ptyService.create.mock.calls.at(-1)! as unknown as [
      string,
      { args: string[]; command: string; cwd: string }
    ]
    expect(options).toMatchObject({
      cwd: '/repo/worktree',
      command: '/usr/local/bin/claude'
    })
    expect(options.args).toEqual([
      '--dangerously-skip-permissions',
      '--model',
      'sonnet',
      '--effort',
      'high',
      '--resume',
      'claude-session-1',
      '--settings',
      spawnSettings('{"hooks":{"mock":true}}'),
      'Implement the plan'
    ])
    expect(mocks.publishClaudeCliStatus).not.toHaveBeenCalled()
  })

  // Code Mode T15: a launch off the API proxy names the variables the process must not
  // inherit from the app; `env` alone cannot take them away.
  describe('variables a launch must not inherit', () => {
    const lastSpawnOptions = (): Record<string, unknown> => {
      const [, options] = mocks.ptyService.create.mock.calls.at(-1)! as unknown as [
        string,
        Record<string, unknown>
      ]
      return options
    }

    it("hands the builder's removal list to the PTY, next to its environment", async () => {
      const unsetEnv = ['ANTHROPIC_BASE_URL', '_CLAUDE_CODE_ASSUME_FIRST_PARTY_BASE_URL']
      const builder = vi.mocked(buildClaudeCliPtySpawn)
      const build = builder.getMockImplementation()!
      builder.mockImplementationOnce((input) => {
        const spawn = build(input)
        return { ...spawn, env: { ...spawn.env, ANTHROPIC_LOG: 'debug' }, unsetEnv }
      })

      const result = await createClaudeCliTerminal('hive-session-1')

      expect(result.success).toBe(true)
      expect(lastSpawnOptions().unsetEnv).toEqual(unsetEnv)
      expect(lastSpawnOptions().env).toMatchObject({ ANTHROPIC_LOG: 'debug' })
    })

    it('names none for a launch on the proxy: the builder gets what it always got', async () => {
      await createClaudeCliTerminal('hive-session-1', { pendingPrompt: 'Implement the plan' })

      // Every launch of this file is one on the proxy (the usage launches of a test run decide
      // nothing else), and for those the bridge passes no usage transport: the builder's
      // default holds. What a session that asks for Code Mode gets is covered in
      // terminal-pty-bridge.usage-launch.test.ts.
      expect(vi.mocked(buildClaudeCliPtySpawn).mock.calls.at(-1)![0]).not.toHaveProperty('usage')
      expect(lastSpawnOptions()).not.toHaveProperty('unsetEnv')
      expect((lastSpawnOptions().args as string[]).join(' ')).not.toContain('--debug')
      expect(lastSpawnOptions().env).not.toHaveProperty('ANTHROPIC_LOG')
      expect(lastSpawnOptions().env).not.toHaveProperty('CLAUDE_ENV_FILE')
    })
  })

  it('runs the trust pre-flight for the project and its worktree before spawning the PTY', async () => {
    const result = await createClaudeCliTerminal('hive-session-1', {
      pendingPrompt: 'Implement the plan'
    })

    expect(result.success).toBe(true)
    // The CLI keys trust by cwd, and the worktree lives outside the repo root —
    // the pre-flight must see the worktree path, not just the project id.
    expect(mocks.ensureProjectTrustCheck).toHaveBeenCalledWith(
      mocks.getDatabase.mock.results.at(-1)!.value,
      'project-1',
      { worktreePath: '/repo/worktree' }
    )
    const trustOrder = mocks.ensureProjectTrustCheck.mock.invocationCallOrder[0]
    const spawnOrder = mocks.ptyService.create.mock.invocationCallOrder[0]
    expect(trustOrder).toBeLessThan(spawnOrder)
  })

  it('injects the pending prompt into an already-running PTY instead of dropping it', async () => {
    mocks.ptyService.has.mockReturnValue(true)

    const result = await createClaudeCliTerminal('hive-session-1', {
      pendingPrompt: 'Review the diff'
    })

    expect(result).toEqual({
      success: true,
      cols: 120,
      rows: 40
    })
    expect(mocks.ptyService.write).toHaveBeenCalledWith(
      'hive-session-1',
      '\x1b[200~Review the diff\x1b[201~\r'
    )
    // The paste can land before claude is input-ready (dropping the CR), so the
    // submit must be re-asserted across the boot window.
    expect(reassertClaudeCliPromptSubmit).toHaveBeenCalledWith('hive-session-1')
  })

  it('does not re-assert submit when there is no pending prompt to paste', async () => {
    mocks.ptyService.has.mockReturnValue(true)

    await createClaudeCliTerminal('hive-session-1', {})

    expect(reassertClaudeCliPromptSubmit).not.toHaveBeenCalled()
  })

  it('externalizes the pending prompt (with the worktree path) before placing it on the argv', async () => {
    const rawPrompt = '/goal Implement the following plan\nbig plan body'
    const shortPrompt = "/goal implement PLAN_abc.md. the goal's success criteria is written there"
    vi.mocked(externalizeGoalHandoffPlan).mockReturnValueOnce(shortPrompt)

    await createClaudeCliTerminal('hive-session-1', { pendingPrompt: rawPrompt })

    expect(externalizeGoalHandoffPlan).toHaveBeenCalledWith(rawPrompt, '/repo/worktree')

    const [, options] = mocks.ptyService.create.mock.calls.at(-1)! as unknown as [
      string,
      { args: string[] }
    ]
    expect(options.args.at(-1)).toBe(shortPrompt)
  })

  it('injects the externalized prompt (not the raw plan) into an already-running PTY', async () => {
    mocks.ptyService.has.mockReturnValue(true)
    const shortPrompt = "/goal implement PLAN_abc.md. the goal's success criteria is written there"
    vi.mocked(externalizeGoalHandoffPlan).mockReturnValueOnce(shortPrompt)

    await createClaudeCliTerminal('hive-session-1', {
      pendingPrompt: '/goal Implement the following plan\nbig plan body'
    })

    expect(mocks.ptyService.write).toHaveBeenCalledWith(
      'hive-session-1',
      `\x1b[200~${shortPrompt}\x1b[201~\r`
    )
  })

  it('does not write to an already-running PTY when no prompt is pending', async () => {
    mocks.ptyService.has.mockReturnValue(true)

    const result = await createClaudeCliTerminal('hive-session-1', {})

    expect(result).toEqual({
      success: true,
      cols: 120,
      rows: 40
    })
    expect(mocks.ptyService.write).not.toHaveBeenCalled()
  })

  it('resets background-work counts when spawning a fresh Claude process', async () => {
    mocks.ptyService.has.mockReturnValue(false)

    await createClaudeCliTerminal('hive-session-1', {})

    expect(mocks.resetClaudeCliBackgroundWork).toHaveBeenCalledWith('hive-session-1')
  })

  it('keeps background-work counts when reusing an already-running PTY', async () => {
    mocks.ptyService.has.mockReturnValue(true)

    await createClaudeCliTerminal('hive-session-1', {})

    expect(mocks.resetClaudeCliBackgroundWork).not.toHaveBeenCalled()
  })

  it('does not register the old terminal:create IPC handler', () => {
    expect(mocks.handlers.has('terminal:create')).toBe(false)
  })

  it('does not register the old Claude CLI terminal IPC handler', () => {
    expect(mocks.handlers.has('terminal:createClaudeCli')).toBe(false)
  })

  it('does not import Electron IPC in the terminal PTY bridge', () => {
    const source = readFileSync(resolve(__dirname, 'terminal-pty-bridge.ts'), 'utf-8')
    const legacyIpcMain = 'ipc' + 'Main'

    expect(source).not.toContain(legacyIpcMain)
  })

  it('does not register the old terminal:resize IPC handler', () => {
    expect(mocks.handlers.has('terminal:resize')).toBe(false)
  })

  it('does not register the old terminal:destroy IPC handler', () => {
    expect(mocks.handlers.has('terminal:destroy')).toBe(false)
  })

  it('does not register the old terminal:getConfig IPC handler', () => {
    expect(mocks.handlers.has('terminal:getConfig')).toBe(false)
  })

  it('does not register the old terminal:ghostty:init IPC handler', () => {
    expect(mocks.handlers.has('terminal:ghostty:init')).toBe(false)
  })

  it('does not register the old terminal:ghostty:isAvailable IPC handler', () => {
    expect(mocks.handlers.has('terminal:ghostty:isAvailable')).toBe(false)
  })

  it('does not register the old terminal:ghostty:createSurface IPC handler', () => {
    expect(mocks.handlers.has('terminal:ghostty:createSurface')).toBe(false)
  })

  it('does not register the old terminal:ghostty:setFrame IPC handler', () => {
    expect(mocks.handlers.has('terminal:ghostty:setFrame')).toBe(false)
  })

  it('does not register the old terminal:ghostty:setSize IPC handler', () => {
    expect(mocks.handlers.has('terminal:ghostty:setSize')).toBe(false)
  })

  it('does not register the old terminal:ghostty:keyEvent IPC handler', () => {
    expect(mocks.handlers.has('terminal:ghostty:keyEvent')).toBe(false)
  })

  it('does not register the old terminal:ghostty:mouseButton IPC handler', () => {
    expect(mocks.handlers.has('terminal:ghostty:mouseButton')).toBe(false)
  })

  it('does not register the old terminal:ghostty:mousePos IPC handler', () => {
    expect(mocks.handlers.has('terminal:ghostty:mousePos')).toBe(false)
  })

  it('does not register the old terminal:ghostty:mouseScroll IPC handler', () => {
    expect(mocks.handlers.has('terminal:ghostty:mouseScroll')).toBe(false)
  })

  it('does not register the old terminal:ghostty:setFocus IPC handler', () => {
    expect(mocks.handlers.has('terminal:ghostty:setFocus')).toBe(false)
  })

  it('does not register the old terminal:ghostty:pasteText IPC handler', () => {
    expect(mocks.handlers.has('terminal:ghostty:pasteText')).toBe(false)
  })

  it('does not register the old terminal:ghostty:focusDiagnostics IPC handler', () => {
    expect(mocks.handlers.has('terminal:ghostty:focusDiagnostics')).toBe(false)
  })

  it('does not register the old terminal:ghostty:destroySurface IPC handler', () => {
    expect(mocks.handlers.has('terminal:ghostty:destroySurface')).toBe(false)
  })

  it('does not register the old terminal:ghostty:shutdown IPC handler', () => {
    expect(mocks.handlers.has('terminal:ghostty:shutdown')).toBe(false)
  })

  it('publishes terminal data through the backend event bus without legacy renderer IPC sends', async () => {
    await createClaudeCliTerminal('hive-session-1', {})

    mocks.dataCallbacks.get('hive-session-1')?.('hel')
    mocks.dataCallbacks.get('hive-session-1')?.('lo')
    await waitImmediate()

    await vi.waitFor(() => {
      expect(mocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'terminal:data:hive-session-1',
        'hello'
      )
    })
  })

  it('publishes terminal data through the backend event bus without renderer window state', async () => {
    await createClaudeCliTerminal('hive-session-1', {})

    mocks.dataCallbacks.get('hive-session-1')?.('still')
    await waitImmediate()

    await vi.waitFor(() => {
      expect(mocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'terminal:data:hive-session-1',
        'still'
      )
    })
  })

  it('publishes Claude session id events through the backend event bus without legacy renderer IPC sends', async () => {
    setupDb(makeSession({ claude_session_id: null }))

    const result = await createClaudeCliTerminal('hive-session-1', {})

    expect(result).toEqual({
      success: true,
      cols: 120,
      rows: 40
    })

    mocks.claudeSessionWatchCallbacks.get('/repo/worktree')?.('claude-session-new')

    await vi.waitFor(() => {
      expect(mocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'terminal:claude-session-id:hive-session-1',
        'claude-session-new'
      )
    })
  })

  it('stamps a discovered claude session id when no other session claims it', async () => {
    setupDb(makeSession({ claude_session_id: null }))
    const db = mocks.getDatabase() as { updateSession: ReturnType<typeof vi.fn> }

    await createClaudeCliTerminal('hive-session-1', {})

    const verdict = mocks.claudeSessionWatchCallbacks.get('/repo/worktree')?.('claude-session-new')

    expect(verdict).not.toBe(false)
    expect(db.updateSession).toHaveBeenCalledWith('hive-session-1', {
      claude_session_id: 'claude-session-new'
    })
  })

  it('rejects a discovered claude session id already claimed by a concurrent session', async () => {
    setupDb(makeSession({ claude_session_id: null }))
    const db = mocks.getDatabase() as {
      updateSession: ReturnType<typeof vi.fn>
      getSessionByClaudeSessionId: ReturnType<typeof vi.fn>
    }
    db.getSessionByClaudeSessionId.mockReturnValue(makeSession({ id: 'hive-session-other' }))

    await createClaudeCliTerminal('hive-session-1', {})

    const verdict =
      mocks.claudeSessionWatchCallbacks.get('/repo/worktree')?.('claude-session-stolen')

    expect(verdict).toBe(false)
    expect(db.updateSession).not.toHaveBeenCalled()
    // Flush the async publish chain (dynamic import + .then) before the
    // negative assertion — asserting synchronously would pass even if the
    // rejected branch fell through to the publish.
    await waitImmediate()
    await waitImmediate()
    expect(mocks.publishDesktopBackendEvent).not.toHaveBeenCalledWith(
      'terminal:claude-session-id:hive-session-1',
      'claude-session-stolen'
    )
  })

  it('stamps a discovered claude session id already claimed by the same session', async () => {
    setupDb(makeSession({ claude_session_id: null }))
    const db = mocks.getDatabase() as {
      updateSession: ReturnType<typeof vi.fn>
      getSessionByClaudeSessionId: ReturnType<typeof vi.fn>
    }
    db.getSessionByClaudeSessionId.mockReturnValue(makeSession({ id: 'hive-session-1' }))

    await createClaudeCliTerminal('hive-session-1', {})

    const verdict = mocks.claudeSessionWatchCallbacks.get('/repo/worktree')?.('claude-session-mine')

    expect(verdict).not.toBe(false)
    expect(db.updateSession).toHaveBeenCalledWith('hive-session-1', {
      claude_session_id: 'claude-session-mine'
    })
  })

  it('publishes terminal exit through the backend event bus without legacy renderer IPC sends', async () => {
    await createClaudeCliTerminal('hive-session-1', {})

    mocks.exitCallbacks.get('hive-session-1')?.(9)

    await vi.waitFor(() => {
      expect(mocks.publishDesktopBackendEvent).toHaveBeenCalledWith(
        'terminal:exit:hive-session-1',
        9
      )
    })
  })

  it('publishes completed with pty_exit metadata when a tracked Claude CLI PTY exits', async () => {
    await createClaudeCliTerminal('hive-session-1', {})

    mocks.exitCallbacks.get('hive-session-1')?.(9)

    expect(mocks.publishClaudeCliStatus).toHaveBeenCalledWith({
      sessionId: 'hive-session-1',
      status: 'completed',
      metadata: { reason: 'pty_exit' }
    })
  })

  it('publishes an initial completed status after starting an idle Claude CLI PTY', async () => {
    await createClaudeCliTerminal('hive-session-1', {})

    expect(mocks.publishClaudeCliStatus).toHaveBeenCalledWith({
      sessionId: 'hive-session-1',
      status: 'completed',
      metadata: { reason: 'pty_start' }
    })
  })

  it('does not report a reused live PTY idle when a view of it mounts without a prompt', async () => {
    await createClaudeCliTerminal('hive-session-1', { pendingPrompt: 'Implement the plan' })
    mocks.ptyService.has.mockReturnValue(true)
    mocks.publishClaudeCliStatus.mockClear()

    await createClaudeCliTerminal('hive-session-1', {})

    expect(mocks.publishClaudeCliStatus).not.toHaveBeenCalled()
  })

  describe('ensureCliPromptSubmitted', () => {
    const PROMPT = '\x1b[200~resolve the conflicts\x1b[201~\r'

    it.each([undefined, 'completed', 'unread'])(
      're-asserts Enter for a prompt written to a session at rest (%s)',
      async (status) => {
        await createClaudeCliTerminal('hive-session-1', {})
        mocks.getLastClaudeCliStatus.mockReturnValue(status)

        ensureCliPromptSubmitted('hive-session-1', PROMPT)

        expect(reassertClaudeCliPromptSubmit).toHaveBeenCalledTimes(1)
        const [sessionId, opts] = vi.mocked(reassertClaudeCliPromptSubmit).mock.calls[0]
        expect(sessionId).toBe('hive-session-1')
        // Unsent only until the session reports its turn started.
        expect(opts?.stillUnsent?.()).toBe(true)
        mocks.getLastClaudeCliStatus.mockReturnValue('working')
        expect(opts?.stillUnsent?.()).toBe(false)
      }
    )

    it.each(['working', 'planning', 'permission', 'answering', 'plan_ready'])(
      'leaves a session that is %s alone',
      async (status) => {
        await createClaudeCliTerminal('hive-session-1', {})
        mocks.getLastClaudeCliStatus.mockReturnValue(status)

        ensureCliPromptSubmitted('hive-session-1', PROMPT)

        expect(reassertClaudeCliPromptSubmit).not.toHaveBeenCalled()
      }
    )

    it('ignores ordinary terminal input and terminals that are not CLI sessions', async () => {
      await createClaudeCliTerminal('hive-session-1', {})
      mocks.getLastClaudeCliStatus.mockReturnValue('completed')

      ensureCliPromptSubmitted('hive-session-1', '\r')
      ensureCliPromptSubmitted('hive-session-1', '\x1b[200~paste\x1b[201~')
      ensureCliPromptSubmitted('plain-terminal', PROMPT)

      expect(reassertClaudeCliPromptSubmit).not.toHaveBeenCalled()
    })
  })

  describe('handleClaudeCliTerminalInput', () => {
    it.each(['\x1b', '\x03'])(
      'publishes completed with user_interrupt when %j is typed while working',
      async (key) => {
        await createClaudeCliTerminal('hive-session-1', {})
        mocks.getLastClaudeCliStatus.mockReturnValue('working')
        mocks.publishClaudeCliStatus.mockClear()

        handleClaudeCliTerminalInput('hive-session-1', key)

        expect(mocks.publishClaudeCliStatus).toHaveBeenCalledWith({
          sessionId: 'hive-session-1',
          status: 'completed',
          metadata: { reason: 'user_interrupt' }
        })
      }
    )

    it.each(['planning', 'permission', 'answering'])(
      'publishes completed when Escape is typed while %s',
      async (status) => {
        await createClaudeCliTerminal('hive-session-1', {})
        mocks.getLastClaudeCliStatus.mockReturnValue(status)
        mocks.publishClaudeCliStatus.mockClear()

        handleClaudeCliTerminalInput('hive-session-1', '\x1b')

        expect(mocks.publishClaudeCliStatus).toHaveBeenCalledWith({
          sessionId: 'hive-session-1',
          status: 'completed',
          metadata: { reason: 'user_interrupt' }
        })
      }
    )

    it('ignores terminals that are not Claude CLI sessions', () => {
      mocks.getLastClaudeCliStatus.mockReturnValue('working')

      handleClaudeCliTerminalInput('plain-terminal', '\x1b')

      expect(mocks.publishClaudeCliStatus).not.toHaveBeenCalled()
    })

    it.each(['a', '\r', '\x1b[A', '\x1b[200~paste\x1b[201~'])(
      'ignores non-interrupt input %j',
      async (data) => {
        await createClaudeCliTerminal('hive-session-1', {})
        mocks.getLastClaudeCliStatus.mockReturnValue('working')
        mocks.publishClaudeCliStatus.mockClear()

        handleClaudeCliTerminalInput('hive-session-1', data)

        expect(mocks.publishClaudeCliStatus).not.toHaveBeenCalled()
      }
    )

    it.each(['completed', 'plan_ready', undefined])(
      'ignores Escape when the last published status is %s',
      async (status) => {
        await createClaudeCliTerminal('hive-session-1', {})
        mocks.getLastClaudeCliStatus.mockReturnValue(status)
        mocks.publishClaudeCliStatus.mockClear()

        handleClaudeCliTerminalInput('hive-session-1', '\x1b')

        expect(mocks.publishClaudeCliStatus).not.toHaveBeenCalled()
      }
    )
  })

  describe('interaction ledger clears', () => {
    it('clears the session ledger when a Claude CLI PTY starts, so restarts never inherit a stale latch', async () => {
      await createClaudeCliTerminal('hive-session-1', {})

      expect(mocks.clearClaudeCliInteractions).toHaveBeenCalledWith('hive-session-1')
    })

    it('keeps the session ledger when a view mounts onto the live PTY, so an open question stays latched', async () => {
      await createClaudeCliTerminal('hive-session-1', {})
      mocks.clearClaudeCliInteractions.mockClear()

      // The ticket modal (or a tab switch) mounting a view re-enters create
      // with the PTY still running: no respawn, nothing stale to drop.
      mocks.ptyService.has.mockReturnValue(true)
      await createClaudeCliTerminal('hive-session-1', {})

      expect(mocks.clearClaudeCliInteractions).not.toHaveBeenCalled()
    })

    it.each(['\x1b', '\x03'])(
      'clears the session ledger on user interrupt %j so a phantom permission cannot re-surface',
      async (key) => {
        await createClaudeCliTerminal('hive-session-1', {})
        mocks.getLastClaudeCliStatus.mockReturnValue('permission')
        mocks.clearClaudeCliInteractions.mockClear()

        handleClaudeCliTerminalInput('hive-session-1', key)

        expect(mocks.clearClaudeCliInteractions).toHaveBeenCalledWith('hive-session-1')
      }
    )

    it('clears the ledger on Escape while answering — no hook fires for an escaped question', async () => {
      await createClaudeCliTerminal('hive-session-1', {})
      mocks.getLastClaudeCliStatus.mockReturnValue('answering')
      mocks.clearClaudeCliInteractions.mockClear()

      handleClaudeCliTerminalInput('hive-session-1', '\x1b')

      expect(mocks.clearClaudeCliInteractions).toHaveBeenCalledWith('hive-session-1')
    })

    it('clears the session ledger when the tracked PTY exits', async () => {
      await createClaudeCliTerminal('hive-session-1', {})
      mocks.clearClaudeCliInteractions.mockClear()

      mocks.exitCallbacks.get('hive-session-1')?.(9)

      expect(mocks.clearClaudeCliInteractions).toHaveBeenCalledWith('hive-session-1')
    })

    it('clears the session ledger when the terminal is destroyed', async () => {
      await createClaudeCliTerminal('hive-session-1', {})
      mocks.clearClaudeCliInteractions.mockClear()

      destroyNodePtyTerminal('hive-session-1')

      expect(mocks.clearClaudeCliInteractions).toHaveBeenCalledWith('hive-session-1')
    })

    it('clears all ledgers on cleanupTerminals', async () => {
      await createClaudeCliTerminal('hive-session-1', {})
      mocks.clearAllClaudeCliInteractions.mockClear()

      cleanupTerminals()

      expect(mocks.clearAllClaudeCliInteractions).toHaveBeenCalled()
    })
  })

  describe('subagent tracker clears', () => {
    it('clears subagent tracking when a Claude CLI PTY restarts, so a stale deferral cannot survive', async () => {
      await createClaudeCliTerminal('hive-session-1', {})
      mocks.clearClaudeCliSubagentTracking.mockClear()

      mocks.ptyService.has.mockReturnValue(true)
      await createClaudeCliTerminal('hive-session-1', {})

      expect(mocks.clearClaudeCliSubagentTracking).toHaveBeenCalledWith('hive-session-1')
    })

    it.each(['\x1b', '\x03'])('clears subagent tracking on user interrupt %j', async (key) => {
      await createClaudeCliTerminal('hive-session-1', {})
      mocks.getLastClaudeCliStatus.mockReturnValue('working')
      mocks.clearClaudeCliSubagentTracking.mockClear()

      handleClaudeCliTerminalInput('hive-session-1', key)

      expect(mocks.clearClaudeCliSubagentTracking).toHaveBeenCalledWith('hive-session-1')
    })

    it('clears subagent tracking when the tracked PTY exits', async () => {
      await createClaudeCliTerminal('hive-session-1', {})
      mocks.clearClaudeCliSubagentTracking.mockClear()

      mocks.exitCallbacks.get('hive-session-1')?.(9)

      expect(mocks.clearClaudeCliSubagentTracking).toHaveBeenCalledWith('hive-session-1')
    })

    it('clears subagent tracking when the terminal is destroyed', async () => {
      await createClaudeCliTerminal('hive-session-1', {})
      mocks.clearClaudeCliSubagentTracking.mockClear()

      destroyNodePtyTerminal('hive-session-1')

      expect(mocks.clearClaudeCliSubagentTracking).toHaveBeenCalledWith('hive-session-1')
    })

    it('clears all subagent tracking on cleanupTerminals', async () => {
      await createClaudeCliTerminal('hive-session-1', {})
      mocks.clearAllClaudeCliSubagentTracking.mockClear()

      cleanupTerminals()

      expect(mocks.clearAllClaudeCliSubagentTracking).toHaveBeenCalled()
    })
  })

  it('removes the Claude CLI PTY-exit safety net when the terminal is destroyed', async () => {
    await createClaudeCliTerminal('hive-session-1', {})
    const exitCallback = mocks.exitCallbacks.get('hive-session-1')
    mocks.publishClaudeCliStatus.mockClear()

    destroyNodePtyTerminal('hive-session-1')
    expect(mocks.ptyService.destroy).toHaveBeenCalledWith('hive-session-1')

    exitCallback?.(0)

    expect(mocks.publishClaudeCliStatus).not.toHaveBeenCalled()
  })
})

describe('Claude CLI sessions start in fullscreen mode', () => {
  const SESSION = 'hive-session-1'
  const HOOK_SETTINGS = '{"hooks":{"mock":true}}'

  beforeEach(() => {
    mocks.exitCallbacks.clear()
    mocks.dataCallbacks.clear()
    mocks.claudeSessionWatchCallbacks.clear()
    vi.clearAllMocks()
    __resetRuntimeRegistryForTests()

    mocks.ptyService.has.mockReturnValue(false)
    mocks.getClaudeHookServer.mockResolvedValue({ port: 45678 })
    mocks.buildClaudeCliHookSettings.mockReturnValue(HOOK_SETTINGS)
    mocks.publishDesktopBackendEvent.mockResolvedValue(true)
  })

  afterEach(() => {
    cleanupTerminals()
  })

  /** What the last PTY was created with. */
  const lastSpawn = (): { command: string; args: string[]; env: Record<string, string> } => {
    const [, options] = mocks.ptyService.create.mock.calls.at(-1)! as unknown as [
      string,
      { command: string; args: string[]; env: Record<string, string> }
    ]
    return options
  }

  const settingsOf = (args: string[]): Record<string, unknown> =>
    JSON.parse(args[args.indexOf('--settings') + 1])

  // Every way the app starts or resumes an interactive Claude CLI session ends in the same
  // call, `terminalOps.createClaudeCli` (a paired Mac sends that same call over its link); what
  // tells the ways apart is the session row and the prompt that comes with it.
  // The last column is what tells the start apart on argv: the flags it must (`+`) or must not
  // (`-`) carry.
  it.each<[string, Partial<Session>, string | null | undefined, string[]]>([
    [
      'a new ticket (the ticket prompt on a session that never ran)',
      { claude_session_id: null },
      'Please implement the following ticket.',
      ['-resume', '+dangerously-skip-permissions']
    ],
    ['a session tab opened without a prompt', { claude_session_id: null }, null, ['-resume']],
    [
      'a plan-mode ticket',
      { claude_session_id: null, mode: 'plan' },
      'Please plan the following ticket.',
      ['-resume', '+permission-mode']
    ],
    [
      'a restart, or reopening the ticket of a session that already ran',
      {},
      undefined,
      ['+resume', '-fork-session']
    ],
    ['a follow-up that respawns an ended session', {}, 'One more thing', ['+resume']],
    [
      'a handoff (a new build session that carries the plan)',
      { claude_session_id: null, mode: 'build' },
      'Implement the following plan\n\n## Plan',
      ['-resume', '+dangerously-skip-permissions']
    ],
    [
      'a session whose id is still the SDK placeholder',
      { claude_session_id: 'pending::0000' },
      'Go',
      ['-resume']
    ],
    [
      'a session in a connection (no worktree)',
      { claude_session_id: null, worktree_id: null, connection_id: 'connection-1' },
      'Go',
      ['-resume']
    ]
  ])('%s', async (_name, session, pendingPrompt, flags) => {
    setupDb(makeSession(session))

    const result = await createClaudeCliTerminal(
      SESSION,
      pendingPrompt === undefined ? undefined : { pendingPrompt }
    )

    expect(result).toEqual({ success: true, cols: 120, rows: 40 })
    const spawn = lastSpawn()
    expect(spawn.command).toBe('/usr/local/bin/claude')
    // The case is the start it says it is.
    for (const flag of flags) {
      const present = spawn.args.includes(`--${flag.slice(1)}`)
      expect({ flag, present }).toEqual({ flag, present: flag.startsWith('+') })
    }
    if (pendingPrompt) expect(spawn.args.at(-1)).toContain(pendingPrompt)
    // The variables that put Claude Code in its fullscreen renderer whatever `tui` the user
    // saved, in the environment of the process...
    expect(spawn.env).toMatchObject(CLAUDE_CLI_FULLSCREEN_ENV)
    // ...and again in --settings, above an `env` block of the user's own settings files.
    const settings = settingsOf(spawn.args)
    expect(settings.env).toEqual(CLAUDE_CLI_FULLSCREEN_ENV)
    // The hooks that drive the ticket's working / question / plan-ready / completed states
    // ride in the same settings, untouched.
    expect(settings.hooks).toEqual({ mock: true })
    // Nothing names the renderer as a setting: the user's saved `tui` is overridden for this
    // process, never rewritten.
    expect(settings).not.toHaveProperty('tui')
  })

  it('does not respawn, or touch, a session that is already running', async () => {
    // A view mounting onto a live PTY (and a follow-up sent to one) reuses the process the app
    // started earlier, in whatever renderer it started with.
    setupDb()
    mocks.ptyService.has.mockReturnValue(true)

    await createClaudeCliTerminal(SESSION, { pendingPrompt: 'One more thing' })

    // The follow-up is pasted into the running process: no key, no escape sequence and no
    // command that would switch its renderer is written.
    const written = mocks.ptyService.write.mock.calls.map(([, data]) => String(data)).join('')
    expect(written).toContain('One more thing')
    expect(written).not.toContain('/tui')
    expect(written).not.toContain('\x1b[?1049')
  })

  it('leaves a Codex CLI session as it was', async () => {
    setupDb(
      makeSession({
        agent_sdk: 'codex-cli',
        claude_session_id: null,
        model_provider_id: 'codex',
        model_id: 'gpt-5.4'
      })
    )

    await createClaudeCliTerminal(SESSION, { pendingPrompt: 'Go' })

    const spawn = lastSpawn()
    expect(spawn.command).toBe('/usr/local/bin/codex')
    expect(Object.keys(spawn.env).filter((key) => key.startsWith('CLAUDE_CODE_'))).toEqual([])
    expect(spawn.args).not.toContain('--settings')
    expect(spawn.args.join(' ')).not.toContain('CLAUDE_CODE_NO_FLICKER')
  })
})

describe('reapCliTerminal (session profiler stop, session stays resumable)', () => {
  const SESSION = 'hive-session-1'

  beforeEach(() => {
    mocks.exitCallbacks.clear()
    mocks.dataCallbacks.clear()
    vi.clearAllMocks()
    __resetRuntimeRegistryForTests()
    setupDb()
    mocks.ptyService.has.mockReturnValue(false)
    mocks.getClaudeHookServer.mockResolvedValue({ port: 45678 })
    mocks.buildClaudeCliHookSettings.mockReturnValue('{"hooks":{"mock":true}}')
    mocks.publishDesktopBackendEvent.mockResolvedValue(true)
  })

  afterEach(() => {
    cleanupTerminals()
  })

  it('recognises only live agent CLI PTYs', async () => {
    expect(isAgentCliTerminal(SESSION)).toBe(false)
    await createClaudeCliTerminal(SESSION, {})
    mocks.ptyService.has.mockReturnValue(true)
    expect(isAgentCliTerminal(SESSION)).toBe(true)
    expect(isAgentCliTerminal('plain-shell-tab')).toBe(false)
    mocks.ptyService.has.mockReturnValue(false)
    expect(isAgentCliTerminal(SESSION)).toBe(false)
  })

  it('reports a turn paused for a scheduled wakeup until the next status', async () => {
    await createClaudeCliTerminal(SESSION, {})
    const calls = mocks.subscribeClaudeCliStatus.mock.calls as unknown as Array<
      [(payload: unknown) => void]
    >
    const subscriber = calls.at(-1)?.[0]
    expect(subscriber).toBeDefined()
    expect(isClaudeCliTurnPaused(SESSION)).toBe(false)
    subscriber?.({
      sessionId: SESSION,
      status: 'completed',
      metadata: { completion: 'waiting', pendingWakeups: 1 }
    })
    expect(isClaudeCliTurnPaused(SESSION)).toBe(true)
    subscriber?.({ sessionId: SESSION, status: 'working' })
    expect(isClaudeCliTurnPaused(SESSION)).toBe(false)
    subscriber?.({ sessionId: SESSION, status: 'completed', metadata: { completion: 'completed' } })
    expect(isClaudeCliTurnPaused(SESSION)).toBe(false)
  })

  it('reports a finished turn as paused while a wakeup is scheduled for later', async () => {
    // The wakeup did not hold the turn open, but it lives in the CLI process: a session that
    // counts as idle is offered for stopping, and the wakeup would never fire.
    await createClaudeCliTerminal(SESSION, {})
    const calls = mocks.subscribeClaudeCliStatus.mock.calls as unknown as Array<
      [(payload: unknown) => void]
    >
    const subscriber = calls.at(-1)?.[0]
    subscriber?.({
      sessionId: SESSION,
      status: 'completed',
      metadata: { completion: 'completed', pendingWakeups: 0, laterWakeups: 1 }
    })
    expect(isClaudeCliTurnPaused(SESSION)).toBe(true)
    subscriber?.({ sessionId: SESSION, status: 'working' })
    expect(isClaudeCliTurnPaused(SESSION)).toBe(false)
  })

  it('refuses ids that are not live agent CLIs', () => {
    mocks.ptyService.has.mockReturnValue(true)
    expect(reapCliTerminal('plain-shell-tab')).toBe(false)
    expect(mocks.ptyService.destroy).not.toHaveBeenCalled()
  })

  it('ends the turn as a user interrupt, kills the PTY and keeps the exit handler attached', async () => {
    await createClaudeCliTerminal(SESSION, {})
    mocks.ptyService.has.mockReturnValue(true)
    const exitCallback = mocks.exitCallbacks.get(SESSION)
    mocks.publishClaudeCliStatus.mockClear()

    expect(reapCliTerminal(SESSION)).toBe(true)

    // The interrupt goes out before the kill, so the process-end statuses that follow
    // dedupe into it (a document run reads a user stop, not a crash to re-prompt).
    expect(mocks.publishClaudeCliStatus).toHaveBeenCalledWith({
      sessionId: SESSION,
      status: 'completed',
      metadata: { reason: 'user_interrupt' }
    })
    expect(mocks.publishClaudeCliStatus.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.ptyService.destroy.mock.invocationCallOrder[0]
    )
    expect(mocks.ptyService.destroy).toHaveBeenCalledWith(SESSION)
    expect(mocks.noteClaudeCliSessionGoneForRecovery).toHaveBeenCalledWith(SESSION)
    expect(mocks.clearClaudeCliInteractions).toHaveBeenCalledWith(SESSION)
    expect(exitCallback).toBeDefined()
    expect(mocks.exitCallbacks.get(SESSION)).toBe(exitCallback)

    // The process dies: the bridge's own exit handler tells the renderer.
    exitCallback?.(129)
    await vi.waitFor(() => {
      expect(mocks.publishDesktopBackendEvent).toHaveBeenCalledWith(`terminal:exit:${SESSION}`, 129)
    })
    expect(mocks.resetClaudeCliBackgroundWork).toHaveBeenCalledWith(SESSION)
    mocks.ptyService.has.mockReturnValue(false)
    expect(isAgentCliTerminal(SESSION)).toBe(false)
  })
})

describe('Claude CLI launch watch (trust dialog / no SessionStart)', () => {
  const TRUST_DIALOG =
    '\x1b[2GQuick\x1b[8Gsafety\x1b[15Gcheck:\x1b[22GIs\x1b[25Gthis\x1b[30Ga\x1b[32Gproject\r\r\n' +
    '\x1b[2G❯\x1b[4GNo,\x1b[8Gexit\r\r\n\x1b[4GYes,\x1b[9GI\x1b[11Gtrust\x1b[17Gthis\x1b[22Gfolder'

  beforeEach(() => {
    mocks.handlers.clear()
    mocks.exitCallbacks.clear()
    mocks.dataCallbacks.clear()
    mocks.claudeSessionWatchCallbacks.clear()
    mocks.hookSubscribers.clear()
    vi.clearAllMocks()
    __resetRuntimeRegistryForTests()

    // A brand-new session: no claude transcript to resume. The watch is only
    // for those — see the resume cases at the end of this block.
    setupDb(makeSession({ claude_session_id: null }))
    mocks.ptyService.has.mockReturnValue(false)
    mocks.getClaudeHookServer.mockResolvedValue({ port: 45678 })
    mocks.buildClaudeCliHookSettings.mockReturnValue('{"hooks":{"mock":true}}')
    mocks.publishDesktopBackendEvent.mockResolvedValue(true)
  })

  afterEach(() => {
    cleanupTerminals()
  })

  const launchEvents = (): unknown[] =>
    mocks.publishDesktopBackendEvent.mock.calls
      .filter(([channel]) => channel === 'claude-cli:launch')
      .map(([, payload]) => payload)

  it('flags a fresh spawn sitting on the trust dialog and re-asserts the folder trust', async () => {
    await createClaudeCliTerminal('hive-session-1', { pendingPrompt: 'Implement the plan' })

    mocks.dataCallbacks.get('hive-session-1')?.(TRUST_DIALOG)
    await waitImmediate()

    expect(launchEvents()).toEqual([
      { sessionId: 'hive-session-1', state: 'awaiting_trust', detail: 'trust_dialog' }
    ])
    // The CLI's cwd is what it keys trust by; that is the entry written again.
    expect(mocks.reassertSessionFolderTrust).toHaveBeenCalledWith(
      mocks.getDatabase.mock.results.at(-1)!.value,
      '/repo/worktree'
    )
  })

  it('clears the mark as soon as any hook of the session arrives', async () => {
    await createClaudeCliTerminal('hive-session-1', { pendingPrompt: 'Implement the plan' })
    mocks.dataCallbacks.get('hive-session-1')?.(TRUST_DIALOG)

    for (const subscriber of mocks.hookSubscribers) {
      subscriber({
        sessionId: 'hive-session-1',
        cli: 'claude',
        hook: { hook_event_name: 'SessionStart' }
      })
    }

    expect(launchEvents()).toEqual([
      { sessionId: 'hive-session-1', state: 'awaiting_trust', detail: 'trust_dialog' },
      { sessionId: 'hive-session-1', state: 'clear', detail: 'hook:SessionStart' }
    ])
  })

  it('clears the mark when the PTY exits', async () => {
    await createClaudeCliTerminal('hive-session-1', { pendingPrompt: 'Implement the plan' })
    mocks.dataCallbacks.get('hive-session-1')?.(TRUST_DIALOG)

    mocks.exitCallbacks.get('hive-session-1')?.(0)

    expect(launchEvents()).toEqual([
      { sessionId: 'hive-session-1', state: 'awaiting_trust', detail: 'trust_dialog' },
      { sessionId: 'hive-session-1', state: 'clear', detail: 'pty_exit' }
    ])
  })

  it('does not watch a view mounted onto an already-running PTY', async () => {
    mocks.ptyService.has.mockReturnValue(true)
    await createClaudeCliTerminal('hive-session-1', {})

    mocks.dataCallbacks.get('hive-session-1')?.(TRUST_DIALOG)

    expect(launchEvents()).toEqual([])
    expect(mocks.reassertSessionFolderTrust).not.toHaveBeenCalled()
  })

  it('stays quiet for a spawn whose output never shows the dialog', async () => {
    await createClaudeCliTerminal('hive-session-1', { pendingPrompt: 'Implement the plan' })

    mocks.dataCallbacks.get('hive-session-1')?.('Welcome to Claude Code!\r\n')
    for (const subscriber of mocks.hookSubscribers) {
      subscriber({
        sessionId: 'hive-session-1',
        cli: 'claude',
        hook: { hook_event_name: 'SessionStart' }
      })
    }

    expect(launchEvents()).toEqual([])
  })

  it('does not watch a promptless --resume spawn of a session that already ran', async () => {
    // Opening a ticket onto a dead PTY (or the ended-overlay Restart) respawns
    // with the stored claude session id and no argv prompt. That is not a
    // launch: no "Not started" timer, and no trust-dialog scan over the
    // replayed transcript either.
    setupDb(makeSession({ claude_session_id: 'claude-session-1' }))
    await createClaudeCliTerminal('hive-session-1', {})

    const [, options] = mocks.ptyService.create.mock.calls.at(-1)! as unknown as [
      string,
      { args: string[] }
    ]
    expect(options.args).toContain('--resume')

    mocks.dataCallbacks.get('hive-session-1')?.(TRUST_DIALOG)
    await waitImmediate()
    expect(launchEvents()).toEqual([])
    expect(mocks.reassertSessionFolderTrust).not.toHaveBeenCalled()
  })

  it('a resumed session never gets a not_started mark, even with no hook for a long time', async () => {
    vi.useFakeTimers()
    try {
      setupDb(makeSession({ claude_session_id: 'claude-session-1' }))
      await createClaudeCliTerminal('hive-session-1', {})

      await vi.advanceTimersByTimeAsync(CLAUDE_CLI_LAUNCH_TIMEOUT_MS * 3)
      expect(launchEvents()).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the timer for a --resume that carries a follow-up prompt', async () => {
    // A follow-up onto an existing session rides on argv next to --resume;
    // its UserPromptSubmit hook reports in within a second, so a spawn that
    // never does is as stalled as a brand-new one.
    vi.useFakeTimers()
    try {
      setupDb(makeSession({ claude_session_id: 'claude-session-1' }))
      await createClaudeCliTerminal('hive-session-1', {
        pendingPrompt: 'Address the review'
      })

      await vi.advanceTimersByTimeAsync(CLAUDE_CLI_LAUNCH_TIMEOUT_MS)
      expect(launchEvents()).toEqual([
        { sessionId: 'hive-session-1', state: 'not_started', detail: 'no_session_start' }
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('never reads the trust dialog out of a resumed transcript, even with a prompt', async () => {
    setupDb(makeSession({ claude_session_id: 'claude-session-1' }))
    await createClaudeCliTerminal('hive-session-1', {
      pendingPrompt: 'Address the review'
    })

    mocks.dataCallbacks.get('hive-session-1')?.(TRUST_DIALOG)
    await waitImmediate()
    expect(launchEvents()).toEqual([])
    expect(mocks.reassertSessionFolderTrust).not.toHaveBeenCalled()
  })

  it('still marks a brand-new spawn that never reports in', async () => {
    vi.useFakeTimers()
    try {
      await createClaudeCliTerminal('hive-session-1', {
        pendingPrompt: 'Implement the plan'
      })

      await vi.advanceTimersByTimeAsync(CLAUDE_CLI_LAUNCH_TIMEOUT_MS)
      expect(launchEvents()).toEqual([
        { sessionId: 'hive-session-1', state: 'not_started', detail: 'no_session_start' }
      ])
    } finally {
      vi.useRealTimers()
    }
  })
})
