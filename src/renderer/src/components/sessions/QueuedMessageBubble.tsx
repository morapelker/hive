import { useMemo } from 'react'
import { cn } from '@/lib/utils'
import { ShipWheel, X } from 'lucide-react'
import { parseUserMessageAttachments } from '@/lib/parse-user-message-attachments'
import { UserMessageAttachmentCards } from './UserMessageAttachmentCards'

interface QueuedMessageBubbleProps {
  content: string
  canSteer?: boolean
  isLoading?: boolean
  onSteer?: () => void
  onDelete?: () => void
}

export function QueuedMessageBubble({
  content,
  canSteer,
  isLoading,
  onSteer,
  onDelete
}: QueuedMessageBubbleProps): React.JSX.Element {
  // A message queued with attachments carries them as XML, like a sent user message.
  const { tickets, prComments, files, dataAttachments, diffComments, cleanText } = useMemo(
    () => parseUserMessageAttachments(content),
    [content]
  )
  const hasAttachments =
    tickets.length > 0 ||
    prComments.length > 0 ||
    files.length > 0 ||
    dataAttachments.length > 0 ||
    diffComments.length > 0
  // Steer injects text only, so it cannot carry image/PDF data.
  const steerable = canSteer && dataAttachments.length === 0

  return (
    <div
      className="flex flex-col items-end px-6 py-4 opacity-70"
      data-testid="queued-message-bubble"
    >
      {hasAttachments && (
        <div className="max-w-[80%]" data-testid="queued-message-attachments">
          <UserMessageAttachmentCards
            tickets={tickets}
            prComments={prComments}
            files={files}
            dataAttachments={dataAttachments}
            diffComments={diffComments}
          />
        </div>
      )}
      <div
        className={cn(
          'max-w-[80%] rounded-[10px] border border-dashed border-border bg-secondary px-3 py-2 text-foreground'
        )}
      >
        <div className="flex items-center gap-2 mb-1">
          <span className="text-[10px] font-medium bg-foreground/10 text-muted-foreground rounded px-1.5 py-0.5">
            QUEUED
          </span>
          {steerable && (
            <button
              type="button"
              onClick={onSteer}
              disabled={isLoading}
              className={cn(
                'text-muted-foreground hover:text-foreground transition-colors',
                isLoading && 'opacity-50 cursor-not-allowed'
              )}
              title="Steer — inject into active turn"
            >
              <ShipWheel className={cn('w-3.5 h-3.5', isLoading && 'animate-spin')} />
            </button>
          )}
          {onDelete && (
            <button
              type="button"
              onClick={onDelete}
              disabled={isLoading}
              className={cn(
                'text-muted-foreground hover:text-destructive transition-colors',
                isLoading && 'opacity-50 cursor-not-allowed'
              )}
              aria-label="Remove queued message"
              title="Remove queued message"
              data-testid="queued-message-delete"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        {(cleanText || !hasAttachments) && (
          <p className="text-[13px] whitespace-pre-wrap break-words leading-[1.55]">
            {hasAttachments ? cleanText : content}
          </p>
        )}
      </div>
    </div>
  )
}
