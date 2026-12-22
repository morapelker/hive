import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const mockUpdateSetting = vi.fn()
let mockSettingsState: Record<string, unknown> = {}

vi.mock('@/stores/useSettingsStore', () => ({
  useSettingsStore: Object.assign(
    (selector?: (s: unknown) => unknown) => {
      return selector ? selector(mockSettingsState) : mockSettingsState
    },
    {
      getState: () => mockSettingsState
    }
  )
}))

vi.mock('@/stores/useThemeStore', () => ({
  useThemeStore: () => ({ setTheme: vi.fn() })
}))

vi.mock('@/stores/useShortcutStore', () => ({
  useShortcutStore: () => ({ resetToDefaults: vi.fn() })
}))

vi.mock('@/lib/themes', () => ({
  DEFAULT_THEME_ID: 'default'
}))

vi.mock('@/lib/toast', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn()
  }
}))

function baseState(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    autoStartSession: true,
    autoPullBeforeWorktree: true,
    boardMode: 'sticky-tab',
    followUpTriggerColumn: 'done',
    autoPinOnBoardPrompt: 'off',
    automaticallyCreateTicket: false,
    showMergedColumn: false,
    vimModeEnabled: false,
    keepAwakeEnabled: false,
    mergeConflictMode: 'always-ask',
    tipsEnabled: true,
    warnBeforeQuitting: true,
    breedType: 'dogs',
    showModelIcons: false,
    ticketKeyDisplay: 'always',
    effortBorderDisplay: 'all',
    showModelProvider: false,
    usageIndicatorMode: 'current-agent',
    usageIndicatorProviders: [],
    defaultAgentSdk: 'opencode',
    availableAgentSdks: null,
    stripAtMentions: true,
    updateSetting: mockUpdateSetting,
    resetToDefaults: vi.fn(),
    ...overrides
  }
}

describe('SettingsGeneral › After a pull', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSettingsState = baseState()
  })

  const renderSettings = async (): Promise<void> => {
    const { SettingsGeneral } = await import('@/components/settings/SettingsGeneral')
    render(<SettingsGeneral />)
  }

  const checked = (): Record<string, string | null> => ({
    off: screen.getByTestId('pulled-changes-display-off').getAttribute('aria-checked'),
    autoHide: screen.getByTestId('pulled-changes-display-auto-hide').getAttribute('aria-checked'),
    keep: screen.getByTestId('pulled-changes-display-keep').getAttribute('aria-checked')
  })

  it('offers the toast alone, the list for ten seconds, or the list until dismissed', async () => {
    mockSettingsState = baseState({ pulledChangesDisplay: 'keep' })
    await renderSettings()

    expect(screen.getByTestId('pulled-changes-display')).toHaveAttribute('role', 'radiogroup')
    expect(screen.getByTestId('pulled-changes-display-off')).toHaveTextContent('Toast only')
    expect(screen.getByTestId('pulled-changes-display-auto-hide')).toHaveTextContent(
      'List for 10 seconds'
    )
    expect(screen.getByTestId('pulled-changes-display-keep')).toHaveTextContent(
      'List until dismissed'
    )
    expect(checked()).toEqual({ off: 'false', autoHide: 'false', keep: 'true' })
  })

  it('selects the list for ten seconds when nothing is stored yet', async () => {
    mockSettingsState = baseState({ pulledChangesDisplay: undefined })
    await renderSettings()

    expect(checked()).toEqual({ off: 'false', autoHide: 'true', keep: 'false' })
  })

  it('reflects the toast alone when that is stored', async () => {
    mockSettingsState = baseState({ pulledChangesDisplay: 'off' })
    await renderSettings()

    expect(checked()).toEqual({ off: 'true', autoHide: 'false', keep: 'false' })
  })

  it('writes the chosen mode to the settings store', async () => {
    await renderSettings()

    await userEvent.click(screen.getByTestId('pulled-changes-display-off'))
    expect(mockUpdateSetting).toHaveBeenCalledWith('pulledChangesDisplay', 'off')

    await userEvent.click(screen.getByTestId('pulled-changes-display-keep'))
    expect(mockUpdateSetting).toHaveBeenCalledWith('pulledChangesDisplay', 'keep')

    await userEvent.click(screen.getByTestId('pulled-changes-display-auto-hide'))
    expect(mockUpdateSetting).toHaveBeenCalledWith('pulledChangesDisplay', 'auto-hide')
  })
})
