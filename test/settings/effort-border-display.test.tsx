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

describe('SettingsGeneral › Effort border', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSettingsState = baseState()
  })

  const renderSettings = async (): Promise<void> => {
    const { SettingsGeneral } = await import('@/components/settings/SettingsGeneral')
    render(<SettingsGeneral />)
  }

  const checked = (): Record<string, string | null> => ({
    none: screen.getByTestId('effort-border-display-none').getAttribute('aria-checked'),
    ultracode: screen.getByTestId('effort-border-display-ultracode').getAttribute('aria-checked'),
    all: screen.getByTestId('effort-border-display-all').getAttribute('aria-checked')
  })

  it('offers off / ultracode only / all effort levels and reflects the stored choice', async () => {
    mockSettingsState = baseState({ effortBorderDisplay: 'ultracode' })
    await renderSettings()

    expect(screen.getByTestId('effort-border-display-none')).toHaveTextContent('Off')
    expect(screen.getByTestId('effort-border-display-ultracode')).toHaveTextContent(
      'Ultracode only'
    )
    expect(screen.getByTestId('effort-border-display-all')).toHaveTextContent('All effort levels')
    expect(checked()).toEqual({ none: 'false', ultracode: 'true', all: 'false' })
  })

  it('selects all effort levels when nothing is stored yet', async () => {
    mockSettingsState = baseState({ effortBorderDisplay: undefined })
    await renderSettings()

    expect(checked()).toEqual({ none: 'false', ultracode: 'false', all: 'true' })
  })

  it('writes the chosen mode to the settings store', async () => {
    await renderSettings()

    await userEvent.click(screen.getByTestId('effort-border-display-none'))
    expect(mockUpdateSetting).toHaveBeenCalledWith('effortBorderDisplay', 'none')

    await userEvent.click(screen.getByTestId('effort-border-display-ultracode'))
    expect(mockUpdateSetting).toHaveBeenCalledWith('effortBorderDisplay', 'ultracode')

    await userEvent.click(screen.getByTestId('effort-border-display-all'))
    expect(mockUpdateSetting).toHaveBeenCalledWith('effortBorderDisplay', 'all')
  })

  it('shows a legend of every level in its colour for all effort levels', async () => {
    await renderSettings()

    const legend = screen.getByTestId('effort-border-legend')
    expect(Array.from(legend.children).map((pill) => pill.textContent)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
      'ultracode'
    ])
    expect(screen.getByTestId('effort-border-legend-low')).toHaveClass(
      'border-2',
      'border-gray-400'
    )
    expect(screen.getByTestId('effort-border-legend-medium')).toHaveClass('border-green-500')
    expect(screen.getByTestId('effort-border-legend-high')).toHaveClass('border-blue-500')
    expect(screen.getByTestId('effort-border-legend-xhigh')).toHaveClass('border-orange-500')
    expect(screen.getByTestId('effort-border-legend-max')).toHaveClass('border-pink-500')
    expect(screen.getByTestId('effort-border-legend-ultracode')).toHaveClass('border-violet-500')
  })

  it("draws the default model's effort without a border and marks it as the default", async () => {
    mockSettingsState = baseState({
      defaultAgentSdk: 'claude-code-cli',
      selectedModelByProvider: {
        'claude-code-cli': {
          providerID: 'anthropic',
          modelID: 'opus',
          agentSdk: 'claude-code-cli',
          variant: 'xhigh'
        }
      }
    })
    await renderSettings()

    const legend = screen.getByTestId('effort-border-legend')
    expect(Array.from(legend.children).map((pill) => pill.textContent)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh (default)',
      'max',
      'ultracode'
    ])
    const defaultPill = screen.getByTestId('effort-border-legend-xhigh')
    expect(defaultPill).not.toHaveClass('border-2')
    expect(defaultPill).not.toHaveClass('border-orange-500')
    expect(screen.getByTestId('effort-border-legend-high')).toHaveClass(
      'border-2',
      'border-blue-500'
    )
  })

  it('says a launch at the default effort keeps the plain border', async () => {
    await renderSettings()

    expect(
      screen.getByText(/launched at your default model's effort.*keeps the plain border/)
    ).toBeInTheDocument()
  })

  it('shows just the violet ultracode pill for ultracode only', async () => {
    mockSettingsState = baseState({ effortBorderDisplay: 'ultracode' })
    await renderSettings()

    const legend = screen.getByTestId('effort-border-legend')
    expect(legend.children).toHaveLength(1)
    expect(screen.getByTestId('effort-border-legend-ultracode')).toHaveClass(
      'border-2',
      'border-violet-500'
    )
  })

  it('hides the legend when the border is off', async () => {
    mockSettingsState = baseState({ effortBorderDisplay: 'none' })
    await renderSettings()

    expect(screen.queryByTestId('effort-border-legend')).toBeNull()
  })
})
