// The breakdown on the card of a launched run: its tickets counted as processed of total (merged
// or skipped), merged and skipped under it as its two parts, then those that have not started.
// While nothing is skipped the first row reads "Merged" and has no parts under it. A row at zero
// is left out, and nothing is counted before the run is launched.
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
    expect(row('progress')).toHaveAttribute(
      'title',
      '4 of 7 tickets processed: 2 merged, 2 skipped'
    )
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

  it('counts merged of total, with no Merged row under it, while nothing is skipped', () => {
    renderBody(
      makeDetail({ status: 'running' }, [
        { key: 'A1', status: 'merged' },
        { key: 'A2', status: 'running' },
        { key: 'A3', status: 'pending' },
        // Not part of the run: its being skipped changes nothing
        { key: 'A4', status: 'skipped', selected: false }
      ])
    )

    expect(row('progress')).toHaveTextContent(/^Merged 1\/3$/)
    expect(row('progress')).toHaveAttribute(
      'title',
      "1 of 3 tickets merged into the run's integration branch"
    )
    expect(row('merged')).toBeNull()
    expect(row('skipped')).toBeNull()
    expect(row('pending')).toHaveTextContent(/^Pending 1$/)
    const rows = [...screen.getByTestId('kanban-docflow-run-breakdown-run-1').children]
    expect(rows).toEqual([row('progress'), row('pending')])
  })

  it('goes back to Processed, with its parts, as soon as a ticket is skipped', () => {
    renderBody(
      makeDetail({ status: 'running' }, [
        { key: 'A1', status: 'running' },
        { key: 'A2', status: 'skipped' }
      ])
    )

    expect(row('progress')).toHaveTextContent(/^Processed 1\/2$/)
    // Nothing merged yet: only the skipped part is under it
    expect(row('merged')).toBeNull()
    expect(row('skipped')).toHaveTextContent(/^Skipped A2 1$/)
  })

  it('leaves out a row at zero', () => {
    renderBody(
      makeDetail({ status: 'running' }, [
        { key: 'A1', status: 'running' },
        { key: 'A2', status: 'pending' }
      ])
    )

    expect(row('progress')).toHaveTextContent(/^Merged 0\/2$/)
    expect(row('merged')).toBeNull()
    expect(row('skipped')).toBeNull()
    expect(row('pending')).toHaveTextContent(/^Pending 1$/)
  })

  it('is down to the one Merged row once everything is merged', () => {
    renderBody(
      makeDetail({ status: 'completed', base_branch: 'main' }, [
        { key: 'A1', status: 'merged' },
        { key: 'A2', status: 'merged' }
      ]),
      'review'
    )

    expect(row('progress')).toHaveTextContent(/^Merged 2\/2$/)
    expect(row('merged')).toBeNull()
    expect(row('skipped')).toBeNull()
    expect(row('pending')).toBeNull()
    expect([...screen.getByTestId('kanban-docflow-run-breakdown-run-1').children]).toEqual([
      row('progress')
    ])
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
