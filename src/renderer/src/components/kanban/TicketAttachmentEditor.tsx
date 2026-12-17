import { useState, useCallback, useRef, useEffect } from 'react'
import { Plus, X, Ticket, Figma, Link as LinkIcon, File as FileIcon, ImageIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { AttachmentInfo } from '@/lib/attachment-utils'
import { fileApi } from '@/api/file-api'
import { attachmentApi } from '@/api/attachment-api'
import { projectApi } from '@/api/project-api'
import { isMac } from '@/lib/platform'
import { toast } from '@/lib/toast'

export interface TicketAttachment extends AttachmentInfo {
  url: string
}

export const MAX_ATTACHMENTS = 10

interface TicketAttachmentEditorProps {
  attachments: TicketAttachment[]
  onChange: (attachments: TicketAttachment[]) => void
  testIdPrefix?: string // e.g. 'ticket' or 'ticket-edit'
}

export function TicketAttachmentEditor({
  attachments,
  onChange,
  testIdPrefix = 'ticket'
}: TicketAttachmentEditorProps) {
  const fileInputRef = useRef<HTMLInputElement>(null)

  const handleRemoveAttachment = useCallback(
    (index: number) => {
      const removed = attachments[index]
      // Delete image files from disk
      if (removed?.type === 'image' && removed.url) {
        attachmentApi.deleteImage(removed.url).catch(() => {})
      }
      onChange(attachments.filter((_, i) => i !== index))
    },
    [attachments, onChange]
  )

  // The files picked in the system file dialog, attached by where they are on disk. Each stays a
  // `file` whatever it holds: an `image` is a copy in the attachment store, deleted with its chip.
  const handleFileSelect = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const picked = Array.from(e.target.files ?? [])
      // Cleared so picking the same file again still fires a change
      e.target.value = ''
      const added: TicketAttachment[] = []
      for (const file of picked) {
        const filePath = fileApi.getPathForFile(file)
        if (filePath) added.push({ type: 'file', url: filePath, label: file.name })
      }
      if (added.length === 0) return
      const remaining = Math.max(0, MAX_ATTACHMENTS - attachments.length)
      if (added.length > remaining) toast.error(`Maximum ${MAX_ATTACHMENTS} attachments allowed`)
      if (remaining === 0) return
      onChange([...attachments, ...added.slice(0, remaining)])
    },
    [attachments, onChange]
  )

  return (
    <div className="space-y-2">
      {/* Attachment chips */}
      {attachments.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {attachments.map((attachment, index) => (
            <AttachmentChip
              key={index}
              attachment={attachment}
              index={index}
              onRemove={handleRemoveAttachment}
              testIdPrefix={testIdPrefix}
            />
          ))}
        </div>
      )}

      {/* Add button: straight to the system file dialog, one file or several */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        data-testid={`${testIdPrefix}-attachment-file-input`}
        onChange={handleFileSelect}
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-testid={`${testIdPrefix}-add-attachment-btn`}
        className="gap-1 text-xs"
        onClick={() => fileInputRef.current?.click()}
      >
        <Plus className="h-3.5 w-3.5" />
        Add attachment
      </Button>
    </div>
  )
}

/**
 * Open an attachment the way its kind wants: links (Jira, Figma) in the default browser — the
 * main window hands window.open to shell.openExternal — and local files and images in their
 * default app. openPath answers a missing file with an error text, not a rejection.
 */
function openTicketAttachment(attachment: TicketAttachment): void {
  if (attachment.type === 'jira' || attachment.type === 'figma') {
    window.open(attachment.url, '_blank')
    return
  }
  void projectApi
    .openPath(attachment.url)
    .then((failure) => {
      if (failure) toast.info(`${attachment.label} is no longer on disk.`)
    })
    .catch(() => toast.error(`Could not open ${attachment.label}.`))
}

// ── Attachment Chip with Thumbnail ──────────────────────────────────

function AttachmentChip({
  attachment,
  index,
  onRemove,
  testIdPrefix
}: {
  attachment: TicketAttachment
  index: number
  onRemove: (index: number) => void
  testIdPrefix: string
}) {
  const [thumbnailSrc, setThumbnailSrc] = useState<string | null>(null)

  useEffect(() => {
    if (attachment.type !== 'image') return
    let cancelled = false

    fileApi.readImageAsBase64(attachment.url).then((envelope) => {
      if (cancelled || !envelope.success) return
      const { data, mimeType } = envelope.value
      setThumbnailSrc(`data:${mimeType ?? 'image/png'};base64,${data}`)
    })

    return () => {
      cancelled = true
    }
  }, [attachment.type, attachment.url])

  return (
    <span
      data-testid={`${testIdPrefix}-attachment-chip-${index}`}
      title={`${isMac() ? '⌘' : 'Ctrl'}+click to open`}
      onClick={(e) => {
        if (!e.metaKey && !e.ctrlKey) return
        e.preventDefault()
        openTicketAttachment(attachment)
      }}
      className="inline-flex items-center gap-1.5 rounded-md border bg-muted/40 px-2 py-1 text-xs"
    >
      {attachment.type === 'image' && thumbnailSrc ? (
        <img src={thumbnailSrc} alt={attachment.label} className="h-6 w-6 rounded object-cover" />
      ) : attachment.type === 'image' ? (
        <ImageIcon className="h-3 w-3 text-emerald-500" />
      ) : attachment.type === 'jira' ? (
        <Ticket className="h-3 w-3 text-blue-500" />
      ) : attachment.type === 'figma' ? (
        <Figma className="h-3 w-3 text-purple-500" />
      ) : attachment.type === 'file' ? (
        <FileIcon className="h-3 w-3 text-green-500" />
      ) : (
        <LinkIcon className="h-3 w-3 text-muted-foreground" />
      )}
      <span className="max-w-[180px] truncate">{attachment.label}</span>
      <button
        data-testid={`${testIdPrefix}-attachment-remove-${index}`}
        type="button"
        onClick={(e) => {
          // A modifier-click on the X still only removes: it must not reach the chip and open.
          e.stopPropagation()
          onRemove(index)
        }}
        className="ml-0.5 rounded-sm hover:bg-muted transition-colors"
      >
        <X className="h-3 w-3 text-muted-foreground hover:text-foreground" />
      </button>
    </span>
  )
}
