// Cmd+Shift+P pulls (it used to push; Push moved to Cmd+Shift+U). The pull lands on the worktree
// on screen, and with a project selected in the sidebar and none of its worktrees open, on the
// project's base checkout. With a connection on screen it is the connection's "Pull all". The
// Git menu's Pull item does the same.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts'
import { sampleDataProject, sampleGitProject } from '@/components/data-projects/data-project.sample'
import { useConnectionGitBusyStore } from '@/lib/connection-push-pull'
import { DEFAULT_SHORTCUTS, formatBinding } from '@/lib/keyboard-shortcuts'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useDataProjectStore } from '@/stores/useDataProjectStore'
import { useGitStore } from '@/stores/useGitStore'
import { useProjectStore } from '@/stores/useProjectStore'
import { useSessionStore } from '@/stores/useSessionStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useShortcutStore } from '@/stores/useShortcutStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'

vi.mock('@/api/settings-api', () => ({
  settingsApi: {
    onSettingsUpdated: vi.fn(() => vi.fn()),
    loadCustomCommandsFile: vi.fn().mockResolvedValue({ success: false })
  }
}))
vi.mock('@/api/db-api', () => ({
  dbApi: {
    setting: { get: vi.fn().mockResolvedValue(null), set: vi.fn().mockResolvedValue(undefined) },
    project: { touch: vi.fn().mockResolvedValue(undefined) },
    worktree: { touch: vi.fn().mockResolvedValue(undefined) }
  }
}))
vi.mock('@/api/pet-api', () => ({
  petApi: { updateSettings: vi.fn().mockResolvedValue(undefined) }
}))
vi.mock('@/api/data-projects-api', () => ({
  dataProjectsApi: {
    touch: vi.fn().mockResolvedValue(undefined),
    onStatus: vi.fn(() => vi.fn())
  }
}))
const menu = vi.hoisted(() => ({ handlers: new Map<string, () => void>() }))
vi.mock('@/api/system-api', () => ({
  systemApi: {
    onNewSessionShortcut: vi.fn(() => vi.fn()),
    onFileSearchShortcut: vi.fn(() => vi.fn()),
    onCloseSessionShortcut: vi.fn(() => vi.fn()),
    onMenuAction: (channel: string, handler: () => void) => {
      menu.handlers.set(channel, handler)
      return vi.fn()
    },
    updateMenuState: vi.fn().mockResolvedValue(undefined)
  }
}))
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn()
}))
vi.mock('@/lib/toast', () => ({ toast }))

const initial = {
  session: useSessionStore.getState(),
  data: useDataProjectStore.getState(),
  project: useProjectStore.getState(),
  worktree: useWorktreeStore.getState(),
  connection: useConnectionStore.getState(),
  git: useGitStore.getState(),
  settings: useSettingsStore.getState()
}

function Harness(): React.JSX.Element {
  useKeyboardShortcuts()
  return (
    <>
      <textarea data-testid="chat-input" />
      <button type="button" data-testid="toolbar-button">
        History
      </button>
    </>
  )
}

const push = vi.fn(async () => ({ success: true }))
const pull = vi.fn(async () => ({ success: true }))

/** Presses a Cmd+Shift key outside any text field. `true` = the app took it. */
const pressCmdShift = (key: string): boolean =>
  !fireEvent.keyDown(screen.getByTestId('toolbar-button'), { key, metaKey: true, shiftKey: true })

const worktree = (id: string, path: string, isDefault: boolean): unknown => ({
  id,
  path,
  is_default: isDefault
})

beforeEach(() => {
  menu.handlers.clear()
  useShortcutStore.setState({ customBindings: {} })
  useGitStore.setState({ push, pull, isPushing: false, isPulling: false } as never)
  useConnectionGitBusyStore.setState({ push: false, pull: false })
  useDataProjectStore.setState({ projects: [], selectedDataProjectId: null })
  useConnectionStore.setState({ connections: [], selectedConnectionId: null })
  useProjectStore.setState({
    projects: [sampleGitProject('checkout-api', 0), sampleGitProject('orders-web', 1)] as never,
    selectedProjectId: null
  })
  useWorktreeStore.setState({
    selectedWorktreeId: null,
    worktreesByProject: new Map([
      [
        'checkout-api',
        [
          worktree('wt-base', '/repo/checkout-api', true),
          worktree('wt-feature', '/worktrees/checkout-api/feature', false)
        ]
      ]
    ])
  } as never)
  useSessionStore.setState({ activeSessionId: null, activeWorktreeId: null } as never)
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  useSessionStore.setState(initial.session, true)
  useDataProjectStore.setState(initial.data, true)
  useProjectStore.setState(initial.project, true)
  useWorktreeStore.setState(initial.worktree, true)
  useConnectionStore.setState(initial.connection, true)
  useGitStore.setState(initial.git, true)
  useSettingsStore.setState(initial.settings, true)
})

describe('the default git keys', () => {
  const defaultKey = (id: string): string =>
    formatBinding(DEFAULT_SHORTCUTS.find((s) => s.id === id)!.defaultBinding)

  it('put Pull on Cmd+Shift+P and Push on Cmd+Shift+U, with no other action on either', () => {
    expect(DEFAULT_SHORTCUTS.find((s) => s.id === 'git:pull')!.defaultBinding).toEqual({
      key: 'p',
      modifiers: ['meta', 'shift']
    })
    expect(DEFAULT_SHORTCUTS.find((s) => s.id === 'git:push')!.defaultBinding).toEqual({
      key: 'u',
      modifiers: ['meta', 'shift']
    })
    const taken = DEFAULT_SHORTCUTS.filter(
      (s) => defaultKey(s.id) === defaultKey('git:pull') || defaultKey(s.id) === defaultKey('git:push')
    ).map((s) => s.id)
    expect(taken.sort()).toEqual(['git:pull', 'git:push'])
  })
})

describe('Cmd+Shift+P', () => {
  it('pulls the worktree on screen and pushes nothing', () => {
    useProjectStore.setState({ selectedProjectId: 'checkout-api' })
    useSessionStore.setState({ activeWorktreeId: 'wt-feature' } as never)
    render(<Harness />)

    expect(pressCmdShift('p')).toBe(true)

    expect(pull).toHaveBeenCalledTimes(1)
    expect(pull).toHaveBeenCalledWith('/worktrees/checkout-api/feature')
    expect(push).not.toHaveBeenCalled()
  })

  it('pulls the base checkout of the selected project when none of its worktrees is open', () => {
    useProjectStore.setState({ selectedProjectId: 'checkout-api' })
    render(<Harness />)

    pressCmdShift('p')

    expect(pull).toHaveBeenCalledWith('/repo/checkout-api')
    expect(push).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('pulls the project folder when the project was never expanded (worktrees not loaded)', () => {
    useProjectStore.setState({ selectedProjectId: 'orders-web' })
    render(<Harness />)

    pressCmdShift('p')

    expect(pull).toHaveBeenCalledWith('/repo/orders-web')
  })

  it('keeps to the worktree on screen when another project is highlighted in the sidebar', () => {
    useProjectStore.setState({ selectedProjectId: 'orders-web' })
    useSessionStore.setState({ activeWorktreeId: 'wt-feature' } as never)
    render(<Harness />)

    pressCmdShift('p')

    expect(pull).toHaveBeenCalledWith('/worktrees/checkout-api/feature')
  })

  it('says what is missing when neither a project nor a worktree is selected', () => {
    render(<Harness />)

    pressCmdShift('p')

    expect(pull).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('Please select a project or worktree first')
  })

  it('pulls nothing for a connection project with no instance of it on screen', () => {
    useProjectStore.setState({
      projects: [
        sampleGitProject('checkout-api', 0),
        sampleGitProject('stack', 1, { kind: 'connection', path: '' })
      ] as never,
      selectedProjectId: 'stack'
    })
    render(<Harness />)

    pressCmdShift('p')

    expect(pull).not.toHaveBeenCalled()
  })

  it('pulls nothing behind an open data project', () => {
    useProjectStore.setState({ selectedProjectId: 'checkout-api' })
    useDataProjectStore.setState({ projects: [sampleDataProject()], selectedDataProjectId: 'dp-1' })
    render(<Harness />)

    pressCmdShift('p')

    expect(pull).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('does not start a second pull while one is running', () => {
    useProjectStore.setState({ selectedProjectId: 'checkout-api' })
    useGitStore.setState({ isPulling: true } as never)
    render(<Harness />)

    pressCmdShift('p')

    expect(pull).not.toHaveBeenCalled()
  })

  it('is left to the text field while typing', () => {
    useProjectStore.setState({ selectedProjectId: 'checkout-api' })
    render(<Harness />)

    fireEvent.keyDown(screen.getByTestId('chat-input'), { key: 'p', metaKey: true, shiftKey: true })

    expect(pull).not.toHaveBeenCalled()
  })

  it('reports a pull that failed, and stays quiet about a cancelled pull setup', async () => {
    useProjectStore.setState({ selectedProjectId: 'checkout-api' })
    render(<Harness />)

    pull.mockResolvedValueOnce({ success: false, error: 'no upstream' } as never)
    pressCmdShift('p')
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith('no upstream'))

    toast.error.mockClear()
    pull.mockResolvedValueOnce({ success: false, cancelled: true } as never)
    pressCmdShift('p')
    await Promise.resolve()
    expect(toast.error).not.toHaveBeenCalled()
  })
})

describe('Cmd+Shift+P with a connection on screen', () => {
  const member = (project: string, worktreePath: string): unknown => ({
    id: `m-${project}`,
    connection_id: 'conn-1',
    worktree_id: `wt-${project}`,
    project_id: project,
    symlink_name: project,
    worktree_name: 'feature',
    worktree_branch: 'feature',
    worktree_path: worktreePath,
    project_name: project
  })
  const tracking = (upstream: string | null): unknown => ({
    name: 'feature',
    ahead: 0,
    behind: 0,
    tracking: upstream
  })

  beforeEach(() => {
    useConnectionStore.setState({
      connections: [
        {
          id: 'conn-1',
          name: 'stack',
          members: [
            member('checkout-api', '/worktrees/checkout-api/feature'),
            member('orders-web', '/worktrees/orders-web/feature'),
            member('docs', '/worktrees/docs/feature')
          ]
        }
      ] as never,
      selectedConnectionId: 'conn-1',
      connectionGitView: 'connection'
    })
    useGitStore.setState({
      branchInfoByWorktree: new Map([
        ['/worktrees/checkout-api/feature', tracking('origin/feature')],
        ['/worktrees/orders-web/feature', tracking('origin/feature')],
        ['/worktrees/docs/feature', tracking(null)],
        ['/repo/checkout-api', tracking('origin/main')]
      ])
    } as never)
    // A git project stays selected behind the connection: it is not what the key pulls.
    useProjectStore.setState({ selectedProjectId: 'checkout-api' })
  })

  it('pulls every member with an upstream, like the Pull all button, in one toast', async () => {
    render(<Harness />)

    expect(pressCmdShift('p')).toBe(true)

    await vi.waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Pulled 2 repos', {
        description: '1 repo without upstream skipped'
      })
    )
    expect(pull.mock.calls).toEqual([
      ['/worktrees/checkout-api/feature'],
      ['/worktrees/orders-web/feature']
    ])
    expect(push).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('does the same from the Git menu', async () => {
    render(<Harness />)

    menu.handlers.get('menu:pull')!()

    await vi.waitFor(() => expect(pull).toHaveBeenCalledTimes(2))
  })

  it("pulls the members' base checkouts in the base git view", async () => {
    useConnectionStore.setState({ connectionGitView: 'base' })
    render(<Harness />)

    pressCmdShift('p')

    await vi.waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith('Pulled 1 repo', { description: undefined })
    )
    expect(pull.mock.calls).toEqual([['/repo/checkout-api']])
  })

  it('names the repos that failed and goes on to the next', async () => {
    pull.mockResolvedValueOnce({ success: false, error: 'diverged' } as never)
    render(<Harness />)

    pressCmdShift('p')

    await vi.waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('Pull failed for 1 of 2 repos', {
        description: 'checkout-api: diverged'
      })
    )
    expect(pull).toHaveBeenCalledTimes(2)
  })

  it('shows as running to the Pull all button, and does not start a second one', async () => {
    let finish: (result: { success: boolean }) => void = () => undefined
    pull.mockImplementationOnce(
      () =>
        new Promise<{ success: boolean }>((resolve) => {
          finish = resolve
        })
    )
    render(<Harness />)

    pressCmdShift('p')
    expect(useConnectionGitBusyStore.getState().pull).toBe(true)
    pressCmdShift('p')
    menu.handlers.get('menu:pull')!()

    finish({ success: true })
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1))
    expect(pull).toHaveBeenCalledTimes(2)
    expect(useConnectionGitBusyStore.getState().pull).toBe(false)
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('waits for a Push all that is running', () => {
    useConnectionGitBusyStore.setState({ push: true })
    render(<Harness />)

    pressCmdShift('p')

    expect(pull).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('says so when no member has an upstream, as the disabled button does', () => {
    useGitStore.setState({ branchInfoByWorktree: new Map() } as never)
    render(<Harness />)

    pressCmdShift('p')

    expect(pull).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('No repo has an upstream branch')
  })

  it('says so for a connection with nothing in it, and never pulls the project behind it', () => {
    useConnectionStore.setState({ connections: [] })
    render(<Harness />)

    pressCmdShift('p')

    expect(pull).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('This connection has no repos to pull')
  })

  it('pulls the one worktree again once a worktree is selected', () => {
    useWorktreeStore.setState({ selectedWorktreeId: 'wt-feature' } as never)
    useSessionStore.setState({ activeWorktreeId: 'wt-feature' } as never)
    render(<Harness />)

    pressCmdShift('p')

    expect(pull.mock.calls).toEqual([['/worktrees/checkout-api/feature']])
  })

  it('pulls nothing behind an open data project', () => {
    useDataProjectStore.setState({ projects: [sampleDataProject()], selectedDataProjectId: 'dp-1' })
    render(<Harness />)

    pressCmdShift('p')

    expect(pull).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
  })
})

describe('Cmd+Shift+U and Cmd+Shift+L', () => {
  it('Cmd+Shift+U pushes the worktree on screen', () => {
    useSessionStore.setState({ activeWorktreeId: 'wt-feature' } as never)
    render(<Harness />)

    pressCmdShift('u')

    expect(push).toHaveBeenCalledWith('/worktrees/checkout-api/feature')
    expect(pull).not.toHaveBeenCalled()
  })

  it('Cmd+Shift+U never pushes a project that is only selected', () => {
    useProjectStore.setState({ selectedProjectId: 'checkout-api' })
    render(<Harness />)

    pressCmdShift('u')

    expect(push).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith('Please select a worktree first')
  })

  it('Cmd+Shift+L, the old pull key, neither pulls nor pushes', () => {
    useSessionStore.setState({ activeWorktreeId: 'wt-feature' } as never)
    render(<Harness />)

    expect(pressCmdShift('l')).toBe(false)

    expect(pull).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
  })
})

describe('the Git menu', () => {
  it('Pull pulls the selected project like the shortcut', () => {
    useProjectStore.setState({ selectedProjectId: 'checkout-api' })
    render(<Harness />)

    menu.handlers.get('menu:pull')!()

    expect(pull).toHaveBeenCalledWith('/repo/checkout-api')
  })
})
