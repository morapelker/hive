// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electronMock = vi.hoisted(() => {
  const windows: Array<Record<string, unknown>> = []
  const BrowserWindow = vi.fn((options: Record<string, unknown>) => {
    const window = {
      options,
      isDestroyed: vi.fn(() => false),
      getPosition: vi.fn(() => [options.x ?? 0, options.y ?? 0]),
      getBounds: vi.fn(() => ({ width: options.width ?? 0, height: options.height ?? 0 })),
      setBounds: vi.fn(),
      setVisibleOnAllWorkspaces: vi.fn(),
      setAlwaysOnTop: vi.fn(),
      setFullScreenable: vi.fn(),
      setIgnoreMouseEvents: vi.fn(),
      on: vi.fn(),
      loadFile: vi.fn(),
      loadURL: vi.fn(),
      showInactive: vi.fn(),
      destroy: vi.fn()
    }
    windows.push(window)
    return window
  })
  Object.assign(BrowserWindow, {
    getAllWindows: vi.fn(() => windows)
  })

  return {
    windows,
    BrowserWindow,
    app: {
      getPath: vi.fn(() => '/tmp/hive-pet-window-test'),
      setActivationPolicy: vi.fn(),
      dock: {
        show: vi.fn().mockResolvedValue(undefined)
      }
    }
  }
})

const backendManagerMock = vi.hoisted(() => ({
  publishDesktopBackendEvent: vi.fn()
}))

vi.mock('electron', () => ({
  app: electronMock.app,
  BrowserWindow: electronMock.BrowserWindow,
  screen: {
    getAllDisplays: vi.fn(() => [{ workArea: { x: 0, y: 0, width: 1440, height: 900 } }]),
    getDisplayNearestPoint: vi.fn(() => ({
      workArea: { x: 0, y: 0, width: 1440, height: 900 }
    })),
    getPrimaryDisplay: vi.fn(() => ({
      workArea: { x: 0, y: 0, width: 1440, height: 900 }
    }))
  }
}))

vi.mock('@electron-toolkit/utils', () => ({
  is: { dev: false }
}))

vi.mock('../../src/main/db', () => ({
  getDatabase: vi.fn()
}))

vi.mock('../../src/main/desktop/backend-event-publisher', () => ({
  publishDesktopBackendEvent: backendManagerMock.publishDesktopBackendEvent
}))

import {
  PET_JUMP_TO_WORKTREE_CHANNEL,
  PET_SETTINGS_UPDATED_CHANNEL,
  PET_STATUS_CHANNEL
} from '../../src/shared/pet-events'
import {
  beginPetPointerInteraction,
  configurePetWindow,
  createPetWindow,
  destroyPetWindow,
  endPetPointerInteraction,
  focusMainWindowFromPet,
  forwardStatusToPet,
  shouldSuppressMainWindowActivationFromPet,
  updatePetSettings
} from '../../src/main/services/pet-window'

describe('pet window activation suppression', () => {
  const originalPlatform = process.platform

  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    destroyPetWindow()
    endPetPointerInteraction()
    vi.runOnlyPendingTimers()
    vi.useRealTimers()
    configurePetWindow({ getMainWindow: () => null })
    Object.defineProperty(process, 'platform', { value: originalPlatform })
    electronMock.windows.length = 0
    electronMock.BrowserWindow.mockClear()
    electronMock.app.setActivationPolicy.mockClear()
    electronMock.app.dock.show.mockClear()
    backendManagerMock.publishDesktopBackendEvent.mockReset()
  })

  it('suppresses main-window activation during pet pointer interaction until the grace period ends', () => {
    expect(shouldSuppressMainWindowActivationFromPet()).toBe(false)

    beginPetPointerInteraction()
    expect(shouldSuppressMainWindowActivationFromPet()).toBe(true)

    endPetPointerInteraction()
    expect(shouldSuppressMainWindowActivationFromPet()).toBe(true)

    vi.advanceTimersByTime(249)
    expect(shouldSuppressMainWindowActivationFromPet()).toBe(true)

    vi.advanceTimersByTime(1)
    expect(shouldSuppressMainWindowActivationFromPet()).toBe(false)
  })

  it('ends the suppression with the pet window, whose page can no longer report the pointer up', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    createPetWindow()
    beginPetPointerInteraction()
    expect(shouldSuppressMainWindowActivationFromPet()).toBe(true)

    // A ctrl-click on the pet: pointerdown, then the context menu hides it before the pointer up.
    destroyPetWindow()

    expect(shouldSuppressMainWindowActivationFromPet()).toBe(false)
  })

  it('clears suppression when an explicit pet click focuses the main window', () => {
    const mainWindow = {
      isDestroyed: vi.fn(() => false),
      isMinimized: vi.fn(() => false),
      restore: vi.fn(),
      show: vi.fn(),
      focus: vi.fn()
    }

    configurePetWindow({ getMainWindow: () => mainWindow as never })

    beginPetPointerInteraction()
    expect(shouldSuppressMainWindowActivationFromPet()).toBe(true)

    focusMainWindowFromPet(null)

    expect(shouldSuppressMainWindowActivationFromPet()).toBe(false)
    expect(mainWindow.show).toHaveBeenCalledTimes(1)
    expect(mainWindow.focus).toHaveBeenCalledTimes(1)
  })

  it('publishes pet jump events through the backend event bus without renderer IPC', async () => {
    const mainWindow = {
      isDestroyed: vi.fn(() => false),
      isMinimized: vi.fn(() => false),
      restore: vi.fn(),
      show: vi.fn(),
      focus: vi.fn()
    }

    configurePetWindow({ getMainWindow: () => mainWindow as never })

    focusMainWindowFromPet('worktree-1')

    await vi.waitFor(() => {
      expect(backendManagerMock.publishDesktopBackendEvent).toHaveBeenCalledWith(
        PET_JUMP_TO_WORKTREE_CHANNEL,
        { worktreeId: 'worktree-1' }
      )
    })
  })

  it('publishes pet window status events through the backend event bus without renderer IPC', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    createPetWindow()
    const petWindow = electronMock.windows[0]
    const payload = {
      status: 'working' as const,
      sessionId: 'session-1',
      worktreeId: 'worktree-1'
    }

    forwardStatusToPet(payload)

    await vi.waitFor(() => {
      expect(backendManagerMock.publishDesktopBackendEvent).toHaveBeenCalledWith(
        PET_STATUS_CHANNEL,
        payload
      )
    })
  })

  it('publishes pet settings updates through the backend event bus without renderer IPC', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    createPetWindow()
    const petWindow = electronMock.windows[0]

    updatePetSettings({ enabled: true, size: 'L', opacity: 0.75 })

    const expectedSettings = {
      enabled: true,
      petId: 'bee',
      size: 'L',
      opacity: 0.75,
      animationSpeedEnabled: false,
      animationSpeed: 5,
      hasHatched: false
    }
    await vi.waitFor(() => {
      expect(backendManagerMock.publishDesktopBackendEvent).toHaveBeenCalledWith(
        PET_SETTINGS_UPDATED_CHANNEL,
        expectedSettings
      )
    })
  })

  it('creates the pet as a non-activating macOS panel', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })

    createPetWindow()

    expect(electronMock.BrowserWindow).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'panel',
        focusable: false,
        alwaysOnTop: true,
        skipTaskbar: true
      })
    )
  })

  it('widens the panel for a pet whose run extends past the box, keeping its right edge put', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    updatePetSettings({ petId: 'bella', size: 'M' })

    createPetWindow()

    // Bella's flame stage is 352 x 256 cells: 96 px tall is 132 px wide, plus the window padding.
    expect(electronMock.BrowserWindow).toHaveBeenCalledWith(
      expect.objectContaining({ width: 180, height: 144 })
    )

    updatePetSettings({ size: 'L' })
    expect(electronMock.windows[0].setBounds).toHaveBeenLastCalledWith(
      expect.objectContaining({ width: 224, height: 176 })
    )

    updatePetSettings({ petId: 'german-shepherd' })
    expect(electronMock.windows[0].setBounds).toHaveBeenLastCalledWith(
      expect.objectContaining({ width: 176, height: 176 })
    )

    // Milla's pool at 10 sessions stays inside her 256 px cell, so her window is square.
    updatePetSettings({ petId: 'bella' })
    updatePetSettings({ petId: 'milla' })
    expect(electronMock.windows[0].setBounds).toHaveBeenLastCalledWith(
      expect.objectContaining({ width: 176, height: 176 })
    )

    updatePetSettings({ petId: 'bee', size: 'M' })
  })

  it('does not create a pet window when configured for headless mode', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    configurePetWindow({ getMainWindow: () => null, headless: true })

    const window = createPetWindow()

    expect(window).toBeNull()
    expect(electronMock.BrowserWindow).not.toHaveBeenCalled()
    expect(electronMock.app.setActivationPolicy).not.toHaveBeenCalled()
    expect(electronMock.app.dock.show).not.toHaveBeenCalled()
  })
})
