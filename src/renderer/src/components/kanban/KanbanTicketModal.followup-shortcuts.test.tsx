import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KanbanTicketModal } from './KanbanTicketModal'
import { ClaudeCliSessionPortalProvider } from '@/contexts/ClaudeCliSessionPortalContext'
import { useKanbanStore } from '@/stores/useKanbanStore'
import { useProjectStore } from '@/stores/useProjectStore'
import { forgetBaseBranchPulls } from '@/lib/base-branch-pull'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useSessionStore } from '@/stores/useSessionStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'
import { useWorktreeStatusStore } from '@/stores/useWorktreeStatusStore'
import { toast } from '@/lib/toast'
import type { FollowupShortcut } from '@/lib/followup-shortcuts'
import type { KanbanTicket, Session, Worktree } from '../../../../main/db/types'

vi.mock('@/api/hive-enterprise/client', () => ({
  isHiveTelemetryEnabled: vi.fn(() => false),
  isForceBoardMode: vi.fn(() => false),
  recordHivePromptStart: vi.fn(),
  recordHivePromptIdle: vi.fn(),
  recordHiveQuestionsAnswered: vi.fn()
}))

vi.mock('@/components/terminal/TerminalView', () => ({
  TerminalView: () => <div data-testid="mock-terminal-view" />
}))

vi.mock('../sessions/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div>{content}</div>
}))

vi.mock('./TicketRunButton', () => ({
  TicketRunButton: () => null
}))

vi.mock('@/hooks/useTicketRunScript', () => ({
  useTicketRunScript: () => ({ hasRunScript: false }),
  useTicketRunScriptHotkey: vi.fn()
}))

vi.mock('@/hooks/useDropZone', () => ({
  useDropZone: () => ({ isDragging: false })
}))

vi.mock('@/hooks/useConflictFixFlow', () => ({
  useConflictFixFlow: () => ({ startFixFlow: vi.fn(), openAttachedSession: vi.fn() })
}))

vi.mock('@/hooks/useLifecycleActions', () => ({
  useLifecycleActions: () => ({
    hasAttachedPR: false,
    attachedPR: null,
    isGitHub: false,
    loadPRState: vi.fn(),
    openPRInBrowser: vi.fn(),
    createCodeReview: vi.fn()
  })
}))

vi.mock('@/hooks/usePinAndActivateSession', () => ({
  usePinAndActivateSession: () => ({ pinAndActivate: vi.fn(), lifecycleLoading: false })
}))

vi.mock('@/lib/toast', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(() => 1),
    dismiss: vi.fn()
  }
}))

const terminalApiMocks = vi.hoisted(() => ({
  createClaudeCli: vi.fn().mockResolvedValue({ success: true, value: { success: true } }),
  onClaudeSessionId: vi.fn().mockReturnValue(() => {})
}))

vi.mock('@/api/terminal-api', () => ({
  terminalApi: terminalApiMocks
}))

const opencodeApiMocks = vi.hoisted(() => ({
  abort: vi.fn().mockResolvedValue({ success: true, value: { success: true } }),
  commands: vi.fn().mockResolvedValue({ success: true, value: { success: true, commands: [] } }),
  listModels: vi.fn().mockResolvedValue({ success: true, value: { success: true, providers: [] } })
}))

vi.mock('@/api/opencode-api', () => ({
  opencodeApi: opencodeApiMocks
}))

const dbApiMocks = vi.hoisted(() => ({
  session: {
    get: vi.fn(),
    update: vi.fn().mockResolvedValue({ success: true, value: undefined })
  },
  worktree: {
    get: vi.fn().mockResolvedValue(null),
    getActiveByProject: vi.fn().mockResolvedValue([])
  },
  setting: {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(undefined)
  }
}))

vi.mock('@/api/db-api', () => ({
  dbApi: dbApiMocks
}))

const gitApiMocks = vi.hoisted(() => ({
  listBranchesWithStatus: vi.fn().mockResolvedValue({ success: true, branches: [] }),
  getBranchDiffFiles: vi.fn().mockResolvedValue({ success: true, files: [] }),
  onStatusChanged: vi.fn().mockReturnValue(() => {}),
  syncBranchWithOrigin: vi.fn().mockResolvedValue({ success: true, updated: false })
}))

vi.mock('@/api/git-api', () => ({
  gitApi: gitApiMocks
}))

const followupMocks = vi.hoisted(() => ({
  sendFollowupToSession: vi.fn().mockResolvedValue(undefined)
}))

// The delivery itself is session-followup's: these tests are about what the dialog asks of it
vi.mock('@/lib/session-followup', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/session-followup')>()),
  sendFollowupToSession: followupMocks.sendFollowupToSession
}))

const now = '2026-01-01T00:00:00.000Z'

const worktree: Worktree = {
  id: 'worktree-1',
  project_id: 'project-1',
  name: 'Feature',
  branch_name: 'feature',
  path: '/repo/feature',
  status: 'active',
  is_default: false,
  branch_renamed: 0,
  last_message_at: null,
  session_titles: '[]',
  last_model_provider_id: null,
  last_model_id: null,
  last_model_variant: null,
  attachments: '[]',
  pinned: 0,
  context: null,
  github_pr_number: null,
  github_pr_url: null,
  base_branch: null,
  created_at: now,
  last_accessed_at: now
}

function makeSession(agentSdk: Session['agent_sdk']): Session {
  return {
    id: 'session-1',
    worktree_id: 'worktree-1',
    project_id: 'project-1',
    connection_id: null,
    name: 'Review session',
    status: 'active',
    opencode_session_id: null,
    claude_session_id: null,
    agent_sdk: agentSdk,
    mode: 'build',
    session_type: 'default',
    model_provider_id: 'anthropic',
    model_id: 'opus',
    model_variant: 'high',
    created_at: now,
    updated_at: now,
    completed_at: null,
    pinned_to_board: false,
    remote_launch: null
  }
}

const reviewTicket: KanbanTicket = {
  id: 'ticket-1',
  project_id: 'project-1',
  title: 'Review ticket',
  description: null,
  attachments: [],
  column: 'review',
  sort_order: 0,
  current_session_id: 'session-1',
  worktree_id: 'worktree-1',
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

const initialSettingsState = useSettingsStore.getState()
const initialSessionState = useSessionStore.getState()
const initialWorktreeState = useWorktreeStore.getState()
const initialKanbanState = useKanbanStore.getState()
const initialProjectState = useProjectStore.getState()
const initialWorktreeStatusState = useWorktreeStatusStore.getState()

function setupStores(session: Session, ticket: KanbanTicket = reviewTicket): void {
  useSettingsStore.setState({
    availableAgentSdks: { opencode: true, claude: true, codex: true },
    defaultAgentSdk: 'opencode',
    selectedModel: null,
    selectedModelByProvider: {},
    defaultModels: null,
    boardMode: 'toggle'
  })
  useProjectStore.setState({
    selectedProjectId: 'project-1',
    projects: [
      {
        id: 'project-1',
        name: 'Hive',
        path: '/repo',
        description: null,
        tags: null,
        language: null,
        custom_icon: null,
        detected_icon: null,
        setup_script: null,
        run_script: null,
        archive_script: null,
        worktree_create_script: null,
        custom_commands: null,
        auto_assign_port: false,
        sort_order: 0,
        created_at: now,
        last_accessed_at: now
      }
    ]
  })
  useWorktreeStore.setState({
    selectedWorktreeId: null,
    worktreesByProject: new Map([['project-1', [worktree]]]),
    selectWorktree: vi.fn()
  })
  useKanbanStore.setState({
    selectedTicketId: reviewTicket.id,
    selectedTicketRef: { projectId: reviewTicket.project_id, ticketId: reviewTicket.id },
    isBoardViewActive: true,
    tickets: new Map([['project-1', [ticket]]]),
    updateTicket: vi.fn(async () => undefined),
    moveTicket: vi.fn(async () => undefined),
    deleteTicket: vi.fn(async () => undefined),
    relinkTicketsForHandoff: vi.fn(async () => undefined)
  })
  useSessionStore.setState({
    activeSessionId: null,
    activeWorktreeId: null,
    sessionsByWorktree: new Map([['worktree-1', [session]]]),
    sessionsByConnection: new Map(),
    pendingPlans: new Map(),
    hydrateSession: vi.fn(),
    loadSessions: vi.fn(async () => undefined),
    requestSessionMount: vi.fn(),
    releaseSessionMount: vi.fn(),
    setActiveSession: vi.fn(),
    setActiveWorktree: vi.fn()
  })
  useWorktreeStatusStore.setState({
    sessionStatuses: {},
    clearSessionStatus: vi.fn()
  })
}

function renderModal(): void {
  render(
    <ClaudeCliSessionPortalProvider>
      <KanbanTicketModal />
    </ClaudeCliSessionPortalProvider>
  )
}

function resetMocks(): void {
  vi.clearAllMocks()
  dbApiMocks.worktree.get.mockResolvedValue(null)
  dbApiMocks.worktree.getActiveByProject.mockResolvedValue([])
  dbApiMocks.setting.get.mockResolvedValue(null)
  dbApiMocks.setting.set.mockResolvedValue(undefined)
  gitApiMocks.listBranchesWithStatus.mockResolvedValue({ success: true, branches: [] })
  gitApiMocks.getBranchDiffFiles.mockResolvedValue({ success: true, files: [] })
  gitApiMocks.onStatusChanged.mockReturnValue(() => {})
  gitApiMocks.syncBranchWithOrigin.mockResolvedValue({ success: true, updated: false })
  followupMocks.sendFollowupToSession.mockResolvedValue(undefined)
  forgetBaseBranchPulls()
}

function resetStores(): void {
  cleanup()
  useSettingsStore.setState(initialSettingsState, true)
  useSessionStore.setState(initialSessionState, true)
  useWorktreeStore.setState(initialWorktreeState, true)
  useKanbanStore.setState(initialKanbanState, true)
  useProjectStore.setState(initialProjectState, true)
  useWorktreeStatusStore.setState(initialWorktreeStatusState, true)
}

const production: FollowupShortcut = {
  id: 'shortcut-production',
  title: 'Production',
  color: 'green',
  prompt: 'commit and merge to main then push and let me know when its live'
}

const runTests: FollowupShortcut = {
  id: 'shortcut-tests',
  title: 'Run tests',
  color: 'purple',
  prompt: 'run the test suite and fix what fails'
}

function openModal(
  ticket: KanbanTicket = reviewTicket,
  shortcuts: FollowupShortcut[] = [],
  agentSdk: Session['agent_sdk'] = 'opencode'
): void {
  const session = makeSession(agentSdk)
  dbApiMocks.session.get.mockResolvedValue(session)
  setupStores(session, ticket)
  useSettingsStore.setState({ followupShortcuts: shortcuts })
  renderModal()
}

describe('KanbanTicketModal follow-up shortcuts', () => {
  beforeEach(resetMocks)

  afterEach(resetStores)

  it('pins the bar under the left pane, outside its scrolling content', async () => {
    openModal()

    const bar = await screen.findByTestId('followup-shortcuts-bar')
    const scroll = screen.getByTestId('ticket-modal-left-scroll')

    // The follow-up box scrolls with the pane; the bar is its sibling and never does
    expect(scroll).toContainElement(screen.getByTestId('review-followup-input'))
    expect(scroll).not.toContainElement(bar)
    expect(scroll.parentElement).toBe(bar.parentElement)
    expect(scroll.nextElementSibling).toBe(bar)
    expect(scroll.className).toContain('overflow-y-auto')
    expect(bar.className).toContain('shrink-0')
    expect(screen.getByTestId('followup-shortcut-add-btn')).toHaveTextContent('Add shortcut')
  })

  it('sends a shortcut’s prompt to the ticket’s agent and closes the dialog', async () => {
    openModal(reviewTicket, [production, runTests])

    fireEvent.click(await screen.findByTestId(`followup-shortcut-${production.id}`))

    await waitFor(() =>
      expect(followupMocks.sendFollowupToSession).toHaveBeenCalledWith({
        sessionId: 'session-1',
        prompt: production.prompt,
        followUpMode: 'build',
        ticketId: 'ticket-1',
        attachments: []
      })
    )
    expect(followupMocks.sendFollowupToSession).toHaveBeenCalledTimes(1)
    // As a follow-up typed in the box: back to In Progress, shown as working, dialog closed
    expect(useKanbanStore.getState().moveTicket).toHaveBeenCalledWith(
      'ticket-1',
      'project-1',
      'in_progress',
      expect.any(Number)
    )
    expect(useKanbanStore.getState().updateTicket).toHaveBeenCalledWith('ticket-1', 'project-1', {
      mode: 'build',
      plan_ready: false
    })
    expect(useWorktreeStatusStore.getState().sessionStatuses['session-1']?.status).toBe('working')
    expect(toast.success).toHaveBeenCalledWith('Sent “Production”')
    await waitFor(() => expect(screen.queryByTestId('kanban-ticket-modal')).not.toBeInTheDocument())
  })

  it('tags the ticket with the shortcut’s title and colour, after the move and before the send is reported', async () => {
    openModal(reviewTicket, [production, runTests])
    const order: string[] = []
    useKanbanStore.setState({
      moveTicket: vi.fn(async () => {
        order.push('move')
      }),
      updateTicket: vi.fn(async (_id, _project, data) => {
        const working = useWorktreeStatusStore.getState().sessionStatuses['session-1']?.status
        order.push(`${Object.keys(data).join('+')}:${working ?? 'idle'}`)
      })
    })

    fireEvent.click(await screen.findByTestId(`followup-shortcut-${runTests.id}`))

    await waitFor(() => expect(followupMocks.sendFollowupToSession).toHaveBeenCalledTimes(1))
    expect(useKanbanStore.getState().updateTicket).toHaveBeenCalledWith('ticket-1', 'project-1', {
      shortcut_tag: { title: 'Run tests', color: 'purple', in_flight: true }
    })
    // A column change ends a tag's flight, and the board reads a send reported while the tag
    // is in flight as the shortcut's own: so the tag is written between the two. (The board
    // of this test never sees the mocked move, so it asks for the move again on the report.)
    expect(order.slice(0, 2)).toEqual(['move', 'shortcut_tag:idle'])
    expect(order.filter((step) => step !== 'move')).toEqual([
      'shortcut_tag:idle',
      'mode+plan_ready:working'
    ])
  })

  it('sends the prompt all the same when the tag cannot be saved', async () => {
    openModal(reviewTicket, [production])
    useKanbanStore.setState({
      updateTicket: vi.fn(async (_id, _project, data) => {
        if ('shortcut_tag' in data) throw new Error('Unrecognized key')
      })
    })

    fireEvent.click(await screen.findByTestId(`followup-shortcut-${production.id}`))

    await waitFor(() =>
      expect(followupMocks.sendFollowupToSession).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 'session-1', prompt: production.prompt })
      )
    )
    expect(toast.success).toHaveBeenCalledWith('Sent “Production”')
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('takes the tag back when the prompt could not be delivered', async () => {
    openModal(reviewTicket, [production])
    // The board as the two writes leave it: the ticket In Progress, with the tag on it
    const patchTicket = (id: string, projectId: string, data: object): void => {
      useKanbanStore.setState((state) => ({
        tickets: new Map([
          [
            projectId,
            (state.tickets.get(projectId) ?? []).map((t) => (t.id === id ? { ...t, ...data } : t))
          ]
        ])
      }))
    }
    const updateTicket = vi.fn(async (id: string, projectId: string, data: object) => {
      patchTicket(id, projectId, data)
    })
    useKanbanStore.setState({
      updateTicket,
      moveTicket: vi.fn(async (id: string, projectId: string, column: KanbanTicket['column']) => {
        patchTicket(id, projectId, { column })
      })
    })
    followupMocks.sendFollowupToSession.mockRejectedValue(new Error('Session not found'))

    fireEvent.click(await screen.findByTestId(`followup-shortcut-${production.id}`))

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Failed to send followup: Session not found')
    )
    await waitFor(() =>
      expect(updateTicket).toHaveBeenLastCalledWith('ticket-1', 'project-1', { shortcut_tag: null })
    )
    // Not before: the send the dialog reported was the shortcut's own
    expect(updateTicket.mock.calls.map(([, , data]) => Object.keys(data).join('+'))).toEqual([
      'shortcut_tag',
      'mode+plan_ready',
      'shortcut_tag'
    ])
  })

  it('puts no tag on the ticket for a follow-up typed in the box', async () => {
    openModal(reviewTicket, [production])

    fireEvent.change(await screen.findByTestId('review-followup-input'), {
      target: { value: 'also update the changelog' }
    })
    fireEvent.click(screen.getByTestId('review-send-followup-btn'))

    await waitFor(() =>
      expect(followupMocks.sendFollowupToSession).toHaveBeenCalledWith(
        expect.objectContaining({ prompt: 'also update the changelog' })
      )
    )
    const updates = vi.mocked(useKanbanStore.getState().updateTicket).mock.calls
    expect(updates.some(([, , data]) => 'shortcut_tag' in data)).toBe(false)
  })

  it('sends to a CLI agent’s session too', async () => {
    openModal(reviewTicket, [production], 'claude-code-cli')

    fireEvent.click(await screen.findByTestId(`followup-shortcut-${production.id}`))

    await waitFor(() =>
      expect(followupMocks.sendFollowupToSession).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 'session-1', prompt: production.prompt })
      )
    )
  })

  it('sends nothing and keeps the dialog open when the ticket cannot be moved', async () => {
    openModal(reviewTicket, [production])
    useKanbanStore.setState({
      moveTicket: vi.fn(async () => {
        throw new Error('Not moved')
      })
    })

    fireEvent.click(await screen.findByTestId(`followup-shortcut-${production.id}`))

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Failed to move ticket: Not moved')
    )
    expect(followupMocks.sendFollowupToSession).not.toHaveBeenCalled()
    expect(screen.getByTestId('kanban-ticket-modal')).toBeInTheDocument()
    // The buttons answer again
    expect(screen.getByTestId(`followup-shortcut-${production.id}`)).not.toBeDisabled()
  })

  it('shows the bar for a ticket in Merged as well', async () => {
    openModal({ ...reviewTicket, column: 'merged' }, [production])

    const bar = await screen.findByTestId('followup-shortcuts-bar')
    expect(screen.getByTestId('ticket-modal-left-scroll')).not.toContainElement(bar)

    fireEvent.click(screen.getByTestId(`followup-shortcut-${production.id}`))

    await waitFor(() =>
      expect(followupMocks.sendFollowupToSession).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 'session-1', prompt: production.prompt })
      )
    )
    expect(useKanbanStore.getState().moveTicket).toHaveBeenCalledWith(
      'ticket-1',
      'project-1',
      'in_progress',
      expect.any(Number)
    )
  })

  it.each([
    ['Done', { column: 'done' }],
    ['In Progress', { column: 'in_progress' }],
    ['Review with a plan waiting for approval', { column: 'review', plan_ready: true }]
  ] as const)('shows no bar for a ticket in %s', async (_name, patch) => {
    openModal({ ...reviewTicket, ...patch }, [production])

    // The bar comes with the dialog's first render or not at all
    await screen.findByTestId('kanban-ticket-modal')
    expect(screen.queryByTestId('followup-shortcuts-bar')).not.toBeInTheDocument()
    expect(screen.queryByTestId(`followup-shortcut-${production.id}`)).not.toBeInTheDocument()
  })
})
