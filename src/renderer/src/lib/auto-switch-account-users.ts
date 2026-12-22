import { fetchHiveAccountMembers, isHiveTelemetryEnabled } from '@/api/hive-enterprise/client'
import { useSettingsStore } from '@/stores/useSettingsStore'
import type { UsageProvider } from '@shared/types/usage'

type AccountMemberEntry = NonNullable<Awaited<ReturnType<typeof fetchHiveAccountMembers>>>[number]

// The member list is one more round-trip at the moment the switch is urgent.
// It only tunes which viable account is preferred, so a slow answer is not
// waited for: the pick then goes ahead as if nobody were on any account.
const MEMBERS_FETCH_TIMEOUT_MS = 5_000

/** The key of an account in the map: its email, trimmed and lowercased. */
export function accountUsersKey(email: string): string {
  return email.trim().toLowerCase()
}

/**
 * How many OTHER people are on each of the provider's accounts, by
 * accountUsersKey(email): the organisation's members the usage popover draws
 * on the account's row, without the caller (their own row on another account
 * can lag behind a switch). A member
 * listed twice on one account counts once; an account nobody else is on has
 * no entry.
 */
export function countOtherAccountUsers(
  entries: readonly AccountMemberEntry[],
  provider: UsageProvider,
  selfEmail: string
): Map<string, number> {
  const selfKey = accountUsersKey(selfEmail)
  const membersByAccount = new Map<string, Set<string>>()
  for (const entry of entries) {
    if (entry.provider !== provider || accountUsersKey(entry.member.email) === selfKey) continue
    const key = accountUsersKey(entry.accountEmail)
    const members = membersByAccount.get(key)
    if (members) members.add(entry.member.id)
    else membersByAccount.set(key, new Set([entry.member.id]))
  }
  return new Map([...membersByAccount].map(([key, members]) => [key, members.size]))
}

/**
 * countOtherAccountUsers over the organisation's current member list, for the
 * auto-switch pick. Never rejects and never takes longer than
 * MEMBERS_FETCH_TIMEOUT_MS: without an organisation session, on a failed or
 * slow request, the map is empty and auto-switch picks as if every account
 * were free.
 */
export async function fetchOtherAccountUsers(
  provider: UsageProvider
): Promise<Map<string, number>> {
  const settings = useSettingsStore.getState()
  const selfEmail = settings.hiveLoggedInEmail
  if (!selfEmail || !isHiveTelemetryEnabled(settings)) return new Map()

  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), MEMBERS_FETCH_TIMEOUT_MS)
  })
  try {
    // The client answers null (and logs) on a transport failure.
    const entries = await Promise.race([fetchHiveAccountMembers().catch(() => null), timedOut])
    return entries ? countOtherAccountUsers(entries, provider, selfEmail) : new Map()
  } finally {
    clearTimeout(timer)
  }
}
