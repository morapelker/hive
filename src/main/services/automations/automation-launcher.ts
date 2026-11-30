import { existsSync } from 'node:fs'
import { applyModePrefix } from '../../../shared/agent-mode-prefixes'
import type { Automation, AutomationRun } from '../../../shared/automations/types'
import { slugifyTitle } from '../../../shared/automations/branch-name'
import type { DatabaseService } from '../../db/database'
import type { ConnectionWithMembers } from '../../db/types'
import type { AgentSdkManager } from '../agent-sdk-manager'
import { createConnectionOp, deleteConnectionOp, renameConnectionOp } from '../connection-ops'
import { createLogger } from '../logger'
import {
  abortOpenCodeSession,
  connectOpenCodeSession,
  getOpenCodeSessionMessages,
  promptOpenCodeSession
} from '../opencode-session-commands'
import { createWorktreeFromBranchOp, deleteWorktreeOp } from '../worktree-ops'
import type { AgentEventLike, AutomationLauncher, PreparedRun } from './automation-service'
import { extractFinalAssistantText } from './final-text'
import { latestDefaultBase } from './fresh-base-ref'

const log = createLogger({ component: 'AutomationLauncher' })

/** `auto-daily-audit-20261119T0900`: unique per slot, recognisable in the sidebar. */
export function automationWorktreeName(automationName: string, scheduledFor: number): string {
  const stamp = new Date(scheduledFor).toISOString().replace(/[-:]/g, '').slice(0, 13)
  const slug = slugifyTitle(automationName).slice(0, 24) || 'run'
  return `auto-${slug}-${stamp}`
}

/**
 * How long the agent may stay quiet after a successful result before the turn counts as over.
 * Normally the session reports idle within a second or two and that ends the turn. But the
 * Claude integration keeps its CLI open (for up to 30 minutes) when the CLI sends anything
 * right after the result, and an unattended run must not sit in "running" for that long.
 */
export const RESULT_SETTLE_MS = 20_000

export interface AutomationLauncherDeps {
  db: DatabaseService
  sdkManager: AgentSdkManager
  /** Agent stream events; a turn ends when one says the session went idle. */
  subscribeEvents: (listener: (event: AgentEventLike) => void) => () => void
  /** Override of `RESULT_SETTLE_MS` (tests). */
  resultSettleMs?: number
}

const isBusy = (event: AgentEventLike): boolean =>
  event.type === 'session.busy' ||
  (event.type === 'session.status' && event.statusPayload?.type === 'busy')

const isIdle = (event: AgentEventLike): boolean =>
  event.type === 'session.idle' ||
  (event.type === 'session.status' && event.statusPayload?.type === 'idle')

/** A turn's final `result` message reporting an error (bad model, API failure, max turns…). */
function isErrorResult(event: AgentEventLike): boolean {
  if (event.type !== 'message.updated') return false
  const data = event.data as { isError?: unknown } | undefined
  return data?.isError === true
}

/** A turn's final `result` message reporting success. */
function isSuccessResult(event: AgentEventLike): boolean {
  if (event.type !== 'message.updated') return false
  const data = event.data as { isError?: unknown } | undefined
  return data?.isError === false
}

/** `session.background_work`: shells, monitors and sub-agents the agent left running. */
function liveBackgroundWork(event: AgentEventLike): number {
  const data = (event.data ?? {}) as Record<string, unknown>
  return ['runningShells', 'runningMonitors', 'runningSubagents'].reduce(
    (total, key) => total + (typeof data[key] === 'number' ? (data[key] as number) : 0),
    0
  )
}

function resultErrorText(event: AgentEventLike): string {
  const content = (event.data as { content?: unknown } | undefined)?.content
  const text =
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content
            .map((block) =>
              typeof block === 'object' && block !== null && 'text' in block
                ? String((block as { text: unknown }).text)
                : ''
            )
            .join(' ')
        : ''
  return text.trim().slice(0, 400) || 'The agent ended its turn with an error.'
}

function eventError(event: AgentEventLike): string {
  const data = event.data as { error?: unknown; stderr?: unknown } | undefined
  const message = typeof data?.error === 'string' ? data.error : 'The agent reported an error.'
  const stderr = typeof data?.stderr === 'string' ? data.stderr.trim() : ''
  return stderr ? `${message}: ${stderr.slice(0, 300)}` : message
}

/** Starts the agent for a run using the same session commands the app's own UI uses. */
export function makeAutomationLauncher({
  db,
  sdkManager,
  subscribeEvents,
  resultSettleMs = RESULT_SETTLE_MS
}: AutomationLauncherDeps): AutomationLauncher {
  /** The branch checked out in the project folder: the last resort for a repo with no main. */
  const checkedOutBranch = (projectId: string): string =>
    db.getWorktreesByProject(projectId).find((w) => w.is_default)?.branch_name ?? 'main'

  /**
   * A Claude Code session is connected under a `pending::…` id that becomes the real session id
   * once the first prompt runs (the implementer then stores it on the session row). Anything
   * after the prompt must use the stored id, or it looks up a session that no longer exists.
   */
  const currentAgentSessionId = (prepared: PreparedRun): string =>
    db.getSession(prepared.hiveSessionId)?.opencode_session_id || prepared.agentSessionId

  /**
   * A fresh connection for one run: a new worktree in every member project of the automation's
   * connection, linked the same way a hand-made connection is. Worktrees already created are
   * removed again if a later step fails.
   */
  const createRunConnection = async (
    template: ConnectionWithMembers,
    automation: Automation,
    run: AutomationRun
  ): Promise<ConnectionWithMembers> => {
    const nameHint = automationWorktreeName(automation.name, run.scheduled_for)
    const created: {
      projectPath: string
      worktree: { id: string; path: string; branch_name: string }
    }[] = []
    const rollback = async (): Promise<void> => {
      for (const { projectPath, worktree } of created) {
        await deleteWorktreeOp(db, {
          worktreeId: worktree.id,
          worktreePath: worktree.path,
          branchName: worktree.branch_name,
          projectPath,
          archive: false
        }).catch(() => undefined)
      }
    }

    for (const projectId of new Set(template.members.map((m) => m.project_id))) {
      const project = db.getProject(projectId)
      if (!project || !existsSync(project.path)) {
        await rollback()
        throw new Error(
          project
            ? `A project in this connection is missing its folder: ${project.path}`
            : 'A project in this connection no longer exists.'
        )
      }
      // The repository's default branch, latest from the remote (see latestDefaultBase).
      const base = await latestDefaultBase(project.path, checkedOutBranch(project.id))
      const result = await createWorktreeFromBranchOp(db, {
        projectId: project.id,
        projectPath: project.path,
        projectName: project.name,
        branchName: base.branch,
        baseRef: base.ref,
        nameHint
      })
      if (!result.success || !result.worktree) {
        await rollback()
        throw new Error(
          `Could not create a worktree in "${project.name}": ${result.error || 'unknown error'}`
        )
      }
      created.push({ projectPath: project.path, worktree: result.worktree })
    }

    const made = await createConnectionOp(
      db,
      created.map((c) => c.worktree.id),
      template.saved_project_id ?? null
    )
    if (!made.success || !made.connection) {
      await rollback()
      throw new Error(made.error || 'Could not create the connection for this run.')
    }
    // Every run's connection would otherwise carry the same derived "a + b" name.
    const named = await renameConnectionOp(db, made.connection.id, nameHint)
    return named.connection ?? made.connection
  }

  const prepareOnConnection = async (
    automation: Automation,
    run: AutomationRun,
    connectionId: string
  ): Promise<PreparedRun> => {
    const template = db.getConnection(connectionId)
    if (!template || template.status !== 'active' || template.members.length === 0) {
      throw new Error('The connection this automation runs on no longer exists.')
    }
    let connection = template
    if (automation.workspace_mode === 'new_per_run') {
      connection = await createRunConnection(template, automation, run)
    } else if (!existsSync(template.path)) {
      throw new Error(`The connection folder is missing: ${template.path}`)
    }

    const session = db.createSession({
      worktree_id: null,
      // Same rule the app uses for a session started on a connection by hand.
      project_id: connection.saved_project_id ?? connection.members[0].project_id,
      connection_id: connection.id,
      agent_sdk: automation.agent_sdk,
      mode: automation.mode,
      session_type: 'default',
      name: run.title,
      model_provider_id: automation.model_provider_id,
      model_id: automation.model_id,
      model_variant: automation.model_variant
    })
    const connected = await connectOpenCodeSession(connection.path, session.id, sdkManager, db)
    if (!connected.success || !connected.sessionId) {
      throw new Error(connected.error || 'Could not start the agent.')
    }
    db.updateSession(session.id, { opencode_session_id: connected.sessionId })
    log.info('Automation run prepared on a connection', {
      automationId: automation.id,
      runId: run.id,
      connection: connection.path
    })
    return {
      hiveSessionId: session.id,
      worktreeId: null,
      connectionId: connection.id,
      worktreePath: connection.path,
      agentSessionId: connected.sessionId,
      createdForRun: automation.workspace_mode === 'new_per_run'
    }
  }

  return {
    async prepare(automation: Automation, run: AutomationRun): Promise<PreparedRun> {
      if (automation.connection_id) {
        return prepareOnConnection(automation, run, automation.connection_id)
      }
      const project = db.getProject(automation.project_id)
      if (!project) throw new Error('The automation’s project no longer exists.')
      if (!existsSync(project.path))
        throw new Error(`The project folder is missing: ${project.path}`)

      let worktree
      if (automation.workspace_mode === 'existing') {
        worktree = automation.worktree_id ? db.getWorktree(automation.worktree_id) : null
        if (!worktree || !existsSync(worktree.path)) {
          throw new Error('The worktree this automation runs in no longer exists.')
        }
      } else {
        // Every run starts from the latest default branch on the remote (see latestDefaultBase).
        const base = await latestDefaultBase(project.path, checkedOutBranch(project.id))
        const created = await createWorktreeFromBranchOp(db, {
          projectId: project.id,
          projectPath: project.path,
          projectName: project.name,
          branchName: base.branch,
          baseRef: base.ref,
          nameHint: automationWorktreeName(automation.name, run.scheduled_for)
        })
        if (!created.success || !created.worktree) {
          throw new Error(created.error || 'Could not create a worktree for this run.')
        }
        worktree = created.worktree
      }

      const session = db.createSession({
        worktree_id: worktree.id,
        project_id: project.id,
        agent_sdk: automation.agent_sdk,
        mode: automation.mode,
        session_type: 'default',
        name: run.title,
        model_provider_id: automation.model_provider_id,
        model_id: automation.model_id,
        model_variant: automation.model_variant
      })
      const connection = await connectOpenCodeSession(worktree.path, session.id, sdkManager, db)
      if (!connection.success || !connection.sessionId) {
        throw new Error(connection.error || 'Could not start the agent.')
      }
      db.updateSession(session.id, { opencode_session_id: connection.sessionId })
      log.info('Automation run prepared', {
        automationId: automation.id,
        runId: run.id,
        worktree: worktree.path
      })
      return {
        hiveSessionId: session.id,
        worktreeId: worktree.id,
        connectionId: null,
        worktreePath: worktree.path,
        agentSessionId: connection.sessionId,
        createdForRun: automation.workspace_mode !== 'existing'
      }
    },

    async execute(prepared, automation, signal) {
      const model =
        automation.model_provider_id && automation.model_id
          ? {
              providerID: automation.model_provider_id,
              modelID: automation.model_id,
              ...(automation.model_variant ? { variant: automation.model_variant } : {})
            }
          : undefined

      // Subscribe BEFORE prompting: the turn starts (and may even end) while the prompt call is
      // still returning, and an event missed here would leave the run waiting forever.
      let sawBusy = false
      // Set when the turn was ended by the quiet-after-result timer, not by the session going
      // idle: the agent process is then still open and has to be stopped.
      let lingering = false
      let sawResult = false
      let backgroundWork = 0
      let settleTimer: ReturnType<typeof setTimeout> | null = null
      const cancelSettle = (): void => {
        if (settleTimer) clearTimeout(settleTimer)
        settleTimer = null
      }
      let unsubscribe = (): void => undefined
      const turnEnded = new Promise<{ success: boolean; error?: string }>((resolve) => {
        const armSettle = (): void => {
          cancelSettle()
          // Work the agent left running will report back in a follow-up turn: wait for that.
          if (backgroundWork > 0) return
          settleTimer = setTimeout(() => {
            lingering = true
            resolve({ success: true })
          }, resultSettleMs)
          settleTimer.unref?.()
        }
        unsubscribe = subscribeEvents((event) => {
          if (event.sessionId !== prepared.hiveSessionId || event.childSessionId) return
          if (event.type === 'session.error') {
            resolve({ success: false, error: eventError(event) })
          } else if (isErrorResult(event)) {
            // The turn is over, but the CLI can linger and never report idle: do not wait for it.
            resolve({ success: false, error: resultErrorText(event) })
          } else if (isBusy(event)) {
            sawBusy = true
            cancelSettle()
          } else if (isIdle(event) && sawBusy) {
            resolve({ success: true })
          } else if (isSuccessResult(event)) {
            sawResult = true
            armSettle()
          } else if (event.type === 'session.background_work') {
            backgroundWork = liveBackgroundWork(event)
            if (backgroundWork > 0) cancelSettle()
            else if (sawResult) armSettle()
          } else if (event.type === 'message.updated' || event.type === 'message.part.updated') {
            // The agent is talking again (a follow-up turn): its next result re-arms the timer.
            cancelSettle()
          }
        })
        // The run hit its time limit: stop waiting; `finally` drops the listener.
        if (signal?.aborted) resolve({ success: false, error: 'Timed out.' })
        signal?.addEventListener('abort', () => resolve({ success: false, error: 'Timed out.' }), {
          once: true
        })
      })

      try {
        const sent = await promptOpenCodeSession(
          prepared.worktreePath,
          prepared.agentSessionId,
          [{ type: 'text', text: applyModePrefix(automation.prompt, automation.mode) }],
          model,
          undefined,
          sdkManager,
          db
        )
        // Could not even start the turn: nothing to wait for.
        if (!sent.success)
          return { success: false, error: sent.error || 'Could not send the prompt.' }
        const outcome = await turnEnded
        // A failed turn, or one that ended without the session going idle, leaves the CLI
        // running (the session would sit in "working" for a long time).
        if (!outcome.success || lingering) {
          void abortOpenCodeSession(
            prepared.worktreePath,
            currentAgentSessionId(prepared),
            sdkManager,
            db
          ).catch(() => undefined)
        }
        return outcome
      } finally {
        cancelSettle()
        unsubscribe()
      }
    },

    async readOutput(prepared) {
      const result = await getOpenCodeSessionMessages(
        prepared.worktreePath,
        currentAgentSessionId(prepared),
        sdkManager,
        db
      )
      return result.success ? extractFinalAssistantText(result.messages) : null
    },

    async abort(prepared) {
      await abortOpenCodeSession(
        prepared.worktreePath,
        currentAgentSessionId(prepared),
        sdkManager,
        db
      )
    },

    async discard(prepared) {
      await abortOpenCodeSession(
        prepared.worktreePath,
        currentAgentSessionId(prepared),
        sdkManager,
        db
      ).catch(() => undefined)
      db.deleteSession(prepared.hiveSessionId)
      if (!prepared.createdForRun) return
      const removeWorktree = async (worktreeId: string): Promise<void> => {
        const worktree = db.getWorktree(worktreeId)
        const project = worktree ? db.getProject(worktree.project_id) : null
        if (!worktree || !project) return
        await deleteWorktreeOp(db, {
          worktreeId: worktree.id,
          worktreePath: worktree.path,
          branchName: worktree.branch_name,
          projectPath: project.path,
          archive: false
        })
      }
      if (prepared.connectionId) {
        const connection = db.getConnection(prepared.connectionId)
        await deleteConnectionOp(db, prepared.connectionId)
        for (const member of connection?.members ?? []) await removeWorktree(member.worktree_id)
      } else if (prepared.worktreeId) {
        await removeWorktree(prepared.worktreeId)
      }
      log.info('Removed the workspace of a setup that finished after its run failed', {
        sessionId: prepared.hiveSessionId
      })
    }
  }
}
