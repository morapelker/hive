// The "Go to project" switcher opened while a dialog is up, as with Cmd+G on an open ticket
// whose terminal has the focus. A modal dialog is on the body above the app, keeps the focus
// inside itself and turns pointer events off for the rest of the page: the switcher is drawn
// above it, takes the focus and the clicks, and hands both back when it closes.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/components/projects/LanguageIcon', () => ({
  LanguageIcon: () => <span data-testid="language-icon" />
}))
vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }
}))

import { setRendererRpcClient } from '@/api/rpc-client'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { PullStrategyDialog } from '@/components/git/PullStrategyDialog'
import { UserMessageAttachmentCards } from '@/components/sessions/UserMessageAttachmentCards'
import { useProjectSwitcherStore } from '@/stores/useProjectSwitcherStore'
import { useCommandPaletteStore } from '@/stores/useCommandPaletteStore'
import { useProjectStore } from '@/stores/useProjectStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { usePinnedStore } from '@/stores/usePinnedStore'
import { useKanbanStore } from '@/stores/useKanbanStore'
import { useSessionStore } from '@/stores/useSessionStore'
import { useDataProjectStore } from '@/stores/useDataProjectStore'
import { usePullStrategyPromptStore } from '@/stores/usePullStrategyPromptStore'
import { sampleGitProject } from '@/components/data-projects/data-project.sample'
import { ProjectSwitcher } from './ProjectSwitcher'

function seedStores(): void {
  useProjectStore.setState({
    projects: ['ads-api', 'ledger-core', 'seller-ios'].map((name, i) =>
      sampleGitProject(name, i, { path: `/Users/ana/code/${name}` })
    ) as never,
    selectedProjectId: null,
    expandedProjectIds: new Set()
  })
  useDataProjectStore.getState().reset()
  useWorktreeStore.setState({
    worktreesByProject: new Map(),
    selectedWorktreeId: null,
    hydrateAllWorktrees: vi.fn(async () => {})
  })
  usePinnedStore.setState({
    pinnedWorktreeIds: new Set(),
    pinnedConnectionIds: new Set(),
    pinnedProjectIds: new Set(),
    loaded: true
  })
  useConnectionStore.setState({ connections: [], selectedConnectionId: null })
  useKanbanStore.setState({
    isPinnedBoardActive: false,
    isPinnedBoardBehindSession: false,
    selectedTicketId: null,
    selectedTicketRef: null
  })
  useSessionStore.setState({ sessionsByWorktree: new Map(), sessionsByConnection: new Map() })
  useCommandPaletteStore.setState({ isOpen: false })
}

const onTicketOpenChange = vi.fn()

/** A ticket's modal as the board shows it: a modal dialog with the terminal's field in it. */
function TicketModal(): React.JSX.Element {
  return (
    <Dialog open onOpenChange={onTicketOpenChange}>
      <DialogContent data-testid="ticket-modal">
        <DialogTitle>Ticket</DialogTitle>
        <DialogDescription>A ticket with a terminal.</DialogDescription>
        <textarea data-testid="terminal-field" aria-label="Terminal input" />
      </DialogContent>
    </Dialog>
  )
}

/** The app as it is mounted: the switcher in the layout, the ticket on the board after it. */
function renderOverTicket(): { modal: HTMLElement; terminal: HTMLElement } {
  render(
    <>
      <ProjectSwitcher />
      <PullStrategyDialog />
      <TicketModal />
    </>
  )
  const terminal = screen.getByTestId('terminal-field')
  act(() => terminal.focus())
  return { modal: screen.getByTestId('ticket-modal'), terminal }
}

function openSwitcher(): HTMLInputElement {
  act(() => useProjectSwitcherStore.getState().open())
  return screen.getByTestId('project-switcher-input') as HTMLInputElement
}

/** Lets what the dialogs do a moment after they mount or unmount happen. */
const settle = (): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

const follows = (earlier: Node, later: Node): boolean =>
  (earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0

beforeEach(() => {
  onTicketOpenChange.mockClear()
  setRendererRpcClient({
    request: (async () => undefined) as never,
    subscribe: () => () => {}
  })
  seedStores()
})

afterEach(async () => {
  act(() => {
    const prompts = usePullStrategyPromptStore.getState()
    while (usePullStrategyPromptStore.getState().requests.length > 0) prompts.answer(false)
    useProjectSwitcherStore.getState().close()
  })
  cleanup()
  await settle()
})

describe('the switcher opened over a dialog', () => {
  it('is drawn on the body, on a layer above the dialog', () => {
    const { modal } = renderOverTicket()
    openSwitcher()

    const layer = screen.getByTestId('project-switcher-layer')
    expect(layer.parentElement).toBe(document.body)
    expect(layer).toContainElement(screen.getByTestId('project-switcher'))
    expect(layer).toContainElement(screen.getByTestId('project-switcher-backdrop'))
    // Above every other layer: dialogs are on z-50, the image lightbox, the highest, on z-9999.
    expect(layer).toHaveClass('z-[10000]')
    expect(follows(modal, layer)).toBe(true)
  })

  it('takes the focus from the field the dialog keeps it in, and holds it', async () => {
    const { terminal } = renderOverTicket()
    expect(document.activeElement).toBe(terminal)

    const input = openSwitcher()
    expect(document.activeElement).toBe(input)
    await settle()
    expect(document.activeElement).toBe(input)

    // A plain key is typed in the field, not in the terminal.
    fireEvent.keyDown(input, { key: 'l' })
    expect(document.activeElement).toBe(input)
  })

  it('takes the clicks the dialog turned off for everything else', () => {
    const { modal } = renderOverTicket()
    expect(document.body.style.pointerEvents).toBe('none')
    openSwitcher()

    expect(screen.getByTestId('project-switcher-layer').style.pointerEvents).toBe('auto')
    // The dialog under it takes none until the switcher is gone.
    expect(modal.style.pointerEvents).toBe('none')
  })

  it('leaves the dialog open when it is clicked', async () => {
    renderOverTicket()
    openSwitcher()
    // A dialog starts listening for clicks outside itself a moment after it opens.
    await settle()

    fireEvent.pointerDown(screen.getAllByTestId('project-switcher-row')[0])
    fireEvent.pointerDown(screen.getByTestId('project-switcher'))
    expect(onTicketOpenChange).not.toHaveBeenCalled()

    // A click beside the panel closes the switcher, and only the switcher.
    const backdrop = screen.getByTestId('project-switcher-backdrop')
    fireEvent.pointerDown(backdrop)
    fireEvent.mouseDown(backdrop)
    expect(screen.queryByTestId('project-switcher')).toBeNull()
    expect(onTicketOpenChange).not.toHaveBeenCalled()
  })

  it('closes alone on Escape and hands the focus and the clicks back to the dialog', async () => {
    const { modal, terminal } = renderOverTicket()
    const input = openSwitcher()
    await settle()

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByTestId('project-switcher')).toBeNull()
    expect(onTicketOpenChange).not.toHaveBeenCalled()
    expect(screen.getByTestId('ticket-modal')).toBeInTheDocument()
    expect(document.activeElement).toBe(terminal)

    await settle()
    expect(document.activeElement).toBe(terminal)
    expect(modal.style.pointerEvents).toBe('auto')
    expect(document.body.style.pointerEvents).toBe('none')

    // The dialog is the one on top again: Escape is its own.
    fireEvent.keyDown(terminal, { key: 'Escape' })
    expect(onTicketOpenChange).toHaveBeenCalledWith(false)
  })

  it('closes the ticket when a project is opened from it', () => {
    renderOverTicket()
    useKanbanStore.setState({
      selectedTicketId: 'ticket-1',
      selectedTicketRef: { ticketId: 'ticket-1', projectId: 'ads-api' }
    })
    const input = openSwitcher()

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.queryByTestId('project-switcher')).toBeNull()
    expect(useKanbanStore.getState().selectedTicketId).toBeNull()
    expect(useKanbanStore.getState().selectedTicketRef).toBeNull()
  })
})

describe('the switcher opened over the image lightbox', () => {
  const PIXEL =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

  it('is on a layer above it, and Escape closes the switcher first', () => {
    render(
      <>
        <ProjectSwitcher />
        <UserMessageAttachmentCards
          tickets={[]}
          prComments={[]}
          files={[]}
          diffComments={[]}
          dataAttachments={[{ name: 'screenshot.png', mime: 'image/png', dataUrl: PIXEL }]}
        />
      </>
    )
    fireEvent.click(screen.getByTestId('parsed-image-attachment'))
    const lightbox = screen.getByTestId('image-lightbox')
    // The highest layer the app has besides the switcher's.
    expect(lightbox).toHaveClass('z-[9999]')

    const input = openSwitcher()
    expect(screen.getByTestId('project-switcher-layer')).toHaveClass('z-[10000]')
    expect(document.activeElement).toBe(input)

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByTestId('project-switcher')).toBeNull()
    expect(screen.getByTestId('image-lightbox')).toBeInTheDocument()

    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByTestId('image-lightbox')).toBeNull()
  })
})

describe('a dialog opened over the switcher', () => {
  it('is after it on the body, where the switcher lifts it above itself', async () => {
    renderOverTicket()
    openSwitcher()
    const layer = screen.getByTestId('project-switcher-layer')

    // A pull for a new connection met a repository never told how to pull, and asks.
    act(() => void usePullStrategyPromptStore.getState().ask('/Users/ana/code/ads-api'))
    const prompt = screen.getByTestId('pull-strategy-dialog')
    expect(prompt.parentElement).toBe(document.body)
    expect(follows(layer, prompt)).toBe(true)
    // Everything that follows the layer on the body is drawn above it.
    expect(layer).toHaveClass('[&~*]:!z-[10001]')
    // The prompt is the one on top: the switcher under it takes no clicks.
    expect(layer.style.pointerEvents).toBe('none')

    act(() => usePullStrategyPromptStore.getState().answer(false))
    await settle()
    expect(screen.queryByTestId('pull-strategy-dialog')).toBeNull()
    expect(layer.style.pointerEvents).toBe('auto')
  })
})
