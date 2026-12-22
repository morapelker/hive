// Settings › Accounts › "Refresh sign-ins", in the Claude card. A Claude sign-in ends about 30
// days after it was made, and refreshing its tokens does not move that end: the only way to keep
// an account usable is to sign in to it again. The button opens a dialog with the saved accounts
// whose sign-in ends in less than a number of hours (48 unless changed, in the box next to the
// button), plus the ones that have already ended. The person ticks the accounts and Hive
// signs in to each of them again, one after another, through auto sign-in: every sign-in
// replaces the tokens stored for its account.
//
// The sign-ins run through the sign-in queue (main/services/claude-sign-in-queue.ts): one at a
// time, with Cancel, shown in the "Sign-in queue" list of the same card.
import { useEffect, useRef, useState } from 'react'
import { KeyRound, Loader2 } from 'lucide-react'
import {
  REFRESH_SIGN_INS_THRESHOLD_MAX_HOURS,
  REFRESH_SIGN_INS_THRESHOLD_MIN_HOURS,
  isAutoSignInUsable,
  sanitizeRefreshSignInsThresholdHours
} from '@shared/types/settings'
import {
  isSignInQueueItemEnded,
  normalizeSignInEmail,
  signInQueueUnavailableCopy,
  type SignInQueueItem
} from '@shared/types/sign-in-queue'
import { accountApi } from '@/api/account-api'
import { useAccountStore, useUsageStore } from '@/stores'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useSignInQueueStore } from '@/stores/useSignInQueueStore'
import { signInRefreshCandidates } from '@/lib/account-session'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'

/** "Select all" and "Clear" are offered for more accounts than this. */
const BULK_ACTIONS_ABOVE = 3

/** Why nothing can be refreshed while auto sign-in is off: the sign-ins run through it. */
const AUTO_SIGN_IN_OFF_REASON =
  'Auto sign-in is off. Turn it on in the Claude card of this page to refresh sign-ins.'

/** An address as the queue compares it. */
const signInEmailKey = (email: string): string =>
  normalizeSignInEmail(email) ?? email.trim().toLowerCase()

const hoursText = (hours: number): string => (hours === 1 ? '1 hour' : `${hours} hours`)

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/** What is typed in the hours box as a number of hours, or null while it is not one. */
const typedHours = (text: string): number | null => {
  if (!/^\d+$/.test(text.trim())) return null
  const hours = Number(text.trim())
  return hours >= REFRESH_SIGN_INS_THRESHOLD_MIN_HOURS &&
    hours <= REFRESH_SIGN_INS_THRESHOLD_MAX_HOURS
    ? hours
    : null
}

function RefreshSignInsBody({
  thresholdHours,
  onClose
}: {
  thresholdHours: number
  onClose: () => void
}): React.JSX.Element {
  const accounts = useUsageStore((s) => s.savedAccounts.anthropic)
  const activeEmail = useAccountStore((s) => s.anthropicEmail)
  const autoSignInUsable = useSettingsStore((s) => isAutoSignInUsable(s.autoSignIn))
  const snapshot = useSignInQueueStore((s) => s.snapshot)
  // The moment the dialog opened: the list does not change under the pointer as time passes
  const [nowMs] = useState(() => Date.now())
  const [submitting, setSubmitting] = useState(false)
  // Whether this body is still on screen: the answer can come after the dialog was closed.
  // Set in the effect as well as cleared in its cleanup, because React.StrictMode runs every
  // effect twice in development.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const candidates = signInRefreshCandidates(accounts, thresholdHours, nowMs)
  // The accounts the queue already has waiting or signing in, by email: not asked for twice
  const pending = new Map<string, SignInQueueItem>()
  for (const item of snapshot?.items ?? []) {
    if (!isSignInQueueItemEnded(item)) pending.set(signInEmailKey(item.email), item)
  }
  const pendingOf = (email: string): SignInQueueItem | undefined =>
    pending.get(signInEmailKey(email))
  const selectable = candidates.filter((candidate) => !pendingOf(candidate.account.email))

  /**
   * The ticked accounts by id. Every account that can be refreshed starts ticked: the list is
   * already the ones that are due. One that is on hold at Anthropic starts unticked, because
   * signing in again does not bring it back.
   */
  const [ticked, setTicked] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        selectable.filter((candidate) => !candidate.onHold).map((candidate) => candidate.account.id)
      )
  )
  // An account that started waiting meanwhile, or left the list, is not asked for
  const toRefresh = selectable.filter((candidate) => ticked.has(candidate.account.id))
  const blockedReason = autoSignInUsable ? null : AUTO_SIGN_IN_OFF_REASON

  const toggle = (id: string): void =>
    setTicked((current) => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })

  const submit = async (): Promise<void> => {
    if (blockedReason || toRefresh.length === 0 || submitting) return
    setSubmitting(true)
    try {
      // Soonest to end first: that is the order of the list, and the order they are signed in
      const answer = await accountApi.signInQueueAdd(
        toRefresh.map((candidate) => candidate.account.email)
      )
      if (!answer) {
        toast.error('Could not start the sign-ins: no answer to the request')
        return
      }
      if (!answer.accepted) {
        toast.error(signInQueueUnavailableCopy(answer.reason))
        return
      }
      const queued = answer.results.filter((result) => result.outcome === 'queued')
      const rejected = answer.results.filter((result) => result.outcome === 'rejected')
      const full = rejected.filter((result) => result.reason === 'queue-full').length
      const refused = rejected.length - full
      if (queued.length > 0) {
        toast.success(
          queued.length === 1
            ? `Signing in again to ${queued[0].email}`
            : `Signing in again to ${queued.length} Claude accounts, one at a time`
        )
      }
      if (full > 0) {
        toast.error(
          `${full} ${full === 1 ? 'account was' : 'accounts were'} not started: the sign-in queue is full. Refresh ${full === 1 ? 'it' : 'them'} when the queue has room.`
        )
      }
      if (refused > 0) {
        toast.error(
          `${refused} ${refused === 1 ? 'account' : 'accounts'} could not be signed in to: the address is not one auto sign-in can type`
        )
      }
      // Everything asked for is in the queue now (an account that was there already counts):
      // the "Sign-in queue" list of the card shows how each one goes from here.
      if (mounted.current && rejected.length === 0) onClose()
    } catch (error) {
      toast.error(`Could not start the sign-ins: ${describe(error)}`)
    } finally {
      if (mounted.current) setSubmitting(false)
    }
  }

  return (
    <>
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <div className="text-xs font-medium text-muted-foreground">Accounts</div>
          {selectable.length > BULK_ACTIONS_ABOVE && (
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                onClick={() =>
                  setTicked(new Set(selectable.map((candidate) => candidate.account.id)))
                }
                disabled={submitting}
              >
                Select all
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                onClick={() => setTicked(new Set())}
                disabled={submitting}
              >
                Clear
              </Button>
            </div>
          )}
        </div>
        {candidates.length === 0 ? (
          <div
            className="rounded-md border border-border/60 px-3 py-2 text-xs text-muted-foreground"
            data-testid="refresh-sign-ins-empty"
          >
            No Claude account has a sign-in that ends in less than {hoursText(thresholdHours)}.
          </div>
        ) : (
          <div
            className="max-h-72 space-y-1.5 overflow-y-auto pr-1"
            data-testid="refresh-sign-ins-list"
          >
            {candidates.map((candidate) => {
              const { account } = candidate
              const waiting = pendingOf(account.email)
              const disabled = waiting !== undefined || submitting
              const isActive = activeEmail !== null && activeEmail === account.email
              return (
                <div
                  key={account.id}
                  className="flex items-start gap-2.5 rounded-md border border-border/60 px-3 py-2"
                  data-testid={`refresh-sign-ins-account-${account.id}`}
                >
                  <Checkbox
                    className="mt-0.5"
                    checked={!waiting && ticked.has(account.id)}
                    disabled={disabled}
                    onCheckedChange={() => toggle(account.id)}
                    aria-label={`Refresh the sign-in of ${account.email}`}
                  />
                  <div
                    className={cn('min-w-0 flex-1', disabled ? 'opacity-60' : 'cursor-pointer')}
                    onClick={() => {
                      if (!disabled) toggle(account.id)
                    }}
                  >
                    <div className={cn('truncate text-sm', isActive && 'font-semibold')}>
                      {account.email}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      {isActive && (
                        <span className="rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-500">
                          Active
                        </span>
                      )}
                      {account.plan && (
                        <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                          {account.plan}
                        </span>
                      )}
                      <span
                        className={cn(
                          'rounded-full px-1.5 py-0.5 text-[10px] font-medium',
                          candidate.ended
                            ? 'bg-destructive/10 text-destructive'
                            : 'bg-amber-500/15 text-amber-500'
                        )}
                        title={candidate.detail ?? undefined}
                        data-testid={`refresh-sign-ins-left-${account.id}`}
                      >
                        {candidate.label}
                      </span>
                      {waiting && (
                        <span
                          className="inline-flex items-center gap-1 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground"
                          data-testid={`refresh-sign-ins-waiting-${account.id}`}
                        >
                          {waiting.state === 'running' && (
                            <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin" aria-hidden />
                          )}
                          {waiting.state === 'running' ? 'Signing in…' : 'In the sign-in queue'}
                        </span>
                      )}
                    </div>
                    {candidate.onHold && (
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        On hold at Anthropic: signing in again will not help until that is resolved.
                      </p>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {blockedReason && candidates.length > 0 && (
        // A line of its own: a disabled button shows no title
        <p className="text-xs text-muted-foreground" data-testid="refresh-sign-ins-blocked">
          {blockedReason}
        </p>
      )}

      <DialogFooter>
        <Button variant="outline" size="sm" onClick={onClose} data-testid="refresh-sign-ins-close">
          Cancel
        </Button>
        <Button
          size="sm"
          onClick={() => void submit()}
          disabled={blockedReason !== null || toRefresh.length === 0 || submitting}
          data-testid="refresh-sign-ins-submit"
        >
          {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {toRefresh.length <= 1 ? 'Refresh sign-in' : `Refresh ${toRefresh.length} sign-ins`}
        </Button>
      </DialogFooter>
    </>
  )
}

export function RefreshSignInsDialog({
  open,
  onOpenChange,
  thresholdHours
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** A sign-in that ends in less than this many hours is listed. */
  thresholdHours: number
}): React.JSX.Element {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-xl max-h-[85vh] overflow-y-auto"
        data-testid="refresh-sign-ins-dialog"
      >
        <DialogHeader>
          <DialogTitle>Refresh sign-ins</DialogTitle>
          <DialogDescription>
            Claude accounts whose sign-in ends in less than {hoursText(thresholdHours)}, or has
            already ended. Hive signs in again to each ticked account, one after another, through
            auto sign-in, and the fresh sign-in replaces the one saved for the account.
          </DialogDescription>
        </DialogHeader>
        {/* Mounted with the dialog: what is listed and ticked is decided when it opens */}
        <RefreshSignInsBody thresholdHours={thresholdHours} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  )
}

/**
 * The button with its hours box, for the header of the Claude card. The number on the button is
 * how many accounts the dialog would list right now.
 */
export function RefreshSignInsControl(): React.JSX.Element {
  const accounts = useUsageStore((s) => s.savedAccounts.anthropic)
  const savedHours = useSettingsStore((s) =>
    sanitizeRefreshSignInsThresholdHours(s.refreshSignInsThresholdHours)
  )
  const updateSetting = useSettingsStore((s) => s.updateSetting)
  const [text, setText] = useState(String(savedHours))
  const [open, setOpen] = useState(false)
  // What is typed counts at once, while it is a number of hours the setting takes; it is
  // saved when the box is left, when Enter is pressed and when the dialog is opened.
  const hours = typedHours(text) ?? savedHours
  const dueCount = signInRefreshCandidates(accounts, hours, Date.now()).length

  // The setting changed elsewhere (another window, the settings arriving from the database)
  useEffect(() => {
    setText(String(savedHours))
  }, [savedHours])

  const commit = (): void => {
    setText(String(hours))
    if (hours !== savedHours) void updateSetting('refreshSignInsThresholdHours', hours)
  }

  return (
    <div className="flex items-center gap-1.5" data-testid="refresh-sign-ins">
      <Button
        variant="outline"
        size="sm"
        className="h-7 text-xs"
        onClick={() => {
          commit()
          setOpen(true)
        }}
        title={`Sign in again to the Claude accounts whose sign-in ends in less than ${hoursText(hours)}`}
        data-testid="refresh-sign-ins-open"
      >
        <KeyRound className="h-3.5 w-3.5" />
        Refresh sign-ins
        {dueCount > 0 && (
          <span
            className="rounded-full bg-amber-500/15 px-1.5 text-[10px] font-medium text-amber-500"
            data-testid="refresh-sign-ins-count"
          >
            {dueCount}
          </span>
        )}
      </Button>
      <label
        className="flex items-center gap-1 text-[11px] text-muted-foreground"
        title="An account is listed when its sign-in ends in less than this many hours"
      >
        under
        <Input
          type="number"
          min={REFRESH_SIGN_INS_THRESHOLD_MIN_HOURS}
          max={REFRESH_SIGN_INS_THRESHOLD_MAX_HOURS}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commit()
          }}
          className="h-7 w-14 px-1.5 text-xs text-foreground"
          aria-label="Hours left on a sign-in below which it is offered for a refresh"
          data-testid="refresh-sign-ins-hours"
        />
        h
      </label>
      <RefreshSignInsDialog open={open} onOpenChange={setOpen} thresholdHours={hours} />
    </div>
  )
}
