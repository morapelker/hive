import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resetRendererRpcClientForTests, setRendererRpcClient } from '@/api/rpc-client'
import {
  useAccountScheduleStore,
  resetExecutingProvidersForTests
} from '../useAccountScheduleStore'
import { useUsageStore } from '../useUsageStore'
import { useAccountStore } from '../useAccountStore'
import { useSettingsStore } from '../useSettingsStore'
import { toast } from '@/lib/toast'
import type { RefreshAllResultItem, SavedAccountDTO, UsageData } from '@shared/types/usage'

const fetchHiveAccountMembers = vi.hoisted(() => vi.fn())
vi.mock('@/api/hive-enterprise/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/hive-enterprise/client')>()),
  fetchHiveAccountMembers
}))

vi.mock('@/lib/toast', () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn()
  }
}))

function makeUsage(fiveHour: number, sevenDay: number): UsageData {
  const futureReset = new Date(Date.now() + 3_600_000).toISOString()
  return {
    five_hour: { utilization: fiveHour, resets_at: futureReset },
    seven_day: { utilization: sevenDay, resets_at: futureReset }
  }
}

function makeAccount(
  id: string,
  email: string,
  usage: UsageData | null,
  status: SavedAccountDTO['status'] = 'ok'
): SavedAccountDTO {
  return {
    id,
    provider: 'anthropic',
    email,
    last_usage: usage,
    last_fetched_at: usage ? new Date().toISOString() : null,
    status,
    last_error: null,
    created_at: new Date().toISOString(),
    plan: null
  }
}

describe('useAccountScheduleStore auto-switch', () => {
  let request: ReturnType<typeof vi.fn>
  let refreshedAccounts: SavedAccountDTO[]
  let refreshResults: RefreshAllResultItem[]

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-16T10:00:00.000Z'))
    vi.clearAllMocks()

    useAccountScheduleStore.setState({
      schedules: {},
      autoSwitch: {},
      autoSwitchExcluded: {},
      lastAutoSwitchThresholds: {}
    })
    resetExecutingProvidersForTests()
    useAccountStore.setState({ anthropicEmail: 'current@x.com', openaiEmail: null })

    // Post-refresh world: the active account is nearly exhausted; acc-2 has
    // the most headroom, acc-3 less; acc-4's refresh fails; acc-5 is expired.
    refreshedAccounts = [
      makeAccount('acc-1', 'current@x.com', makeUsage(0, 0)),
      makeAccount('acc-2', 'best@x.com', makeUsage(10, 20)),
      makeAccount('acc-3', 'meh@x.com', makeUsage(60, 50)),
      makeAccount('acc-4', 'failed@x.com', makeUsage(0, 0)),
      makeAccount('acc-5', 'expired@x.com', makeUsage(0, 0), 'stale')
    ]
    refreshResults = [
      { accountId: 'acc-1', success: true },
      { accountId: 'acc-2', success: true },
      { accountId: 'acc-3', success: true },
      { accountId: 'acc-4', success: false, error: 'network down' },
      { accountId: 'acc-5', success: true }
    ]

    useUsageStore.setState({
      anthropicUsage: makeUsage(92, 40),
      anthropicLastFetchedAt: Date.now(),
      anthropicIsLoading: false,
      anthropicLastError: null,
      anthropicLastRetryAfter: null,
      anthropicRateLimit: null,
      openaiUsage: null,
      openaiIsLoading: false,
      savedAccounts: { anthropic: refreshedAccounts, openai: [] },
      savedAccountsLoaded: { anthropic: true, openai: false },
      refreshingProviders: { anthropic: false, openai: false },
      refreshingAccountIds: new Set<string>(),
      switchingAccountIds: new Set<string>()
    })

    request = vi.fn(async (method: string) => {
      if (method === 'usageOps.refreshAllForProvider') return refreshResults
      if (method === 'accountOps.listSaved') return refreshedAccounts
      if (method === 'accountOps.switchAccount') return { success: true }
      if (method === 'accountOps.getClaudeEmail') return 'best@x.com'
      if (method === 'usageOps.fetch') return { success: true, data: undefined }
      return null
    })
    setRendererRpcClient({ request, subscribe: vi.fn() })
  })

  afterEach(() => {
    resetRendererRpcClientForTests()
    useSettingsStore.setState({ ignoreFableForAutoSwitch: false, hiveAuthToken: null, hiveOrganizationId: null, hiveLoggedInEmail: null })
    vi.useRealTimers()
  })

  const calls = (method: string): unknown[][] =>
    request.mock.calls.filter(([m]) => m === method)
  const switchCalls = (): unknown[][] => calls('accountOps.switchAccount')
  const refreshAllCalls = (): unknown[][] => calls('usageOps.refreshAllForProvider')

  it('enabling auto-switch replaces a pending schedule, and scheduling replaces auto-switch', () => {
    const store = useAccountScheduleStore.getState()
    store.scheduleByUsage('anthropic', 'acc-2', 'best@x.com', 95)
    store.setAutoSwitch('anthropic', 90)

    let state = useAccountScheduleStore.getState()
    expect(state.schedules.anthropic).toBeUndefined()
    expect(state.autoSwitch.anthropic?.thresholdPercent).toBe(90)

    state.scheduleByTime('anthropic', 'acc-2', 'best@x.com', 60_000)
    state = useAccountScheduleStore.getState()
    expect(state.autoSwitch.anthropic).toBeUndefined()
    expect(state.schedules.anthropic).toBeDefined()

    state.setAutoSwitch('anthropic', 95)
    state.scheduleByUsage('anthropic', 'acc-2', 'best@x.com', 90)
    state = useAccountScheduleStore.getState()
    expect(state.autoSwitch.anthropic).toBeUndefined()
    expect(state.schedules.anthropic).toBeDefined()
  })

  it('clamps the threshold and supports disabling', () => {
    const store = useAccountScheduleStore.getState()
    store.setAutoSwitch('anthropic', 300)
    expect(useAccountScheduleStore.getState().autoSwitch.anthropic?.thresholdPercent).toBe(100)
    store.setAutoSwitch('anthropic', -5)
    expect(useAccountScheduleStore.getState().autoSwitch.anthropic?.thresholdPercent).toBe(1)

    store.disableAutoSwitch('anthropic')
    expect(useAccountScheduleStore.getState().autoSwitch.anthropic).toBeUndefined()
  })

  it('splits the thresholds when a weekly one is given, and merges them when it is not', () => {
    const store = useAccountScheduleStore.getState()
    store.setAutoSwitch('anthropic', 90, 97)
    expect(useAccountScheduleStore.getState().autoSwitch.anthropic).toMatchObject({
      thresholdPercent: 90,
      weeklyThresholdPercent: 97
    })

    // Both are clamped like the single threshold.
    store.setAutoSwitch('anthropic', 300, -5)
    expect(useAccountScheduleStore.getState().autoSwitch.anthropic).toMatchObject({
      thresholdPercent: 100,
      weeklyThresholdPercent: 1
    })

    store.setAutoSwitch('anthropic', 95)
    const merged = useAccountScheduleStore.getState().autoSwitch.anthropic
    expect(merged?.thresholdPercent).toBe(95)
    expect(merged?.weeklyThresholdPercent).toBeUndefined()
  })

  it('remembers the last thresholds per provider across disabling auto-switch', () => {
    const store = useAccountScheduleStore.getState()
    store.setAutoSwitch('anthropic', 85, 97)
    store.setAutoSwitch('openai', 95)
    store.disableAutoSwitch('anthropic')
    store.disableAutoSwitch('openai')

    const state = useAccountScheduleStore.getState()
    expect(state.autoSwitch).toEqual({})
    expect(state.lastAutoSwitchThresholds).toEqual({
      anthropic: { thresholdPercent: 85, weeklyThresholdPercent: 97 },
      openai: { thresholdPercent: 95 }
    })
  })

  describe('with split thresholds (5h 90% / weekly 97%)', () => {
    const arm = (): void => useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90, 97)

    it('does nothing while each window is below its own threshold', async () => {
      // 93% weekly would trip a shared 90% threshold — not the weekly 97%.
      useUsageStore.setState({ anthropicUsage: makeUsage(85, 93) })
      arm()

      await useAccountScheduleStore.getState().checkSchedules()

      expect(refreshAllCalls()).toHaveLength(0)
      expect(switchCalls()).toHaveLength(0)
    })

    it('switches when the 5h window reaches its threshold first', async () => {
      useUsageStore.setState({ anthropicUsage: makeUsage(90, 40) })
      arm()

      await useAccountScheduleStore.getState().checkSchedules()

      expect(switchCalls()).toHaveLength(1)
      expect(switchCalls()[0][1]).toEqual({ accountId: 'acc-2' })
    })

    it('switches when the weekly window reaches its threshold first', async () => {
      useUsageStore.setState({ anthropicUsage: makeUsage(40, 97) })
      arm()

      await useAccountScheduleStore.getState().checkSchedules()

      expect(switchCalls()).toHaveLength(1)
    })

    it('holds a per-model (Fable) window to the weekly threshold', async () => {
      const fable = (percent: number): UsageData => ({
        ...makeUsage(40, 40),
        scoped: [
          {
            label: 'Fable',
            used_percent: percent,
            resets_at: new Date(Date.now() + 3_600_000).toISOString()
          }
        ]
      })
      useUsageStore.setState({ anthropicUsage: fable(93) })
      arm()
      await useAccountScheduleStore.getState().checkSchedules()
      expect(switchCalls()).toHaveLength(0)

      useUsageStore.setState({ anthropicUsage: fable(97) })
      await useAccountScheduleStore.getState().checkSchedules()
      expect(switchCalls()).toHaveLength(1)
    })

    it('switches on a live rejected weekly window whatever the polled numbers say', async () => {
      useUsageStore.setState({
        anthropicUsage: makeUsage(10, 10),
        anthropicRateLimit: {
          sevenDay: { status: 'rejected', resetsAt: Date.now() / 1000 + 3600 },
          updatedAt: Date.now()
        }
      })
      arm()

      await useAccountScheduleStore.getState().checkSchedules()

      expect(switchCalls()).toHaveLength(1)
    })

    it('judges candidates, and the sweep exclusions, per window', async () => {
      // acc-2: 93% weekly — over a shared 90%, fine under the weekly 97%.
      // acc-3: 91% 5h — over the 5h threshold, however empty its week is.
      refreshedAccounts[1] = makeAccount('acc-2', 'best@x.com', makeUsage(10, 93))
      refreshedAccounts[2] = makeAccount('acc-3', 'meh@x.com', makeUsage(91, 0))
      useUsageStore.setState({ savedAccounts: { anthropic: refreshedAccounts, openai: [] } })
      arm()

      await useAccountScheduleStore.getState().checkSchedules()

      const sweepParams = refreshAllCalls()[0][1] as { excludeAccountIds?: string[] }
      expect(sweepParams.excludeAccountIds).toContain('acc-3')
      expect(sweepParams.excludeAccountIds).not.toContain('acc-2')
      expect(switchCalls()).toHaveLength(1)
      expect(switchCalls()[0][1]).toEqual({ accountId: 'acc-2' })
    })

    it('names both thresholds when no other account is below them', async () => {
      refreshedAccounts[1] = makeAccount('acc-2', 'best@x.com', makeUsage(95, 10))
      refreshedAccounts[2] = makeAccount('acc-3', 'meh@x.com', makeUsage(10, 98))
      useUsageStore.setState({ savedAccounts: { anthropic: refreshedAccounts, openai: [] } })
      arm()

      await useAccountScheduleStore.getState().checkSchedules()

      expect(switchCalls()).toHaveLength(0)
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringContaining('no other account below 90% 5h / 97% weekly usage')
      )
    })
  })

  it('does nothing while the active account is below the threshold', async () => {
    useUsageStore.setState({ anthropicUsage: makeUsage(60, 40) })
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)

    await useAccountScheduleStore.getState().checkSchedules()

    expect(refreshAllCalls()).toHaveLength(0)
    expect(switchCalls()).toHaveLength(0)
  })

  it('refreshes all accounts and switches to the best-scoring eligible one at the threshold', async () => {
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)

    await useAccountScheduleStore.getState().checkSchedules()

    // acc-1 is the active account (best usage but excluded), acc-4's refresh
    // failed, acc-5 is expired — acc-2 and acc-3 share a 7-day reset, so
    // acc-2 wins on headroom.
    expect(refreshAllCalls()).toHaveLength(1)
    expect(switchCalls()).toHaveLength(1)
    expect(switchCalls()[0][1]).toEqual({ accountId: 'acc-2' })
    // Stays armed for the next threshold crossing.
    expect(useAccountScheduleStore.getState().autoSwitch.anthropic).toBeDefined()
  })

  it('removes and re-adds accounts to auto-switch by provider, case-insensitively', () => {
    const store = useAccountScheduleStore.getState()
    store.setAccountAutoSwitchExcluded('anthropic', 'Best@X.com', true)
    store.setAccountAutoSwitchExcluded('anthropic', 'best@x.com', true)
    expect(useAccountScheduleStore.getState().autoSwitchExcluded.anthropic).toEqual(['best@x.com'])
    expect(useAccountScheduleStore.getState().autoSwitchExcluded.openai).toBeUndefined()

    store.setAccountAutoSwitchExcluded('anthropic', 'BEST@x.com', false)
    expect(useAccountScheduleStore.getState().autoSwitchExcluded.anthropic).toEqual([])
  })

  it('never picks an account removed from auto-switch, and does not refresh it in the sweep', async () => {
    // acc-2 would win on headroom, but it was removed: acc-3 gets the switch.
    useAccountScheduleStore.getState().setAccountAutoSwitchExcluded('anthropic', 'best@x.com', true)
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)

    await useAccountScheduleStore.getState().checkSchedules()

    expect(refreshAllCalls()).toHaveLength(1)
    const sweepParams = refreshAllCalls()[0][1] as { excludeAccountIds?: string[] }
    expect(sweepParams.excludeAccountIds).toContain('acc-2')
    expect(switchCalls()).toHaveLength(1)
    expect(switchCalls()[0][1]).toEqual({ accountId: 'acc-3' })
  })

  it('reports no target when the only account with usage left was removed from auto-switch', async () => {
    // Only acc-2 would qualify (acc-3 is over the threshold), and it was removed.
    refreshedAccounts[2] = makeAccount('acc-3', 'meh@x.com', makeUsage(95, 50))
    useUsageStore.setState({ savedAccounts: { anthropic: refreshedAccounts, openai: [] } })
    useAccountScheduleStore.getState().setAccountAutoSwitchExcluded('anthropic', 'best@x.com', true)
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)

    await useAccountScheduleStore.getState().checkSchedules()

    expect(switchCalls()).toHaveLength(0)
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('no other account below 90%'))
    // Still armed, backed off until the retry delay.
    expect(useAccountScheduleStore.getState().autoSwitch.anthropic?.notBefore).toBeGreaterThan(
      Date.now()
    )
  })

  it('prefers the comfortable account whose 7-day window resets soonest over the emptiest one', async () => {
    const withSevenDayReset = (usage: UsageData, inMs: number): UsageData => ({
      ...usage,
      seven_day: {
        utilization: usage.seven_day?.utilization ?? 0,
        resets_at: new Date(Date.now() + inMs).toISOString()
      }
    })
    // acc-2 is emptier, but acc-3's weekly usage expires first.
    refreshedAccounts[1] = makeAccount(
      'acc-2',
      'best@x.com',
      withSevenDayReset(makeUsage(10, 20), 5 * 86_400_000)
    )
    refreshedAccounts[2] = makeAccount(
      'acc-3',
      'meh@x.com',
      withSevenDayReset(makeUsage(60, 50), 86_400_000)
    )
    useUsageStore.setState({ savedAccounts: { anthropic: refreshedAccounts, openai: [] } })
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)

    await useAccountScheduleStore.getState().checkSchedules()

    expect(switchCalls()).toHaveLength(1)
    expect(switchCalls()[0][1]).toEqual({ accountId: 'acc-3' })
  })

  describe('with other people of the organisation on the accounts', () => {
    const DAY = 86_400_000
    const withSevenDayReset = (usage: UsageData, inMs: number): UsageData => ({
      ...usage,
      seven_day: {
        utilization: usage.seven_day?.utilization ?? 0,
        resets_at: new Date(Date.now() + inMs).toISOString()
      }
    })
    const member = (id: string, accountEmail: string): unknown => ({
      provider: 'anthropic',
      accountEmail,
      lastSeenAt: new Date().toISOString(),
      member: { id, email: `${id}@company.com`, name: id, picture: null }
    })

    beforeEach(() => {
      fetchHiveAccountMembers.mockReset()
      useSettingsStore.setState({
        hiveAuthToken: 'token',
        hiveOrganizationId: 'org-1',
        hiveLoggedInEmail: 'self@company.com'
      })
      // acc-3's weekly window resets first; acc-2's 12 hours later.
      refreshedAccounts[1] = makeAccount(
        'acc-2',
        'best@x.com',
        withSevenDayReset(makeUsage(10, 20), 2 * DAY + DAY / 2)
      )
      refreshedAccounts[2] = makeAccount(
        'acc-3',
        'meh@x.com',
        withSevenDayReset(makeUsage(60, 50), 2 * DAY)
      )
      useUsageStore.setState({ savedAccounts: { anthropic: refreshedAccounts, openai: [] } })
      useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)
    })

    it('picks the soonest reset while nobody else is on it', async () => {
      fetchHiveAccountMembers.mockResolvedValue([])

      await useAccountScheduleStore.getState().checkSchedules()

      expect(switchCalls()[0][1]).toEqual({ accountId: 'acc-3' })
    })

    it('prefers the free account resetting within a day after the one a colleague is on', async () => {
      fetchHiveAccountMembers.mockResolvedValue([member('ann', 'Meh@x.com')])

      await useAccountScheduleStore.getState().checkSchedules()

      expect(switchCalls()).toHaveLength(1)
      expect(switchCalls()[0][1]).toEqual({ accountId: 'acc-2' })
    })

    it('does not count the caller as someone on the account', async () => {
      fetchHiveAccountMembers.mockResolvedValue([member('self', 'meh@x.com')])

      await useAccountScheduleStore.getState().checkSchedules()

      expect(switchCalls()[0][1]).toEqual({ accountId: 'acc-3' })
    })

    it('picks by the reset order alone when the member list cannot be read', async () => {
      fetchHiveAccountMembers.mockResolvedValue(null)

      await useAccountScheduleStore.getState().checkSchedules()

      expect(switchCalls()[0][1]).toEqual({ accountId: 'acc-3' })
    })

    it('switches without the member list once it has not answered for a few seconds', async () => {
      fetchHiveAccountMembers.mockReturnValue(new Promise(() => {}))

      const check = useAccountScheduleStore.getState().checkSchedules()
      await vi.advanceTimersByTimeAsync(5_000)
      await check

      expect(switchCalls()).toHaveLength(1)
      expect(switchCalls()[0][1]).toEqual({ accountId: 'acc-3' })
    })
  })

  it('targets an account whose plan has no 5h window (five_hour: null)', async () => {
    // Anthropic dropped the 5h limit from many plans: such an account's
    // snapshot carries `five_hour: null`. It is scored on the windows it has
    // and competes on the usual rules — here its weekly window resets before
    // acc-3's (the fixture's one hour), so it wins the switch.
    const weeklyReset = new Date(Date.now() + 1_800_000).toISOString()
    refreshedAccounts[1] = makeAccount('acc-2', 'best@x.com', {
      five_hour: null,
      seven_day: { utilization: 6, resets_at: weeklyReset },
      scoped: [{ label: 'Fable', used_percent: 10, resets_at: weeklyReset }]
    })
    useUsageStore.setState({ savedAccounts: { anthropic: refreshedAccounts, openai: [] } })
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)

    await useAccountScheduleStore.getState().checkSchedules()

    expect(switchCalls()).toHaveLength(1)
    expect(switchCalls()[0][1]).toEqual({ accountId: 'acc-2' })
  })

  it('falls back to the best headroom score when no account is 10 points under the threshold', async () => {
    const withSevenDayReset = (usage: UsageData, inMs: number): UsageData => ({
      ...usage,
      seven_day: {
        utilization: usage.seven_day?.utilization ?? 0,
        resets_at: new Date(Date.now() + inMs).toISOString()
      }
    })
    // Both sit in the 80-90% band; acc-3 resets sooner but acc-2 has more headroom.
    refreshedAccounts[1] = makeAccount(
      'acc-2',
      'best@x.com',
      withSevenDayReset(makeUsage(20, 82), 5 * 86_400_000)
    )
    refreshedAccounts[2] = makeAccount(
      'acc-3',
      'meh@x.com',
      withSevenDayReset(makeUsage(88, 85), 86_400_000)
    )
    useUsageStore.setState({ savedAccounts: { anthropic: refreshedAccounts, openai: [] } })
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)

    await useAccountScheduleStore.getState().checkSchedules()

    expect(switchCalls()).toHaveLength(1)
    expect(switchCalls()[0][1]).toEqual({ accountId: 'acc-2' })
  })

  it('ignores an account whose refresh failed even when its cached usage looks best', async () => {
    // acc-4 (refresh failed) has pristine cached usage; the pick must fall to
    // the best account that actually answered.
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)

    await useAccountScheduleStore.getState().checkSchedules()

    expect(switchCalls()[0][1]).toEqual({ accountId: 'acc-2' })
  })

  it('treats a live rejected rate-limit window as 100% and switches even when polled usage lags below the threshold', async () => {
    // The polled snapshot is stale-low (the burn outran the poll), but the
    // SDK already reported a rejected window — the switch must fire NOW.
    useUsageStore.setState({
      anthropicUsage: makeUsage(60, 40),
      anthropicRateLimit: {
        fiveHour: { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 1_800 },
        updatedAt: Date.now()
      }
    })
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)

    await useAccountScheduleStore.getState().checkSchedules()

    expect(switchCalls()).toHaveLength(1)
    expect(switchCalls()[0][1]).toEqual({ accountId: 'acc-2' })
  })

  it('ignores a rejected rate-limit window whose reset is already in the past', async () => {
    useUsageStore.setState({
      anthropicUsage: makeUsage(60, 40),
      anthropicRateLimit: {
        fiveHour: { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) - 10 },
        updatedAt: Date.now()
      }
    })
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)

    await useAccountScheduleStore.getState().checkSchedules()

    expect(switchCalls()).toHaveLength(0)
  })

  it('backs off with a toast when the sweep finds no account below the threshold', async () => {
    // Cached numbers still look viable, but the sweep reveals both
    // alternatives are over the threshold.
    useUsageStore.setState({
      savedAccounts: {
        anthropic: [
          makeAccount('acc-1', 'current@x.com', makeUsage(0, 0)),
          makeAccount('acc-2', 'best@x.com', makeUsage(10, 20)),
          makeAccount('acc-3', 'meh@x.com', makeUsage(20, 30))
        ],
        openai: []
      }
    })
    refreshedAccounts = [
      makeAccount('acc-1', 'current@x.com', makeUsage(0, 0)),
      makeAccount('acc-2', 'best@x.com', makeUsage(95, 20)),
      makeAccount('acc-3', 'meh@x.com', makeUsage(20, 91))
    ]
    refreshResults = [
      { accountId: 'acc-2', success: true },
      { accountId: 'acc-3', success: true }
    ]
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)

    await useAccountScheduleStore.getState().checkSchedules()

    expect(switchCalls()).toHaveLength(0)
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('Auto-switch'))
    expect(useAccountScheduleStore.getState().autoSwitch.anthropic?.notBefore).toBe(
      Date.now() + 5 * 60_000
    )

    // Backing off — no second refresh sweep on the next tick.
    await useAccountScheduleStore.getState().checkSchedules()
    expect(refreshAllCalls()).toHaveLength(1)

    // After the delay it re-evaluates: the refreshed numbers now prove no
    // known account can be viable, so the second sweep excludes them all —
    // it refreshes nothing, but still runs to discover unseen accounts.
    vi.setSystemTime(Date.now() + 5 * 60_000 + 1_000)
    await useAccountScheduleStore.getState().checkSchedules()
    expect(refreshAllCalls()).toHaveLength(2)
    expect(refreshAllCalls()[1][1]).toEqual({
      provider: 'anthropic',
      excludeAccountIds: ['acc-1', 'acc-2', 'acc-3'],
      maxAgeMs: 600_000
    })
    expect(toast.error).toHaveBeenCalledTimes(2)
    expect(useAccountScheduleStore.getState().autoSwitch.anthropic?.notBefore).toBe(
      Date.now() + 5 * 60_000
    )
  })

  it('ignores the Fable window for triggering, eligibility and scoring when opted out', async () => {
    const futureReset = new Date(Date.now() + 3 * 86_400_000).toISOString()
    const withFable = (fiveHour: number, sevenDay: number, fable: number): UsageData => ({
      ...makeUsage(fiveHour, sevenDay),
      scoped: [{ label: 'Fable', used_percent: fable, resets_at: futureReset }]
    })
    // Active account: only Fable is over the threshold.
    useUsageStore.setState({ anthropicUsage: withFable(10, 10, 100) })
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)

    // Fable-maxed candidate with the most 5h/7d headroom: only viable when Fable is ignored.
    refreshedAccounts[1] = {
      ...makeAccount('acc-2', 'best@x.com', null),
      last_usage: withFable(0, 0, 100)
    }
    useUsageStore.setState({ savedAccounts: { anthropic: refreshedAccounts, openai: [] } })

    useSettingsStore.setState({ ignoreFableForAutoSwitch: true })
    await useAccountScheduleStore.getState().checkSchedules()
    expect(refreshAllCalls()).toHaveLength(0)

    // Now the 5h window crosses: the Fable-maxed account is neither excluded
    // from the sweep nor from the candidates, and wins on 5h/7d headroom.
    useUsageStore.setState({ anthropicUsage: withFable(92, 10, 100) })
    await useAccountScheduleStore.getState().checkSchedules()
    expect(refreshAllCalls()).toHaveLength(1)
    expect(refreshAllCalls()[0][1]).toEqual({
      provider: 'anthropic',
      excludeAccountIds: ['acc-1'],
      maxAgeMs: 600_000
    })
    expect(switchCalls()).toHaveLength(1)
    expect(switchCalls()[0][1]).toEqual({ accountId: 'acc-2' })
  })

  it('still triggers on and excludes by the Fable window when not opted out', async () => {
    const futureReset = new Date(Date.now() + 3 * 86_400_000).toISOString()
    useUsageStore.setState({
      anthropicUsage: {
        ...makeUsage(10, 10),
        scoped: [{ label: 'Fable', used_percent: 100, resets_at: futureReset }]
      }
    })
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)

    await useAccountScheduleStore.getState().checkSchedules()

    expect(refreshAllCalls()).toHaveLength(1)
    expect(switchCalls()[0][1]).toEqual({ accountId: 'acc-2' })
  })

  it('sweeps only accounts with the potential to be viable', async () => {
    const futureReset = new Date(Date.now() + 3 * 86_400_000).toISOString()
    const pastReset = new Date(Date.now() - 3_600_000).toISOString()
    refreshedAccounts = [
      // The active account is never a candidate — no point refreshing it.
      makeAccount('acc-1', 'current@x.com', makeUsage(0, 0)),
      // Cached usage below the threshold: viable, refresh.
      makeAccount('acc-2', 'best@x.com', makeUsage(0, 0)),
      // A scoped (Fable) window at 100% that only resets in 3 days: its
      // utilization cannot drop before then, so the account provably stays
      // over the threshold — skip it.
      {
        ...makeAccount('acc-3', 'maxed@x.com', null),
        last_usage: {
          ...makeUsage(10, 20),
          scoped: [{ label: 'Fable', used_percent: 100, resets_at: futureReset }]
        }
      },
      // No cached usage at all: could be viable, refresh.
      makeAccount('acc-4', 'unknown@x.com', null),
      // Over the threshold, but that window has since reset — its live
      // usage is unknown, so it could be viable again: refresh.
      {
        ...makeAccount('acc-5', 'reset@x.com', null),
        last_usage: {
          five_hour: { utilization: 100, resets_at: pastReset },
          seven_day: { utilization: 10, resets_at: futureReset }
        }
      },
      // Over the threshold but with no known reset horizon: there is no
      // guarantee the number still holds, so it must still be refreshed.
      {
        ...makeAccount('acc-6', 'nohorizon@x.com', null),
        last_usage: {
          five_hour: { utilization: 95, resets_at: null },
          seven_day: { utilization: 10, resets_at: futureReset }
        }
      }
    ]
    useUsageStore.setState({ savedAccounts: { anthropic: refreshedAccounts, openai: [] } })
    refreshResults = [
      { accountId: 'acc-2', success: true },
      { accountId: 'acc-4', success: true },
      { accountId: 'acc-5', success: true }
    ]
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)

    await useAccountScheduleStore.getState().checkSchedules()

    expect(refreshAllCalls()).toHaveLength(1)
    expect(refreshAllCalls()[0][1]).toEqual({
      provider: 'anthropic',
      excludeAccountIds: ['acc-1', 'acc-3'],
      maxAgeMs: 600_000
    })
    expect(switchCalls()).toHaveLength(1)
    expect(switchCalls()[0][1]).toEqual({ accountId: 'acc-2' })
  })

  it('still runs the refresh-free sweep when every cached account is excluded, discovering new accounts', async () => {
    // Every account this renderer knows about is hopeless — but the sweep
    // still runs (excluding all of them, so it refreshes nothing it knows)
    // because the main process lists accounts from the DB: an account added
    // by another window/process gets refreshed and becomes the switch target.
    useUsageStore.setState({
      savedAccounts: {
        anthropic: [
          makeAccount('acc-1', 'current@x.com', makeUsage(0, 0)),
          makeAccount('acc-2', 'best@x.com', makeUsage(95, 20))
        ],
        openai: []
      }
    })
    refreshedAccounts = [
      makeAccount('acc-1', 'current@x.com', makeUsage(0, 0)),
      makeAccount('acc-2', 'best@x.com', makeUsage(95, 20)),
      makeAccount('acc-9', 'new@x.com', makeUsage(5, 5))
    ]
    refreshResults = [{ accountId: 'acc-9', success: true }]
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)

    await useAccountScheduleStore.getState().checkSchedules()

    expect(refreshAllCalls()).toHaveLength(1)
    expect(refreshAllCalls()[0][1]).toEqual({
      provider: 'anthropic',
      excludeAccountIds: ['acc-1', 'acc-2'],
      maxAgeMs: 600_000
    })
    expect(switchCalls()).toHaveLength(1)
    expect(switchCalls()[0][1]).toEqual({ accountId: 'acc-9' })
  })

  it('sweeps everything when the saved-account list has not loaded yet', async () => {
    // Without a loaded list there is nothing to prove non-viability from —
    // fall back to the full sweep rather than guessing.
    useUsageStore.setState({
      savedAccounts: { anthropic: [], openai: [] },
      savedAccountsLoaded: { anthropic: false, openai: false }
    })
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)

    await useAccountScheduleStore.getState().checkSchedules()

    expect(refreshAllCalls()).toHaveLength(1)
    expect(refreshAllCalls()[0][1]).toEqual({ provider: 'anthropic', maxAgeMs: 600_000 })
    expect(switchCalls()).toHaveLength(1)
    expect(switchCalls()[0][1]).toEqual({ accountId: 'acc-2' })
  })

  it('keeps auto-switch enabled and backs off when the switch attempt fails', async () => {
    request.mockImplementation(async (method: string) => {
      if (method === 'usageOps.refreshAllForProvider') return refreshResults
      if (method === 'accountOps.listSaved') return refreshedAccounts
      if (method === 'accountOps.switchAccount') return { success: false, error: 'boom' }
      return null
    })
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)

    await useAccountScheduleStore.getState().checkSchedules()

    expect(switchCalls()).toHaveLength(1)
    const auto = useAccountScheduleStore.getState().autoSwitch.anthropic
    expect(auto).toBeDefined()
    expect(auto?.notBefore).toBe(Date.now() + 5 * 60_000)

    await useAccountScheduleStore.getState().checkSchedules()
    expect(switchCalls()).toHaveLength(1)
  })

  it('does not switch when auto-switch is disabled during the refresh sweep', async () => {
    const pendingRefresh: { resolve?: (value: RefreshAllResultItem[]) => void } = {}
    request.mockImplementation(async (method: string) => {
      if (method === 'usageOps.refreshAllForProvider')
        return new Promise((resolve) => {
          pendingRefresh.resolve = resolve
        })
      if (method === 'accountOps.listSaved') return refreshedAccounts
      if (method === 'accountOps.switchAccount') return { success: true }
      return null
    })
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)

    const checking = useAccountScheduleStore.getState().checkSchedules()
    while (!pendingRefresh.resolve) await Promise.resolve()

    useAccountScheduleStore.getState().disableAutoSwitch('anthropic')
    pendingRefresh.resolve(refreshResults)
    await checking

    expect(switchCalls()).toHaveLength(0)
    expect(useAccountScheduleStore.getState().autoSwitch.anthropic).toBeUndefined()
  })

  it('cools down after a successful switch so a lagging active-usage refresh cannot cause churn', async () => {
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)

    await useAccountScheduleStore.getState().checkSchedules()
    expect(switchCalls()).toHaveLength(1)
    // A short cooldown (not the 5-minute failure back-off): long enough for
    // the post-switch refresh to land, short enough that an account that
    // crosses the threshold right after the hop isn't sat on for minutes.
    expect(useAccountScheduleStore.getState().autoSwitch.anthropic?.notBefore).toBe(
      Date.now() + 10_000
    )

    // The active usage still reads the OLD account's 92% (its refresh failed
    // or is slow) — the cooldown must prevent an immediate second hop.
    await useAccountScheduleStore.getState().checkSchedules()
    expect(switchCalls()).toHaveLength(1)
  })

  it('seeds the active usage from the switched-to account so a dead refresh cannot re-trigger', async () => {
    // The post-switch active-usage refresh stays broken (rate limited) — the
    // slot must carry the NEW account's numbers, not the exhausted 92%, or
    // every cooldown expiry would hop away from a perfectly healthy account.
    request.mockImplementation(async (method: string) => {
      if (method === 'usageOps.refreshAllForProvider') return refreshResults
      if (method === 'accountOps.listSaved') return refreshedAccounts
      if (method === 'accountOps.switchAccount') return { success: true }
      if (method === 'accountOps.getClaudeEmail') return 'best@x.com'
      if (method === 'usageOps.fetch') return { success: false, error: 'rate limited' }
      return null
    })
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)

    await useAccountScheduleStore.getState().checkSchedules()
    expect(switchCalls()).toHaveLength(1)
    expect(useUsageStore.getState().anthropicUsage).toEqual(
      refreshedAccounts.find((a) => a.id === 'acc-2')?.last_usage
    )

    // Past the cooldown with the refresh still dead: no churn.
    vi.setSystemTime(Date.now() + 10_000 + 1_000)
    await useAccountScheduleStore.getState().checkSchedules()
    expect(switchCalls()).toHaveLength(1)
  })

  it('does not sweep or switch while the active account cannot be identified', async () => {
    useAccountStore.setState({ anthropicEmail: null, openaiEmail: null })
    request.mockImplementation(async (method: string) => {
      if (method === 'usageOps.refreshAllForProvider') return refreshResults
      if (method === 'accountOps.listSaved') return refreshedAccounts
      if (method === 'accountOps.switchAccount') return { success: true }
      if (method === 'accountOps.getClaudeEmail') return null
      return null
    })
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)

    await useAccountScheduleStore.getState().checkSchedules()

    // It tried to resolve the email, then gave up without touching accounts.
    expect(calls('accountOps.getClaudeEmail').length).toBeGreaterThan(0)
    expect(refreshAllCalls()).toHaveLength(0)
    expect(switchCalls()).toHaveLength(0)
    expect(useAccountScheduleStore.getState().autoSwitch.anthropic?.notBefore).toBe(
      Date.now() + 5 * 60_000
    )
  })

  it('recovers by fetching the email when the account store has none yet', async () => {
    useAccountStore.setState({ anthropicEmail: null, openaiEmail: null })
    request.mockImplementation(async (method: string) => {
      if (method === 'usageOps.refreshAllForProvider') return refreshResults
      if (method === 'accountOps.listSaved') return refreshedAccounts
      if (method === 'accountOps.switchAccount') return { success: true }
      if (method === 'accountOps.getClaudeEmail') return 'current@x.com'
      if (method === 'usageOps.fetch') return { success: true, data: undefined }
      return null
    })
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)

    await useAccountScheduleStore.getState().checkSchedules()

    expect(switchCalls()).toHaveLength(1)
    expect(switchCalls()[0][1]).toEqual({ accountId: 'acc-2' })
  })

  it('never picks an account whose refreshed windows are all already expired', async () => {
    const pastReset = new Date(Date.now() - 3_600_000).toISOString()
    // acc-2 would win on score (expired windows read as full headroom), but
    // its live usage is unknown — the pick must fall to acc-3.
    refreshedAccounts = [
      makeAccount('acc-1', 'current@x.com', makeUsage(0, 0)),
      {
        ...makeAccount('acc-2', 'best@x.com', null),
        last_usage: {
          five_hour: { utilization: 10, resets_at: pastReset },
          seven_day: { utilization: 10, resets_at: pastReset }
        }
      },
      makeAccount('acc-3', 'meh@x.com', makeUsage(60, 50))
    ]
    refreshResults = [
      { accountId: 'acc-1', success: true },
      { accountId: 'acc-2', success: true },
      { accountId: 'acc-3', success: true }
    ]
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)

    await useAccountScheduleStore.getState().checkSchedules()

    expect(switchCalls()).toHaveLength(1)
    expect(switchCalls()[0][1]).toEqual({ accountId: 'acc-3' })
  })

  it('skips the round without backing off when a refresh sweep is already running', async () => {
    useUsageStore.setState({ refreshingProviders: { anthropic: true, openai: false } })
    useAccountScheduleStore.getState().setAutoSwitch('anthropic', 90)

    await useAccountScheduleStore.getState().checkSchedules()

    expect(refreshAllCalls()).toHaveLength(0)
    expect(switchCalls()).toHaveLength(0)
    // No backoff: the next tick should retry immediately.
    expect(useAccountScheduleStore.getState().autoSwitch.anthropic?.notBefore).toBeUndefined()
  })
})
