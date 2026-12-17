import { useSettingsStore, type AppSettings, type AutoPinMode } from '@/stores/useSettingsStore'
import { usePinnedStore } from '@/stores/usePinnedStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'
import { useProjectStore } from '@/stores/useProjectStore'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { isForceBoardMode } from '@/api/hive-enterprise/client'
import { findBaseInstanceConnection } from '@/lib/connection-project'
import { kanbanApi } from '@/api/kanban-api'
import { dbApi } from '@/api/db-api'

type AutoPinSettings = Pick<
  AppSettings,
  'autoPinOnBoardPrompt' | 'hiveAuthToken' | 'hiveOrganizationId' | 'hiveOrganizationForceBoardMode'
>

/**
 * The auto-pin mode actually in effect. The org "Force board mode" policy
 * forces 'root-branch' (the pre-3-way "on" behavior) and cannot be changed
 * locally; otherwise it is the user's own setting.
 */
export function resolveAutoPinMode(settings: AutoPinSettings): AutoPinMode {
  return isForceBoardMode(settings) ? 'root-branch' : settings.autoPinOnBoardPrompt
}

export interface AutoPinTarget {
  projectId: string | null | undefined
  /**
   * The worktree the session was sent on (git projects). In 'current-branch'
   * mode this is pinned instead of the project's base worktree.
   */
  worktreeId?: string | null
  /**
   * The connection instance the session was sent on (connection projects). In
   * 'current-branch' mode this is pinned instead of the project's base instance.
   */
  connectionId?: string | null
}

/**
 * Setting-gated auto-pin for board prompts: pins something in the project so
 * its tickets appear on the pinned board (pinning ANY worktree / instance of a
 * project scopes the whole project onto the pinned board).
 *
 * - 'off': no-op.
 * - 'root-branch': the project's base (is_default) worktree. Connection
 *   projects (projects.kind === 'connection') have no worktrees — their base
 *   INSTANCE (the connection over every member's default worktree) is pinned.
 * - 'current-branch': the worktree / connection instance the session was sent
 *   on, when the caller knows it and it belongs to the project; otherwise the
 *   same fallback as 'root-branch'.
 *
 * Never throws — call fire-and-forget via `void`.
 */
export async function autoPinForBoardPrompt(target: AutoPinTarget): Promise<void> {
  try {
    const { projectId } = target
    if (!projectId) return
    const mode = resolveAutoPinMode(useSettingsStore.getState())
    if (mode === 'off') return
    const currentBranch = mode === 'current-branch'

    const project = useProjectStore.getState().projects.find((p) => p.id === projectId)
    if (project?.kind === 'connection') {
      await pinConnectionProjectInstance(projectId, currentBranch ? target.connectionId : null)
      return
    }
    await pinGitProjectWorktree(projectId, currentBranch ? target.worktreeId : null)
  } catch (err) {
    console.error('[auto-pin] failed to auto-pin for board prompt:', err)
  }
}

/** Where a session runs: what 'current-branch' mode pins. */
type SessionCheckout = { worktree_id: string | null; connection_id: string | null }

async function findSessionCheckout(sessionId: string): Promise<SessionCheckout | null> {
  // Loaded on demand: the session store is heavy, and callers of the launch-time pin above
  // never need it.
  const { useSessionStore } = await import('@/stores/useSessionStore')
  return (
    useSessionStore.getState().getSessionById(sessionId) ??
    (await dbApi.session.get<SessionCheckout>(sessionId))
  )
}

async function pinForSessionFollowup(sessionId: string): Promise<void> {
  try {
    const mode = resolveAutoPinMode(useSettingsStore.getState())
    if (mode === 'off') return
    // The database, not the board's loaded tickets: the project may be off the pinned board
    // with its own board never opened, which is exactly when the pin is wanted.
    const linked = await kanbanApi.ticket.getBySession<{
      project_id: string
      archived_at: string | null
    }>(sessionId)
    const projectIds = new Set(
      linked.filter((ticket) => !ticket.archived_at).map((ticket) => ticket.project_id)
    )
    if (projectIds.size === 0) return
    const session = mode === 'current-branch' ? await findSessionCheckout(sessionId) : null
    await Promise.all(
      [...projectIds].map((projectId) =>
        autoPinForBoardPrompt({
          projectId,
          worktreeId: session?.worktree_id,
          connectionId: session?.connection_id
        })
      )
    )
  } catch (err) {
    console.error('[auto-pin] failed to auto-pin for a follow-up prompt:', err)
  }
}

const followupPinsInFlight = new Map<string, Promise<void>>()

/**
 * Setting-gated auto-pin for a follow-up prompt, known only by its session: the kanban store
 * calls this when a session that has a ticket is prompted again (the session view's composer,
 * a prompt typed into a CLI terminal, a plan approved there), which is what returns the ticket
 * to In progress. It pins what a fresh board prompt for that ticket would have pinned
 * (`autoPinForBoardPrompt`): the base of the ticket's project, or in 'current-branch' mode
 * the worktree / connection instance the session runs on.
 *
 * A session with no ticket (or only archived ones) pins nothing, as a prompt sent outside the
 * board never did. Calls for the same session that overlap share one run: a follow-up can
 * announce itself more than once (a plan approval and the working status it causes).
 *
 * Never throws — call fire-and-forget via `void`.
 */
export function autoPinForSessionFollowup(sessionId: string): Promise<void> {
  const running = followupPinsInFlight.get(sessionId)
  if (running) return running
  const run = pinForSessionFollowup(sessionId).finally(() => {
    followupPinsInFlight.delete(sessionId)
  })
  followupPinsInFlight.set(sessionId, run)
  return run
}

/**
 * The project's worktree matching `worktreeId` (must belong to `projectId` so
 * pinning it scopes this project's board), else the project's base worktree.
 */
function resolveWorktreeTarget(
  projectId: string,
  worktreeId: string | null | undefined
): { id: string } | null {
  const state = useWorktreeStore.getState()
  if (worktreeId) {
    const current = state.worktreesByProject.get(projectId)?.find((w) => w.id === worktreeId)
    if (current) return current
  }
  return state.getDefaultWorktree(projectId)
}

/** `resolveWorktreeTarget`, reloading the project's worktrees when the target is missing. */
async function resolveWorktreeTargetWithReload(
  projectId: string,
  worktreeId: string | null | undefined
): Promise<{ id: string } | null> {
  let target = resolveWorktreeTarget(projectId, worktreeId)
  if (!target || (worktreeId && target.id !== worktreeId)) {
    // The project's worktrees may not be loaded yet (e.g. auto-launch firing
    // from a store subscription shortly after startup), or the requested
    // worktree was only just created.
    await useWorktreeStore.getState().loadWorktrees(projectId)
    target = resolveWorktreeTarget(projectId, worktreeId)
  }
  return target
}

async function pinGitProjectWorktree(
  projectId: string,
  worktreeId: string | null | undefined
): Promise<void> {
  const target = await resolveWorktreeTargetWithReload(projectId, worktreeId)
  if (!target) return

  const pinned = usePinnedStore.getState()
  if (pinned.isWorktreePinned(target.id)) return
  await pinned.pinWorktree(target.id)
}

/**
 * The project's instance matching `connectionId` (must be an instance of
 * `projectId` — an ad-hoc connection would not scope the project's board),
 * else the project's base instance.
 */
function resolveConnectionTarget(
  projectId: string,
  connectionId: string | null | undefined
): { id: string } | null {
  if (connectionId) {
    const current = useConnectionStore
      .getState()
      .connections.find((c) => c.id === connectionId && c.saved_project_id === projectId)
    if (current) return current
  }
  return findBaseInstanceConnection(projectId)
}

/** `resolveConnectionTarget`, reloading connections when the target is missing. */
async function resolveConnectionTargetWithReload(
  projectId: string,
  connectionId: string | null | undefined
): Promise<{ id: string } | null> {
  let target = resolveConnectionTarget(projectId, connectionId)
  if (!target || (connectionId && target.id !== connectionId)) {
    // Connections may not be loaded yet, or the base was only just healed
    // server-side (connectionOps.getAll creates a missing base on listing).
    await useConnectionStore.getState().loadConnections()
    target = resolveConnectionTarget(projectId, connectionId)
  }
  return target
}

async function pinConnectionProjectInstance(
  projectId: string,
  connectionId: string | null | undefined
): Promise<void> {
  const target = await resolveConnectionTargetWithReload(projectId, connectionId)
  if (!target) return

  const pinned = usePinnedStore.getState()
  if (pinned.isConnectionPinned(target.id)) return
  await pinned.pinConnection(target.id)
}

/**
 * Pin or unpin a project's base — its default (is_default) worktree, or the
 * base instance of a connection project — so the project's tickets show up on
 * (or leave) the pinned board. This is the manual twin of 'root-branch'
 * auto-pin: a ticket's "Pin/Unpin base worktree" action targets the base
 * regardless of which worktree the ticket itself runs on.
 *
 * Loads the project's worktrees / connections when the base is not in the
 * stores yet. Resolves to false when the project has no base to pin.
 */
export async function setProjectBasePinned(projectId: string, pinned: boolean): Promise<boolean> {
  const project = useProjectStore.getState().projects.find((p) => p.id === projectId)
  const pinnedStore = usePinnedStore.getState()

  if (project?.kind === 'connection') {
    const base = await resolveConnectionTargetWithReload(projectId, null)
    if (!base) return false
    if (pinnedStore.isConnectionPinned(base.id) !== pinned) {
      await (pinned ? pinnedStore.pinConnection(base.id) : pinnedStore.unpinConnection(base.id))
    }
    return true
  }

  const base = await resolveWorktreeTargetWithReload(projectId, null)
  if (!base) return false
  if (pinnedStore.isWorktreePinned(base.id) !== pinned) {
    await (pinned ? pinnedStore.pinWorktree(base.id) : pinnedStore.unpinWorktree(base.id))
  }
  return true
}
