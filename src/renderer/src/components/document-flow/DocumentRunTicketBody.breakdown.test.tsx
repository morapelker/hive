// The breakdown on the card of a launched run: its tickets counted as processed of total (merged
// or skipped), merged and skipped under it as its two parts, then those that have not started.
// A row at zero is left out, and nothing is counted before the run is launched.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { DocumentRunDetail } from '@shared/types/document-flow'
import { DocumentRunTicketBody } from './DocumentRunTicketBody'
import { runBoardCardState } from './document-flow-ui'
import { makeDetail } from './test-fixtures'

afterEach(cleanup)

const renderBody = (detail: DocumentRunDetail, column = 'in_progress'): void => {
  render(
    <DocumentRunTicketBody
      runId={detail.run.id}
      view={{ state: runBoardCardState(detail, column), missing: false }}
    />
  )
}

const row = (name: 'progress' | 'merged' | 'skipped' | 'pending'): HTMLElement | null =>
  screen.queryByTestId(`kanban-docflow-run-${name}-run-1`)

describe('DocumentRunTicketBody — the breakdown of a launched run', () => {
  it('counts processed as merged plus skipped, with both under it, then pending', () => {
    renderBody(
      makeDetail({ status: 'running' }, [
        { key: 'A1', status: 'merged' },
        { key: 'A2', status: 'skipped' },
        { key: 'A3', status: 'running' },
        { key: 'A4', status: 'pending' },
        { key: 'A5', status: 'cancelled' },
        { key: 'A6', status: 'merged' },
        { key: 'A7', status: 'verifying' },
        // Not part of the run: counted nowhere
        { key: 'A8', status: 'skipped', selected: false }
      ])
    )

    expect(row('progress')).toHaveTextContent(/^Processed 4\/7$/)
    expect(row('merged')).toHaveTextContent(/^Merged 2$/)
    // The skipped tickets are named, in document order; a cancelled one is among them
    expect(row('skipped')).toHaveTextContent(/^Skipped A2, A5 2$/)
    expect(row('skipped')).toHaveAttribute('title', 'Skipped: A2, A5. Counted as processed.')
    expect(row('pending')).toHaveTextContent(/^Pending 1$/)
    // The rows come in that order
    const rows = [...screen.getByTestId('kanban-docflow-run-breakdown-run-1').children]
    expect(rows).toEqual([row('progress'), row('merged'), row('skipped'), row('pending')])
    // The sessions at work keep their own line: the breakdown does not count them
    expect(screen.getByTestId('kanban-docflow-run-running-run-1')).toHaveTextContent(/^1 working$/)
    expect(screen.getByTestId('kanban-docflow-run-run-1')).not.toHaveTextContent('merged')
  })

  it('leaves out a row at zero', () => {
    renderBody(
      makeDetail({ status: 'running' }, [
        { key: 'A1', status: 'running' },
        { key: 'A2', status: 'pending' }
      ])
    )

    expect(row('progress')).toHaveTextContent(/^Processed 0\/2$/)
    expect(row('merged')).toBeNull()
    expect(row('skipped')).toBeNull()
    expect(row('pending')).toHaveTextContent(/^Pending 1$/)
  })

  it('is down to processed and merged once everything is merged', () => {
    renderBody(
      makeDetail({ status: 'completed', base_branch: 'main' }, [
        { key: 'A1', status: 'merged' },
        { key: 'A2', status: 'merged' }
      ]),
      'review'
    )

    expect(row('progress')).toHaveTextContent(/^Processed 2\/2$/)
    expect(row('merged')).toHaveTextContent(/^Merged 2$/)
    expect(row('skipped')).toBeNull()
    expect(row('pending')).toBeNull()
  })

  it('fills the bar of a run that is not moving as far as it is processed', () => {
    renderBody(
      makeDetail({ status: 'paused' }, [
        { key: 'A1', status: 'merged' },
        { key: 'A2', status: 'skipped' },
        { key: 'A3', status: 'pending' },
        { key: 'A4', status: 'pending' }
      ])
    )

    const bar = screen.getByTestId('kanban-docflow-run-bar-run-1')
    expect(bar).toHaveAttribute('aria-valuenow', '2')
    expect(bar).toHaveAttribute('aria-valuemax', '4')
    expect((bar.firstElementChild as HTMLElement).style.width).toBe('50%')
  })

  it('counts nothing before the run is launched: only the tickets to launch', () => {
    renderBody(makeDetail({ status: 'preview' }), 'todo')

    expect(screen.queryByTestId('kanban-docflow-run-breakdown-run-1')).toBeNull()
    expect(row('progress')).toHaveTextContent(/^3 tickets$/)
    expect(row('merged')).toBeNull()
    expect(row('pending')).toBeNull()
  })
})
