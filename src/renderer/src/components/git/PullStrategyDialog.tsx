import { useCallback, useRef, useState } from 'react'
import { ArrowDownCircle } from 'lucide-react'
import { PULL_STRATEGY_COMMAND } from '@shared/git-pull-strategy'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/alert-dialog'
import { Checkbox } from '@/components/ui/checkbox'
import { useSettingsStore } from '@/stores/useSettingsStore'
import {
  usePullStrategyPromptStore,
  type PullStrategyRequest
} from '@/stores/usePullStrategyPromptStore'

function repositoryName(worktreePath: string): string {
  const parts = worktreePath.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] || worktreePath
}

/**
 * Shown when a pull was refused because the repository was never told how to pull (see
 * `useGitStore.pull`): offers to run `git config pull.rebase false` and pull again. With
 * "Remember my choice" ticked, later pulls that need it run it without asking.
 */
export function PullStrategyDialog(): React.JSX.Element | null {
  const request = usePullStrategyPromptStore((s) => s.requests[0])
  if (!request) return null
  // Keyed by the pull it asks about, so the next one starts with a clean checkbox.
  return <PullStrategyPrompt key={request.id} request={request} />
}

function PullStrategyPrompt({ request }: { request: PullStrategyRequest }): React.JSX.Element {
  const answer = usePullStrategyPromptStore((s) => s.answer)
  const updateSetting = useSettingsStore((s) => s.updateSetting)
  const [remember, setRemember] = useState(false)
  // Confirming closes the dialog, which reports as a dismissal too: only the first counts,
  // or the second would answer the pull queued behind this one.
  const settledRef = useRef(false)
  const confirmRef = useRef<HTMLButtonElement>(null)

  const settle = useCallback(
    (configure: boolean) => {
      if (settledRef.current) return
      settledRef.current = true
      if (configure && remember) {
        void updateSetting('autoConfigurePullStrategy', true)
        answer(true, true)
        return
      }
      answer(configure)
    },
    [answer, remember, updateSetting]
  )

  return (
    <AlertDialog open onOpenChange={(open) => !open && settle(false)}>
      <AlertDialogContent
        data-testid="pull-strategy-dialog"
        // An alert dialog opens on Cancel, for actions that destroy something. This one's
        // answer is the action: Enter runs it.
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          confirmRef.current?.focus()
        }}
      >
        <AlertDialogHeader className="min-w-0">
          <AlertDialogTitle className="flex min-w-0 items-center gap-2 text-left">
            <ArrowDownCircle className="h-5 w-5 shrink-0 text-muted-foreground" />
            Set up pulling for this repository
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="min-w-0 space-y-3 text-left">
              <p className="min-w-0 [overflow-wrap:anywhere]">
                Git could not pull into{' '}
                <span className="font-medium text-foreground">
                  {repositoryName(request.worktreePath)}
                </span>
                : your branch and the remote both have new commits, and this repository has not
                been told how to combine them. Running this once sets it to merge, and then the
                pull goes ahead:
              </p>
              <pre
                className="min-w-0 overflow-x-auto rounded-md border bg-muted/50 px-3 py-2 font-mono text-xs text-foreground"
                data-testid="pull-strategy-command"
              >
                {PULL_STRATEGY_COMMAND}
              </pre>
              <label className="flex cursor-pointer items-start gap-2">
                <Checkbox
                  className="mt-0.5"
                  checked={remember}
                  onCheckedChange={setRemember}
                  data-testid="pull-strategy-remember"
                />
                <span className="min-w-0">
                  <span className="block text-sm text-foreground">Remember my choice</span>
                  <span className="block text-xs text-muted-foreground">
                    Run this without asking whenever a pull needs it. You can turn this off in
                    Settings.
                  </span>
                </span>
              </label>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => settle(false)} data-testid="pull-strategy-cancel">
            Cancel
          </AlertDialogCancel>
          <AlertDialogAction
            ref={confirmRef}
            onClick={() => settle(true)}
            data-testid="pull-strategy-confirm"
          >
            Run and pull
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
