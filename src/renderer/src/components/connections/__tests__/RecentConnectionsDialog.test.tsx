import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { RecentConnectionsDialog } from '../RecentConnectionsDialog'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useProjectStore } from '@/stores/useProjectStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import type { RecentConnectionEntry } from '@shared/types/connection'

vi.mock('@/api/connection-api', () => ({
  connectionApi: {
    getRecentConnections: vi.fn(),
    setRecentConnectionNote: vi.fn()
  }
}))

import { connectionApi } from '@/api/connection-api'

const alpha = { id: 'proj-a', name: 'alpha-service', path: '/repo/alpha-service' }
const beta = { id: 'proj-b', name: 'beta-web', path: '/repo/beta-web' }
const gamma = { id: 'proj-c', name: 'gamma-api', path: '/repo/gamma-api' }

function entry(
  id: string,
  projects: (typeof alpha)[],
  note: string | null = null
): RecentConnectionEntry {
  return {
    id,
    project_set_key: projects.map((p) => p.id).join('|'),
    projects,
    last_used_at: '2026-07-01T00:00:00.000Z',
    use_count: 1,
    note
  }
}

const entries = [
  entry('e1', [alpha, beta]),
  entry('e2', [alpha, gamma]),
  entry('e3', [beta, gamma])
]

function setStoreProjects(projects: (typeof alpha)[]): void {
  useProjectStore.setState({ projects } as never)
}

// The "Pull latest from origin" switch is a setting now: every test starts with it as a new
// install has it, and with the single-worktree setting on as well.
beforeEach(() => {
  useSettingsStore.setState({ pullBeforeConnection: true, autoPullBeforeWorktree: true })
})

async function renderDialog(data: RecentConnectionEntry[] = entries): Promise<void> {
  vi.mocked(connectionApi.getRecentConnections).mockResolvedValue({
    success: true,
    entries: data
  })
  render(<RecentConnectionsDialog open onOpenChange={() => {}} />)
  await waitFor(() =>
    expect(screen.queryByTestId('recent-connections-loading')).not.toBeInTheDocument()
  )
}

/**
 * The options of a create with nothing typed in the name field: the pull switch and the
 * progress callbacks are always there, a display name is not.
 */
const NO_CONNECTION_NAME = expect.not.objectContaining({ customName: expect.anything() })

describe('RecentConnectionsDialog project filter panel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setStoreProjects([])
  })

  it('lists the unique projects from all entries in the project panel', async () => {
    await renderDialog()

    const panel = screen.getByTestId('recent-connections-project-list')
    expect(within(panel).getByText('alpha-service')).toBeInTheDocument()
    expect(within(panel).getByText('beta-web')).toBeInTheDocument()
    expect(within(panel).getByText('gamma-api')).toBeInTheDocument()
    // Unique: alpha appears in two entries but is listed once
    expect(within(panel).getAllByText('alpha-service')).toHaveLength(1)
  })

  it('filters projects with fuzzy subsequence matching like the sidebar', async () => {
    await renderDialog()

    const input = screen.getByTestId('recent-connections-project-filter')
    // "gapi" is a subsequence of "gamma-api" but not of the others
    await userEvent.type(input, 'gapi')

    const panel = screen.getByTestId('recent-connections-project-list')
    expect(within(panel).getByText('gamma-api')).toBeInTheDocument()
    expect(within(panel).queryByText('alpha-service')).not.toBeInTheDocument()
    expect(within(panel).queryByText('beta-web')).not.toBeInTheDocument()
  })

  it('selecting a project filters entries to connections containing it', async () => {
    await renderDialog()

    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-a'))

    expect(screen.getByTestId('recent-connection-row-e1')).toBeInTheDocument()
    expect(screen.getByTestId('recent-connection-row-e2')).toBeInTheDocument()
    expect(screen.queryByTestId('recent-connection-row-e3')).not.toBeInTheDocument()
  })

  it('shows only the unselected projects prefixed with + in each row', async () => {
    await renderDialog()

    // Before selection: full names joined with +
    expect(screen.getByTestId('recent-connection-row-e1')).toHaveTextContent(
      'alpha-service + beta-web'
    )

    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-a'))

    const row1 = screen.getByTestId('recent-connection-row-e1')
    expect(row1).toHaveTextContent('+ beta-web')
    expect(row1).not.toHaveTextContent('alpha-service')
    expect(screen.getByTestId('recent-connection-row-e2')).toHaveTextContent('+ gamma-api')
  })

  it('requires all selected projects and hides them from row labels', async () => {
    await renderDialog([...entries, entry('e4', [alpha, beta, gamma])])

    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-a'))
    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-b'))

    // Only entries containing both alpha and beta remain
    expect(screen.getByTestId('recent-connection-row-e1')).toBeInTheDocument()
    expect(screen.getByTestId('recent-connection-row-e4')).toBeInTheDocument()
    expect(screen.queryByTestId('recent-connection-row-e2')).not.toBeInTheDocument()
    expect(screen.queryByTestId('recent-connection-row-e3')).not.toBeInTheDocument()

    // e4 shows only the remaining project; e1 has no remaining projects
    expect(screen.getByTestId('recent-connection-row-e4')).toHaveTextContent('+ gamma-api')
    const row1 = screen.getByTestId('recent-connection-row-e1')
    expect(row1).not.toHaveTextContent('alpha-service')
    expect(row1).not.toHaveTextContent('beta-web')
  })

  it('shows selected projects as chips at the top and removes them on click', async () => {
    await renderDialog()

    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-a'))

    const chips = screen.getByTestId('recent-connections-selected-projects')
    expect(within(chips).getByText('alpha-service')).toBeInTheDocument()

    await userEvent.click(screen.getByTestId('recent-connections-selected-chip-proj-a'))

    expect(screen.queryByTestId('recent-connections-selected-projects')).not.toBeInTheDocument()
    // All rows are back with full labels
    expect(screen.getByTestId('recent-connection-row-e3')).toBeInTheDocument()
    expect(screen.getByTestId('recent-connection-row-e1')).toHaveTextContent(
      'alpha-service + beta-web'
    )
  })

  it('combines the text filter with the project selection', async () => {
    await renderDialog([...entries, entry('e5', [alpha, beta], 'release pair')])

    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-a'))
    await userEvent.type(screen.getByTestId('recent-connections-filter'), 'release')

    expect(screen.getByTestId('recent-connection-row-e5')).toBeInTheDocument()
    expect(screen.queryByTestId('recent-connection-row-e1')).not.toBeInTheDocument()
    expect(screen.queryByTestId('recent-connection-row-e2')).not.toBeInTheDocument()
  })
})

describe('RecentConnectionsDialog all-projects panel', () => {
  const delta = { id: 'proj-d', name: 'delta-cli', path: '/repo/delta-cli' }
  const epsilon = { id: 'proj-e', name: 'epsilon-lib', path: '/repo/epsilon-lib' }

  beforeEach(() => {
    vi.clearAllMocks()
    setStoreProjects([])
  })

  it('lists app projects that appear in no recent connection', async () => {
    setStoreProjects([alpha, delta])
    await renderDialog()

    const panel = screen.getByTestId('recent-connections-project-list')
    expect(within(panel).getByText('delta-cli')).toBeInTheDocument()
    // Entry-only projects remain listed alongside store projects, deduped
    expect(within(panel).getAllByText('alpha-service')).toHaveLength(1)
    expect(within(panel).getByText('beta-web')).toBeInTheDocument()
  })

  it('prefers the current app name over the recorded entry snapshot', async () => {
    setStoreProjects([{ ...alpha, name: 'alpha-renamed' }])
    await renderDialog()

    const panel = screen.getByTestId('recent-connections-project-list')
    expect(within(panel).getByText('alpha-renamed')).toBeInTheDocument()
    expect(within(panel).queryByText('alpha-service')).not.toBeInTheDocument()
  })

  it('creates a connection from app projects never used together before', async () => {
    const quickCreateConnection = vi.fn().mockResolvedValue('conn-2')
    useConnectionStore.setState({ quickCreateConnection } as never)
    setStoreProjects([delta, epsilon])
    await renderDialog([])

    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-d'))
    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-e'))

    // The zero-entries empty state must not hide the synthetic selection row
    expect(screen.queryByTestId('recent-connections-empty')).not.toBeInTheDocument()
    await userEvent.click(screen.getByTestId('recent-connection-row-selected-combo'))
    await userEvent.click(screen.getByTestId('recent-connections-create-button'))

    await waitFor(() =>
      expect(quickCreateConnection).toHaveBeenCalledWith(
        [delta, epsilon],
        expect.objectContaining({ autoPull: true })
      )
    )
  })

  it('filters store projects with the same fuzzy matching as the sidebar', async () => {
    setStoreProjects([delta, epsilon])
    await renderDialog([])

    await userEvent.type(screen.getByTestId('recent-connections-project-filter'), 'dcli')

    const panel = screen.getByTestId('recent-connections-project-list')
    expect(within(panel).getByText('delta-cli')).toBeInTheDocument()
    expect(within(panel).queryByText('epsilon-lib')).not.toBeInTheDocument()
  })
})

describe('RecentConnectionsDialog pinned selection row', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setStoreProjects([])
  })

  it('does not show the selection row with fewer than 2 projects selected', async () => {
    await renderDialog()

    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-a'))

    expect(screen.queryByTestId('recent-connection-row-selected-combo')).not.toBeInTheDocument()
  })

  it('pins a synthetic row with exactly the selected projects when no entry matches', async () => {
    // alpha+beta+gamma exists in no entry
    await renderDialog()

    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-a'))
    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-b'))
    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-c'))

    const combo = screen.getByTestId('recent-connection-row-selected-combo')
    expect(combo).toHaveTextContent('alpha-service + beta-web + gamma-api')
    expect(combo).toHaveTextContent('New connection from selected projects')
    // No entry contains all three, but the no-match empty state must not replace the row
    expect(screen.queryByTestId('recent-connections-no-match')).not.toBeInTheDocument()
  })

  it('creates a new connection from the synthetic selection row', async () => {
    const quickCreateConnection = vi.fn().mockResolvedValue('conn-1')
    useConnectionStore.setState({ quickCreateConnection } as never)
    const onOpenChange = vi.fn()

    vi.mocked(connectionApi.getRecentConnections).mockResolvedValue({
      success: true,
      entries
    })
    render(<RecentConnectionsDialog open onOpenChange={onOpenChange} />)
    await waitFor(() =>
      expect(screen.queryByTestId('recent-connections-loading')).not.toBeInTheDocument()
    )

    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-a'))
    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-b'))
    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-c'))
    await userEvent.click(screen.getByTestId('recent-connection-row-selected-combo'))
    await userEvent.click(screen.getByTestId('recent-connections-create-button'))

    await waitFor(() =>
      expect(quickCreateConnection).toHaveBeenCalledWith(
        [alpha, beta, gamma],
        expect.objectContaining({ autoPull: true })
      )
    )
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('passes the typed connection name to quickCreateConnection', async () => {
    const quickCreateConnection = vi.fn().mockResolvedValue('conn-1')
    useConnectionStore.setState({ quickCreateConnection } as never)

    vi.mocked(connectionApi.getRecentConnections).mockResolvedValue({
      success: true,
      entries
    })
    render(<RecentConnectionsDialog open onOpenChange={vi.fn()} />)
    await waitFor(() =>
      expect(screen.queryByTestId('recent-connections-loading')).not.toBeInTheDocument()
    )

    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-a'))
    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-b'))
    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-c'))
    await userEvent.click(screen.getByTestId('recent-connection-row-selected-combo'))
    await userEvent.type(screen.getByTestId('recent-connections-name-input'), '  Checkout flow  ')
    await userEvent.click(screen.getByTestId('recent-connections-create-button'))

    await waitFor(() =>
      expect(quickCreateConnection).toHaveBeenCalledWith(
        [alpha, beta, gamma],
        expect.objectContaining({ customName: 'Checkout flow' })
      )
    )
    // No worktree name was typed, so none is asked for.
    expect(quickCreateConnection.mock.calls[0][1]).not.toHaveProperty('worktreeName')
  })

  it('passes the typed worktree name, as a branch name, to quickCreateConnection', async () => {
    const quickCreateConnection = vi.fn().mockResolvedValue('conn-1')
    useConnectionStore.setState({ quickCreateConnection } as never)

    vi.mocked(connectionApi.getRecentConnections).mockResolvedValue({
      success: true,
      entries
    })
    render(<RecentConnectionsDialog open onOpenChange={vi.fn()} />)
    await waitFor(() =>
      expect(screen.queryByTestId('recent-connections-loading')).not.toBeInTheDocument()
    )

    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-a'))
    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-b'))
    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-c'))
    await userEvent.click(screen.getByTestId('recent-connection-row-selected-combo'))
    const input = screen.getByTestId('recent-connections-worktree-name-input')
    await userEvent.type(input, 'VLC-123 Checkout flow!-')
    // What is typed is shown as the branch name it will be
    expect(input).toHaveValue('vlc-123-checkout-flow-')
    await userEvent.click(screen.getByTestId('recent-connections-create-button'))

    await waitFor(() =>
      expect(quickCreateConnection).toHaveBeenCalledWith(
        [alpha, beta, gamma],
        expect.objectContaining({ worktreeName: 'vlc-123-checkout-flow' })
      )
    )
  })

  it('pins the exact matching entry first instead of a synthetic row', async () => {
    await renderDialog()

    // beta+gamma matches e3, which normally sorts last
    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-b'))
    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-c'))

    expect(screen.queryByTestId('recent-connection-row-selected-combo')).not.toBeInTheDocument()
    const rows = screen.getAllByTestId(/^recent-connection-row-/)
    expect(rows[0]).toHaveAttribute('data-testid', 'recent-connection-row-e3')
  })

  it('keeps the pinned exact match visible even when the text filter excludes it', async () => {
    await renderDialog()

    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-b'))
    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-c'))
    await userEvent.type(screen.getByTestId('recent-connections-filter'), 'zzz-no-match')

    expect(screen.getByTestId('recent-connection-row-e3')).toBeInTheDocument()
  })

  it('moves the selection to the exact match when the combination gains one', async () => {
    const quickCreateConnection = vi.fn().mockResolvedValue('conn-1')
    useConnectionStore.setState({ quickCreateConnection } as never)
    await renderDialog()

    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-a'))
    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-b'))
    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-c'))

    // Deselect gamma: alpha+beta matches e1 exactly, so the synthetic row vanishes
    // and e1 -- now the first row -- is the one Create uses
    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-c'))

    expect(screen.queryByTestId('recent-connection-row-selected-combo')).not.toBeInTheDocument()
    await userEvent.click(screen.getByTestId('recent-connections-create-button'))
    await waitFor(() =>
      expect(quickCreateConnection).toHaveBeenCalledWith([alpha, beta], NO_CONNECTION_NAME)
    )
  })

  it('pre-selects the new-combination row once 2+ projects are picked', async () => {
    const quickCreateConnection = vi.fn().mockResolvedValue('conn-1')
    useConnectionStore.setState({ quickCreateConnection } as never)
    await renderDialog()

    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-a'))
    expect(screen.getByTestId('recent-connections-create-button')).toBeDisabled()

    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-b'))
    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-c'))

    // No click on the row: Create already targets the selected combination
    await userEvent.click(screen.getByTestId('recent-connections-create-button'))
    await waitFor(() =>
      expect(quickCreateConnection).toHaveBeenCalledWith([alpha, beta, gamma], NO_CONNECTION_NAME)
    )
  })

  it('pre-selects the matching recent connection when the picked projects match one', async () => {
    const quickCreateConnection = vi.fn().mockResolvedValue('conn-1')
    useConnectionStore.setState({ quickCreateConnection } as never)
    await renderDialog()

    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-b'))
    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-c'))

    await userEvent.click(screen.getByTestId('recent-connections-create-button'))
    await waitFor(() =>
      expect(quickCreateConnection).toHaveBeenCalledWith([beta, gamma], NO_CONNECTION_NAME)
    )
  })

  it('keeps a row the user clicks after picking projects', async () => {
    const quickCreateConnection = vi.fn().mockResolvedValue('conn-1')
    useConnectionStore.setState({ quickCreateConnection } as never)
    await renderDialog([...entries, entry('e4', [alpha, beta, gamma])])

    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-a'))
    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-b'))
    // alpha+beta pre-selects e1; the user picks the alpha+beta+gamma row instead
    await userEvent.click(screen.getByTestId('recent-connection-row-e4'))

    await userEvent.click(screen.getByTestId('recent-connections-create-button'))
    await waitFor(() =>
      expect(quickCreateConnection).toHaveBeenCalledWith([alpha, beta, gamma], NO_CONNECTION_NAME)
    )
  })
})

describe('RecentConnectionsDialog keyboard flow', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setStoreProjects([])
  })

  it('selects the first match while typing and creates it with Enter', async () => {
    const quickCreateConnection = vi.fn().mockResolvedValue('conn-1')
    useConnectionStore.setState({ quickCreateConnection } as never)
    await renderDialog()

    const filter = screen.getByTestId('recent-connections-filter')
    expect(filter).toHaveFocus()
    await userEvent.type(filter, 'gamma')
    expect(screen.getByTestId('recent-connections-create-button')).toBeEnabled()

    await userEvent.keyboard('{Enter}')
    expect(quickCreateConnection).toHaveBeenCalledWith([alpha, gamma], NO_CONNECTION_NAME)
  })

  it('moves the row selection with the arrow keys', async () => {
    const quickCreateConnection = vi.fn().mockResolvedValue('conn-1')
    useConnectionStore.setState({ quickCreateConnection } as never)
    await renderDialog()

    screen.getByTestId('recent-connections-filter').focus()
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{ArrowUp}{Enter}')
    expect(quickCreateConnection).toHaveBeenCalledWith([alpha, gamma], NO_CONNECTION_NAME)
  })

  it('picks projects with Enter in the project filter and creates on Enter', async () => {
    const quickCreateConnection = vi.fn().mockResolvedValue('conn-1')
    useConnectionStore.setState({ quickCreateConnection } as never)
    setStoreProjects([alpha, beta, gamma])
    await renderDialog([])

    const projectFilter = screen.getByTestId('recent-connections-project-filter')
    await userEvent.click(projectFilter)
    await userEvent.type(projectFilter, 'beta{Enter}')
    expect(projectFilter).toHaveValue('')
    await userEvent.type(projectFilter, 'gam{Enter}')
    expect(screen.getByTestId('recent-connection-row-selected-combo')).toBeInTheDocument()

    await userEvent.keyboard('{Enter}')
    expect(quickCreateConnection).toHaveBeenCalledWith([beta, gamma], NO_CONNECTION_NAME)
  })

  it('removes the last picked project with Backspace on an empty project filter', async () => {
    await renderDialog()

    const projectFilter = screen.getByTestId('recent-connections-project-filter')
    await userEvent.click(projectFilter)
    await userEvent.type(projectFilter, 'alpha{Enter}beta{Enter}')
    expect(screen.getByTestId('recent-connections-selected-chip-proj-b')).toBeInTheDocument()

    await userEvent.keyboard('{Backspace}')
    expect(screen.queryByTestId('recent-connections-selected-chip-proj-b')).not.toBeInTheDocument()
    expect(screen.getByTestId('recent-connections-selected-chip-proj-a')).toBeInTheDocument()
  })

  it('removes the most recently picked project, not the alphabetically last one', async () => {
    await renderDialog()

    const projectFilter = screen.getByTestId('recent-connections-project-filter')
    await userEvent.click(projectFilter)
    await userEvent.type(projectFilter, 'gamma{Enter}alpha{Enter}')

    await userEvent.keyboard('{Backspace}')
    expect(screen.queryByTestId('recent-connections-selected-chip-proj-a')).not.toBeInTheDocument()
    expect(screen.getByTestId('recent-connections-selected-chip-proj-c')).toBeInTheDocument()
  })

  it('selects the first match when results arrive after the query was typed', async () => {
    const quickCreateConnection = vi.fn().mockResolvedValue('conn-1')
    useConnectionStore.setState({ quickCreateConnection } as never)
    let resolve!: (value: { success: boolean; entries: RecentConnectionEntry[] }) => void
    vi.mocked(connectionApi.getRecentConnections).mockReturnValue(
      new Promise((r) => {
        resolve = r
      })
    )
    render(<RecentConnectionsDialog open onOpenChange={() => {}} />)

    await userEvent.type(screen.getByTestId('recent-connections-filter'), 'gamma')
    resolve({ success: true, entries })
    await waitFor(() =>
      expect(screen.getByTestId('recent-connections-create-button')).toBeEnabled()
    )

    await userEvent.keyboard('{Enter}')
    expect(quickCreateConnection).toHaveBeenCalledWith([alpha, gamma], NO_CONNECTION_NAME)
  })

  it('does not show a project highlight after reopening from the project filter', async () => {
    vi.mocked(connectionApi.getRecentConnections).mockResolvedValue({ success: true, entries })
    const { rerender } = render(<RecentConnectionsDialog open onOpenChange={() => {}} />)
    await userEvent.click(await screen.findByTestId('recent-connections-project-filter'))
    expect(document.querySelector('[data-highlighted="true"]')).not.toBeNull()

    rerender(<RecentConnectionsDialog open={false} onOpenChange={() => {}} />)
    rerender(<RecentConnectionsDialog open onOpenChange={() => {}} />)
    await screen.findByTestId('recent-connections-filter')
    expect(document.querySelector('[data-highlighted="true"]')).toBeNull()
  })

  it('moves the project cursor with the arrow keys', async () => {
    await renderDialog()

    const projectFilter = screen.getByTestId('recent-connections-project-filter')
    await userEvent.click(projectFilter)
    await userEvent.keyboard('{ArrowDown}{Enter}')
    // Sorted by name: alpha-service, beta-web, gamma-api
    expect(screen.getByTestId('recent-connections-selected-chip-proj-b')).toBeInTheDocument()
  })

  it('opts out of the global Tab / Shift+Tab mode toggle so Shift+Tab moves focus', async () => {
    await renderDialog()
    expect(screen.getByTestId('recent-connections-dialog')).toHaveAttribute('data-tab-navigates')
  })

  it('creates with Cmd+Enter from anywhere in the dialog', async () => {
    const quickCreateConnection = vi.fn().mockResolvedValue('conn-1')
    useConnectionStore.setState({ quickCreateConnection } as never)
    await renderDialog()

    await userEvent.click(screen.getByTestId('recent-connection-row-e3'))
    await userEvent.click(screen.getByTestId('recent-connections-project-filter'))
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}')
    expect(quickCreateConnection).toHaveBeenCalledWith([beta, gamma], NO_CONNECTION_NAME)
  })
})

describe('RecentConnectionsDialog auto-pull switch', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setStoreProjects([])
  })

  it('starts switched on and creates the connection with a pull', async () => {
    const quickCreateConnection = vi.fn().mockResolvedValue('conn-1')
    useConnectionStore.setState({ quickCreateConnection } as never)
    await renderDialog()

    expect(screen.getByTestId('recent-connections-auto-pull-switch')).toBeChecked()

    await userEvent.click(screen.getByTestId('recent-connection-row-e1'))
    await userEvent.click(screen.getByTestId('recent-connections-create-button'))

    await waitFor(() =>
      expect(quickCreateConnection).toHaveBeenCalledWith(
        [alpha, beta],
        expect.objectContaining({ autoPull: true })
      )
    )
  })

  it('creates the connection without a pull when switched off', async () => {
    const quickCreateConnection = vi.fn().mockResolvedValue('conn-1')
    useConnectionStore.setState({ quickCreateConnection } as never)
    await renderDialog()

    await userEvent.click(screen.getByTestId('recent-connections-auto-pull-switch'))
    expect(screen.getByTestId('recent-connections-auto-pull-switch')).not.toBeChecked()

    await userEvent.click(screen.getByTestId('recent-connection-row-e1'))
    await userEvent.click(screen.getByTestId('recent-connections-create-button'))

    await waitFor(() =>
      expect(quickCreateConnection).toHaveBeenCalledWith(
        [alpha, beta],
        expect.objectContaining({ autoPull: false })
      )
    )
  })

  it('is kept as the setting when switched off, and is still off the next time the dialog opens', async () => {
    vi.mocked(connectionApi.getRecentConnections).mockResolvedValue({ success: true, entries })
    const { rerender } = render(<RecentConnectionsDialog open onOpenChange={() => {}} />)
    await waitFor(() =>
      expect(screen.queryByTestId('recent-connections-loading')).not.toBeInTheDocument()
    )

    await userEvent.click(screen.getByTestId('recent-connections-auto-pull-switch'))
    expect(screen.getByTestId('recent-connections-auto-pull-switch')).not.toBeChecked()
    expect(useSettingsStore.getState().pullBeforeConnection).toBe(false)
    // The single-worktree setting is another one.
    expect(useSettingsStore.getState().autoPullBeforeWorktree).toBe(true)

    rerender(<RecentConnectionsDialog open={false} onOpenChange={() => {}} />)
    rerender(<RecentConnectionsDialog open onOpenChange={() => {}} />)
    await waitFor(() =>
      expect(screen.queryByTestId('recent-connections-loading')).not.toBeInTheDocument()
    )

    expect(screen.getByTestId('recent-connections-auto-pull-switch')).not.toBeChecked()

    await userEvent.click(screen.getByTestId('recent-connections-auto-pull-switch'))
    expect(screen.getByTestId('recent-connections-auto-pull-switch')).toBeChecked()
    expect(useSettingsStore.getState().pullBeforeConnection).toBe(true)
  })

  it('starts off when it was switched off in the "Go to project" switcher', async () => {
    useSettingsStore.setState({ pullBeforeConnection: false })
    const quickCreateConnection = vi.fn().mockResolvedValue('conn-1')
    useConnectionStore.setState({ quickCreateConnection } as never)
    await renderDialog()

    expect(screen.getByTestId('recent-connections-auto-pull-switch')).not.toBeChecked()

    await userEvent.click(screen.getByTestId('recent-connection-row-e1'))
    await userEvent.click(screen.getByTestId('recent-connections-create-button'))

    await waitFor(() =>
      expect(quickCreateConnection).toHaveBeenCalledWith(
        [alpha, beta],
        expect.objectContaining({ autoPull: false })
      )
    )
  })

  it('starts on with the "auto-pull before worktree" setting off', async () => {
    useSettingsStore.setState({ autoPullBeforeWorktree: false })
    await renderDialog()

    expect(screen.getByTestId('recent-connections-auto-pull-switch')).toBeChecked()
  })
})

describe('RecentConnectionsDialog create progress', () => {
  type Progress = { projectId: string; step: 'pull' | 'worktree'; status: string; error?: string }
  type CreateOptions = {
    autoPull: boolean
    onProgress: (progress: Progress) => void
    onError: (error: string) => void
  }

  /** A quickCreateConnection the test drives step by step: `finish` ends it with a result. */
  function controlledCreate(): {
    quickCreateConnection: ReturnType<typeof vi.fn>
    options: () => CreateOptions
    finish: (connectionId: string | null) => void
  } {
    let finish: (connectionId: string | null) => void = () => {}
    const quickCreateConnection = vi.fn(
      (_projects: unknown, _options: CreateOptions) =>
        new Promise<string | null>((resolve) => {
          finish = resolve
        })
    )
    useConnectionStore.setState({ quickCreateConnection } as never)
    return {
      quickCreateConnection,
      options: () => quickCreateConnection.mock.calls[0][1],
      finish: (connectionId) => finish(connectionId)
    }
  }

  const task = (step: 'pull' | 'worktree', projectId: string): HTMLElement =>
    screen.getByTestId(`recent-connections-create-task-${step}-${projectId}`)

  const startCreate = async (): Promise<void> => {
    await userEvent.click(screen.getByTestId('recent-connection-row-e1'))
    await userEvent.click(screen.getByTestId('recent-connections-create-button'))
  }

  beforeEach(() => {
    vi.clearAllMocks()
    setStoreProjects([])
  })

  it('shows no checklist before Create is pressed', async () => {
    await renderDialog()

    expect(screen.queryByTestId('recent-connections-create-progress')).not.toBeInTheDocument()
  })

  it('lists a pull and a worktree task per project, pulls first, once Create is pressed', async () => {
    const create = controlledCreate()
    await renderDialog()

    await startCreate()

    const tasks = within(screen.getByTestId('recent-connections-create-progress')).getAllByRole(
      'listitem'
    )
    expect(tasks.map((item) => item.textContent)).toEqual([
      'Pull alpha-service from origin',
      'Pull beta-web from origin',
      'Create worktree in alpha-service',
      'Create worktree in beta-web'
    ])
    for (const item of tasks) expect(item).toHaveAttribute('data-status', 'pending')
    // The picker gives way to the checklist while it runs
    expect(screen.getByTestId('recent-connections-filter')).not.toBeVisible()

    await act(async () => create.finish('conn-1'))
  })

  it('lists one task per project when the pull is switched off', async () => {
    const create = controlledCreate()
    await renderDialog()
    await userEvent.click(screen.getByTestId('recent-connections-auto-pull-switch'))

    await startCreate()

    const tasks = within(screen.getByTestId('recent-connections-create-progress')).getAllByRole(
      'listitem'
    )
    expect(tasks.map((item) => item.textContent)).toEqual([
      'Create worktree in alpha-service',
      'Create worktree in beta-web'
    ])

    await act(async () => create.finish('conn-1'))
  })

  it('marks each task as it runs and as it is done', async () => {
    const create = controlledCreate()
    const onOpenChange = vi.fn()
    vi.mocked(connectionApi.getRecentConnections).mockResolvedValue({ success: true, entries })
    render(<RecentConnectionsDialog open onOpenChange={onOpenChange} />)
    await waitFor(() =>
      expect(screen.queryByTestId('recent-connections-loading')).not.toBeInTheDocument()
    )
    await startCreate()

    act(() => create.options().onProgress({ projectId: 'proj-a', step: 'pull', status: 'running' }))
    expect(task('pull', 'proj-a')).toHaveAttribute('data-status', 'running')
    expect(task('pull', 'proj-b')).toHaveAttribute('data-status', 'pending')

    act(() => {
      create.options().onProgress({ projectId: 'proj-a', step: 'pull', status: 'done' })
      create.options().onProgress({ projectId: 'proj-b', step: 'pull', status: 'done' })
      create.options().onProgress({ projectId: 'proj-a', step: 'worktree', status: 'running' })
    })
    expect(task('pull', 'proj-a')).toHaveAttribute('data-status', 'done')
    expect(task('pull', 'proj-b')).toHaveAttribute('data-status', 'done')
    expect(task('worktree', 'proj-a')).toHaveAttribute('data-status', 'running')
    expect(task('worktree', 'proj-b')).toHaveAttribute('data-status', 'pending')

    await act(async () => create.finish('conn-1'))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('returns to the picker with the error when a pull fails, selection kept', async () => {
    const create = controlledCreate()
    const onOpenChange = vi.fn()
    vi.mocked(connectionApi.getRecentConnections).mockResolvedValue({ success: true, entries })
    render(<RecentConnectionsDialog open onOpenChange={onOpenChange} />)
    await waitFor(() =>
      expect(screen.queryByTestId('recent-connections-loading')).not.toBeInTheDocument()
    )
    await startCreate()

    act(() =>
      create.options().onProgress({
        projectId: 'proj-b',
        step: 'pull',
        status: 'failed',
        error: 'diverged'
      })
    )
    expect(task('pull', 'proj-b')).toHaveAttribute('data-status', 'failed')

    await act(async () => {
      create.options().onError('Could not pull "beta-web": diverged')
      create.finish(null)
    })

    expect(screen.queryByTestId('recent-connections-create-progress')).not.toBeInTheDocument()
    expect(screen.getByTestId('recent-connections-create-error')).toHaveTextContent(
      'Could not pull "beta-web": diverged'
    )
    expect(screen.getByTestId('recent-connections-filter')).toBeVisible()
    expect(onOpenChange).not.toHaveBeenCalled()
    // Still on the same row, ready to try again
    expect(screen.getByTestId('recent-connections-create-button')).toBeEnabled()
  })

  it('clears the error when Create is pressed again', async () => {
    const create = controlledCreate()
    await renderDialog()
    await startCreate()
    await act(async () => {
      create.options().onError('Could not pull "beta-web": diverged')
      create.finish(null)
    })
    expect(screen.getByTestId('recent-connections-create-error')).toBeInTheDocument()

    await userEvent.click(screen.getByTestId('recent-connections-create-button'))

    expect(screen.queryByTestId('recent-connections-create-error')).not.toBeInTheDocument()
    expect(screen.getByTestId('recent-connections-create-progress')).toBeInTheDocument()
    expect(create.quickCreateConnection).toHaveBeenCalledTimes(2)

    await act(async () => create.finish('conn-1'))
  })
})

describe('RecentConnectionsDialog Create project', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setStoreProjects([])
  })

  it('starts on a connection, and shows each choice its own fields', async () => {
    await renderDialog()

    // A connection: its name, the worktree name and the pull switch
    expect(screen.getByTestId('recent-connections-mode-connection')).toHaveAttribute(
      'data-state',
      'active'
    )
    expect(screen.getByPlaceholderText('Connection name (optional)')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('Worktree name (optional)')).toBeInTheDocument()
    expect(screen.getByTestId('recent-connections-auto-pull-switch')).toBeInTheDocument()
    expect(screen.getByTestId('recent-connections-create-button')).toBeInTheDocument()
    expect(screen.queryByTestId('recent-connections-project-name-input')).not.toBeInTheDocument()
    expect(screen.queryByTestId('recent-connections-create-project-button')).not.toBeInTheDocument()

    await userEvent.click(screen.getByTestId('recent-connections-mode-project'))

    // A project: only its name
    expect(screen.getByPlaceholderText('Project name (optional)')).toBeInTheDocument()
    expect(screen.getByTestId('recent-connections-create-project-button')).toBeInTheDocument()
    expect(screen.queryByTestId('recent-connections-name-input')).not.toBeInTheDocument()
    expect(screen.queryByTestId('recent-connections-worktree-name-input')).not.toBeInTheDocument()
    expect(screen.queryByTestId('recent-connections-auto-pull-switch')).not.toBeInTheDocument()
    expect(screen.queryByTestId('recent-connections-create-button')).not.toBeInTheDocument()
  })

  it('creates a project over the picked projects, named by the project name, without a connection', async () => {
    const quickCreateConnection = vi.fn().mockResolvedValue('conn-1')
    const createConnectionProject = vi.fn().mockResolvedValue('project-1')
    useConnectionStore.setState({ quickCreateConnection, createConnectionProject } as never)
    const onOpenChange = vi.fn()
    vi.mocked(connectionApi.getRecentConnections).mockResolvedValue({ success: true, entries: [] })
    setStoreProjects([alpha, beta, gamma])
    render(<RecentConnectionsDialog open onOpenChange={onOpenChange} />)
    await waitFor(() =>
      expect(screen.queryByTestId('recent-connections-loading')).not.toBeInTheDocument()
    )

    // A name typed for a connection is not the project's name
    await userEvent.type(screen.getByTestId('recent-connections-name-input'), 'my connection')
    await userEvent.click(screen.getByTestId('recent-connections-mode-project'))

    // Nothing to make a project of yet
    expect(screen.getByTestId('recent-connections-create-project-button')).toBeDisabled()

    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-a'))
    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-c'))
    expect(screen.getByTestId('recent-connection-row-selected-combo')).toHaveTextContent(
      'New project from selected projects'
    )
    await userEvent.type(screen.getByTestId('recent-connections-project-name-input'), 'Stack')
    await userEvent.click(screen.getByTestId('recent-connections-create-project-button'))

    await waitFor(() =>
      expect(createConnectionProject).toHaveBeenCalledWith(
        ['proj-a', 'proj-c'],
        expect.objectContaining({ name: 'Stack' })
      )
    )
    expect(quickCreateConnection).not.toHaveBeenCalled()
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  })

  it('Enter in the project name creates the project from the selected recent row', async () => {
    const quickCreateConnection = vi.fn().mockResolvedValue('conn-1')
    const createConnectionProject = vi.fn().mockResolvedValue('project-1')
    useConnectionStore.setState({ quickCreateConnection, createConnectionProject } as never)
    await renderDialog()

    await userEvent.click(screen.getByTestId('recent-connection-row-e3'))
    await userEvent.click(screen.getByTestId('recent-connections-mode-project'))
    await userEvent.type(screen.getByTestId('recent-connections-project-name-input'), '{Enter}')

    await waitFor(() =>
      expect(createConnectionProject).toHaveBeenCalledWith(
        ['proj-b', 'proj-c'],
        expect.objectContaining({ name: '' })
      )
    )
    expect(quickCreateConnection).not.toHaveBeenCalled()
  })

  it('stays open and says why when the project is not created', async () => {
    const createConnectionProject = vi.fn(
      async (_ids: string[], opts?: { onError?: (error: string) => void }) => {
        opts?.onError?.('A project with these member projects already exists: "Stack"')
        return null
      }
    )
    useConnectionStore.setState({ createConnectionProject } as never)
    const onOpenChange = vi.fn()
    vi.mocked(connectionApi.getRecentConnections).mockResolvedValue({ success: true, entries })
    render(<RecentConnectionsDialog open onOpenChange={onOpenChange} />)
    await waitFor(() =>
      expect(screen.queryByTestId('recent-connections-loading')).not.toBeInTheDocument()
    )

    await userEvent.click(screen.getByTestId('recent-connection-row-e1'))
    await userEvent.click(screen.getByTestId('recent-connections-mode-project'))
    await userEvent.click(screen.getByTestId('recent-connections-create-project-button'))

    const error = await screen.findByTestId('recent-connections-create-error')
    expect(error).toHaveTextContent('Project not created')
    expect(error).toHaveTextContent('A project with these member projects already exists: "Stack"')
    expect(onOpenChange).not.toHaveBeenCalled()
    // Still set to a project, ready to try again
    expect(screen.getByTestId('recent-connections-create-project-button')).toBeEnabled()
  })
})

describe('RecentConnectionsDialog whole project pick', () => {
  // A connection project over alpha and beta, as the project store holds it
  const stack = {
    id: 'stack',
    name: 'Stack',
    path: '/home/.hive/connection-projects/stack',
    kind: 'connection',
    member_project_ids: JSON.stringify(['proj-a', 'proj-b'])
  }
  const setProjects = (projects: object[]): void => {
    useProjectStore.setState({ projects } as never)
  }
  const groupRow = (): HTMLElement => screen.getByTestId('recent-connections-project-group-stack')
  const groupCheckbox = (): HTMLElement =>
    screen.getByTestId('recent-connections-project-group-checkbox-stack')
  const checkbox = (id: string): HTMLElement =>
    screen.getByTestId(`recent-connections-project-checkbox-${id}`)

  beforeEach(() => {
    vi.clearAllMocks()
    setProjects([])
  })

  it('lists a connection project above the projects, with how many projects it holds', async () => {
    setProjects([alpha, beta, gamma, stack])
    await renderDialog([])

    const rows = within(screen.getByTestId('recent-connections-project-list')).getAllByRole(
      'checkbox'
    )
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual([
      'recent-connections-project-group-checkbox-stack',
      'recent-connections-project-checkbox-proj-a',
      'recent-connections-project-checkbox-proj-b',
      'recent-connections-project-checkbox-proj-c'
    ])
    expect(within(groupRow()).getByText('Stack')).toBeInTheDocument()
    expect(within(groupRow()).getByText('2 projects')).toBeInTheDocument()
    expect(groupRow()).toHaveAttribute('title', 'alpha-service, beta-web')
    // It is a way to tick projects, not a project to connect: no option row of its own
    expect(screen.queryByTestId('recent-connections-project-option-stack')).not.toBeInTheDocument()
  })

  it('ticks every member project in one pick, and unticks them all when picked again', async () => {
    setProjects([alpha, beta, gamma, stack])
    await renderDialog([])

    await userEvent.click(groupRow())

    expect(groupCheckbox()).toHaveAttribute('aria-checked', 'true')
    expect(checkbox('proj-a')).toHaveAttribute('aria-checked', 'true')
    expect(checkbox('proj-b')).toHaveAttribute('aria-checked', 'true')
    expect(checkbox('proj-c')).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByTestId('recent-connections-selected-chip-proj-a')).toBeInTheDocument()
    expect(screen.getByTestId('recent-connections-selected-chip-proj-b')).toBeInTheDocument()

    await userEvent.click(groupRow())

    expect(groupCheckbox()).toHaveAttribute('aria-checked', 'false')
    expect(checkbox('proj-a')).toHaveAttribute('aria-checked', 'false')
    expect(checkbox('proj-b')).toHaveAttribute('aria-checked', 'false')
  })

  it('shows a partly ticked project as mixed, and completes it on the next pick', async () => {
    setProjects([alpha, beta, gamma, stack])
    await renderDialog([])

    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-a'))

    expect(groupCheckbox()).toHaveAttribute('aria-checked', 'mixed')
    expect(within(groupRow()).getByText('1 of 2')).toBeInTheDocument()

    await userEvent.click(groupRow())

    expect(groupCheckbox()).toHaveAttribute('aria-checked', 'true')
    expect(checkbox('proj-a')).toHaveAttribute('aria-checked', 'true')
    expect(checkbox('proj-b')).toHaveAttribute('aria-checked', 'true')
    expect(within(groupRow()).getByText('2 projects')).toBeInTheDocument()

    // Unticking one member by hand leaves the project mixed again
    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-b'))
    expect(groupCheckbox()).toHaveAttribute('aria-checked', 'mixed')
  })

  it('creates a connection over the member projects, plus any project ticked on top', async () => {
    const quickCreateConnection = vi.fn().mockResolvedValue('conn-1')
    useConnectionStore.setState({ quickCreateConnection } as never)
    setProjects([alpha, beta, gamma, stack])
    await renderDialog([])

    await userEvent.click(groupRow())
    await userEvent.click(screen.getByTestId('recent-connections-create-button'))

    await waitFor(() =>
      expect(quickCreateConnection).toHaveBeenCalledWith(
        [alpha, beta],
        expect.objectContaining({ autoPull: true })
      )
    )
    // The members only: the connection project itself is never a member
    expect(quickCreateConnection.mock.calls[0][0]).toHaveLength(2)
    // An ordinary connection: not created as an instance of the connection project
    expect(quickCreateConnection.mock.calls[0][1]).not.toHaveProperty('savedProjectId')

    quickCreateConnection.mockClear()
    await userEvent.click(screen.getByTestId('recent-connections-project-option-proj-c'))
    await userEvent.click(screen.getByTestId('recent-connections-create-button'))

    await waitFor(() =>
      expect(quickCreateConnection).toHaveBeenCalledWith(
        [alpha, beta, gamma],
        expect.objectContaining({ autoPull: true })
      )
    )
  })

  it('finds a connection project by name in the filter, and Enter ticks its projects', async () => {
    setProjects([alpha, beta, gamma, stack])
    await renderDialog([])

    const filter = screen.getByTestId('recent-connections-project-filter')
    await userEvent.type(filter, 'stack')

    const panel = screen.getByTestId('recent-connections-project-list')
    expect(within(panel).getAllByRole('checkbox')).toHaveLength(1)
    expect(groupRow()).toHaveAttribute('data-highlighted', 'true')

    await userEvent.keyboard('{Enter}')

    expect(filter).toHaveValue('')
    expect(checkbox('proj-a')).toHaveAttribute('aria-checked', 'true')
    expect(checkbox('proj-b')).toHaveAttribute('aria-checked', 'true')
    expect(checkbox('proj-c')).toHaveAttribute('aria-checked', 'false')
  })

  it('counts only the members still in the app, and hides a project with none left', async () => {
    const orphan = {
      ...stack,
      id: 'orphan',
      name: 'Orphan',
      member_project_ids: JSON.stringify(['gone-1', 'gone-2'])
    }
    const partial = { ...stack, member_project_ids: JSON.stringify(['proj-a', 'gone-1']) }
    setProjects([alpha, gamma, partial, orphan])
    await renderDialog([])

    expect(within(groupRow()).getByText('1 project')).toBeInTheDocument()
    expect(screen.queryByTestId('recent-connections-project-group-orphan')).not.toBeInTheDocument()

    await userEvent.click(groupRow())
    expect(checkbox('proj-a')).toHaveAttribute('aria-checked', 'true')
    expect(checkbox('proj-c')).toHaveAttribute('aria-checked', 'false')
  })
})
