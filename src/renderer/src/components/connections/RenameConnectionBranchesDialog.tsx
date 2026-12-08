import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, GitBranch, Loader2 } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { isComposingKeyboardEvent } from '@/lib/message-composer-shortcuts'
import { toast } from '@/lib/toast'
import {
  planConnectionBranchRename,
  renameConnectionBranches,
  type ConnectionBranchRenamePlan,
  type ConnectionBranchesInput
} from '@/lib/connection-rename-branches'
import { canonicalizeWorktreeName, sanitizeWorktreeNameInput } from '@shared/types/branch-utils'

interface RenameConnectionBranchesDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  connection: ConnectionBranchesInput & { custom_name: string | null }
}

/**
 * The name the field starts with: the connection's display name as a branch name, else the
 * branch the worktrees already share. Empty when neither gives one.
 */
function initialBranchName(
  customName: string | null,
  targets: ConnectionBranchRenamePlan['targets']
): string {
  const fromName = canonicalizeWorktreeName(customName ?? '')
  if (fromName) return fromName
  const branches = new Set(targets.map((target) => target.branch))
  return branches.size === 1 ? canonicalizeWorktreeName([...branches][0]) : ''
}

/**
 * "Rename Branches…" of a connection: one branch name for the worktree of every member
 * project. Renaming the connection itself only changes its label; this renames the branches.
 */
export function RenameConnectionBranchesDialog({
  open,
  onOpenChange,
  connection
}: RenameConnectionBranchesDialogProps): React.JSX.Element {
  const [value, setValue] = useState('')
  const [plan, setPlan] = useState<ConnectionBranchRenamePlan | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  // Read the members once per opening. The connection in the store is replaced while the
  // dialog is open (every rename reloads it), which must not reset what was typed.
  const connectionRef = useRef(connection)
  connectionRef.current = connection
  useEffect(() => {
    if (!open) return
    let cancelled = false
    setPlan(null)
    setError(null)
    setValue('')
    void planConnectionBranchRename(connectionRef.current).then((result) => {
      if (cancelled) return
      if (!result.ok) {
        setError(result.error)
        return
      }
      setPlan({ targets: result.targets, kept: result.kept })
      setValue(initialBranchName(connectionRef.current.custom_name, result.targets))
    })
    return () => {
      cancelled = true
    }
  }, [open])

  // The field is disabled while the branches are read and while a rename runs, and a disabled
  // field cannot hold the focus: give it back once it can be typed in.
  const inputRef = useRef<HTMLInputElement>(null)
  const editable = !!plan && !saving
  useEffect(() => {
    if (!editable) return
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [editable])

  const name = canonicalizeWorktreeName(value)
  const targets = plan?.targets ?? []
  const alreadyNamed = targets.length > 0 && targets.every((target) => target.branch === name)
  const canSave = !saving && targets.length > 0 && name.length > 0 && !alreadyNamed
  const pushed = targets.filter((target) => target.pushed && target.branch !== name)

  const handleSave = useCallback(async (): Promise<void> => {
    if (!canSave) return
    setSaving(true)
    setError(null)
    try {
      const result = await renameConnectionBranches(connectionRef.current, name)
      if (!result.ok) {
        setError(result.error)
        return
      }
      toast.success(`Branches renamed to ${result.branch}`)
      onOpenChange(false)
    } finally {
      setSaving(false)
    }
  }, [canSave, name, onOpenChange])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (isComposingKeyboardEvent(e.nativeEvent)) return
    if (e.key === 'Enter') {
      e.preventDefault()
      void handleSave()
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="max-w-md" data-testid="rename-connection-branches-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-sm">
            <GitBranch className="h-4 w-4" />
            Rename branches
          </DialogTitle>
          <DialogDescription className="text-xs">
            Gives the worktree in every project the same branch name. If one of the projects cannot
            take the name, none is renamed.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3 py-2">
          <Input
            ref={inputRef}
            data-testid="rename-connection-branches-input"
            value={value}
            onChange={(e) => {
              setValue(sanitizeWorktreeNameInput(e.target.value))
              setError(null)
            }}
            onKeyDown={handleKeyDown}
            placeholder="Branch name"
            disabled={!editable}
          />

          {!plan && !error && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Reading the branches...
            </div>
          )}

          {plan && (
            <ul
              className="flex flex-col gap-1 text-xs"
              data-testid="rename-connection-branches-members"
            >
              {plan.targets.map((target) => (
                <li key={target.worktreeId} className="flex min-w-0 items-baseline gap-2">
                  <span className="shrink-0 font-medium">{target.projectName}</span>
                  <span className="min-w-0 truncate font-mono text-muted-foreground">
                    {target.branch === name || !name ? target.branch : `${target.branch} → ${name}`}
                  </span>
                </li>
              ))}
              {plan.kept.map((member) => (
                <li
                  key={`kept-${member.projectName}`}
                  className="flex min-w-0 items-baseline gap-2 text-muted-foreground"
                >
                  <span className="shrink-0 font-medium">{member.projectName}</span>
                  <span className="min-w-0 truncate">
                    stays on <span className="font-mono">{member.branch}</span> (its base branch)
                  </span>
                </li>
              ))}
            </ul>
          )}

          {plan && targets.length === 0 && (
            <div className="text-xs text-muted-foreground">
              This connection has no worktrees of its own to rename.
            </div>
          )}

          {pushed.length > 0 && (
            <div
              className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-xs"
              data-testid="rename-connection-branches-pushed-warning"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
              <div>
                Already pushed: {pushed.map((target) => target.projectName).join(', ')}. Only the
                local branch is renamed. The branch on the remote and any open pull request keep the
                old name.
              </div>
            </div>
          )}

          {error && (
            <div
              className="whitespace-pre-wrap break-words rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-2 text-xs text-destructive"
              data-testid="rename-connection-branches-error"
            >
              {error}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button
            size="sm"
            data-testid="rename-connection-branches-save"
            onClick={() => void handleSave()}
            disabled={!canSave}
          >
            {saving ? 'Renaming...' : 'Rename'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
