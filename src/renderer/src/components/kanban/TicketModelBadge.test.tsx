import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TicketModelBadge } from './TicketModelBadge'
import { cacheHandoffModelCatalog, clearHandoffModelCatalogCache } from '@/lib/handoffSelection'
import { useSettingsStore } from '@/stores/useSettingsStore'

describe('TicketModelBadge', () => {
  beforeEach(() => useSettingsStore.setState({ effortBorderDisplay: 'all' }))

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
      ['xhigh', 'border-violet-500'],
      ['max', 'border-pink-500'],
      ['ultracode', 'border-orange-500']
    ])('colours a %s launch %s when every level is shown', (variant, colour) => {
      expect(chip('opus', variant)).toHaveClass('border-2', colour)
    })

    it('gives a codex ultra launch the ultracode orange when every level is shown', () => {
      expect(chip('gpt-6.1-sol', 'ultra', 'codex')).toHaveClass('border-2', 'border-orange-500')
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
      expect(badge).not.toHaveClass('border-violet-500')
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
      const badge = chip('opus', 'ultracode')
      expect(badge).toHaveClass('border-orange-500')

      act(() => useSettingsStore.setState({ effortBorderDisplay: 'ultracode' }))
      expect(badge).toHaveClass('border-violet-500')

      act(() => useSettingsStore.setState({ effortBorderDisplay: 'none' }))
      expect(badge).toHaveClass('border-border')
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
