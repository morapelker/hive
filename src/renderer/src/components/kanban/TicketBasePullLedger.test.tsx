import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  resetTicketBasePullsForTests,
  useTicketBasePullStore,
  type TicketBasePull,
  type TicketBasePullRepo
} from '@/lib/ticket-base-pull'
import { TicketBasePullLedger } from './TicketBasePullLedger'

const KEY = 'proj:ticket-1'

const repo = (overrides: Partial<TicketBasePullRepo> = {}): TicketBasePullRepo => ({
  worktreePath: '/web',
  name: 'Web',
  branch: 'main',
  status: 'pulling',
  ...overrides
})

const show = (pull: TicketBasePull | null, key = KEY): void => {
  act(() => {
    useTicketBasePullStore.setState((state) => {
      const pulls = { ...state.pulls }
      if (pull) pulls[key] = pull
      else delete pulls[key]
      return { pulls }
    })
  })
}

const band = (): HTMLElement | null => screen.queryByTestId('kanban-ticket-base-pull')
const rows = (): HTMLElement[] => screen.queryAllByTestId('kanban-ticket-base-pull-repo')
const rowTexts = (): string[] => rows().map((row) => row.textContent ?? '')

describe('TicketBasePullLedger', () => {
  afterEach(() => {
    cleanup()
    resetTicketBasePullsForTests()
  })

  it('shows nothing on a card whose ticket pulls nothing', () => {
    show({ phase: 'pulling', repos: [repo()] }, 'proj:ticket-2')
    render(<TicketBasePullLedger ticketKey={KEY} />)

    expect(band()).toBeNull()
  })

  it('names the one repository by its branch and follows its pull', () => {
    render(<TicketBasePullLedger ticketKey={KEY} />)
    show({ phase: 'pulling', repos: [repo()] })

    expect(band()?.getAttribute('data-phase')).toBe('pulling')
    expect(rowTexts()).toEqual(['mainPulling…'])
    expect(rows()[0].getAttribute('data-status')).toBe('pulling')

    show({
      phase: 'done',
      repos: [repo({ status: 'updated', commits: 3, fileCount: 12, insertions: 1214, deletions: 38 })]
    })
    expect(band()?.getAttribute('data-phase')).toBe('done')
    expect(rowTexts()).toEqual(['main3 commits+1,214−38'])
    expect(rows()[0].getAttribute('title')).toBe('Web (main) · 3 commits, 12 files, +1,214, −38')
  })

  it('says when there was nothing to pull', () => {
    show({ phase: 'done', repos: [repo({ status: 'up-to-date' })] })
    render(<TicketBasePullLedger ticketKey={KEY} />)

    expect(rowTexts()).toEqual(['mainup to date'])
    expect(rows()[0].getAttribute('title')).toBe('Web (main) · already up to date')
  })

  it('has a row per repository of a connection, each with what it got', () => {
    show({
      phase: 'pulling',
      repos: [
        repo({ status: 'updated', commits: 4, fileCount: 9, insertions: 180, deletions: 22 }),
        repo({ worktreePath: '/api', name: 'Api', status: 'up-to-date' }),
        repo({ worktreePath: '/types', name: 'Types', branch: 'develop' })
      ]
    })
    render(<TicketBasePullLedger ticketKey={KEY} />)

    // A connection's rows are short of room: the count alone, by the arrow
    expect(rowTexts()).toEqual(['Webmain4+180−22', 'Apimainup to date', 'Typesdevelop'])
    expect(rows().map((row) => row.getAttribute('data-status'))).toEqual([
      'updated',
      'up-to-date',
      'pulling'
    ])
  })

  it('says a failure and keeps the reason for the hover', () => {
    show({
      phase: 'done',
      repos: [
        repo({ status: 'failed', error: 'fatal: Not possible to fast-forward' }),
        repo({ worktreePath: '/api', name: 'Api', status: 'no-upstream' })
      ]
    })
    render(<TicketBasePullLedger ticketKey={KEY} />)

    expect(rowTexts()).toEqual(['Webmainfailed', 'Apimainno upstream'])
    expect(rows()[0].getAttribute('title')).toBe(
      'Web (main) · could not pull: fatal: Not possible to fast-forward'
    )
    expect(rows()[1].getAttribute('title')).toBe('Api (main) · no upstream branch to pull from')
  })

  it('says "updated" for a pull whose answer carried no counts', () => {
    show({ phase: 'done', repos: [repo({ status: 'updated', branch: '' })] })
    render(<TicketBasePullLedger ticketKey={KEY} />)

    // No branch known: the project's name stands for it
    expect(rowTexts()).toEqual(['Webupdated'])
  })

  it('stays up while it closes, then goes', () => {
    show({ phase: 'leaving', repos: [repo({ status: 'up-to-date' })] })
    render(<TicketBasePullLedger ticketKey={KEY} />)
    expect(band()?.getAttribute('data-phase')).toBe('leaving')

    show(null)
    expect(band()).toBeNull()
  })

  it("covers the card's bottom padding only when nothing follows it", () => {
    show({ phase: 'done', repos: [repo({ status: 'up-to-date' })] })
    const { rerender } = render(<TicketBasePullLedger ticketKey={KEY} />)
    expect(band()?.style.getPropertyValue('--ticket-pull-bleed')).toBe('-8px')

    rerender(<TicketBasePullLedger ticketKey={KEY} elite />)
    expect(band()?.style.getPropertyValue('--ticket-pull-bleed')).toBe('-10px')

    rerender(<TicketBasePullLedger ticketKey={KEY} flush={false} />)
    expect(band()?.style.getPropertyValue('--ticket-pull-bleed')).toBe('0px')
  })
})
