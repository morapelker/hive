// "Copy base path" in the "Go to project" switcher: Cmd+P on the highlighted row and a row's
// copy button put the path of the project's base (a git project's default worktree, a
// connection project's base instance) on the clipboard, without opening the project and
// without closing the switcher, and the row, the footer and a toast say so.

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/components/projects/LanguageIcon', () => ({
  LanguageIcon: () => <span data-testid="language-icon" />
}))
vi.mock('@/components/data-projects/DataProjectIcon', () => ({
  DataProjectIcon: () => <span data-testid="data-project-icon" />
}))
const toastMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn()
}))
vi.mock('@/lib/toast', () => ({ toast: toastMock, gitToast: {} }))

const clipboard = vi.hoisted(() => ({ works: true, texts: [] as string[] }))
vi.mock('@/lib/clipboard', () => ({
  copyTextToClipboard: async (text: string): Promise<boolean> => {
    if (clipboard.works) clipboard.texts.push(text)
    return clipboard.works
  }
}))

const platform = vi.hoisted(() => ({ mac: true }))
vi.mock('@/lib/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/platform')>()),
  isMac: () => platform.mac
}))

import { setRendererRpcClient } from '@/api/rpc-client'
import { useProjectSwitcherStore } from '@/stores/useProjectSwitcherStore'
import { useCommandPaletteStore } from '@/stores/useCommandPaletteStore'
import { useProjectStore } from '@/stores/useProjectStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { usePinnedStore } from '@/stores/usePinnedStore'
import { useKanbanStore } from '@/stores/useKanbanStore'
import { useSessionStore } from '@/stores/useSessionStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useWorktreeStatusStore } from '@/stores/useWorktreeStatusStore'
import { useDataProjectStore } from '@/stores/useDataProjectStore'
import { sampleDataProject, sampleGitProject } from '@/components/data-projects/data-project.sample'
import { ProjectSwitcher } from './ProjectSwitcher'

const NOW = Date.UTC(2026, 5, 15, 12, 0, 0)
const minutesAgo = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString()

/** name → minutes since it was last opened; the array order is the sidebar order. */
const GIT_PROJECTS: [name: string, openedMinutesAgo: number][] = [
  ['checkout-api', 9000],
  ['ledger-api', 40],
  ['ledger-core', 3],
  ['orders-web', 8000]
]

const projectPath = (name: string): string => `/Users/ana/code/${name}`

const worktree = (id: string, projectId: string, path: string, isDefault = false): never =>
  ({ id, project_id: projectId, name: id, path, is_default: isDefault }) as never

const BASE_INSTANCE = {
  id: 'stack-base',
  name: 'stack-base',
  status: 'active',
  path: '/Users/ana/.hive/connections/stack-base',
  pinned: 0,
  saved_project_id: 'checkout-stack',
  is_base: 1,
  members: []
}

function seedStores(): void {
  useProjectStore.setState({
    projects: [
      ...GIT_PROJECTS.map(([name, minutes], i) =>
        sampleGitProject(name, i, {
          path: projectPath(name),
          last_accessed_at: minutesAgo(minutes)
        })
      ),
      sampleGitProject('checkout-stack', 20, {
        kind: 'connection',
        path: '/Users/ana/.hive/connections/checkout-stack',
        last_accessed_at: minutesAgo(7000)
      })
    ] as never,
    selectedProjectId: null,
    expandedProjectIds: new Set()
  })
  useDataProjectStore.getState().reset()
  useDataProjectStore.setState({
    projects: [
      sampleDataProject({
        id: 'fixtures-db',
        name: 'fixtures-db',
        engine: 'sqlite',
        config: { filePath: '/Users/ana/data/fixtures.sqlite' },
        sortOrder: 21,
        lastAccessedAt: minutesAgo(6000)
      })
    ]
  })
  useWorktreeStore.setState({
    worktreesByProject: new Map([
      // The default worktree is not the first one listed.
      [
        'checkout-api',
        [
          worktree('wt-checkout-2', 'checkout-api', '/Users/ana/.hive-worktrees/checkout-api/fix'),
          worktree('wt-checkout', 'checkout-api', projectPath('checkout-api'), true)
        ]
      ],
      ['orders-web', [worktree('wt-orders', 'orders-web', projectPath('orders-web'), true)]]
      // ledger-api and ledger-core were never expanded: their worktrees are not loaded.
    ]),
    selectedWorktreeId: null,
    hydrateAllWorktrees: vi.fn(async () => {})
  })
  usePinnedStore.setState({
    pinnedWorktreeIds: new Set(['wt-orders']),
    pinnedConnectionIds: new Set(),
    pinnedProjectIds: new Set(['orders-web']),
    loaded: true
  })
  useConnectionStore.setState({ connections: [BASE_INSTANCE] as never, selectedConnectionId: null })
  useKanbanStore.setState({ isPinnedBoardActive: false, isPinnedBoardBehindSession: false })
  useSessionStore.setState({ sessionsByWorktree: new Map(), sessionsByConnection: new Map() })
  useWorktreeStatusStore.setState({ sessionStatuses: {} })
  useCommandPaletteStore.setState({ isOpen: false })
  useSettingsStore.setState({ vimModeEnabled: false })
}

function openSwitcher(): HTMLInputElement {
  render(<ProjectSwitcher />)
  act(() => useProjectSwitcherStore.getState().open())
  return screen.getByTestId('project-switcher-input') as HTMLInputElement
}

const activeRowName = (): string | null => {
  const active = screen
    .queryAllByTestId('project-switcher-row')
    .filter((row) => row.getAttribute('aria-selected') === 'true')
  expect(active.length).toBeLessThanOrEqual(1)
  return active[0] ? within(active[0]).getByTestId('project-switcher-row-name').textContent : null
}

const rowOf = (name: string): HTMLElement => {
  const row = screen
    .getAllByTestId('project-switcher-row')
    .find((r) => within(r).getByTestId('project-switcher-row-name').textContent === name)
  if (!row) throw new Error(`No row for ${name}`)
  return row
}

const copyButtonOf = (name: string): HTMLElement | null =>
  within(rowOf(name)).queryByTestId('project-switcher-row-copy-path')

const isMarkedCopied = (name: string): boolean =>
  copyButtonOf(name)?.getAttribute('data-copied') === 'true'

const copyHint = (): string | null =>
  screen.queryByTestId('project-switcher-copy-path-hint')?.textContent ?? null

const type = (input: HTMLInputElement, value: string): void => {
  fireEvent.change(input, { target: { value } })
}

const press = (input: HTMLElement, key: string, init: KeyboardEventInit = {}): void => {
  fireEvent.keyDown(input, { key, ...init })
}

/** Everything the copy awaits: the clipboard write and the result reaching the row. */
const settle = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
}

/** Cmd+P, then everything the copy awaits. */
const pressCopy = async (input: HTMLElement, init: KeyboardEventInit = {}): Promise<void> => {
  press(input, 'p', { metaKey: true, ...init })
  await settle()
}

/** Highlights the project by typing its name. */
const find = (input: HTMLInputElement, name: string): void => {
  type(input, name)
  expect(activeRowName()).toBe(name)
}

/** Nothing was opened: no project, worktree or database is selected and the switcher is open. */
const expectNothingOpened = (): void => {
  expect(useProjectStore.getState().selectedProjectId).toBeNull()
  expect(useWorktreeStore.getState().selectedWorktreeId).toBeNull()
  expect(useDataProjectStore.getState().selectedDataProjectId).toBeNull()
  expect(screen.getByTestId('project-switcher')).toBeInTheDocument()
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(NOW)
  platform.mac = true
  clipboard.works = true
  clipboard.texts = []
  setRendererRpcClient({
    request: (async () => undefined) as never,
    subscribe: () => () => {}
  })
  seedStores()
})

afterEach(() => {
  act(() => useProjectSwitcherStore.getState().close())
  cleanup()
  vi.useRealTimers()
})

describe('Cmd+P', () => {
  it('copies the full path of the highlighted project, keeps the switcher open and opens nothing', async () => {
    const input = openSwitcher()
    find(input, 'checkout-api')
    // The row shows the path with ~ for the home directory.
    expect(within(rowOf('checkout-api')).getByTestId('project-switcher-row-path').textContent).toBe(
      '~/code/checkout-api'
    )

    await pressCopy(input)

    // The default worktree's path, not the first worktree's.
    expect(clipboard.texts).toEqual(['/Users/ana/code/checkout-api'])
    expect(toastMock.success).toHaveBeenCalledWith('Path copied to clipboard', {
      description: '/Users/ana/code/checkout-api'
    })
    expectNothingOpened()
    // The query, the highlight and the focus are as they were.
    expect(input.value).toBe('checkout-api')
    expect(activeRowName()).toBe('checkout-api')
    expect(document.activeElement).toBe(input)
  })

  it('copies the project path when the worktrees of the project are not loaded', async () => {
    const input = openSwitcher()
    find(input, 'ledger-core')
    await pressCopy(input)
    expect(clipboard.texts).toEqual(['/Users/ana/code/ledger-core'])
  })

  it('copies the path of the base instance of a connection project', async () => {
    const input = openSwitcher()
    find(input, 'checkout-stack')
    await pressCopy(input)
    expect(clipboard.texts).toEqual(['/Users/ana/.hive/connections/stack-base'])
  })

  it('copies the directory of a connection project whose base instance is not loaded', async () => {
    useConnectionStore.setState({ connections: [] })
    const input = openSwitcher()
    find(input, 'checkout-stack')
    await pressCopy(input)
    expect(clipboard.texts).toEqual(['/Users/ana/.hive/connections/checkout-stack'])
  })

  it('says on the row and in the footer that it was copied, for a moment', async () => {
    const input = openSwitcher()
    type(input, 'ledger')
    press(input, 'ArrowDown')
    expect(activeRowName()).toBe('ledger-api')
    expect(copyHint()).toBe('⌘P copy path')
    expect(isMarkedCopied('ledger-api')).toBe(false)

    await pressCopy(input)

    expect(isMarkedCopied('ledger-api')).toBe(true)
    expect(copyButtonOf('ledger-api')?.getAttribute('title')).toBe('Base path copied')
    expect(copyHint()).toBe('⌘P path copied')
    // Only that row.
    expect(isMarkedCopied('ledger-core')).toBe(false)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500)
    })
    expect(isMarkedCopied('ledger-api')).toBe(true)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(isMarkedCopied('ledger-api')).toBe(false)
    expect(copyButtonOf('ledger-api')?.getAttribute('title')).toBe('Copy base path (⌘P)')
    expect(copyHint()).toBe('⌘P copy path')
  })

  it('moves the mark to the project copied last, and the footer follows the highlight', async () => {
    const input = openSwitcher()
    type(input, 'ledger')
    expect(activeRowName()).toBe('ledger-core')
    await pressCopy(input)
    expect(isMarkedCopied('ledger-core')).toBe(true)

    press(input, 'ArrowDown')
    expect(activeRowName()).toBe('ledger-api')
    // The highlighted row is not the copied one.
    expect(copyHint()).toBe('⌘P copy path')
    expect(isMarkedCopied('ledger-core')).toBe(true)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })
    await pressCopy(input)
    expect(clipboard.texts).toEqual(['/Users/ana/code/ledger-core', '/Users/ana/code/ledger-api'])
    expect(isMarkedCopied('ledger-core')).toBe(false)
    expect(isMarkedCopied('ledger-api')).toBe(true)
    // The moment starts again with the second copy.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })
    expect(isMarkedCopied('ledger-api')).toBe(true)
  })

  it('is kept from the app: the Pinned Board is not toggled behind the switcher', async () => {
    const seen: string[] = []
    const appShortcuts = (event: KeyboardEvent): void => {
      seen.push(event.key)
    }
    // Where the app's shortcut handlers listen.
    document.addEventListener('keydown', appShortcuts, true)
    try {
      const input = openSwitcher()
      const event = new KeyboardEvent('keydown', {
        key: 'p',
        metaKey: true,
        bubbles: true,
        cancelable: true
      })
      act(() => {
        input.dispatchEvent(event)
      })
      await settle()
      // Prevented, so the View menu's Cmd+P does not run either.
      expect(event.defaultPrevented).toBe(true)
      expect(seen).toEqual([])
      expect(clipboard.texts).toHaveLength(1)

      // Also on a database, where there is nothing to copy.
      find(input, 'fixtures-db')
      await pressCopy(input)
      expect(seen).toEqual([])
    } finally {
      document.removeEventListener('keydown', appShortcuts, true)
    }
  })

  it('copies nothing for a database, which has no path', async () => {
    const input = openSwitcher()
    find(input, 'fixtures-db')
    expect(copyHint()).toBeNull()
    expect(copyButtonOf('fixtures-db')).toBeNull()

    await pressCopy(input)

    expect(clipboard.texts).toEqual([])
    expect(toastMock.success).not.toHaveBeenCalled()
    expect(toastMock.error).not.toHaveBeenCalled()
    expectNothingOpened()
  })

  it('copies nothing when no project matches', async () => {
    const input = openSwitcher()
    type(input, 'zzzz')
    expect(activeRowName()).toBeNull()
    expect(copyHint()).toBeNull()
    await pressCopy(input)
    expect(clipboard.texts).toEqual([])
  })

  it('copies once while the key is held', async () => {
    const input = openSwitcher()
    find(input, 'ledger-api')
    await pressCopy(input)
    await pressCopy(input, { repeat: true })
    await pressCopy(input, { repeat: true })
    expect(clipboard.texts).toEqual(['/Users/ana/code/ledger-api'])
  })

  it('is Cmd+P alone: with another modifier the key is left to the app', async () => {
    const seen: string[] = []
    const appShortcuts = (event: KeyboardEvent): void => {
      seen.push(`${event.shiftKey ? 'shift+' : ''}${event.altKey ? 'alt+' : ''}${event.key}`)
    }
    document.addEventListener('keydown', appShortcuts, true)
    try {
      const input = openSwitcher()
      find(input, 'ledger-api')
      await pressCopy(input, { key: 'P', shiftKey: true })
      await pressCopy(input, { altKey: true })
      await pressCopy(input, { ctrlKey: true })
      expect(clipboard.texts).toEqual([])
      expect(seen).toEqual(['shift+P', 'alt+p', 'p'])
    } finally {
      document.removeEventListener('keydown', appShortcuts, true)
    }
  })

  it('says so in a toast when the clipboard cannot be written, and marks nothing', async () => {
    clipboard.works = false
    const input = openSwitcher()
    find(input, 'ledger-api')

    await pressCopy(input)

    expect(toastMock.error).toHaveBeenCalledWith('Failed to copy to clipboard')
    expect(toastMock.success).not.toHaveBeenCalled()
    expect(isMarkedCopied('ledger-api')).toBe(false)
    expect(copyHint()).toBe('⌘P copy path')
    expectNothingOpened()
  })

  it('copies a picked project too, while projects are being picked for a connection', async () => {
    const input = openSwitcher()
    find(input, 'ledger-api')
    press(input, 'Enter', { shiftKey: true })
    expect(rowOf('ledger-api').getAttribute('data-picked')).toBe('true')
    // Back up to the picked project, above the list.
    press(input, 'ArrowUp')
    expect(activeRowName()).toBe('ledger-api')

    await pressCopy(input)

    expect(clipboard.texts).toEqual(['/Users/ana/code/ledger-api'])
    expect(isMarkedCopied('ledger-api')).toBe(true)
    expect(rowOf('ledger-api').getAttribute('data-picked')).toBe('true')
  })

  it('is Ctrl+P off macOS, and the footer and the button say so', async () => {
    platform.mac = false
    const input = openSwitcher()
    find(input, 'ledger-api')
    expect(copyHint()).toBe('ctrl P copy path')
    expect(copyButtonOf('ledger-api')?.getAttribute('title')).toBe('Copy base path (ctrl P)')

    // Cmd is not the key here.
    await pressCopy(input)
    expect(clipboard.texts).toEqual([])

    press(input, 'p', { ctrlKey: true })
    await settle()
    expect(clipboard.texts).toEqual(['/Users/ana/code/ledger-api'])
  })
})

describe("a row's copy button", () => {
  it('copies the base path of its project without opening it', async () => {
    const input = openSwitcher()
    // orders-web is highlighted; the button of another row is clicked.
    expect(activeRowName()).toBe('orders-web')
    const button = copyButtonOf('checkout-api')!
    expect(button.getAttribute('aria-label')).toBe('Copy base path: checkout-api')
    expect(button.getAttribute('title')).toBe('Copy base path (⌘P)')

    fireEvent.click(button)
    await settle()

    expect(clipboard.texts).toEqual(['/Users/ana/code/checkout-api'])
    expect(isMarkedCopied('checkout-api')).toBe(true)
    expect(isMarkedCopied('orders-web')).toBe(false)
    expectNothingOpened()
    expect(document.activeElement).toBe(input)
  })

  it('is on every project with a path, and not on a database', () => {
    openSwitcher()
    for (const name of ['orders-web', 'checkout-api', 'ledger-core', 'checkout-stack']) {
      expect(copyButtonOf(name)).not.toBeNull()
    }
    expect(copyButtonOf('fixtures-db')).toBeNull()
  })
})
