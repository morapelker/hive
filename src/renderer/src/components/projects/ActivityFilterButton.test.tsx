// The sidebar activity filter must be unmistakable when on: a tinted, ringed button with a count
// and a descriptive label.

import '@testing-library/jest-dom/vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ActivityFilterButton } from './ActivityFilterButton'
import { useFilterStore } from '@/stores/useFilterStore'

beforeEach(() => {
  useFilterStore.getState().clearAll()
})

afterEach(() => {
  cleanup()
  useFilterStore.getState().clearAll()
})

describe('ActivityFilterButton', () => {
  it('looks plain and has no badge when nothing is selected', () => {
    render(<ActivityFilterButton />)
    const button = screen.getByTestId('activity-filter-button')
    expect(button).toHaveAttribute('aria-pressed', 'false')
    expect(button).toHaveAttribute('title', 'View activity')
    expect(button.className).not.toContain('ring-1')
    expect(screen.queryByTestId('activity-filter-count')).not.toBeInTheDocument()
  })

  it('is tinted, ringed and counted while filtering, and names the selected states', () => {
    render(<ActivityFilterButton />)
    act(() => {
      useFilterStore.getState().toggleActivityState('running')
      useFilterStore.getState().toggleActivityState('done')
    })
    const button = screen.getByTestId('activity-filter-button')
    expect(button).toHaveAttribute('aria-pressed', 'true')
    expect(button.className).toContain('bg-primary/20')
    expect(button.className).toContain('ring-1')
    expect(button).toHaveAttribute('aria-label', 'Filtering by Running, Done')
    expect(button).toHaveAttribute('title', 'Filtering by Running, Done. Click to change.')
    expect(screen.getByTestId('activity-filter-count')).toHaveTextContent('2')
  })
})
