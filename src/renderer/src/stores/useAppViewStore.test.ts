import { beforeEach, describe, expect, it } from 'vitest'
import { useAppViewStore } from './useAppViewStore'

describe('useAppViewStore', () => {
  beforeEach(() => {
    useAppViewStore.setState({ activeAppView: null })
  })

  it('opens a view', () => {
    useAppViewStore.getState().openAppView('agents')
    expect(useAppViewStore.getState().activeAppView).toBe('agents')
  })

  it('toggles the active view off and on', () => {
    const { toggleAppView } = useAppViewStore.getState()
    toggleAppView('agents')
    expect(useAppViewStore.getState().activeAppView).toBe('agents')
    toggleAppView('agents')
    expect(useAppViewStore.getState().activeAppView).toBeNull()
    toggleAppView('agents')
    expect(useAppViewStore.getState().activeAppView).toBe('agents')
  })

  it('closeAppView is idempotent', () => {
    useAppViewStore.getState().closeAppView()
    expect(useAppViewStore.getState().activeAppView).toBeNull()
  })
})
