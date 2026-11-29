// An activity filter that hides every project is not an empty space: the list says the filter
// matched nothing and offers a one-click way out.

import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setRendererRpcClient } from '@/api/rpc-client'
import { ProjectList } from './ProjectList'
import { useProjectStore } from '@/stores/useProjectStore'
import { useDataProjectStore } from '@/stores/useDataProjectStore'
import { useSpaceStore } from '@/stores/useSpaceStore'
import { useFilterStore } from '@/stores/useFilterStore'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useWorktreeStatusStore } from '@/stores/useWorktreeStatusStore'
import { sampleGitProject } from '@/components/data-projects/data-project.sample'

vi.mock('./ProjectItem', () => ({
  ProjectItem: ({ project }: { project: { id: string; name: string } }) => (
    <div data-testid={`project-item-${project.id}`}>{project.name}</div>
  )
}))

vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }
}))

beforeEach(() => {
  useDataProjectStore.getState().reset()
  useFilterStore.getState().clearAll()
  useSpaceStore.setState({ activeSpaceId: null, projectSpaceMap: {} })
  setRendererRpcClient({
    request: (async (method: string) => {
      switch (method) {
        case 'db.project.getAll':
          return [
            sampleGitProject('a', 0),
            sampleGitProject('b', 1),
            sampleGitProject('conn', 2, { kind: 'connection' })
          ]
        case 'dataProjects.list':
        case 'db.space.list':
        case 'db.space.getAllAssignments':
        case 'db.worktree.getAllActive':
          return []
        default:
          return undefined
      }
    }) as never,
    subscribe: () => () => {}
  })
})

afterEach(() => {
  cleanup()
  useFilterStore.getState().clearAll()
  useProjectStore.setState({ projects: [] })
})

describe('activity filter empty state', () => {
  it('says the filter matched nothing, not that the space is empty', async () => {
    useSpaceStore.setState({ activeSpaceId: 's1', projectSpaceMap: { a: ['s1'], b: ['s1'] } })
    render(<ProjectList onAddProject={vi.fn()} filterQuery="" />)
    await screen.findByTestId('project-item-a')

    act(() => useFilterStore.getState().toggleActivityState('running'))

    await waitFor(() =>
      expect(screen.getByTestId('no-matching-projects')).toHaveTextContent(
        'No worktrees match this filter.'
      )
    )
    expect(screen.queryByText('No projects in this space.')).not.toBeInTheDocument()
    expect(screen.queryByTestId('project-item-a')).not.toBeInTheDocument()
  })

  it('Clear filter brings the projects back', async () => {
    render(<ProjectList onAddProject={vi.fn()} filterQuery="" />)
    await screen.findByTestId('project-item-a')
    act(() => useFilterStore.getState().toggleActivityState('done'))
    fireEvent.click(await screen.findByTestId('clear-activity-filter'))

    expect(useFilterStore.getState().activeActivityStates).toEqual([])
    expect(await screen.findByTestId('project-item-a')).toBeInTheDocument()
    expect(screen.queryByTestId('no-matching-projects')).not.toBeInTheDocument()
  })

  it('keeps the plain message when a text query is what matched nothing', async () => {
    render(<ProjectList onAddProject={vi.fn()} filterQuery="zzz-nothing" />)
    expect(await screen.findByTestId('no-matching-projects')).toHaveTextContent(
      'No matching projects'
    )
    expect(screen.queryByTestId('clear-activity-filter')).not.toBeInTheDocument()
  })
})

describe('activity filter and saved connection projects', () => {
  it('keeps a connection project whose connection matches, and hides the others', async () => {
    useConnectionStore.setState({
      connections: [{ id: 'c1', saved_project_id: 'conn', members: [] }] as never
    })
    const real = useWorktreeStatusStore.getState().getConnectionStatus
    useWorktreeStatusStore.setState({
      getConnectionStatus: (id: string) => (id === 'c1' ? 'working' : null)
    } as never)
    try {
      render(<ProjectList onAddProject={vi.fn()} filterQuery="" />)
      await screen.findByTestId('project-item-conn')
      act(() => useFilterStore.getState().toggleActivityState('running'))
      await waitFor(() => expect(screen.queryByTestId('project-item-a')).not.toBeInTheDocument())
      expect(screen.getByTestId('project-item-conn')).toBeInTheDocument()
    } finally {
      useWorktreeStatusStore.setState({ getConnectionStatus: real } as never)
      useConnectionStore.setState({ connections: [] })
    }
  })
})
