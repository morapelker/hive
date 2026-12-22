import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { AutoSwitchControls, ScheduleSwitchForm } from './ScheduleSwitchControls'
import { useAccountScheduleStore } from '@/stores/useAccountScheduleStore'
import { useUsageStore } from '@/stores/useUsageStore'
import type { UsageData } from '@shared/types/usage'

function makeUsage(fiveHour: number, sevenDay: number): UsageData {
  const futureReset = new Date(Date.now() + 3_600_000).toISOString()
  return {
    five_hour: { utilization: fiveHour, resets_at: futureReset },
    seven_day: { utilization: sevenDay, resets_at: futureReset }
  }
}

describe('AutoSwitchControls', () => {
  beforeEach(() => {
    useAccountScheduleStore.setState({
      schedules: {},
      autoSwitch: {},
      lastAutoSwitchThresholds: {}
    })
    useUsageStore.setState({ anthropicUsage: makeUsage(73, 10), openaiUsage: null })
  })

  afterEach(() => {
    cleanup()
  })

  it('arms auto-switch at the default 90% threshold when toggled on', async () => {
    const user = userEvent.setup()
    render(<AutoSwitchControls provider="anthropic" />)

    await user.click(screen.getByRole('switch'))

    const auto = useAccountScheduleStore.getState().autoSwitch.anthropic
    expect(auto).toBeDefined()
    expect(auto?.thresholdPercent).toBe(90)
  })

  it('disarms when toggled off', async () => {
    const user = userEvent.setup()
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)
    render(<AutoSwitchControls provider="anthropic" />)

    await user.click(screen.getByRole('switch'))

    expect(useAccountScheduleStore.getState().autoSwitch.anthropic).toBeUndefined()
  })

  it('warns that arming replaces a pending schedule, and does replace it', async () => {
    const user = userEvent.setup()
    useAccountScheduleStore.getState().scheduleByUsage('anthropic', 'acc-2', 'x@y.com', 95)
    render(<AutoSwitchControls provider="anthropic" />)

    expect(screen.getByText(/replaces the pending/i)).toBeTruthy()

    await user.click(screen.getByRole('switch'))

    const state = useAccountScheduleStore.getState()
    expect(state.schedules.anthropic).toBeUndefined()
    expect(state.autoSwitch.anthropic).toBeDefined()
  })

  it('updates the threshold via presets and marks the active one', async () => {
    const user = userEvent.setup()
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)
    render(<AutoSwitchControls provider="anthropic" />)

    await user.click(screen.getByRole('button', { name: /auto-switch at 95% usage/i }))

    expect(useAccountScheduleStore.getState().autoSwitch.anthropic?.thresholdPercent).toBe(95)
    expect(
      screen.getByRole('button', { name: /auto-switch at 95% usage/i }).getAttribute('aria-pressed')
    ).toBe('true')
    expect(
      screen.getByRole('button', { name: /auto-switch at 90% usage/i }).getAttribute('aria-pressed')
    ).toBe('false')
  })

  it('sets a custom threshold', async () => {
    const user = userEvent.setup()
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)
    render(<AutoSwitchControls provider="anthropic" />)

    await user.type(screen.getByLabelText(/custom auto-switch percent/i), '85')
    await user.click(screen.getByRole('button', { name: 'Set' }))

    expect(useAccountScheduleStore.getState().autoSwitch.anthropic?.thresholdPercent).toBe(85)
  })

  it('shows the live threshold and current usage while armed', () => {
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)
    render(<AutoSwitchControls provider="anthropic" />)

    expect(screen.getByText(/at 90% usage/i)).toBeTruthy()
    expect(screen.getByText(/now 73%/i)).toBeTruthy()
  })
})

describe('AutoSwitchControls split thresholds', () => {
  const armed = (): ReturnType<
    typeof useAccountScheduleStore.getState
  >['autoSwitch']['anthropic'] => useAccountScheduleStore.getState().autoSwitch.anthropic

  beforeEach(() => {
    useAccountScheduleStore.setState({
      schedules: {},
      autoSwitch: {},
      lastAutoSwitchThresholds: {}
    })
    useUsageStore.setState({ anthropicUsage: makeUsage(73, 10), openaiUsage: null })
  })

  afterEach(() => {
    cleanup()
  })

  it('shows one row that affects every window by default', () => {
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)
    render(<AutoSwitchControls provider="anthropic" />)

    expect(screen.getByTestId('auto-switch-threshold-row-all')).toBeTruthy()
    expect(screen.queryByTestId('auto-switch-threshold-row-weekly')).toBeNull()
    expect(screen.getByTestId('auto-switch-split-toggle').getAttribute('aria-expanded')).toBe(
      'false'
    )
  })

  it('expanding adds a weekly row, both starting at the shared threshold', async () => {
    const user = userEvent.setup()
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 95)
    render(<AutoSwitchControls provider="anthropic" />)

    await user.click(
      screen.getByRole('button', { name: /set separate 5-hour and weekly thresholds/i })
    )

    expect(armed()).toMatchObject({ thresholdPercent: 95, weeklyThresholdPercent: 95 })
    expect(screen.getByTestId('auto-switch-threshold-row-5-hour')).toBeTruthy()
    expect(screen.getByTestId('auto-switch-threshold-row-weekly')).toBeTruthy()
    expect(screen.queryByTestId('auto-switch-threshold-row-all')).toBeNull()
    expect(screen.getByTestId('auto-switch-split-toggle').getAttribute('aria-expanded')).toBe(
      'true'
    )
  })

  it('each row sets its own threshold and marks its own active preset', async () => {
    const user = userEvent.setup()
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 95, 95)
    render(<AutoSwitchControls provider="anthropic" />)

    await user.click(screen.getByRole('button', { name: /auto-switch at 97% weekly usage/i }))
    expect(armed()).toMatchObject({ thresholdPercent: 95, weeklyThresholdPercent: 97 })

    await user.click(screen.getByRole('button', { name: /auto-switch at 90% 5-hour usage/i }))
    expect(armed()).toMatchObject({ thresholdPercent: 90, weeklyThresholdPercent: 97 })

    const pressed = (name: RegExp): string | null =>
      screen.getByRole('button', { name }).getAttribute('aria-pressed')
    expect(pressed(/auto-switch at 90% 5-hour usage/i)).toBe('true')
    expect(pressed(/auto-switch at 97% 5-hour usage/i)).toBe('false')
    expect(pressed(/auto-switch at 97% weekly usage/i)).toBe('true')
    expect(pressed(/auto-switch at 90% weekly usage/i)).toBe('false')
  })

  it('each row takes its own custom threshold', async () => {
    const user = userEvent.setup()
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90, 97)
    render(<AutoSwitchControls provider="anthropic" />)

    await user.type(screen.getByLabelText(/custom weekly auto-switch percent/i), '99')
    await user.click(screen.getByRole('button', { name: /set weekly threshold/i }))
    expect(armed()).toMatchObject({ thresholdPercent: 90, weeklyThresholdPercent: 99 })

    await user.type(screen.getByLabelText(/custom 5-hour auto-switch percent/i), '80{Enter}')
    expect(armed()).toMatchObject({ thresholdPercent: 80, weeklyThresholdPercent: 99 })
  })

  it("describes both thresholds with each window group's current usage", () => {
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90, 97)
    render(<AutoSwitchControls provider="anthropic" />)

    expect(
      screen.getByText(/at 90% 5h usage or 97% weekly usage, whichever comes first/i)
    ).toBeTruthy()
    expect(screen.getByText(/now 73%/i)).toBeTruthy()
    expect(screen.getByText(/now 10%/i)).toBeTruthy()
  })

  it("collapsing goes back to one threshold: the first row's", async () => {
    const user = userEvent.setup()
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90, 97)
    render(<AutoSwitchControls provider="anthropic" />)

    await user.click(
      screen.getByRole('button', { name: /use one threshold for 5-hour and weekly usage/i })
    )

    expect(armed()?.thresholdPercent).toBe(90)
    expect(armed()?.weeklyThresholdPercent).toBeUndefined()
    expect(screen.queryByTestId('auto-switch-threshold-row-weekly')).toBeNull()
    expect(screen.getByText(/at 90% usage/i)).toBeTruthy()
  })

  it('turning auto-switch off and on again restores the split thresholds', async () => {
    const user = userEvent.setup()
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 85, 97)
    render(<AutoSwitchControls provider="anthropic" />)

    await user.click(screen.getByRole('switch'))
    expect(armed()).toBeUndefined()

    await user.click(screen.getByRole('switch'))
    expect(armed()).toMatchObject({ thresholdPercent: 85, weeklyThresholdPercent: 97 })
    expect(screen.getByTestId('auto-switch-threshold-row-weekly')).toBeTruthy()
  })

  it('persists the split thresholds', () => {
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90, 97)

    const persisted = JSON.parse(
      localStorage.getItem('hive-account-switch-schedules') ?? '{}'
    ) as { state?: Record<string, unknown> }
    expect(persisted.state?.autoSwitch).toMatchObject({
      anthropic: { thresholdPercent: 90, weeklyThresholdPercent: 97 }
    })
    expect(persisted.state?.lastAutoSwitchThresholds).toEqual({
      anthropic: { thresholdPercent: 90, weeklyThresholdPercent: 97 }
    })
  })
})

describe('ScheduleSwitchForm with auto-switch armed', () => {
  beforeEach(() => {
    useAccountScheduleStore.setState({ schedules: {}, autoSwitch: {} })
  })

  afterEach(() => {
    cleanup()
  })

  it('warns that scheduling replaces auto-switch', () => {
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)
    render(<ScheduleSwitchForm provider="anthropic" accountId="acc-2" email="x@y.com" />)

    expect(screen.getByText(/replaces .*auto-switch/i)).toBeTruthy()
  })

  it('scheduling by usage disarms auto-switch', async () => {
    const user = userEvent.setup()
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)
    render(<ScheduleSwitchForm provider="anthropic" accountId="acc-2" email="x@y.com" />)

    await user.click(screen.getByRole('button', { name: /by usage/i }))
    await user.click(screen.getByRole('button', { name: /switch at 90% usage/i }))

    const state = useAccountScheduleStore.getState()
    expect(state.autoSwitch.anthropic).toBeUndefined()
    expect(state.schedules.anthropic?.accountId).toBe('acc-2')
  })
})
