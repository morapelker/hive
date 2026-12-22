import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TicketCreateModal } from './TicketCreateModal'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useProjectStore } from '@/stores/useProjectStore'
import { usePinnedStore } from '@/stores/usePinnedStore'
import { useKanbanStore } from '@/stores/useKanbanStore'
import type { Project } from '@shared/types/project'

vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const now = '2026-01-01T00:00:00.000Z'
const makeProject = (id: string, name: string): Project => ({
  id,
  name,
  path: `/tmp/${id}`,
  description: null,
  tags: null,
  language: 'typescript',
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
})

// A connection as the sidebar selection reads it: only its id and the project it is an instance of
const makeConnection = (id: string, savedProjectId: string | null): never =>
  ({ id, saved_project_id: savedProjectId, members: [] }) as never

const resetSidebarSelection = (): void => {
  useProjectStore.setState({ selectedProjectId: null })
  useConnectionStore.setState({ connections: [], selectedConnectionId: null })
}

const getSelect = (): HTMLSelectElement =>
  screen.getByTestId('ticket-create-modal').querySelector('select') as HTMLSelectElement

describe('TicketCreateModal pinned board default project', () => {
  beforeEach(() => {
    useProjectStore.setState({
      projects: [makeProject('project-1', 'Alpha'), makeProject('project-2', 'Beta')]
    })
    usePinnedStore.setState({ pinnedProjectIds: new Set(['project-1', 'project-2']) })
    useKanbanStore.setState({ pinnedBoardLastCreateProjectId: null })
    resetSidebarSelection()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    useProjectStore.setState({ projects: [] })
    usePinnedStore.setState({ pinnedProjectIds: new Set() })
    useKanbanStore.setState({ pinnedBoardLastCreateProjectId: null })
    resetSidebarSelection()
  })

  it('defaults to the first pinned project when nothing was created before', () => {
    render(<TicketCreateModal open onOpenChange={() => {}} projectId="" isPinnedMode />)
    expect(getSelect().value).toBe('project-1')
  })

  it('defaults to the project used for the last created ticket', () => {
    useKanbanStore.setState({ pinnedBoardLastCreateProjectId: 'project-2' })
    render(<TicketCreateModal open onOpenChange={() => {}} projectId="" isPinnedMode />)
    expect(getSelect().value).toBe('project-2')
  })

  it('falls back to the first project when the remembered one is no longer pinned', () => {
    useKanbanStore.setState({ pinnedBoardLastCreateProjectId: 'project-gone' })
    render(<TicketCreateModal open onOpenChange={() => {}} projectId="" isPinnedMode />)
    expect(getSelect().value).toBe('project-1')
  })

  it('defaults to the project selected in the sidebar', () => {
    useProjectStore.setState({ selectedProjectId: 'project-2' })
    render(<TicketCreateModal open onOpenChange={() => {}} projectId="" isPinnedMode />)
    expect(getSelect().value).toBe('project-2')
  })

  it('prefers the project selected in the sidebar over the last created one', () => {
    useProjectStore.setState({ selectedProjectId: 'project-1' })
    useKanbanStore.setState({ pinnedBoardLastCreateProjectId: 'project-2' })
    render(<TicketCreateModal open onOpenChange={() => {}} projectId="" isPinnedMode />)
    expect(getSelect().value).toBe('project-1')
  })

  it('follows the sidebar selection each time the modal opens', () => {
    useProjectStore.setState({ selectedProjectId: 'project-2' })
    const { rerender } = render(
      <TicketCreateModal open onOpenChange={() => {}} projectId="" isPinnedMode />
    )
    expect(getSelect().value).toBe('project-2')

    rerender(<TicketCreateModal open={false} onOpenChange={() => {}} projectId="" isPinnedMode />)
    act(() => useProjectStore.setState({ selectedProjectId: 'project-1' }))
    rerender(<TicketCreateModal open onOpenChange={() => {}} projectId="" isPinnedMode />)
    expect(getSelect().value).toBe('project-1')
  })

  it('ignores a sidebar project that is not pinned', () => {
    useProjectStore.setState({
      projects: [
        makeProject('project-1', 'Alpha'),
        makeProject('project-2', 'Beta'),
        makeProject('project-3', 'Gamma')
      ],
      selectedProjectId: 'project-3'
    })
    useKanbanStore.setState({ pinnedBoardLastCreateProjectId: 'project-2' })
    render(<TicketCreateModal open onOpenChange={() => {}} projectId="" isPinnedMode />)
    expect(getSelect().value).toBe('project-2')
  })

  it('reads a selected connection as the connection project it is an instance of', () => {
    // The project selected before the connection is not what the sidebar shows any more
    useProjectStore.setState({ selectedProjectId: 'project-1' })
    useConnectionStore.setState({
      connections: [makeConnection('connection-1', 'project-2')],
      selectedConnectionId: 'connection-1'
    })
    render(<TicketCreateModal open onOpenChange={() => {}} projectId="" isPinnedMode />)
    expect(getSelect().value).toBe('project-2')
  })

  it('has no sidebar project while a connection that is no project is selected', () => {
    useProjectStore.setState({ selectedProjectId: 'project-1' })
    useKanbanStore.setState({ pinnedBoardLastCreateProjectId: 'project-2' })
    useConnectionStore.setState({
      connections: [makeConnection('connection-1', null)],
      selectedConnectionId: 'connection-1'
    })
    render(<TicketCreateModal open onOpenChange={() => {}} projectId="" isPinnedMode />)
    expect(getSelect().value).toBe('project-2')
  })

  it('closes without asking when the default came from the sidebar', () => {
    useProjectStore.setState({ selectedProjectId: 'project-2' })
    const onOpenChange = vi.fn()
    render(<TicketCreateModal open onOpenChange={onOpenChange} projectId="" isPinnedMode />)

    fireEvent.click(screen.getByTestId('ticket-cancel-btn'))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('remembers the selected project after a successful create', async () => {
    const createTicket = vi.fn().mockResolvedValue({ id: 't1' })
    useKanbanStore.setState({ createTicket } as never)
    render(<TicketCreateModal open onOpenChange={() => {}} projectId="" isPinnedMode />)

    fireEvent.change(getSelect(), { target: { value: 'project-2' } })
    fireEvent.change(screen.getByTestId('ticket-title-input'), { target: { value: 'New' } })
    fireEvent.click(screen.getByTestId('ticket-create-btn'))

    await waitFor(() => expect(createTicket).toHaveBeenCalled())
    expect(createTicket.mock.calls[0][0]).toBe('project-2')
    expect(useKanbanStore.getState().pinnedBoardLastCreateProjectId).toBe('project-2')
  })
})
