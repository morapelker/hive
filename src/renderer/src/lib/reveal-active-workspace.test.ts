import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { revealActiveWorkspace, useRevealRequestStore } from './reveal-active-workspace'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useLayoutStore } from '@/stores/useLayoutStore'
import { useSpaceStore } from '@/stores/useSpaceStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'

const card = (testId: string): HTMLElement => {
  const el = document.createElement('div')
  el.setAttribute('data-testid', testId)
  el.scrollIntoView = () => undefined
  document.body.appendChild(el)
  return el
}

describe('reveal active workspace', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    useLayoutStore.setState({ leftSidebarCollapsed: false })
    useSpaceStore.setState({ activeSpaceId: null, projectSpaceMap: {} })
    useConnectionStore.setState({ selectedConnectionId: null, connections: [] })
    useRevealRequestStore.setState({ connectionId: null })
  })
  afterEach(() => {
    useWorktreeStore.setState({ selectedWorktreeId: null })
  })

  it('shows all projects when the active space does not list the workspace', async () => {
    useWorktreeStore.setState({
      selectedWorktreeId: 'w1',
      worktreesByProject: new Map([['p1', [{ id: 'w1' }]]]) as never
    })
    useSpaceStore.setState({ activeSpaceId: 's2', projectSpaceMap: { p1: ['s1'] } })
    card('worktree-item-w1')
    expect(await revealActiveWorkspace()).toBe(true)
    expect(useSpaceStore.getState().activeSpaceId).toBeNull()
  })

  it('keeps the space when it lists the workspace', async () => {
    useWorktreeStore.setState({
      selectedWorktreeId: 'w1',
      worktreesByProject: new Map([['p1', [{ id: 'w1' }]]]) as never
    })
    useSpaceStore.setState({ activeSpaceId: 's1', projectSpaceMap: { p1: ['s1'] } })
    card('worktree-item-w1')
    expect(await revealActiveWorkspace()).toBe(true)
    expect(useSpaceStore.getState().activeSpaceId).toBe('s1')
  })

  it('asks the Connections section to expand for an ad-hoc connection', async () => {
    useWorktreeStore.setState({ selectedWorktreeId: null })
    useConnectionStore.setState({
      selectedConnectionId: 'c1',
      connections: [{ id: 'c1', saved_project_id: null, members: [{ project_id: 'p1' }] }] as never
    })
    let requested: string | null = null
    // As the section does: once asked, it expands and the card appears.
    const stop = useRevealRequestStore.subscribe((state) => {
      if (state.connectionId && !requested) {
        requested = state.connectionId
        card('connection-item-c1')
      }
    })
    expect(await revealActiveWorkspace()).toBe(true)
    stop()
    expect(requested).toBe('c1')
    expect(useRevealRequestStore.getState().connectionId).toBeNull()
  })
})
