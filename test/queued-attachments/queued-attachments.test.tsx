import { describe, test, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import type { Attachment } from '../../src/renderer/src/components/sessions/AttachmentPreview'
import {
  buildDisplayContent,
  buildMessageParts,
  buildQueuedMessageParts
} from '../../src/renderer/src/lib/file-attachment-utils'
import { QueuedMessageBubble } from '../../src/renderer/src/components/sessions/QueuedMessageBubble'

const PNG = 'data:image/png;base64,iVBORw0KGgo='
const image: Attachment = {
  kind: 'data',
  id: '1',
  name: 'shot "1".png',
  mime: 'image/png',
  dataUrl: PNG
}
const file: Attachment = {
  kind: 'path',
  id: '2',
  name: 'app.py',
  mime: 'text/x-python',
  filePath: '/repo/app.py'
}

describe('attachment-only messages', () => {
  test('buildMessageParts sends no empty text part when there is no text', () => {
    expect(buildMessageParts([image], '')).toEqual([
      { type: 'file', mime: 'image/png', url: PNG, filename: 'shot "1".png' }
    ])
  })

  test('buildMessageParts still sends the text part when there is text', () => {
    const parts = buildMessageParts([image], 'what is this')
    expect(parts[parts.length - 1]).toEqual({ type: 'text', text: 'what is this' })
  })
})

describe('queued messages with attachments', () => {
  test('a plain queued message is sent as one text part, unchanged', () => {
    expect(buildQueuedMessageParts('fix the imports')).toEqual([
      { type: 'text', text: 'fix the imports' }
    ])
  })

  test('queued text round-trips to the same parts as a direct send', () => {
    const queued = buildDisplayContent([image, file], 'describe this')
    expect(buildQueuedMessageParts(queued)).toEqual([
      { type: 'file', mime: 'image/png', url: PNG, filename: 'shot "1".png' },
      {
        type: 'text',
        text: '<attached_files>\n<file path="/repo/app.py">app.py</file>\n</attached_files>\ndescribe this'
      }
    ])
  })

  test('an image queued with no text is sent as the image alone', () => {
    expect(buildQueuedMessageParts(buildDisplayContent([image], ''))).toEqual([
      { type: 'file', mime: 'image/png', url: PNG, filename: 'shot "1".png' }
    ])
  })

  test('the queued bubble shows the attachment and the text, not the XML', () => {
    render(
      <QueuedMessageBubble
        content={buildDisplayContent([image], 'describe this')}
        canSteer
        onSteer={() => {}}
      />
    )
    expect(screen.getByTestId('queued-message-attachments')).toBeInTheDocument()
    expect(screen.getByText('describe this')).toBeInTheDocument()
    expect(screen.queryByText(/data-attachment/)).not.toBeInTheDocument()
    // Steer only carries text, so it is hidden while the message holds an image.
    expect(screen.queryByTitle(/Steer/)).not.toBeInTheDocument()
  })

  test('steer stays available for a queued message without image data', () => {
    render(<QueuedMessageBubble content="plain" canSteer onSteer={() => {}} />)
    expect(screen.getByTitle(/Steer/)).toBeInTheDocument()
    expect(screen.queryByTestId('queued-message-attachments')).not.toBeInTheDocument()
  })
})
