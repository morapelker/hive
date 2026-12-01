// A ticket whose session stopped for the user to allow something (a permission, or a command to
// approve) wears the amber gutter on its right edge, and makes room for it.
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { KanbanTicketCard } from './KanbanTicketCard'
import { useWorktreeStatusStore } from '@/stores/useWorktreeStatusStore'
import { usePermissionStore } from '@/stores/usePermissionStore'
import { useCommandApprovalStore } from '@/stores/useCommandApprovalStore'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { KanbanTicket } from '../../../../main/db/types'

const now = '2026-01-01T00:00:00.000Z'

const ticket: KanbanTicket = {
  id: 'ticket-1',
  project_id: 'project-1',
  title: 'Fix the thing',
  description: null,
  attachments: [],
  column: 'in_progress',
  sort_order: 0,
  current_session_id: 'session-1',
  worktree_id: null,
  mode: 'build',
  plan_ready: false,
  created_at: now,
  updated_at: now,
  column_changed_at: null,
  archived_at: null,
  external_provider: null,
  external_id: null,
  external_url: null,
  github_pr_number: null,
  github_pr_url: null,
  mark: null,
  total_tokens: 0,
  pending_launch_config: null,
  goal_mode: false,
  goal_success_criteria: null,
  note: null,
  created_from_session: false,
  auto_approve_plan: false,
  unread: false,
  awaiting_completion: false,
  model_provider_id: null,
  model_id: null,
  model_variant: null,
  variant_group_id: null,
  ticket_prefix: null,
  ticket_number: null,
  parent_ticket_id: null,
  parent_ticket_key: null
}

function renderCard(props: Partial<React.ComponentProps<typeof KanbanTicketCard>> = {}): void {
  render(
    <TooltipProvider>
      <KanbanTicketCard ticket={ticket} {...props} />
    </TooltipProvider>
  )
}

const gutter = (): HTMLElement | null => screen.queryByTestId('kanban-ticket-permission')
const card = (): HTMLElement => screen.getByTestId('kanban-ticket-ticket-1')

describe('KanbanTicketCard permission gutter', () => {
  afterEach(() => {
    cleanup()
    useWorktreeStatusStore.setState({ sessionStatuses: {} })
    usePermissionStore.setState({ pendingBySession: new Map() })
    useCommandApprovalStore.setState({ pendingBySession: new Map() })
  })

  it('wears no gutter while the session works', () => {
    useWorktreeStatusStore.getState().setSessionStatus('session-1', 'working')
    renderCard()

    expect(gutter()).toBeNull()
    expect(card().className).not.toMatch(/\bpr-8\b/)
  })

  it('wears the gutter, and makes room for it, while the session waits for a permission', () => {
    useWorktreeStatusStore.getState().setSessionStatus('session-1', 'permission')
    renderCard()

    expect(gutter()).toHaveAttribute('data-kind', 'permission')
    expect(gutter()).toHaveAccessibleName('Permission needed')
    expect(card()).toContainElement(gutter())
    expect(card().className).toMatch(/\brelative\b/)
    expect(card().className).toMatch(/\bpr-8\b/)
  })

  it('tells a command approval apart', () => {
    useWorktreeStatusStore.getState().setSessionStatus('session-1', 'command_approval')
    renderCard()

    expect(gutter()).toHaveAttribute('data-kind', 'command_approval')
    expect(gutter()).toHaveAccessibleName('Command needs approval')
  })

  it('names what is asked when the app holds the request', () => {
    useWorktreeStatusStore.getState().setSessionStatus('session-1', 'command_approval')
    useCommandApprovalStore.getState().addApproval('session-1', {
      id: 'approval-1',
      sessionID: 'session-1',
      toolName: 'Bash',
      commandStr: 'rm -rf dist',
      input: {},
      patternSuggestions: []
    })
    renderCard()

    expect(gutter()).toHaveAccessibleName('Command needs approval: Bash · rm -rf dist')
  })

  it('wears the gutter for a pending request even before the status says so', () => {
    usePermissionStore.getState().addPermission('session-1', {
      id: 'permission-1',
      sessionID: 'session-1',
      permission: 'edit',
      patterns: ['src/a.ts'],
      metadata: {},
      always: []
    })
    renderCard()

    expect(gutter()).toHaveAttribute('data-kind', 'permission')
    expect(gutter()).toHaveAccessibleName('Permission needed: edit · src/a.ts')
  })

  it('drops the gutter once the permission is answered', () => {
    useWorktreeStatusStore.getState().setSessionStatus('session-1', 'permission')
    renderCard()
    expect(gutter()).not.toBeNull()

    act(() => {
      useWorktreeStatusStore.getState().setSessionStatus('session-1', 'working')
    })

    expect(gutter()).toBeNull()
    expect(card().className).not.toMatch(/\bpr-8\b/)
  })

  it("ignores another session's permission", () => {
    useWorktreeStatusStore.getState().setSessionStatus('session-2', 'permission')
    renderCard()

    expect(gutter()).toBeNull()
  })

  it('wears no gutter on an archived ticket', () => {
    useWorktreeStatusStore.getState().setSessionStatus('session-1', 'permission')
    renderCard({ isArchived: true })

    expect(gutter()).toBeNull()
  })
})
