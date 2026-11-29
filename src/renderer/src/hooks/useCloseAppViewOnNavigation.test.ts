import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { toggleAppViewExclusive } from '@/lib/board-navigation'
import { useAppViewStore } from '@/stores/useAppViewStore'
import { useKanbanStore } from '@/stores/useKanbanStore'
import { useSessionStore } from '@/stores/useSessionStore'
import { useCloseAppViewOnNavigation } from './useCloseAppViewOnNavigation'

describe('app views and the boards share the main pane', () => {
  beforeEach(() => {
    useAppViewStore.setState({ activeAppView: null })
    useKanbanStore.setState({ isBoardViewActive: false, isPinnedBoardActive: false })
  })

  it('opening an app view closes an active pinned board, and the view stays open', () => {
    useKanbanStore.setState({ isPinnedBoardActive: true })
    renderHook(() => useCloseAppViewOnNavigation())
    act(() => toggleAppViewExclusive('agents'))
    expect(useKanbanStore.getState().isPinnedBoardActive).toBe(false)
    expect(useAppViewStore.getState().activeAppView).toBe('agents')
  })

  it('opening a board closes the app view', () => {
    renderHook(() => useCloseAppViewOnNavigation())
    act(() => toggleAppViewExclusive('agents'))
    expect(useAppViewStore.getState().activeAppView).toBe('agents')
    act(() => useKanbanStore.setState({ isPinnedBoardActive: true }))
    expect(useAppViewStore.getState().activeAppView).toBeNull()
  })

  it('selecting a session closes the app view', () => {
    renderHook(() => useCloseAppViewOnNavigation())
    act(() => toggleAppViewExclusive('agents'))
    act(() => useSessionStore.setState({ activeSessionId: 'some-session' }))
    expect(useAppViewStore.getState().activeAppView).toBeNull()
  })

  it('toggling the open view again closes it without touching the boards', () => {
    act(() => toggleAppViewExclusive('agents'))
    useKanbanStore.setState({ isPinnedBoardActive: true })
    act(() => toggleAppViewExclusive('agents'))
    expect(useAppViewStore.getState().activeAppView).toBeNull()
    expect(useKanbanStore.getState().isPinnedBoardActive).toBe(true)
  })
})
