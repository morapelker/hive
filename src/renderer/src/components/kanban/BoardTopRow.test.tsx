/**
 * The board's top row (BoardTopRow): which boards have it, and the project's name in its middle.
 * The pin button's own behaviour is in KanbanBoard.pin-to-board.test.tsx.
 */
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BoardTopRow } from '@/components/kanban/BoardTopRow'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { usePinnedStore } from '@/stores/usePinnedStore'
import { useProjectStore } from '@/stores/useProjectStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'

type RowProps = Parameters<typeof BoardTopRow>[0]

const renderRow = (props: RowProps = { projectId: 'project-1' }): ReturnType<typeof render> =>
  render(
    <TooltipProvider>
      <BoardTopRow {...props} />
    </TooltipProvider>
  )

const row = (): HTMLElement => screen.getByTestId('board-top-row')
const queryRow = (): HTMLElement | null => screen.queryByTestId('board-top-row')
const pinButton = (): HTMLElement => screen.getByTestId('board-pin-button')
const projectName = (): HTMLElement => screen.getByTestId('board-project-name')
const queryProjectName = (): HTMLElement | null => screen.queryByTestId('board-project-name')

/**
 * Puts the board's project in the project list: only then is its board one with a name and a
 * pin button.
 */
const listProject = (id = 'project-1', kind?: 'git' | 'connection', name = id): void => {
  act(() => {
    useProjectStore.setState({ projects: [{ id, name, ...(kind ? { kind } : {}) }] as never })
  })
}

/** The project list of the pinned board's tests: two git projects and a connection project. */
const listPinnedProjects = (): void => {
  act(() => {
    useProjectStore.setState({
      projects: [
        { id: 'project-1', name: 'Checkout' },
        { id: 'project-2', name: 'Payments' },
        { id: 'stack', name: 'Stack', kind: 'connection' }
      ] as never
    })
    useWorktreeStore.setState({
      worktreesByProject: new Map([
        ['project-1', [{ id: 'wt-1', project_id: 'project-1' }]],
        ['project-2', [{ id: 'wt-2', project_id: 'project-2' }]]
      ]) as never
    })
    useConnectionStore.setState({
      connections: [
        { id: 'instance-1', name: 'golden', saved_project_id: 'stack', members: [] },
        { id: 'ad-hoc-1', name: 'poodle', saved_project_id: null, members: [] }
      ] as never
    })
  })
}

/** What the right sidebar shows: a worktree, a connection, or nothing. */
const selectForSidebar = (selection: { worktreeId?: string; connectionId?: string }): void => {
  act(() => {
    useWorktreeStore.setState({ selectedWorktreeId: selection.worktreeId ?? null })
    useConnectionStore.setState({ selectedConnectionId: selection.connectionId ?? null })
  })
}

const renderPinnedRow = (): ReturnType<typeof render> =>
  renderRow({ isPinnedMode: true, pinnedProjectCount: 2 })

beforeEach(() => {
  useProjectStore.setState({ projects: [] })
  usePinnedStore.setState({ pinnedProjectIds: new Set(), loaded: true })
})

afterEach(() => {
  cleanup()
  useProjectStore.setState({ projects: [] })
  usePinnedStore.setState({ pinnedProjectIds: new Set(), loaded: false })
  useWorktreeStore.setState({ worktreesByProject: new Map(), selectedWorktreeId: null })
  useConnectionStore.setState({ connections: [], selectedConnectionId: null })
})

describe('which boards have the row', () => {
  it('a project’s board has the row for its name and its pin button alone', () => {
    listProject()
    renderRow()

    expect(row()).toContainElement(projectName())
    expect(screen.getByTestId('board-row-start')).toBeEmptyDOMElement()
    const end = screen.getByTestId('board-row-end')
    expect(row().lastElementChild).toBe(end)
    expect(end).toHaveClass('justify-end')
    expect(end.children).toHaveLength(1)
    expect(end).toContainElement(pinButton())
    expect(pinButton()).toHaveClass('shrink-0')
  })

  it('the pinned board has it for its label', () => {
    renderRow({ isPinnedMode: true, pinnedProjectCount: 2 })
    expect(row()).toContainElement(screen.getByRole('heading', { name: 'Pinned Projects (2)' }))
  })

  it('the board of a connection that was not saved as a project has none', () => {
    listProject()
    renderRow({ connectionId: 'connection-1' })
    expect(queryRow()).toBeNull()
  })

  it('a board whose project is not in the list has none', () => {
    renderRow({ projectId: 'gone' })
    expect(queryRow()).toBeNull()
  })
})

describe('the project’s name', () => {
  it('is on a project’s board, as a heading', () => {
    listProject('project-1', undefined, 'Hive')
    renderRow()
    expect(row()).toContainElement(projectName())
    expect(projectName()).toBe(screen.getByRole('heading', { name: 'Hive' }))
  })

  it('is on a connection project’s board', () => {
    listProject('stack', 'connection', 'Stack')
    renderRow({ projectId: 'stack' })
    expect(projectName()).toHaveTextContent('Stack')
  })

  it('is not the pinned board’s own: with nothing in the right sidebar it keeps its label alone', () => {
    listProject()
    // MainPane gives the pinned board no project; with one the board is still the pinned one
    for (const props of [{}, { projectId: 'project-1' }]) {
      const { unmount } = renderRow({ ...props, isPinnedMode: true, pinnedProjectCount: 1 })
      expect(queryProjectName()).toBeNull()
      expect(screen.queryByTestId('board-row-end')).toBeNull()
      expect(screen.getAllByRole('heading')).toEqual([
        screen.getByRole('heading', { name: 'Pinned Projects (1)' })
      ])
      unmount()
    }
  })

  it('sits in the middle: after the left part, before the pin button', () => {
    listProject()
    renderRow()

    const start = screen.getByTestId('board-row-start')
    const end = screen.getByTestId('board-row-end')
    expect([...row().children]).toEqual([start, projectName(), end])
    expect(end).toContainElement(pinButton())
  })

  it('is centred in the row: the two sides share what it leaves, half each', () => {
    listProject()
    renderRow()
    for (const side of ['board-row-start', 'board-row-end']) {
      expect(screen.getByTestId(side)).toHaveClass('flex-1', 'basis-0')
      // Neither side gives up the room of its own controls to keep the name centred
      expect(screen.getByTestId(side)).not.toHaveClass('min-w-0')
    }
  })

  it('is cut short, on one line, before it runs into its neighbours; a hover gives all of it', () => {
    listProject('project-1', undefined, 'A very long project name')
    renderRow()
    expect(projectName()).toHaveClass('min-w-0', 'truncate')
    expect(projectName()).toHaveAttribute('title', 'A very long project name')
  })

  it('follows a rename', () => {
    listProject('project-1', undefined, 'Before')
    renderRow()
    expect(projectName()).toHaveTextContent('Before')
    listProject('project-1', undefined, 'After')
    expect(projectName()).toHaveTextContent('After')
    expect(projectName()).toHaveAttribute('title', 'After')
  })

  it('is not a stop for the keyboard', () => {
    listProject()
    renderRow()
    expect(projectName()).not.toHaveAttribute('tabindex')
    expect(projectName().querySelector('button, [tabindex]')).toBeNull()
  })
})

describe('the pinned board’s name: the project the right sidebar shows', () => {
  it('is the project of the selected worktree, as a heading beside the board’s label', () => {
    listPinnedProjects()
    selectForSidebar({ worktreeId: 'wt-2' })
    renderPinnedRow()
    expect(projectName()).toBe(screen.getByRole('heading', { name: 'Payments' }))
    expect(projectName()).toHaveAttribute('title', 'Payments')
    expect(screen.getByRole('heading', { name: 'Pinned Projects (2)' })).toBeInTheDocument()
  })

  it('follows the selection: another ticket’s worktree, then none', () => {
    listPinnedProjects()
    selectForSidebar({ worktreeId: 'wt-1' })
    renderPinnedRow()
    expect(projectName()).toHaveTextContent('Checkout')

    selectForSidebar({ worktreeId: 'wt-2' })
    expect(projectName()).toHaveTextContent('Payments')

    selectForSidebar({})
    expect(queryProjectName()).toBeNull()
  })

  it('is the worktree’s project, whatever project the sidebar on the left has selected', () => {
    listPinnedProjects()
    act(() => useProjectStore.setState({ selectedProjectId: 'project-1' }))
    selectForSidebar({ worktreeId: 'wt-2' })
    renderPinnedRow()
    expect(projectName()).toHaveTextContent('Payments')
    act(() => useProjectStore.setState({ selectedProjectId: null }))
  })

  it('is the connection project of a selected instance', () => {
    listPinnedProjects()
    selectForSidebar({ connectionId: 'instance-1' })
    renderPinnedRow()
    expect(projectName()).toHaveTextContent('Stack')
  })

  it('is not there for a connection that was not saved as a project', () => {
    listPinnedProjects()
    selectForSidebar({ connectionId: 'ad-hoc-1' })
    renderPinnedRow()
    expect(row()).toBeInTheDocument()
    expect(queryProjectName()).toBeNull()
  })

  it('goes by the worktree when both are selected, as the right sidebar does', () => {
    listPinnedProjects()
    selectForSidebar({ worktreeId: 'wt-1', connectionId: 'instance-1' })
    renderPinnedRow()
    expect(projectName()).toHaveTextContent('Checkout')
  })

  it('is not there for a worktree or a project the lists no longer have', () => {
    listPinnedProjects()
    selectForSidebar({ worktreeId: 'gone' })
    const { unmount } = renderPinnedRow()
    expect(queryProjectName()).toBeNull()
    unmount()

    selectForSidebar({ worktreeId: 'wt-1' })
    act(() => useProjectStore.setState({ projects: [] }))
    renderPinnedRow()
    expect(queryProjectName()).toBeNull()
  })

  it('follows a rename', () => {
    listPinnedProjects()
    selectForSidebar({ worktreeId: 'wt-1' })
    renderPinnedRow()
    act(() =>
      useProjectStore.setState({ projects: [{ id: 'project-1', name: 'Renamed' }] as never })
    )
    expect(projectName()).toHaveTextContent('Renamed')
    expect(projectName()).toHaveAttribute('title', 'Renamed')
  })

  it('sits in the middle, with an empty half at the right and no pin button', () => {
    listPinnedProjects()
    selectForSidebar({ worktreeId: 'wt-1' })
    renderPinnedRow()

    const start = screen.getByTestId('board-row-start')
    const end = screen.getByTestId('board-row-end')
    expect([...row().children]).toEqual([start, projectName(), end])
    expect(start).toContainElement(screen.getByRole('heading', { name: 'Pinned Projects (2)' }))
    for (const side of [start, end]) expect(side).toHaveClass('flex-1', 'basis-0')
    expect(end).toBeEmptyDOMElement()
    expect(screen.queryByTestId('board-pin-button')).toBeNull()
    expect(projectName()).toHaveClass('min-w-0', 'truncate')
  })

  it('is the pinned board’s alone: a project’s board names its own project', () => {
    listPinnedProjects()
    selectForSidebar({ worktreeId: 'wt-2' })
    const { unmount } = renderRow({ projectId: 'project-1' })
    expect(projectName()).toHaveTextContent('Checkout')
    expect(screen.getByTestId('board-row-end')).toContainElement(pinButton())
    unmount()

    // A connection that was not saved as a project still has no name on its own board
    renderRow({ connectionId: 'ad-hoc-1' })
    expect(queryProjectName()).toBeNull()
  })
})
