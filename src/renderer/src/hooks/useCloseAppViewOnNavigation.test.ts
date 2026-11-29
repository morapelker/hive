import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { toggleAppViewExclusive } from '@/lib/board-navigation'
import { useAppViewStore } from '@/stores/useAppViewStore'
import { useKanbanStore } from '@/stores/useKanbanStore'
import { useSessionStore } from '@/stores/useSessionStore'
import { useFileViewerStore } from '@/stores/useFileViewerStore'
import { registerDataProjectLeaveGuard } from '@/stores/store-coordination'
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

  it('opening a file or a diff closes the app view', () => {
    renderHook(() => useCloseAppViewOnNavigation())
    act(() => toggleAppViewExclusive('agents'))
    act(() => useFileViewerStore.setState({ activeFilePath: '/repo/a/README.md' }))
    expect(useAppViewStore.getState().activeAppView).toBeNull()
    act(() => useFileViewerStore.setState({ activeFilePath: null }))
  })

  it('opening Agents over a data project with staged edits asks first', () => {
    let pending: (() => void) | null = null
    registerDataProjectLeaveGuard((proceed) => {
      pending = proceed
      return true
    })
    try {
      act(() => toggleAppViewExclusive('agents'))
      // Nothing changes until the user answers.
      expect(useAppViewStore.getState().activeAppView).toBeNull()
      act(() => pending?.())
      expect(useAppViewStore.getState().activeAppView).toBe('agents')
    } finally {
      registerDataProjectLeaveGuard(() => false)
    }
  })
})

describe('showing the file that is already active', () => {
  it('closes the app view even though nothing in the file viewer changes', () => {
    const files = useFileViewerStore.getState()
    files.openFile('/repo/a.ts', 'a.ts', 'w1')
    useAppViewStore.getState().openAppView('agents')

    useFileViewerStore.getState().setActiveFile('/repo/a.ts')
    expect(useAppViewStore.getState().activeAppView).toBeNull()

    useAppViewStore.getState().openAppView('agents')
    useFileViewerStore.getState().setActiveFile(null)
    expect(useAppViewStore.getState().activeAppView).toBe('agents')
    useFileViewerStore.getState().closeAllFiles()
    useAppViewStore.getState().closeAppView()
  })
})
