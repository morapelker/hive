import { NOTIFICATIONS_CHANGED_CHANNEL } from '../../../shared/notification-inbox'
import { AUTOMATIONS_CHANGED_CHANNEL } from '../../../shared/automations/types'
import { APP_SETTINGS_DB_KEY } from '../../../shared/types/settings'
import type { DatabaseService } from '../../db/database'
import { publishDesktopBackendEvent } from '../../desktop/backend-event-publisher'
import type { AgentSdkManager } from '../agent-sdk-manager'
import { agentEventBus } from '../agent-event-bus'
import { createLogger } from '../logger'
import { makeAutomationLauncher } from './automation-launcher'
import { AutomationService, type AgentEventLike } from './automation-service'

const log = createLogger({ component: 'Automations' })

let service: AutomationService | null = null

/** The `showAutomations` switch (Settings → General), read from the saved app settings. */
function automationsEnabled(db: DatabaseService): boolean {
  try {
    const raw = db.getSetting(APP_SETTINGS_DB_KEY)
    return !!raw && (JSON.parse(raw) as { showAutomations?: unknown }).showAutomations === true
  } catch {
    return false
  }
}

/**
 * Start the automation scheduler. It lives in the main process, next to the agent managers it
 * drives, so scheduled runs need no renderer and no extra IPC: clients create "pending" run rows
 * (Run now) or change definitions through the RPC server, and this loop picks them up.
 */
export function startAutomations(deps: { db: DatabaseService; sdkManager: AgentSdkManager }): void {
  if (service) return
  const { db, sdkManager } = deps
  const subscribeEvents = (listener: (event: AgentEventLike) => void): (() => void) =>
    agentEventBus.subscribe((event) =>
      listener({
        type: event.type,
        sessionId: event.sessionId,
        childSessionId: event.childSessionId,
        statusPayload: event.statusPayload,
        data: event.data
      })
    )
  service = new AutomationService({
    store: db,
    isEnabled: () => automationsEnabled(db),
    launcher: makeAutomationLauncher({ db, sdkManager, subscribeEvents }),
    subscribeEvents,
    onChanged: () => {
      void publishDesktopBackendEvent(AUTOMATIONS_CHANGED_CHANNEL, {})
    },
    notifyFailure: (automation, run) => {
      // A failed run is something the session-status recorder in the renderer cannot know about
      // (the agent may never have started), so it goes into the inbox from here.
      try {
        const reason = run.error ?? 'The run failed.'
        db.createNotification({
          kind: 'info',
          title: `Automation failed: ${automation.name}`,
          body: reason.length > 200 ? `${reason.slice(0, 200)}…` : reason,
          project_id: automation.project_id,
          worktree_id: run.worktree_id,
          session_id: run.session_id,
          // A run on a connection: grouped with the connection's other entries.
          connection_id: run.connection_id ?? null
        })
        void publishDesktopBackendEvent(NOTIFICATIONS_CHANGED_CHANNEL, {})
      } catch (error) {
        log.warn('Could not record an automation failure notification', {
          error: error instanceof Error ? error.message : String(error)
        })
      }
    },
    log
  })
  service.start()
  log.info('Automation scheduler started')
}

export function stopAutomations(): void {
  service?.stop()
  service = null
}
