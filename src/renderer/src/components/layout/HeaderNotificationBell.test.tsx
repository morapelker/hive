import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppNotification } from '@shared/notification-inbox'

const api = vi.hoisted(() => ({
  list: vi.fn(),
  setRead: vi.fn(),
  markAllRead: vi.fn(),
  delete: vi.fn(),
  clear: vi.fn()
}))
vi.mock('@/api/notifications-api', () => ({ notificationsApi: api }))

const navigation = vi.hoisted(() => ({ openNotificationTarget: vi.fn() }))
vi.mock('@/lib/open-notification-target', () => navigation)

vi.mock('@/lib/toast', () => ({ toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() } }))

import { useNotificationInboxStore } from '@/stores/useNotificationInboxStore'
import { HeaderNotificationBell } from './HeaderNotificationBell'

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
;(globalThis as unknown as { ResizeObserver: typeof ResizeObserverStub }).ResizeObserver =
  ResizeObserverStub

const make = (id: string, read_at: string | null = null): AppNotification => ({
  id,
  kind: 'question',
  title: 'Hive',
  connection_id: null,
  body: `"${id}" needs your answer`,
  project_id: 'p1',
  worktree_id: 'w1',
  session_id: id,
  created_at: new Date().toISOString(),
  read_at
})

describe('HeaderNotificationBell', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.setRead.mockResolvedValue(null)
    api.markAllRead.mockResolvedValue(0)
    api.delete.mockResolvedValue(true)
    api.clear.mockResolvedValue(0)
    navigation.openNotificationTarget.mockResolvedValue(true)
    useNotificationInboxStore.setState({ items: [], loaded: true, panelOpen: false })
  })
  afterEach(() => cleanup())

  it('shows no badge when everything is read', () => {
    useNotificationInboxStore.setState({ items: [make('a', '2026-11-19T01:00:00.000Z')] })
    render(<HeaderNotificationBell />)
    expect(screen.queryByTestId('notification-bell-badge')).toBeNull()
  })

  it('shows a persistent badge with the unread count', () => {
    useNotificationInboxStore.setState({ items: [make('a'), make('b'), make('c', 'x')] })
    render(<HeaderNotificationBell />)
    expect(screen.getByTestId('notification-bell-badge').textContent).toBe('2')
  })

  it('caps the badge at 99+', () => {
    useNotificationInboxStore.setState({
      items: Array.from({ length: 120 }, (_, i) => make(`n${i}`))
    })
    render(<HeaderNotificationBell />)
    expect(screen.getByTestId('notification-bell-badge').textContent).toBe('99+')
  })

  it('lists entries when opened and shows the empty state otherwise', () => {
    useNotificationInboxStore.setState({ panelOpen: true })
    render(<HeaderNotificationBell />)
    expect(screen.getByTestId('notification-empty')).toBeTruthy()
    cleanup()

    useNotificationInboxStore.setState({ items: [make('a')], panelOpen: true })
    render(<HeaderNotificationBell />)
    expect(screen.getByTestId('notification-row-a')).toBeTruthy()
  })

  it('marks an entry unread again from its row action', () => {
    useNotificationInboxStore.setState({
      items: [make('a', '2026-11-19T01:00:00.000Z')],
      panelOpen: true
    })
    render(<HeaderNotificationBell />)
    expect(screen.getByTestId('notification-row-a').getAttribute('data-unread')).toBe('false')
    fireEvent.click(screen.getByTestId('notification-toggle-read-a'))
    expect(api.setRead).toHaveBeenCalledWith('a', false)
    expect(screen.getByTestId('notification-row-a').getAttribute('data-unread')).toBe('true')
  })

  it('opens the session, marks it read and closes the panel when a row is clicked', async () => {
    useNotificationInboxStore.setState({ items: [make('a')], panelOpen: true })
    render(<HeaderNotificationBell />)
    fireEvent.click(screen.getByText('"a" needs your answer'))
    expect(navigation.openNotificationTarget).toHaveBeenCalledWith(
      expect.objectContaining({ session_id: 'a' })
    )
    expect(api.setRead).toHaveBeenCalledWith('a', true)
    await waitFor(() => expect(useNotificationInboxStore.getState().panelOpen).toBe(false))
  })

  it('keeps the panel open when the target no longer exists', async () => {
    navigation.openNotificationTarget.mockResolvedValue(false)
    useNotificationInboxStore.setState({ items: [make('a')], panelOpen: true })
    render(<HeaderNotificationBell />)
    fireEvent.click(screen.getByText('"a" needs your answer'))
    await waitFor(() => expect(navigation.openNotificationTarget).toHaveBeenCalled())
    await Promise.resolve()
    expect(useNotificationInboxStore.getState().panelOpen).toBe(true)
  })

  it('marks all read and clears from the header actions', () => {
    useNotificationInboxStore.setState({ items: [make('a'), make('b')], panelOpen: true })
    render(<HeaderNotificationBell />)
    fireEvent.click(screen.getByTestId('notification-mark-all-read'))
    expect(api.markAllRead).toHaveBeenCalledOnce()
    fireEvent.click(screen.getByTestId('notification-clear'))
    expect(api.clear).toHaveBeenCalledOnce()
  })
})
