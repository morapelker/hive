/**
 * The "Add attachment" button (create and edit ticket modals) goes straight to the system file
 * dialog: no menu, no URL field. Every file picked there, one or several, is attached as a file
 * by its path on disk, up to the ticket's limit.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_ATTACHMENTS, TicketAttachmentEditor } from './TicketAttachmentEditor'
import type { TicketAttachment } from './TicketAttachmentEditor'
import { fileApi } from '@/api/file-api'
import { toast } from '@/lib/toast'

vi.mock('@/api/project-api', () => ({
  projectApi: { openPath: vi.fn(async () => '') }
}))

vi.mock('@/api/attachment-api', () => ({
  attachmentApi: { deleteImage: vi.fn(async () => ({ success: true })) }
}))

vi.mock('@/api/file-api', () => ({
  fileApi: {
    getPathForFile: vi.fn((file: File) => `/Users/me/Desktop/${file.name}`),
    readImageAsBase64: vi.fn(async () => ({ success: false }))
  }
}))

vi.mock('@/lib/toast', () => ({
  toast: { info: vi.fn(), error: vi.fn() }
}))

const existing: TicketAttachment = { type: 'file', label: 'spec.pdf', url: '/tmp/spec.pdf' }

const named = (name: string): File => new File(['x'], name)

function pick(files: File[]): void {
  fireEvent.change(screen.getByTestId('ticket-attachment-file-input'), { target: { files } })
}

beforeEach(() => {
  vi.mocked(toast.error).mockClear()
  vi.mocked(fileApi.getPathForFile).mockClear()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('TicketAttachmentEditor add attachment', () => {
  it('opens the multi-file system dialog on click, with no menu or URL field', () => {
    const inputClick = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {})
    render(<TicketAttachmentEditor attachments={[]} onChange={vi.fn()} />)

    fireEvent.click(screen.getByTestId('ticket-add-attachment-btn'))

    expect(inputClick).toHaveBeenCalledTimes(1)
    const input = screen.getByTestId('ticket-attachment-file-input') as HTMLInputElement
    expect(inputClick.mock.contexts[0]).toBe(input)
    expect(input.type).toBe('file')
    expect(input.multiple).toBe(true)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.queryByTestId('ticket-attachment-url-input')).toBeNull()
  })

  it('attaches every picked file by its path, after the ones already there', () => {
    const onChange = vi.fn()
    render(<TicketAttachmentEditor attachments={[existing]} onChange={onChange} />)

    pick([named('notes.md'), named('shot.png')])

    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith([
      existing,
      { type: 'file', url: '/Users/me/Desktop/notes.md', label: 'notes.md' },
      // An image picked from disk stays a file: removing its chip must not delete the original
      { type: 'file', url: '/Users/me/Desktop/shot.png', label: 'shot.png' }
    ])
  })

  it('uses the test id prefix of the modal it is in', () => {
    render(
      <TicketAttachmentEditor attachments={[]} onChange={vi.fn()} testIdPrefix="ticket-edit" />
    )
    expect(screen.getByTestId('ticket-edit-add-attachment-btn')).toBeTruthy()
    expect(screen.getByTestId('ticket-edit-attachment-file-input')).toBeTruthy()
  })

  it('changes nothing when the dialog is cancelled or a file has no path', () => {
    const onChange = vi.fn()
    render(<TicketAttachmentEditor attachments={[existing]} onChange={onChange} />)

    pick([])
    vi.mocked(fileApi.getPathForFile).mockReturnValueOnce('')
    pick([named('ghost.txt')])

    expect(onChange).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('keeps to the attachment limit and says so', () => {
    const onChange = vi.fn()
    const full = Array.from({ length: MAX_ATTACHMENTS - 1 }, () => existing)
    const { rerender } = render(<TicketAttachmentEditor attachments={full} onChange={onChange} />)

    pick([named('a.txt'), named('b.txt')])

    expect(onChange).toHaveBeenCalledWith([
      ...full,
      { type: 'file', url: '/Users/me/Desktop/a.txt', label: 'a.txt' }
    ])
    expect(toast.error).toHaveBeenCalledWith(`Maximum ${MAX_ATTACHMENTS} attachments allowed`)

    onChange.mockClear()
    rerender(<TicketAttachmentEditor attachments={[...full, existing]} onChange={onChange} />)
    pick([named('c.txt')])
    expect(onChange).not.toHaveBeenCalled()
  })
})
