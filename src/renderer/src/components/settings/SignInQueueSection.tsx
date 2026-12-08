// The sign-in queue in the Claude card of Settings › Accounts: one row per account "Refresh
// sign-ins" asked to sign in to again, with where it stands, and Cancel for the ones that wait
// or run. It renders nothing while the queue is empty.
import { ListOrdered, Loader2, UserRound } from 'lucide-react'
import { isSignInQueueItemEnded, type SignInQueueItem } from '@shared/types/sign-in-queue'
import { Button } from '@/components/ui/button'
import { LOGIN_STAGE_COPY } from '@/lib/login-stage-copy'
import { cn } from '@/lib/utils'
import { useSignInQueueStore } from '@/stores/useSignInQueueStore'

type Tone = 'muted' | 'ok' | 'attention' | 'error'

interface ItemStanding {
  readonly text: string
  readonly tone: Tone
  /** Short enough to wear the pill the account rows use for their states. */
  readonly pill: boolean
  readonly icon?: 'spinner' | 'person'
  /** A second, muted line under the standing: what the person should know about it. */
  readonly hint?: string
}

/**
 * Under an account that needs a person: how long they have. The limit is the queue's
 * `SIGN_IN_QUEUE_NEEDS_HUMAN_GRACE_MS` (main/services/claude-sign-in-queue.ts: two minutes, pinned by
 * the queue's test). When it runs out the queue cancels the sign-in, which closes the Chrome window, and
 * fails the account. The queue's snapshot does not say when the stage began, so this line
 * states the limit and does not count down.
 */
const NEEDS_PERSON_HINT = 'The window closes after about 2 minutes if nobody steps in'

const TONE_PILL_CLASS: Record<Tone, string> = {
  muted: 'bg-muted text-muted-foreground',
  ok: 'bg-emerald-500/15 text-emerald-500',
  attention: 'bg-amber-500/15 text-amber-500',
  error: 'bg-destructive/10 text-destructive'
}

const TONE_TEXT_CLASS: Record<Tone, string> = {
  muted: 'text-muted-foreground',
  ok: 'text-emerald-500',
  attention: 'text-amber-500',
  error: 'text-destructive'
}

const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

/** Where one account stands, in words. `place` is its place among the ones not ended, from 1. */
const standingOf = (item: SignInQueueItem, place: number): ItemStanding => {
  switch (item.state) {
    case 'queued':
      return { text: `Waiting · #${place}`, tone: 'muted', pill: true }
    case 'running': {
      if (item.stage === 'needs-human') {
        // The Chrome window is left open, for a person to finish the sign-in in
        return {
          text: `Needs a person: ${item.stageDetail || LOGIN_STAGE_COPY['needs-human']}`,
          tone: 'attention',
          pill: false,
          icon: 'person',
          hint: NEEDS_PERSON_HINT
        }
      }
      const stage = item.stage ? LOGIN_STAGE_COPY[item.stage] : undefined
      return {
        text: stage ? capitalized(stage) : 'Signing in…',
        tone: 'muted',
        pill: true,
        icon: 'spinner'
      }
    }
    case 'done':
      return {
        text:
          item.signedInEmail && item.signedInEmail !== item.email
            ? `Signed in as ${item.signedInEmail}`
            : 'Signed in',
        tone: 'ok',
        pill: true
      }
    case 'failed':
      return { text: item.error ? `Failed: ${item.error}` : 'Failed', tone: 'error', pill: false }
    case 'cancelled':
      return item.error
        ? { text: `Cancelled: ${item.error}`, tone: 'muted', pill: false }
        : { text: 'Cancelled', tone: 'muted', pill: true }
  }
}

export function SignInQueueSection(): React.JSX.Element | null {
  const snapshot = useSignInQueueStore((s) => s.snapshot)
  const cancel = useSignInQueueStore((s) => s.cancel)
  const cancelAll = useSignInQueueStore((s) => s.cancelAll)

  if (!snapshot || snapshot.items.length === 0) return null

  const open = snapshot.items.filter((item) => !isSignInQueueItemEnded(item))

  return (
    <div
      className="space-y-2 rounded-md border border-border/60 bg-muted/20 p-3"
      data-testid="sign-in-queue"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-sm font-medium">
            <ListOrdered className="h-3.5 w-3.5" />
            Sign-in queue
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            The sign-ins you asked to refresh, one at a time.
          </p>
        </div>
        {open.length >= 2 && (
          <Button
            variant="outline"
            size="sm"
            className="h-7 shrink-0 text-xs"
            onClick={() => void cancelAll()}
            data-testid="sign-in-queue-cancel-all"
          >
            Cancel all
          </Button>
        )}
      </div>

      {snapshot.waitingForLocalSignIn && (
        <p className="text-xs text-muted-foreground" data-testid="sign-in-queue-waiting-local">
          Waiting for the sign-in that is already open to finish
        </p>
      )}

      <div className="space-y-1.5">
        {snapshot.items.map((item) => {
          const ended = isSignInQueueItemEnded(item)
          const standing = standingOf(item, open.indexOf(item) + 1)
          return (
            <div
              key={item.id}
              className="flex items-center justify-between gap-3 rounded-md border border-border/60 px-3 py-2 text-xs"
              data-testid={`sign-in-queue-item-${item.id}`}
              data-state={item.state}
            >
              <div className="min-w-0">
                <div className="truncate text-sm">{item.email}</div>
                <div className="mt-1 flex">
                  <span
                    className={cn(
                      'inline-flex min-w-0 items-center gap-1',
                      standing.pill
                        ? cn(
                            'rounded-full px-1.5 py-0.5 text-[10px] font-medium',
                            TONE_PILL_CLASS[standing.tone]
                          )
                        : cn('text-[11px]', TONE_TEXT_CLASS[standing.tone])
                    )}
                    data-testid={`sign-in-queue-item-state-${item.id}`}
                    data-tone={standing.tone}
                  >
                    {standing.icon === 'spinner' && (
                      <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin" />
                    )}
                    {standing.icon === 'person' && <UserRound className="h-3 w-3 shrink-0" />}
                    <span className="min-w-0 break-words">{standing.text}</span>
                  </span>
                </div>
                {standing.hint && (
                  <div
                    className="mt-0.5 text-[11px] text-muted-foreground"
                    data-testid={`sign-in-queue-item-hint-${item.id}`}
                  >
                    {standing.hint}
                  </div>
                )}
              </div>
              {!ended && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 shrink-0 text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => void cancel(item.id)}
                  aria-label={`Cancel sign-in for ${item.email}`}
                >
                  Cancel
                </Button>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
