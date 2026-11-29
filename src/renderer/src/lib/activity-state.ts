import type { SessionStatusType } from '@shared/types/session-status'
import type { AgentDotState } from '@/components/sidebar/agent-state'

/**
 * User-facing activity buckets for the sidebar "View activity" filter and the Agents
 * dashboard. Collapses the eight session statuses into four states people think in.
 */
export type ActivityState = 'running' | 'attention' | 'done' | 'idle'

export const ACTIVITY_STATES: readonly ActivityState[] = ['running', 'attention', 'done', 'idle']

export function statusToActivityState(status: SessionStatusType | null): ActivityState {
  switch (status) {
    case 'working':
    case 'planning':
      return 'running'
    case 'answering':
    case 'permission':
    case 'command_approval':
    case 'plan_ready':
      return 'attention'
    case 'completed':
    case 'unread':
      return 'done'
    default:
      return 'idle'
  }
}

export function activityStateLabel(state: ActivityState): string {
  switch (state) {
    case 'running':
      return 'Running'
    case 'attention':
      return 'Needs attention'
    case 'done':
      return 'Done'
    case 'idle':
      return 'Idle'
  }
}

/** One line that says what a bucket means, shown in the activity filter. */
export function activityStateDescription(state: ActivityState): string {
  switch (state) {
    case 'running':
      return 'An agent is working or planning'
    case 'attention':
      return 'Needs your answer or approval'
    case 'done':
      return 'An agent finished its last turn'
    case 'idle':
      return 'No agent activity since Hive started'
  }
}

/** Dot glyph the sidebar kit renders for an activity bucket. */
export function activityStateToDot(state: ActivityState): AgentDotState {
  switch (state) {
    case 'running':
      return 'working'
    case 'attention':
      return 'question'
    case 'done':
      return 'done'
    case 'idle':
      return 'idle'
  }
}

/** Human label for a raw session status, used by the Agents dashboard rows. */
export function sessionStatusLabel(status: SessionStatusType | null): string {
  switch (status) {
    case 'working':
      return 'Working'
    case 'planning':
      return 'Planning'
    case 'answering':
      return 'Waiting for your answer'
    case 'permission':
      return 'Waiting for permission'
    case 'command_approval':
      return 'Waiting for command approval'
    case 'plan_ready':
      return 'Plan ready'
    case 'completed':
      return 'Done'
    case 'unread':
      return 'Unread'
    default:
      return 'Idle'
  }
}
