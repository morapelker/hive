// With the "View activity" filter on, a saved connection project lists only the instances that
// match it, not every sibling of the one that kept the project visible.

import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConnectionInstanceList } from './ConnectionInstanceList'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useFilterStore } from '@/stores/useFilterStore'
import { useWorktreeStatusStore } from '@/stores/useWorktreeStatusStore'

vi.mock('@/components/connections/ConnectionItem', () => ({
  ConnectionItem: ({ connection }: { connection: { id: string } }) => (
    <div data-testid={`connection-card-${connection.id}`} />
  )
}))

const realStatus = useWorktreeStatusStore.getState().getConnectionStatus

afterEach(() => {
  cleanup()
  useFilterStore.getState().clearAll()
  useWorktreeStatusStore.setState({ getConnectionStatus: realStatus } as never)
  useConnectionStore.setState({ connections: [] })
})

describe('ConnectionInstanceList and the activity filter', () => {
  it('shows only the matching instances while a filter is on', () => {
    useConnectionStore.setState({
      connections: [
        { id: 'busy', saved_project_id: 'p', members: [] },
        { id: 'idle', saved_project_id: 'p', members: [] }
      ] as never
    })
    useWorktreeStatusStore.setState({
      getConnectionStatus: (id: string) => (id === 'busy' ? 'working' : null)
    } as never)

    render(<ConnectionInstanceList projectId="p" />)
    expect(screen.getByTestId('connection-card-idle')).toBeInTheDocument()

    act(() => useFilterStore.getState().toggleActivityState('running'))
    expect(screen.getByTestId('connection-card-busy')).toBeInTheDocument()
    expect(screen.queryByTestId('connection-card-idle')).not.toBeInTheDocument()

    act(() => useFilterStore.getState().clearActivityStates())
    expect(screen.getByTestId('connection-card-idle')).toBeInTheDocument()
  })
})
