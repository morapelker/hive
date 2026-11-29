import { isMac as isMacFn } from './platform'

// ==========================================
// Types
// ==========================================

export type ModifierKey = 'ctrl' | 'meta' | 'alt' | 'shift'

export interface KeyBinding {
  key: string // The key to press (lowercase), e.g. 'n', 'tab', ','
  modifiers: ModifierKey[] // Required modifier keys
}

export interface ShortcutDefinition {
  id: string
  label: string // Human-readable name, e.g. "New Session"
  description?: string
  category: ShortcutCategory
  defaultBinding: KeyBinding
}

export type ShortcutCategory = 'session' | 'navigation' | 'git' | 'sidebar' | 'focus' | 'settings'

// ==========================================
// Default Shortcut Definitions
// ==========================================

export const DEFAULT_SHORTCUTS: ShortcutDefinition[] = [
  // Session shortcuts
  {
    id: 'session:new',
    label: 'New Session',
    description: 'Create a new chat session',
    category: 'session',
    defaultBinding: { key: 't', modifiers: ['meta'] }
  },
  {
    id: 'session:close',
    label: 'Close Tab',
    description: 'Close the current dialog, terminal, file or diff tab (never closes a session)',
    category: 'session',
    defaultBinding: { key: 'w', modifiers: ['meta'] }
  },
  {
    id: 'session:mode-toggle',
    label: 'Toggle Build/Plan Mode',
    description: 'Switch between build and plan mode',
    category: 'session',
    defaultBinding: { key: 'Tab', modifiers: [] }
  },
  {
    id: 'session:super-plan-toggle',
    label: 'Toggle Super Mode',
    description: 'Toggle super mode — super-build or super-plan (Shift+Tab)',
    category: 'session',
    defaultBinding: { key: 'Tab', modifiers: ['shift'] }
  },
  {
    id: 'session:next',
    label: 'Next Session',
    description: 'Switch to the next session tab',
    category: 'session',
    defaultBinding: { key: ']', modifiers: ['meta'] }
  },
  {
    id: 'session:previous',
    label: 'Previous Session',
    description: 'Switch to the previous session tab',
    category: 'session',
    defaultBinding: { key: '[', modifiers: ['meta'] }
  },
  {
    id: 'project:run',
    label: 'Run Project',
    description: 'Start or stop the project run script',
    category: 'session',
    defaultBinding: { key: 'r', modifiers: ['meta'] }
  },
  {
    id: 'model:cycle-variant',
    label: 'Cycle Model Variant',
    description: 'Cycle through thinking-level variants (e.g., high/max)',
    category: 'session',
    defaultBinding: { key: 't', modifiers: ['alt'] }
  },

  // Navigation shortcuts
  {
    id: 'nav:next-worktree',
    label: 'Next Worktree',
    description: 'Switch to the next worktree in the current project',
    category: 'navigation',
    defaultBinding: { key: ']', modifiers: ['meta', 'shift'] }
  },
  {
    id: 'nav:previous-worktree',
    label: 'Previous Worktree',
    description: 'Switch to the previous worktree in the current project',
    category: 'navigation',
    defaultBinding: { key: '[', modifiers: ['meta', 'shift'] }
  },
  {
    id: 'nav:next-project',
    label: 'Next Project/Connection',
    description: 'Switch to the next connection or project in the sidebar',
    category: 'navigation',
    defaultBinding: { key: ']', modifiers: ['meta', 'alt'] }
  },
  {
    id: 'nav:previous-project',
    label: 'Previous Project/Connection',
    description: 'Switch to the previous connection or project in the sidebar',
    category: 'navigation',
    defaultBinding: { key: '[', modifiers: ['meta', 'alt'] }
  },
  {
    id: 'nav:toggle-project-expand',
    label: 'Expand/Collapse Project',
    description: 'Expand or collapse the selected project in the sidebar',
    category: 'navigation',
    defaultBinding: { key: 'e', modifiers: ['meta', 'shift'] }
  },
  {
    id: 'nav:file-search',
    label: 'Search Files',
    description: 'Open the file search dialog',
    category: 'navigation',
    defaultBinding: { key: 'd', modifiers: ['meta'] }
  },
  {
    id: 'nav:command-palette',
    label: 'Open Command Palette',
    description: 'Open the command palette',
    category: 'navigation',
    defaultBinding: { key: 'o', modifiers: ['meta'] }
  },
  {
    id: 'nav:toggle-pinned-board',
    label: 'Toggle Pinned Board',
    description: 'Show or hide the pinned board',
    category: 'navigation',
    defaultBinding: { key: 'p', modifiers: ['meta'] }
  },
  {
    id: 'nav:go-to-project',
    label: 'Go to Project',
    description: 'Open the project switcher: find any project by name',
    category: 'navigation',
    defaultBinding: { key: 'g', modifiers: ['meta'] }
  },
  {
    id: 'nav:session-history',
    label: 'Open Session History',
    description: 'Open the session history panel',
    category: 'navigation',
    defaultBinding: { key: 'k', modifiers: ['meta'] }
  },
  {
    id: 'nav:new-worktree',
    label: 'New Worktree',
    description: 'Create a new worktree for the current project',
    category: 'navigation',
    defaultBinding: { key: 'n', modifiers: ['meta', 'shift'] }
  },
  {
    id: 'board:new-ticket',
    label: 'New Ticket',
    description: 'Start a new ticket on the board on screen',
    category: 'navigation',
    defaultBinding: { key: 'n', modifiers: ['meta'] }
  },

  // Git shortcuts
  {
    id: 'git:commit',
    label: 'Focus Commit Form',
    description: 'Focus the git commit form',
    category: 'git',
    defaultBinding: { key: 'c', modifiers: ['meta', 'shift'] }
  },
  {
    id: 'git:push',
    label: 'Push to Remote',
    description: 'Push commits to the remote repository',
    category: 'git',
    defaultBinding: { key: 'p', modifiers: ['meta', 'shift'] }
  },
  {
    id: 'git:pull',
    label: 'Pull from Remote',
    description: 'Pull commits from the remote repository',
    category: 'git',
    defaultBinding: { key: 'l', modifiers: ['meta', 'shift'] }
  },
  {
    id: 'nav:reveal-active-workspace',
    label: 'Reveal Active Workspace',
    description: 'Scroll the sidebar to the active worktree or connection and highlight it',
    category: 'navigation',
    defaultBinding: { key: 'h', modifiers: ['meta', 'shift'] }
  },

  // Sidebar shortcuts
  {
    id: 'sidebar:toggle-left',
    label: 'Toggle Left Sidebar',
    description: 'Show or hide the left sidebar',
    category: 'sidebar',
    defaultBinding: { key: 'b', modifiers: ['meta'] }
  },
  {
    id: 'sidebar:toggle-right',
    label: 'Toggle Right Sidebar',
    description: 'Show or hide the right sidebar',
    category: 'sidebar',
    defaultBinding: { key: 'b', modifiers: ['meta', 'shift'] }
  },
  {
    id: 'sidebar:toggle-bottom-terminal',
    label: 'Toggle Bottom Terminal',
    description: 'Show or hide the bottom terminal panel',
    category: 'sidebar',
    defaultBinding: { key: '`', modifiers: ['ctrl'] }
  },
  {
    id: 'connection:rename',
    label: 'Rename Connection',
    description: 'Rename the currently selected connection',
    category: 'sidebar',
    defaultBinding: { key: 'r', modifiers: ['meta', 'shift'] }
  },
  {
    id: 'connection:recent',
    label: 'Recent Connections',
    description: 'Open the Recent Connections dialog to create a connection',
    category: 'sidebar',
    defaultBinding: { key: 'k', modifiers: ['meta', 'shift'] }
  },

  // Focus shortcuts
  {
    id: 'focus:left-sidebar',
    label: 'Focus Left Sidebar',
    description: 'Move focus to the left sidebar',
    category: 'focus',
    defaultBinding: { key: '1', modifiers: ['meta'] }
  },
  {
    id: 'focus:main-pane',
    label: 'Focus Main Pane',
    description: 'Move focus to the main chat pane',
    category: 'focus',
    defaultBinding: { key: '2', modifiers: ['meta'] }
  },

  // Settings shortcuts
  {
    id: 'settings:open',
    label: 'Open Settings',
    description: 'Open the settings panel',
    category: 'settings',
    defaultBinding: { key: ',', modifiers: ['meta'] }
  }
]

/**
 * Actions that used to be shortcuts and no longer are. A key saved for one of them is dropped
 * when the saved shortcuts are loaded.
 * - `nav:filter-projects` ("Filter Projects", Cmd+G): the sidebar's filter field is
 *   click-to-type; Cmd+G is `nav:go-to-project`.
 */
export const REMOVED_SHORTCUT_IDS: ReadonlySet<string> = new Set(['nav:filter-projects'])

// Build a map for fast lookup
const shortcutMap = new Map<string, ShortcutDefinition>()
DEFAULT_SHORTCUTS.forEach((s) => shortcutMap.set(s.id, s))

// ==========================================
// Utility Functions
// ==========================================

/**
 * Serialize a KeyBinding to a display string, e.g. "⌘N" or "Ctrl+Shift+N"
 */
export function formatBinding(binding: KeyBinding): string {
  const mac = isMacFn()
  const modSymbols = binding.modifiers.map((mod) => {
    switch (mod) {
      case 'meta':
        return mac ? '\u2318' : 'Ctrl'
      case 'ctrl':
        return mac ? '\u2303' : 'Ctrl'
      case 'alt':
        return mac ? '\u2325' : 'Alt'
      case 'shift':
        return mac ? '\u21E7' : 'Shift'
      default:
        return mod
    }
  })

  const keyDisplay = binding.key.length === 1 ? binding.key.toUpperCase() : binding.key
  return [...modSymbols, keyDisplay].join(mac ? '' : '+')
}

/**
 * Serialize a KeyBinding to a stable string for storage and comparison.
 * e.g. "meta+shift+n"
 */
export function serializeBinding(binding: KeyBinding): string {
  const sortedMods = [...binding.modifiers].sort()
  return [...sortedMods, binding.key.toLowerCase()].join('+')
}

/**
 * Deserialize a stored binding string back to a KeyBinding.
 */
export function deserializeBinding(serialized: string): KeyBinding {
  const parts = serialized.split('+')
  const key = parts.pop()!
  const modifiers = parts as ModifierKey[]
  return { key, modifiers }
}

// Map physical-key codes for punctuation to their unshifted characters so
// bindings like meta+shift+] or alt+[ can match via event.code.
const PUNCTUATION_CODE_MAP: Record<string, string> = {
  BracketLeft: '[',
  BracketRight: ']',
  Backquote: '`',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Minus: '-',
  Equal: '='
}

/**
 * Normalize a keyboard event into the canonical binding key.
 * For shifted punctuation (e.g. Shift+] produces "}"), returns the unshifted
 * character from the physical key code so bindings and conflict detection
 * always compare canonical keys.
 */
export function normalizeEventKey(event: Pick<KeyboardEvent, 'key' | 'code' | 'shiftKey'>): string {
  if (event.shiftKey && event.code && PUNCTUATION_CODE_MAP[event.code]) {
    return PUNCTUATION_CODE_MAP[event.code]
  }
  return event.key.length === 1 ? event.key.toLowerCase() : event.key
}

/**
 * Derive the logical key from a physical key code, e.g. "KeyT" → "t",
 * "Digit1" → "1", "BracketRight" → "]".
 */
function keyFromCode(code: string): string {
  return (
    PUNCTUATION_CODE_MAP[code] ??
    code
      .replace(/^Key/, '')
      .replace(/^Digit/, '')
      .toLowerCase()
  )
}

/**
 * Check if a keyboard event matches a binding.
 * For cross-platform, treats both ctrl and meta as "command" when modifier is 'meta'.
 */
export function eventMatchesBinding(event: KeyboardEvent, binding: KeyBinding): boolean {
  // On macOS, Alt+key produces dead characters (e.g., Alt+T → †) and
  // Shift+punctuation produces the shifted character (e.g., Shift+] → }),
  // so event.key won't match. Fall back to event.code (physical key).
  const altRequired = binding.modifiers.includes('alt')
  let keyMatches: boolean
  if (altRequired && event.altKey && event.code) {
    keyMatches = keyFromCode(event.code) === binding.key.toLowerCase()
  } else {
    keyMatches =
      event.key.toLowerCase() === binding.key.toLowerCase() ||
      (!!event.code && event.shiftKey && keyFromCode(event.code) === binding.key.toLowerCase())
  }
  if (!keyMatches) return false

  const ctrlRequired = binding.modifiers.includes('ctrl')
  const metaRequired = binding.modifiers.includes('meta')
  const shiftRequired = binding.modifiers.includes('shift')

  // For cross-platform, treat both ctrl and meta as the same "command" key
  const hasCtrlOrMeta = event.ctrlKey || event.metaKey
  const needsCtrlOrMeta = ctrlRequired || metaRequired

  if (needsCtrlOrMeta && !hasCtrlOrMeta) return false
  if (!needsCtrlOrMeta && hasCtrlOrMeta) return false
  if (altRequired && !event.altKey) return false
  if (!altRequired && event.altKey) return false
  if (shiftRequired && !event.shiftKey) return false
  if (!shiftRequired && event.shiftKey) return false

  return true
}

/**
 * Get a shortcut definition by ID.
 */
export function getShortcutDefinition(id: string): ShortcutDefinition | undefined {
  return shortcutMap.get(id)
}

/**
 * Get all shortcut definitions.
 */
export function getAllShortcutDefinitions(): ShortcutDefinition[] {
  return DEFAULT_SHORTCUTS
}

/**
 * Get shortcut definitions by category.
 */
export function getShortcutsByCategory(category: ShortcutCategory): ShortcutDefinition[] {
  return DEFAULT_SHORTCUTS.filter((s) => s.category === category)
}

/**
 * Whether two bindings fire on the same key press. Ctrl and Meta count as one "command"
 * modifier, as in `eventMatchesBinding`.
 */
export function bindingsOverlap(a: KeyBinding, b: KeyBinding): boolean {
  if (a.key.toLowerCase() !== b.key.toLowerCase()) return false
  const normalize = (binding: KeyBinding): string =>
    [...new Set(binding.modifiers.map((mod) => (mod === 'ctrl' ? 'meta' : mod)))].sort().join('+')
  return normalize(a) === normalize(b)
}

/**
 * The key an action answers to: the user's own key for it, otherwise its default.
 *
 * A default gives way to a key the user chose for another action: that action keeps the key
 * and this one has none (`null`) until the user picks one for it in Settings. Without this, a
 * default added or moved in an update (Go to Project took Cmd+G) would silently take over a
 * key the user had already put on something else.
 */
export function resolveEffectiveBinding(
  shortcutId: string,
  customBindings: Record<string, KeyBinding>
): KeyBinding | null {
  // Not an action (any more): a key saved for it does nothing.
  const definition = shortcutMap.get(shortcutId)
  if (!definition) return null

  const custom = customBindings[shortcutId]
  if (custom) return custom

  for (const [otherId, binding] of Object.entries(customBindings)) {
    // Keys saved for actions that do not exist (any more) take nothing.
    if (otherId === shortcutId || !shortcutMap.has(otherId)) continue
    if (bindingsOverlap(binding, definition.defaultBinding)) return null
  }
  return definition.defaultBinding
}

/**
 * The saved shortcuts without the keys of removed actions. Returns the same object when
 * there is nothing to drop.
 */
export function withoutRemovedShortcuts(
  customBindings: Record<string, KeyBinding>
): Record<string, KeyBinding> {
  if (!Object.keys(customBindings).some((id) => REMOVED_SHORTCUT_IDS.has(id))) {
    return customBindings
  }
  return Object.fromEntries(
    Object.entries(customBindings).filter(([id]) => !REMOVED_SHORTCUT_IDS.has(id))
  )
}

/**
 * Detect conflicts between a proposed binding and existing bindings.
 * Returns the IDs of conflicting shortcuts.
 */
export function detectConflicts(
  proposedBinding: KeyBinding,
  currentBindings: Map<string, KeyBinding>,
  excludeId?: string
): string[] {
  const proposedSerialized = serializeBinding(proposedBinding)
  const conflicts: string[] = []

  for (const [id, binding] of currentBindings.entries()) {
    if (excludeId && id === excludeId) continue
    if (serializeBinding(binding) === proposedSerialized) {
      conflicts.push(id)
    }
  }

  return conflicts
}

// Category display labels
export const shortcutCategoryLabels: Record<ShortcutCategory, string> = {
  session: 'Sessions',
  navigation: 'Navigation',
  git: 'Git',
  sidebar: 'Sidebars',
  focus: 'Focus',
  settings: 'Settings'
}

// Category display order
export const shortcutCategoryOrder: ShortcutCategory[] = [
  'session',
  'navigation',
  'git',
  'sidebar',
  'focus',
  'settings'
]
