// The optional sidebar extras (Settings → General): the Agents row, the activity filter and the
// reveal button. All off by default; turning one off undoes what it was doing.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, act } from '@testing-library/react'

vi.mock('@/components/projects', () => ({
  ProjectList: () => <div data-testid="project-list" />,
  AddProjectButton: () => null,
  SortProjectsButton: () => null,
  ActivityFilterButton: () => <button data-testid="activity-filter-button" />,
  RevealWorkspaceButton: () => <button data-testid="reveal-workspace-button" />,
  FilterChips: () => null
}))
vi.mock('@/components/projects/ProjectFilter', () => ({
  ProjectFilter: () => <input data-testid="project-filter-input" />
}))
vi.mock('@/components/connections', () => ({
  ConnectionList: () => null,
  ConnectionsButton: () => null
}))
vi.mock('@/components/spaces', () => ({ SpacesTabBar: () => null }))
vi.mock('./UsageIndicator', () => ({ UsageIndicator: () => null }))
vi.mock('./UpdatePill', () => ({ UpdatePill: () => null }))
vi.mock('./PinnedList', () => ({ PinnedList: () => null }))
vi.mock('./RecentList', () => ({ RecentList: () => null }))
vi.mock('./ResizeHandle', () => ({ ResizeHandle: () => null }))
vi.mock('@/api/db-api', () => ({
  dbApi: {
    setting: { get: vi.fn().mockResolvedValue(null), set: vi.fn().mockResolvedValue(undefined) }
  }
}))

import { LeftSidebar } from './LeftSidebar'
import { useLayoutStore } from '@/stores/useLayoutStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useAppViewStore } from '@/stores/useAppViewStore'
import { useFilterStore } from '@/stores/useFilterStore'

const extras = (on: boolean): void => {
  useSettingsStore.setState({
    showAgentsBoard: on,
    showActivityFilter: on,
    showRevealWorkspace: on,
    showAutomations: on
  })
}

describe('LeftSidebar optional extras', () => {
  beforeEach(() => {
    cleanup()
    useLayoutStore.setState({ leftSidebarCollapsed: false })
    useAppViewStore.setState({ activeAppView: null })
    useFilterStore.getState().clearActivityStates()
    extras(false)
  })

  it('shows none of them by default', () => {
    render(<LeftSidebar />)
    expect(screen.queryByTestId('sidebar-nav-agents')).toBeNull()
    expect(screen.queryByTestId('sidebar-nav-automations')).toBeNull()
    expect(screen.queryByTestId('activity-filter-button')).toBeNull()
    expect(screen.queryByTestId('reveal-workspace-button')).toBeNull()
  })

  it('shows each one once its setting is on', () => {
    extras(true)
    render(<LeftSidebar />)
    expect(screen.getByTestId('sidebar-nav-agents')).toBeTruthy()
    expect(screen.getByTestId('sidebar-nav-automations')).toBeTruthy()
    expect(screen.getByTestId('activity-filter-button')).toBeTruthy()
    expect(screen.getByTestId('reveal-workspace-button')).toBeTruthy()
  })

  it('closes the Agents board and clears the filter when they are turned off', () => {
    extras(true)
    render(<LeftSidebar />)
    act(() => {
      useAppViewStore.getState().openAppView('agents')
      useFilterStore.getState().toggleActivityState('running' as never)
    })
    act(() => extras(false))
    expect(useAppViewStore.getState().activeAppView).toBeNull()
    expect(useFilterStore.getState().activeActivityStates).toEqual([])
  })

  it('closes the Automations page when Automations is turned off', () => {
    extras(true)
    render(<LeftSidebar />)
    act(() => useAppViewStore.getState().openAppView('automations'))
    act(() => useSettingsStore.setState({ showAutomations: false }))
    expect(useAppViewStore.getState().activeAppView).toBeNull()
  })
})
