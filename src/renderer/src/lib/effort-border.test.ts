import { describe, expect, it } from 'vitest'
import {
  DEFAULT_EFFORT_BORDER_DISPLAY,
  effortBorderClass,
  effortBorderLegend,
  isDefaultEffort,
  normalizeEffortBorderDisplay,
  resolveDefaultEffort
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
    expect(effortBorderClass('xhigh', 'all')).toBe('border-2 border-orange-500')
    expect(effortBorderClass('max', 'all')).toBe('border-2 border-pink-500')
    expect(effortBorderClass('ultracode', 'all')).toBe('border-2 border-violet-500')
  })

  it("gives codex's ultra the ultracode colour", () => {
    expect(effortBorderClass('ultra', 'all')).toBe('border-2 border-violet-500')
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
    expect(effortBorderClass('ultracode', 'bogus')).toBe('border-2 border-violet-500')
  })

  describe("with the default model's effort", () => {
    it('has no class for the default effort, and keeps every other level coloured', () => {
      expect(effortBorderClass('high', 'all', 'high')).toBeNull()
      expect(effortBorderClass('low', 'all', 'high')).toBe('border-2 border-gray-400')
      expect(effortBorderClass('medium', 'all', 'high')).toBe('border-2 border-green-500')
      expect(effortBorderClass('xhigh', 'all', 'high')).toBe('border-2 border-orange-500')
      expect(effortBorderClass('max', 'all', 'high')).toBe('border-2 border-pink-500')
      expect(effortBorderClass('ultracode', 'all', 'high')).toBe('border-2 border-violet-500')
    })

    it('treats ultra and ultracode as the same default effort, in either mode', () => {
      for (const mode of ['all', 'ultracode']) {
        expect(effortBorderClass('ultracode', mode, 'ultracode')).toBeNull()
        expect(effortBorderClass('ultra', mode, 'ultracode')).toBeNull()
        expect(effortBorderClass('ultracode', mode, 'ultra')).toBeNull()
        expect(effortBorderClass('ultra', mode, 'ultra')).toBeNull()
      }
      expect(effortBorderClass('xhigh', 'all', 'ultracode')).toBe('border-2 border-orange-500')
    })

    it('colours every level when the default model has no effort', () => {
      for (const none of [null, undefined, '']) {
        expect(effortBorderClass('high', 'all', none)).toBe('border-2 border-blue-500')
        expect(effortBorderClass('ultracode', 'ultracode', none)).toBe('border-2 border-violet-500')
      }
    })

    it('does not colour a level the mode leaves plain', () => {
      expect(effortBorderClass('xhigh', 'ultracode', 'high')).toBeNull()
      expect(effortBorderClass('xhigh', 'none', 'high')).toBeNull()
    })
  })
})

describe('isDefaultEffort', () => {
  it('matches the default effort exactly', () => {
    expect(isDefaultEffort('high', 'high')).toBe(true)
    expect(isDefaultEffort('xhigh', 'high')).toBe(false)
    expect(isDefaultEffort('High', 'high')).toBe(false)
  })

  it('counts ultra and ultracode as one effort', () => {
    expect(isDefaultEffort('ultra', 'ultracode')).toBe(true)
    expect(isDefaultEffort('ultracode', 'ultra')).toBe(true)
  })

  it('is false when either side is missing', () => {
    expect(isDefaultEffort(null, 'high')).toBe(false)
    expect(isDefaultEffort('high', null)).toBe(false)
    expect(isDefaultEffort(undefined, undefined)).toBe(false)
    expect(isDefaultEffort('', '')).toBe(false)
  })
})

describe('resolveDefaultEffort', () => {
  const opus = (variant?: string, agentSdk = 'claude-code-cli') => ({
    providerID: 'anthropic',
    modelID: 'opus',
    agentSdk,
    ...(variant ? { variant } : {})
  })

  it("reads the default SDK's provider default", () => {
    expect(
      resolveDefaultEffort({
        defaultAgentSdk: 'claude-code-cli',
        selectedModelByProvider: {
          'claude-code-cli': opus('xhigh'),
          codex: { providerID: 'codex', modelID: 'gpt-5.5', variant: 'low', agentSdk: 'codex' }
        }
      })
    ).toBe('xhigh')
  })

  it('prefers the build-mode default over the provider default', () => {
    expect(
      resolveDefaultEffort({
        defaultAgentSdk: 'claude-code-cli',
        selectedModelByProvider: { 'claude-code-cli': opus('xhigh') },
        defaultModels: { build: opus('max'), plan: opus('low') }
      })
    ).toBe('max')
  })

  it("reads the given mode's default, and build's when no mode is given", () => {
    const settings = {
      defaultAgentSdk: 'claude-code-cli',
      selectedModelByProvider: { 'claude-code-cli': opus('xhigh') },
      defaultModels: { build: opus('max'), plan: opus('low') }
    }

    expect(resolveDefaultEffort(settings, 'plan')).toBe('low')
    expect(resolveDefaultEffort(settings, 'super-plan')).toBe('low')
    expect(resolveDefaultEffort(settings, 'build')).toBe('max')
    expect(resolveDefaultEffort(settings, 'super-build')).toBe('max')
    expect(resolveDefaultEffort(settings, null)).toBe('max')
    expect(resolveDefaultEffort(settings)).toBe('max')
  })

  it('falls back to the provider default for a mode with no default of its own', () => {
    expect(
      resolveDefaultEffort(
        {
          defaultAgentSdk: 'claude-code-cli',
          selectedModelByProvider: { 'claude-code-cli': opus('xhigh') },
          defaultModels: { build: opus('max') }
        },
        'plan'
      )
    ).toBe('xhigh')
  })

  it('ignores a build-mode default that belongs to another SDK', () => {
    expect(
      resolveDefaultEffort({
        defaultAgentSdk: 'claude-code-cli',
        selectedModelByProvider: { 'claude-code-cli': opus('xhigh') },
        defaultModels: { build: opus('max', 'codex') }
      })
    ).toBe('xhigh')
  })

  it('falls back to the global default model picked for the default SDK', () => {
    expect(
      resolveDefaultEffort({ defaultAgentSdk: 'claude-code-cli', selectedModel: opus('medium') })
    ).toBe('medium')
  })

  it("falls back to the SDK's hard fallback when nothing is stored", () => {
    expect(resolveDefaultEffort({ defaultAgentSdk: 'claude-code-cli' })).toBe('high')
    expect(resolveDefaultEffort({ defaultAgentSdk: 'codex-cli' })).toBe('high')
  })

  it('is null when the default model carries no effort', () => {
    expect(resolveDefaultEffort({})).toBeNull()
    expect(resolveDefaultEffort({ defaultAgentSdk: 'opencode' })).toBeNull()
    expect(
      resolveDefaultEffort({
        defaultAgentSdk: 'claude-code-cli',
        selectedModelByProvider: { 'claude-code-cli': opus() }
      })
    ).toBeNull()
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
