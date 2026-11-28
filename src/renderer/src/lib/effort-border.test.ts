import { describe, expect, it } from 'vitest'
import {
  DEFAULT_EFFORT_BORDER_DISPLAY,
  effortBorderClass,
  effortBorderLegend,
  normalizeEffortBorderDisplay
} from './effort-border'

describe('normalizeEffortBorderDisplay', () => {
  it('keeps the three modes', () => {
    expect(normalizeEffortBorderDisplay('none')).toBe('none')
    expect(normalizeEffortBorderDisplay('ultracode')).toBe('ultracode')
    expect(normalizeEffortBorderDisplay('all')).toBe('all')
  })

  it('reads anything else as the default (all)', () => {
    expect(DEFAULT_EFFORT_BORDER_DISPLAY).toBe('all')
    expect(normalizeEffortBorderDisplay(undefined)).toBe('all')
    expect(normalizeEffortBorderDisplay(null)).toBe('all')
    expect(normalizeEffortBorderDisplay('always')).toBe('all')
    expect(normalizeEffortBorderDisplay(true)).toBe('all')
  })
})

describe('effortBorderClass', () => {
  it('colours every known effort level in "all"', () => {
    expect(effortBorderClass('low', 'all')).toBe('border-2 border-gray-400')
    expect(effortBorderClass('medium', 'all')).toBe('border-2 border-green-500')
    expect(effortBorderClass('high', 'all')).toBe('border-2 border-blue-500')
    expect(effortBorderClass('xhigh', 'all')).toBe('border-2 border-violet-500')
    expect(effortBorderClass('max', 'all')).toBe('border-2 border-pink-500')
    expect(effortBorderClass('ultracode', 'all')).toBe('border-2 border-orange-500')
  })

  it("gives codex's ultra the ultracode colour", () => {
    expect(effortBorderClass('ultra', 'all')).toBe('border-2 border-orange-500')
    expect(effortBorderClass('ultra', 'ultracode')).toBe('border-2 border-violet-500')
  })

  it('has no class for a missing or unknown variant in "all"', () => {
    expect(effortBorderClass(null, 'all')).toBeNull()
    expect(effortBorderClass(undefined, 'all')).toBeNull()
    expect(effortBorderClass('', 'all')).toBeNull()
    expect(effortBorderClass('thinking', 'all')).toBeNull()
    // A variant key is matched exactly, never by an inherited object property.
    expect(effortBorderClass('constructor', 'all')).toBeNull()
  })

  it('colours only ultracode and ultra, in violet, in "ultracode"', () => {
    expect(effortBorderClass('ultracode', 'ultracode')).toBe('border-2 border-violet-500')
    for (const variant of ['low', 'medium', 'high', 'xhigh', 'max', 'thinking', null]) {
      expect(effortBorderClass(variant, 'ultracode')).toBeNull()
    }
  })

  it('never has a class in "none"', () => {
    for (const variant of ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode', 'ultra', null]) {
      expect(effortBorderClass(variant, 'none')).toBeNull()
    }
  })

  it('treats an unrecognised mode as "all"', () => {
    expect(effortBorderClass('high', undefined)).toBe('border-2 border-blue-500')
    expect(effortBorderClass('ultracode', 'bogus')).toBe('border-2 border-orange-500')
  })
})

describe('effortBorderLegend', () => {
  it('lists every level, lowest to highest, in "all"', () => {
    expect(effortBorderLegend('all').map((level) => level.variant)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
      'ultracode'
    ])
  })

  it('agrees with effortBorderClass for every entry', () => {
    for (const mode of ['all', 'ultracode'] as const) {
      for (const level of effortBorderLegend(mode)) {
        expect(effortBorderClass(level.variant, mode)).toBe(level.className)
      }
    }
  })

  it('lists just the violet ultracode entry in "ultracode"', () => {
    expect(effortBorderLegend('ultracode')).toEqual([
      { variant: 'ultracode', label: 'ultracode', className: 'border-2 border-violet-500' }
    ])
  })

  it('is empty in "none"', () => {
    expect(effortBorderLegend('none')).toEqual([])
  })
})
