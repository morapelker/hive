import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TicketModelBadge } from './TicketModelBadge'
import { cacheHandoffModelCatalog, clearHandoffModelCatalogCache } from '@/lib/handoffSelection'
import { useSettingsStore } from '@/stores/useSettingsStore'

describe('TicketModelBadge', () => {
  // No default model anywhere: opencode's hard fallback has no effort, so nothing is "the
  // default effort" unless a test sets one.
  beforeEach(() =>
    useSettingsStore.setState({
      effortBorderDisplay: 'all',
      defaultAgentSdk: 'opencode',
      selectedModel: null,
      selectedModelByProvider: {},
      defaultModels: null
    })
  )

  afterEach(() => {
    act(() => clearHandoffModelCatalogCache())
    vi.restoreAllMocks()
  })

  it('renders nothing when the ticket has no model_id', () => {
    const { container } = render(
      <TicketModelBadge ticket={{ model_provider_id: null, model_id: null, model_variant: null }} />
    )

    expect(container.firstChild).toBeNull()
  })

  it('renders the raw model_id as a fallback display name when the catalog has no match', () => {
    render(
      <TicketModelBadge
        ticket={{
          model_provider_id: 'anthropic',
          model_id: 'claude-opus-4-5-20251101',
          model_variant: null
        }}
      />
    )

    expect(screen.getByText('claude-opus-4-5-20251101')).toBeInTheDocument()
  })

  it('renders the provider icon for a recognized provider', () => {
    render(
      <TicketModelBadge
        ticket={{
          model_provider_id: 'anthropic',
          model_id: 'claude-opus-4-5-20251101',
          model_variant: null
        }}
      />
    )

    expect(screen.getByRole('img', { name: 'Claude' })).toBeInTheDocument()
  })

  it('omits the icon for an unrecognized provider/modelId', () => {
    render(
      <TicketModelBadge
        ticket={{
          model_provider_id: 'some-unknown-provider',
          model_id: 'mystery-model',
          model_variant: null
        }}
      />
    )

    expect(screen.queryByRole('img')).toBeNull()
  })

  it('puts the variant in the title tooltip, not the visible text', () => {
    render(
      <TicketModelBadge
        ticket={{
          model_provider_id: 'anthropic',
          model_id: 'opus',
          model_variant: 'high'
        }}
      />
    )

    const badge = screen.getByTitle('opus (high)')
    expect(badge).toBeInTheDocument()
    expect(badge.textContent).not.toContain('high')
  })

  it('uses the pretty display name from the cached model catalog when there is a hit', () => {
    cacheHandoffModelCatalog('claude-code', {
      providers: [
        {
          id: 'anthropic',
          name: 'Anthropic',
          models: {
            opus: { id: 'opus', name: 'Claude Opus 4.5' }
          }
        }
      ]
    })

    render(
      <TicketModelBadge
        ticket={{
          model_provider_id: 'anthropic',
          model_id: 'opus',
          model_variant: null
        }}
      />
    )

    expect(screen.getByText('Claude Opus 4.5')).toBeInTheDocument()
    expect(screen.getByTitle('Claude Opus 4.5')).toBeInTheDocument()
  })

  it('upgrades an already-rendered raw slug once a catalog lands in the cache', () => {
    render(
      <TicketModelBadge
        ticket={{ model_provider_id: 'anthropic', model_id: 'opus', model_variant: null }}
      />
    )

    expect(screen.getByText('opus')).toBeInTheDocument()

    act(() => {
      cacheHandoffModelCatalog('claude-code', {
        providers: [
          {
            id: 'anthropic',
            name: 'Anthropic',
            models: {
              opus: { id: 'opus', name: 'Claude Opus 4.5' }
            }
          }
        ]
      })
    })

    expect(screen.queryByText('opus')).toBeNull()
    expect(screen.getByText('Claude Opus 4.5')).toBeInTheDocument()
  })

  describe('effort border', () => {
    const chip = (modelId: string, variant: string | null, providerId = 'claude-code') => {
      render(
        <TicketModelBadge
          ticket={{ model_provider_id: providerId, model_id: modelId, model_variant: variant }}
        />
      )
      return screen.getByText(modelId).closest('span')
    }

    it.each([
      ['low', 'border-gray-400'],
      ['medium', 'border-green-500'],
      ['high', 'border-blue-500'],
      ['xhigh', 'border-orange-500'],
      ['max', 'border-pink-500'],
      ['ultracode', 'border-violet-500']
    ])('colours a %s launch %s when every level is shown', (variant, colour) => {
      expect(chip('opus', variant)).toHaveClass('border-2', colour)
    })

    it('gives a codex ultra launch the ultracode violet when every level is shown', () => {
      expect(chip('gpt-6.1-sol', 'ultra', 'codex')).toHaveClass('border-2', 'border-violet-500')
    })

    it.each([[null], ['thinking']])(
      'keeps the hairline border for a %s variant when every level is shown',
      (variant) => {
        const badge = chip('opus', variant)
        expect(badge).toHaveClass('border-border')
        expect(badge).not.toHaveClass('border-2')
      }
    )

    it('gives only ultracode and ultra launches a violet border in "ultracode" mode', () => {
      useSettingsStore.setState({ effortBorderDisplay: 'ultracode' })

      expect(chip('opus', 'ultracode')).toHaveClass('border-2', 'border-violet-500')
      expect(chip('gpt-6.1-sol', 'ultra', 'codex')).toHaveClass('border-2', 'border-violet-500')
    })

    it('keeps the hairline border for xhigh in "ultracode" mode', () => {
      useSettingsStore.setState({ effortBorderDisplay: 'ultracode' })

      const badge = chip('opus', 'xhigh')
      expect(badge).not.toHaveClass('border-orange-500')
      expect(badge).not.toHaveClass('border-2')
      expect(badge).toHaveClass('border-border')
    })

    it.each([['ultracode'], ['ultra'], ['high']])(
      'keeps the hairline border for a %s launch when the border is off',
      (variant) => {
        useSettingsStore.setState({ effortBorderDisplay: 'none' })

        const badge = chip('opus', variant)
        expect(badge).not.toHaveClass('border-2')
        expect(badge).toHaveClass('border-border')
      }
    )

    it('follows the setting when it changes under a mounted badge', () => {
      const badge = chip('opus', 'xhigh')
      expect(badge).toHaveClass('border-2', 'border-orange-500')

      act(() => useSettingsStore.setState({ effortBorderDisplay: 'ultracode' }))
      expect(badge).not.toHaveClass('border-2')
      expect(badge).toHaveClass('border-border')

      act(() => useSettingsStore.setState({ effortBorderDisplay: 'all' }))
      expect(badge).toHaveClass('border-2', 'border-orange-500')

      act(() => useSettingsStore.setState({ effortBorderDisplay: 'none' }))
      expect(badge).not.toHaveClass('border-2')
      expect(badge).toHaveClass('border-border')
    })

    describe("at the default model's effort", () => {
      const setDefault = (variant: string | undefined, sdk = 'claude-code-cli' as const) =>
        useSettingsStore.setState({
          defaultAgentSdk: sdk,
          selectedModelByProvider: {
            [sdk]: { providerID: 'anthropic', modelID: 'opus', agentSdk: sdk, variant }
          }
        })

      it('keeps the hairline border for a launch at the default effort', () => {
        setDefault('high')

        const badge = chip('opus', 'high')
        expect(badge).not.toHaveClass('border-2')
        expect(badge).not.toHaveClass('border-blue-500')
        expect(badge).toHaveClass('border-border')
      })

      it('still colours the other effort levels', () => {
        setDefault('high')

        expect(chip('opus', 'xhigh')).toHaveClass('border-2', 'border-orange-500')
        expect(chip('sonnet', 'low')).toHaveClass('border-2', 'border-gray-400')
        expect(chip('fable', 'ultracode')).toHaveClass('border-2', 'border-violet-500')
      })

      it('compares the effort, not the model: another model at the default effort is plain', () => {
        setDefault('high')

        expect(chip('gpt-6.1-sol', 'high', 'codex')).not.toHaveClass('border-2')
      })

      it('keeps the hairline border for ultracode and ultra when ultracode is the default', () => {
        setDefault('ultracode')

        expect(chip('opus', 'ultracode')).not.toHaveClass('border-2')
        expect(chip('gpt-6.1-sol', 'ultra', 'codex')).not.toHaveClass('border-2')
        expect(chip('sonnet', 'high')).toHaveClass('border-2', 'border-blue-500')
      })

      it('keeps the hairline border for a default ultracode launch in "ultracode" mode', () => {
        setDefault('ultracode')
        useSettingsStore.setState({ effortBorderDisplay: 'ultracode' })

        expect(chip('opus', 'ultracode')).not.toHaveClass('border-2')
      })

      it('uses the build-mode default when it belongs to the default SDK', () => {
        setDefault('high')
        useSettingsStore.setState({
          defaultModels: {
            build: {
              providerID: 'anthropic',
              modelID: 'opus',
              agentSdk: 'claude-code-cli',
              variant: 'max'
            },
            plan: null,
            ask: null,
            review: null
          }
        })

        expect(chip('opus', 'max')).not.toHaveClass('border-2')
        expect(chip('sonnet', 'high')).toHaveClass('border-2', 'border-blue-500')
      })

      describe("of the ticket's mode", () => {
        const model = (variant: string) => ({
          providerID: 'anthropic',
          modelID: 'opus',
          agentSdk: 'claude-code-cli' as const,
          variant
        })
        const modeChip = (variant: string, mode: 'build' | 'plan' | 'super-plan' | null) => {
          render(
            <TicketModelBadge
              ticket={{
                model_provider_id: 'claude-code',
                model_id: `opus-${variant}-${mode}`,
                model_variant: variant,
                mode
              }}
            />
          )
          return screen.getByText(`opus-${variant}-${mode}`).closest('span')
        }

        beforeEach(() => {
          setDefault('high')
          useSettingsStore.setState({
            defaultModels: { build: model('xhigh'), plan: model('max'), ask: null, review: null }
          })
        })

        it("keeps the hairline border for a plan ticket at the plan default's effort", () => {
          expect(modeChip('max', 'plan')).not.toHaveClass('border-2')
          expect(modeChip('max', 'super-plan')).not.toHaveClass('border-2')
        })

        it("colours a plan ticket at the build default's effort", () => {
          expect(modeChip('xhigh', 'plan')).toHaveClass('border-2', 'border-orange-500')
        })

        it("compares a build ticket, or one with no mode, with the build default's effort", () => {
          expect(modeChip('xhigh', 'build')).not.toHaveClass('border-2')
          expect(modeChip('xhigh', null)).not.toHaveClass('border-2')
          expect(modeChip('max', 'build')).toHaveClass('border-2', 'border-pink-500')
          expect(chip('opus', 'max')).toHaveClass('border-2', 'border-pink-500')
        })
      })

      it('colours every level when the default model has no effort', () => {
        setDefault(undefined)

        expect(chip('opus', 'high')).toHaveClass('border-2', 'border-blue-500')
      })

      it('follows the default model when it changes under a mounted badge', () => {
        setDefault('high')
        const badge = chip('opus', 'high')
        expect(badge).not.toHaveClass('border-2')

        act(() => setDefault('xhigh'))
        expect(badge).toHaveClass('border-2', 'border-blue-500')

        act(() => setDefault('high'))
        expect(badge).not.toHaveClass('border-2')
        expect(badge).toHaveClass('border-border')
      })
    })
  })

  it('names a non-selectable safety fallback (opus-4-8 → Opus 4.8) and tags it', () => {
    // The fallback id is absent from the picker catalog by design, so its name
    // must resolve without a catalog hit, and a "fallback" tag marks it as an
    // involuntary degrade rather than a chosen model.
    render(
      <TicketModelBadge
        ticket={{ model_provider_id: 'anthropic', model_id: 'opus-4-8', model_variant: 'high' }}
      />
    )

    expect(screen.getByText('Opus 4.8')).toBeInTheDocument()
    expect(screen.getByTestId('model-fallback-tag')).toBeInTheDocument()
    expect(screen.getByTitle('Opus 4.8 (high) — safety fallback')).toBeInTheDocument()
  })

  it('does not tag a normal selectable model', () => {
    render(
      <TicketModelBadge
        ticket={{ model_provider_id: 'anthropic', model_id: 'opus', model_variant: null }}
      />
    )

    expect(screen.queryByTestId('model-fallback-tag')).toBeNull()
  })

  it('applies the passed className to the chip', () => {
    render(
      <TicketModelBadge
        ticket={{ model_provider_id: 'anthropic', model_id: 'opus', model_variant: null }}
        className="custom-class"
      />
    )

    expect(screen.getByText('opus').closest('span')).toHaveClass('custom-class')
  })
})
