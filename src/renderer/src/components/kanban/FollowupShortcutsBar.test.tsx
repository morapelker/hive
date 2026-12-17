import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FollowupShortcutsBar } from './FollowupShortcutsBar'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { toast } from '@/lib/toast'
import { FOLLOWUP_SHORTCUTS_MAX, type FollowupShortcut } from '@/lib/followup-shortcuts'

// The editor's popover and the buttons' menus are drawn in place: a Radix popover or menu
// blocks jsdom for seconds each time it opens (see popover-test-double). The menu is always
// open here; that a right-click opens it is checked in the running app.
vi.mock('@/components/ui/popover', () => import('../settings/popover-test-double'))
vi.mock('@/components/ui/context-menu', () => {
  interface ItemProps {
    children?: ReactNode
    onSelect?: () => void
    disabled?: boolean
    'data-testid'?: string
  }
  const Passthrough = ({ children }: { children?: ReactNode }) => <>{children}</>
  return {
    ContextMenu: Passthrough,
    ContextMenuTrigger: Passthrough,
    ContextMenuSeparator: () => null,
    ContextMenuContent: ({
      children,
      ...rest
    }: {
      children?: ReactNode
      'data-testid'?: string
    }) => (
      <div role="menu" data-testid={rest['data-testid']}>
        {children}
      </div>
    ),
    ContextMenuItem: ({ children, onSelect, disabled, ...rest }: ItemProps) => (
      <div
        role="menuitem"
        aria-disabled={disabled ? 'true' : undefined}
        data-testid={rest['data-testid']}
        onClick={() => {
          if (!disabled) onSelect?.()
        }}
      >
        {children}
      </div>
    )
  }
})

vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() }
}))

const dbApiMocks = vi.hoisted(() => ({
  setting: {
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue(undefined)
  }
}))

vi.mock('@/api/db-api', () => ({
  dbApi: dbApiMocks
}))

const production: FollowupShortcut = {
  id: 'production',
  title: 'Production',
  color: 'green',
  prompt: 'commit and merge to main then push and let me know when its live'
}

const runTests: FollowupShortcut = {
  id: 'tests',
  title: 'Run tests',
  color: 'purple',
  prompt: 'run the test suite and fix what fails'
}

const openPr: FollowupShortcut = {
  id: 'pr',
  title: 'Open PR',
  color: 'blue',
  prompt: 'open a pull request'
}

const initialSettingsState = useSettingsStore.getState()

function renderBar(
  shortcuts: FollowupShortcut[] = [],
  props: { sending?: boolean } = {}
): { onSend: ReturnType<typeof vi.fn> } {
  useSettingsStore.setState({ followupShortcuts: shortcuts })
  const onSend = vi.fn()
  render(<FollowupShortcutsBar onSend={onSend} {...props} />)
  return { onSend }
}

const stored = (): FollowupShortcut[] => useSettingsStore.getState().followupShortcuts

const menuOf = (id: string): HTMLElement => screen.getByTestId(`followup-shortcut-menu-${id}`)

describe('FollowupShortcutsBar', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    dbApiMocks.setting.get.mockResolvedValue(null)
    dbApiMocks.setting.set.mockResolvedValue(undefined)
  })

  afterEach(() => {
    cleanup()
    useSettingsStore.setState(initialSettingsState, true)
  })

  it('says what shortcuts are for while there are none', () => {
    renderBar()

    expect(screen.getByTestId('followup-shortcuts-list')).toHaveTextContent(
      'Save a prompt you send often as a one-click button'
    )
    expect(screen.getByTestId('followup-shortcut-add-btn')).toHaveTextContent('Add shortcut')
  })

  it('shows each saved shortcut as a button with its title and colour, next to the add button', () => {
    renderBar([production, runTests])

    const first = screen.getByTestId('followup-shortcut-production')
    const second = screen.getByTestId('followup-shortcut-tests')
    expect(first).toHaveTextContent('Production')
    expect(first).toHaveAttribute('data-color', 'green')
    expect(first.className).toContain('text-green-800')
    expect(second).toHaveTextContent('Run tests')
    expect(second.className).toContain('text-purple-700')
    expect(screen.getByTestId('followup-shortcut-add-btn')).toHaveTextContent('New')
  })

  it('keeps the add button outside the rows that scroll', () => {
    renderBar([production, runTests])

    const list = screen.getByTestId('followup-shortcuts-list')
    expect(list.className).toContain('overflow-y-auto')
    expect(list.className).toMatch(/max-h-/)
    expect(list).toContainElement(screen.getByTestId('followup-shortcut-production'))
    expect(list).not.toContainElement(screen.getByTestId('followup-shortcut-add-btn'))
  })

  it('sends the shortcut that was clicked', () => {
    const { onSend } = renderBar([production, runTests])

    fireEvent.click(screen.getByTestId('followup-shortcut-tests'))

    expect(onSend).toHaveBeenCalledTimes(1)
    expect(onSend).toHaveBeenCalledWith(runTests)
  })

  it('holds the buttons while a send is under way', () => {
    const { onSend } = renderBar([production], { sending: true })

    const button = screen.getByTestId('followup-shortcut-production')
    expect(button).toBeDisabled()
    fireEvent.click(button)
    expect(onSend).not.toHaveBeenCalled()
  })

  it('adds a shortcut to the app’s settings: title, colour and prompt', async () => {
    const { onSend } = renderBar()

    expect(screen.queryByTestId('followup-shortcut-title-input')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('followup-shortcut-add-btn'))

    const save = screen.getByTestId('followup-shortcut-save-btn')
    // Nothing to save until there is both a title and a prompt
    expect(save).toBeDisabled()
    fireEvent.change(screen.getByTestId('followup-shortcut-title-input'), {
      target: { value: '  Production ' }
    })
    expect(save).toBeDisabled()
    fireEvent.click(screen.getByTestId('followup-shortcut-color-green'))
    fireEvent.change(screen.getByTestId('followup-shortcut-prompt-input'), {
      target: { value: `  ${production.prompt}\n` }
    })
    // The button it will be, as typed so far
    const preview = screen.getByTestId('followup-shortcut-preview')
    expect(preview).toHaveTextContent('Production')
    expect(preview.className).toContain('text-green-800')
    expect(save).toBeEnabled()
    fireEvent.click(save)

    expect(stored()).toHaveLength(1)
    const [saved] = stored()
    expect(saved).toEqual({
      id: expect.any(String),
      title: 'Production',
      color: 'green',
      prompt: production.prompt
    })
    // One list for the whole app: the settings blob, not a ticket or a project
    await waitFor(() => expect(dbApiMocks.setting.set).toHaveBeenCalled())
    const [key, blob] = dbApiMocks.setting.set.mock.calls.at(-1) ?? []
    expect(key).toBe('app_settings')
    expect(JSON.parse(blob as string).followupShortcuts).toEqual([saved])

    // The editor closes and the button is there; saving sends nothing
    expect(screen.queryByTestId('followup-shortcut-title-input')).not.toBeInTheDocument()
    expect(screen.getByTestId(`followup-shortcut-${saved.id}`)).toHaveTextContent('Production')
    expect(onSend).not.toHaveBeenCalled()
  })

  it('goes from the title to the prompt on Enter and saves on Cmd+Enter', () => {
    renderBar([production])

    fireEvent.click(screen.getByTestId('followup-shortcut-add-btn'))
    const title = screen.getByTestId('followup-shortcut-title-input')
    const prompt = screen.getByTestId('followup-shortcut-prompt-input')
    fireEvent.change(title, { target: { value: 'Run tests' } })

    fireEvent.keyDown(title, { key: 'Enter' })
    expect(prompt).toHaveFocus()
    // Enter alone saved nothing
    expect(stored()).toEqual([production])

    fireEvent.change(prompt, { target: { value: runTests.prompt } })
    fireEvent.keyDown(prompt, { key: 'Enter', metaKey: true })

    expect(stored()).toMatchObject([production, { title: 'Run tests', prompt: runTests.prompt }])
  })

  it('starts a new shortcut in a colour the saved ones do not use', () => {
    renderBar([{ ...production, color: 'blue' }])

    fireEvent.click(screen.getByTestId('followup-shortcut-add-btn'))

    expect(screen.getByTestId('followup-shortcut-color-green')).toHaveAttribute(
      'aria-checked',
      'true'
    )
  })

  it('drops the draft on Cancel', () => {
    renderBar()

    fireEvent.click(screen.getByTestId('followup-shortcut-add-btn'))
    fireEvent.change(screen.getByTestId('followup-shortcut-title-input'), {
      target: { value: 'Half' }
    })
    fireEvent.click(screen.getByTestId('followup-shortcut-cancel-btn'))

    expect(screen.queryByTestId('followup-shortcut-title-input')).not.toBeInTheDocument()
    expect(stored()).toEqual([])

    // The next one starts empty
    fireEvent.click(screen.getByTestId('followup-shortcut-add-btn'))
    expect(screen.getByTestId('followup-shortcut-title-input')).toHaveValue('')
  })

  it('edits a saved shortcut from its menu, in place', () => {
    const { onSend } = renderBar([production, runTests])

    fireEvent.click(within(menuOf('production')).getByTestId('followup-shortcut-menu-edit'))

    const title = screen.getByTestId('followup-shortcut-title-input')
    expect(title).toHaveValue('Production')
    expect(screen.getByTestId('followup-shortcut-prompt-input')).toHaveValue(production.prompt)
    expect(screen.getByTestId('followup-shortcut-color-green')).toHaveAttribute(
      'aria-checked',
      'true'
    )
    // Nothing changed yet: nothing to save
    expect(screen.getByTestId('followup-shortcut-save-btn')).toBeDisabled()

    fireEvent.change(title, { target: { value: 'Ship' } })
    fireEvent.click(screen.getByTestId('followup-shortcut-color-red'))
    fireEvent.click(screen.getByTestId('followup-shortcut-save-btn'))

    expect(stored()).toEqual([{ ...production, title: 'Ship', color: 'red' }, runTests])
    expect(screen.getByTestId('followup-shortcut-production')).toHaveTextContent('Ship')
    expect(onSend).not.toHaveBeenCalled()
  })

  it('deletes from the editor and can undo it', () => {
    renderBar([production, runTests])

    fireEvent.click(within(menuOf('production')).getByTestId('followup-shortcut-menu-edit'))
    fireEvent.click(screen.getByTestId('followup-shortcut-delete-btn'))

    expect(stored()).toEqual([runTests])
    expect(screen.queryByTestId('followup-shortcut-production')).not.toBeInTheDocument()
    expect(screen.queryByTestId('followup-shortcut-title-input')).not.toBeInTheDocument()

    const [message, options] = vi.mocked(toast.success).mock.calls.at(-1) ?? []
    expect(message).toBe('Deleted “Production”')
    const action = options?.action as { label: string; onClick: () => void }
    expect(action.label).toBe('Undo')
    action.onClick()

    // Back where it was
    expect(stored()).toEqual([production, runTests])
  })

  it('deletes from the menu', () => {
    renderBar([production, runTests])

    fireEvent.click(within(menuOf('tests')).getByTestId('followup-shortcut-menu-delete'))

    expect(stored()).toEqual([production])
  })

  it('reorders from the menu, stopping at the ends', () => {
    renderBar([production, runTests, openPr])

    fireEvent.click(within(menuOf('pr')).getByText('Move left'))
    expect(stored().map((s) => s.id)).toEqual(['production', 'pr', 'tests'])

    fireEvent.click(within(menuOf('production')).getByText('Move right'))
    expect(stored().map((s) => s.id)).toEqual(['pr', 'production', 'tests'])

    // Already first / last: nowhere to go
    expect(within(menuOf('pr')).getByText('Move left')).toHaveAttribute('aria-disabled', 'true')
    expect(within(menuOf('tests')).getByText('Move right')).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(within(menuOf('pr')).getByText('Move left'))
    expect(stored().map((s) => s.id)).toEqual(['pr', 'production', 'tests'])
  })

  it('draws only what it can read of a stored list', () => {
    renderBar([{ id: 'broken' }, production] as unknown as FollowupShortcut[])

    expect(screen.getByTestId('followup-shortcut-production')).toBeInTheDocument()
    expect(screen.queryByTestId('followup-shortcut-broken')).not.toBeInTheDocument()
  })

  it('takes no more shortcuts than the bar holds', () => {
    renderBar(
      Array.from({ length: FOLLOWUP_SHORTCUTS_MAX }, (_, i) => ({
        ...production,
        id: `s${i}`,
        title: `S${i}`
      }))
    )

    expect(screen.getByTestId('followup-shortcut-add-btn')).toBeDisabled()
  })
})
