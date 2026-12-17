import { describe, expect, it } from 'vitest'
import {
  FOLLOWUP_SHORTCUTS_MAX,
  FOLLOWUP_SHORTCUT_TITLE_MAX,
  nextFollowupShortcutColor,
  normalizeFollowupShortcutTitle,
  sanitizeFollowupShortcuts
} from './followup-shortcuts'

describe('sanitizeFollowupShortcuts', () => {
  it('keeps well-formed shortcuts as they are, in order', () => {
    const stored = [
      { id: 'a', title: 'Production', color: 'green', prompt: 'commit and merge to main' },
      { id: 'b', title: 'Tests', color: 'blue', prompt: 'run the tests\nand fix what fails' }
    ]
    expect(sanitizeFollowupShortcuts(stored)).toEqual(stored)
  })

  it('reads anything that is not a list as no shortcuts', () => {
    expect(sanitizeFollowupShortcuts(undefined)).toEqual([])
    expect(sanitizeFollowupShortcuts(null)).toEqual([])
    expect(sanitizeFollowupShortcuts({ id: 'a' })).toEqual([])
  })

  it('drops entries that could not be drawn or sent, and repeated ids', () => {
    const result = sanitizeFollowupShortcuts([
      null,
      'Production',
      { id: '', title: 'No id', color: 'red', prompt: 'x' },
      { id: 'no-title', title: '   ', color: 'red', prompt: 'x' },
      { id: 'no-prompt', title: 'Empty', color: 'red', prompt: ' \n ' },
      { id: 'ok', title: '  Ship   it ', color: 'red', prompt: '  go  ' },
      { id: 'ok', title: 'Again', color: 'red', prompt: 'again' }
    ])
    expect(result).toEqual([{ id: 'ok', title: 'Ship it', color: 'red', prompt: 'go' }])
  })

  it('draws an unknown colour as the default and cuts an overlong title', () => {
    const [shortcut] = sanitizeFollowupShortcuts([
      { id: 'a', title: 'x'.repeat(80), color: 'chartreuse', prompt: 'go' }
    ])
    expect(shortcut.color).toBe('blue')
    expect(shortcut.title).toHaveLength(FOLLOWUP_SHORTCUT_TITLE_MAX)
  })

  it('stops at the most shortcuts the bar holds', () => {
    const many = Array.from({ length: FOLLOWUP_SHORTCUTS_MAX + 5 }, (_, i) => ({
      id: `s${i}`,
      title: `S${i}`,
      color: 'gray',
      prompt: 'go'
    }))
    expect(sanitizeFollowupShortcuts(many)).toHaveLength(FOLLOWUP_SHORTCUTS_MAX)
  })
})

describe('normalizeFollowupShortcutTitle', () => {
  it('trims and collapses whitespace', () => {
    expect(normalizeFollowupShortcutTitle('  Open \n  PR ')).toBe('Open PR')
  })
})

describe('nextFollowupShortcutColor', () => {
  it('starts with blue and then takes the colour used least', () => {
    expect(nextFollowupShortcutColor([])).toBe('blue')
    expect(nextFollowupShortcutColor([{ color: 'blue' }])).toBe('green')
    expect(nextFollowupShortcutColor([{ color: 'blue' }, { color: 'green' }])).toBe('purple')
  })
})
