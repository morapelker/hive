import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useSettingsStore } from '@/stores/useSettingsStore'
import {
  accountUsersKey,
  countOtherAccountUsers,
  fetchOtherAccountUsers
} from '../auto-switch-account-users'

const fetchHiveAccountMembers = vi.hoisted(() => vi.fn())
vi.mock('@/api/hive-enterprise/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/hive-enterprise/client')>()),
  fetchHiveAccountMembers
}))

type Entry = Parameters<typeof countOtherAccountUsers>[0][number]

function entry(
  memberId: string,
  accountEmail: string,
  provider: Entry['provider'] = 'anthropic'
): Entry {
  return {
    provider,
    accountEmail,
    lastSeenAt: '2026-07-16T09:00:00.000Z',
    member: { id: memberId, email: `${memberId}@company.com`, name: memberId, picture: null }
  }
}

describe('countOtherAccountUsers', () => {
  it('counts the other members per account of the provider, leaving the caller out', () => {
    const counts = countOtherAccountUsers(
      [
        entry('ann', 'shared@x.com'),
        entry('bob', 'shared@x.com'),
        entry('self', 'shared@x.com'),
        entry('self', 'mine@x.com'),
        entry('ann', 'codex@x.com', 'openai')
      ],
      'anthropic',
      'Self@company.com'
    )
    expect([...counts]).toEqual([['shared@x.com', 2]])
  })

  it('matches emails whatever their case and counts a member listed twice once', () => {
    const counts = countOtherAccountUsers(
      [entry('ann', ' Shared@X.com '), entry('ann', 'shared@x.com')],
      'anthropic',
      'Self@company.com'
    )
    expect(counts.get(accountUsersKey('SHARED@x.com'))).toBe(1)
  })
})

describe('fetchOtherAccountUsers', () => {
  beforeEach(() => {
    fetchHiveAccountMembers
      .mockReset()
      .mockResolvedValue([entry('ann', 'shared@x.com'), entry('self', 'other@x.com')])
    useSettingsStore.setState({
      hiveAuthToken: 'token',
      hiveOrganizationId: 'org-1',
      hiveLoggedInEmail: 'self@company.com'
    })
  })

  afterEach(() => {
    useSettingsStore.setState({
      hiveAuthToken: null,
      hiveOrganizationId: null,
      hiveLoggedInEmail: null
    })
    vi.useRealTimers()
  })

  it("answers the organisation's member list as counts", async () => {
    expect([...(await fetchOtherAccountUsers('anthropic'))]).toEqual([['shared@x.com', 1]])
  })

  it('is empty, without a request, when nobody is signed in to an organisation', async () => {
    useSettingsStore.setState({ hiveOrganizationId: null })
    expect((await fetchOtherAccountUsers('anthropic')).size).toBe(0)
    useSettingsStore.setState({ hiveOrganizationId: 'org-1', hiveAuthToken: null })
    expect((await fetchOtherAccountUsers('anthropic')).size).toBe(0)
    expect(fetchHiveAccountMembers).not.toHaveBeenCalled()
  })

  it('is empty when the request fails', async () => {
    fetchHiveAccountMembers.mockResolvedValue(null)
    expect((await fetchOtherAccountUsers('anthropic')).size).toBe(0)
    fetchHiveAccountMembers.mockRejectedValue(new Error('Offline'))
    expect((await fetchOtherAccountUsers('anthropic')).size).toBe(0)
  })

  it('stops waiting for a request that does not answer', async () => {
    vi.useFakeTimers()
    fetchHiveAccountMembers.mockReturnValue(new Promise(() => {}))
    const pending = fetchOtherAccountUsers('anthropic')
    await vi.advanceTimersByTimeAsync(5_000)
    expect((await pending).size).toBe(0)
  })
})
