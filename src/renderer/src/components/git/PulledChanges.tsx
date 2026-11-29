import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowDown, ChevronDown, ChevronRight, X } from 'lucide-react'
import type { GitPullFile } from '@shared/git-pull-summary'
import { cn } from '@/lib/utils'
import { formatRelativeTime } from '@/lib/format-utils'
import {
  fileNameOf,
  folderOf,
  formatCount,
  groupPulledFiles,
  normalizePulledChangesDisplay,
  PULLED_CHANGES_AUTO_HIDE_MS,
  PULLED_FILES_GROUP_FROM,
  PULLED_FILES_INLINE_LIMIT,
  PULLED_FILES_PREVIEW,
  pulledCommitsLabel,
  pulledFilesLabel
} from '@/lib/pulled-changes'
import { useFileTabState } from '@/hooks/useFileTabState'
import { diffTabAbsolutePath, useFileViewerStore } from '@/stores/useFileViewerStore'
import {
  usePulledChangesStore,
  type PulledChanges as PulledChangesEntry
} from '@/stores/usePulledChangesStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { FileIcon } from '@/components/file-tree/FileIcon'
import { OpenTabIndicator } from '@/components/file-tree/OpenTabIndicator'
import { activeTabRowClass } from '@/components/file-tree/open-tab-classes'

/**
 * Long enough for git to tell this commit from every other, short enough for the diff
 * toolbar's "vs …" label.
 */
const COMPARE_SHA_LENGTH = 12

const STATUS_CLASS: Record<GitPullFile['status'], string> = {
  A: 'text-green-500',
  M: 'text-yellow-500',
  D: 'text-red-500'
}
const STATUS_TITLE: Record<GitPullFile['status'], string> = {
  A: 'Added by the pull',
  M: 'Changed by the pull',
  D: 'Deleted by the pull'
}

/** "just now", "5m ago": re-read every half minute while something shows it. */
function usePulledAgo(pulledAt: number): string {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  const age = formatRelativeTime(pulledAt, Math.max(now, pulledAt))
  return age === 'now' ? 'just now' : `${age} ago`
}

function LineCounts({
  additions,
  deletions,
  className
}: {
  additions: number
  deletions: number
  className?: string
}): React.JSX.Element | null {
  if (additions === 0 && deletions === 0) return null
  return (
    <span className={cn('flex shrink-0 gap-1 font-mono text-[10px] tabular-nums', className)}>
      {additions > 0 && <span className="text-green-500">+{formatCount(additions)}</span>}
      {deletions > 0 && <span className="text-red-500">−{formatCount(deletions)}</span>}
    </span>
  )
}

/**
 * A hairline under the list that runs out as the list is about to fold itself. Started
 * part-way when the panel is opened with the countdown already running.
 */
function HideTimerBar({ hidesAt }: { hidesAt: number }): React.JSX.Element {
  const [elapsed] = useState(() =>
    Math.min(
      PULLED_CHANGES_AUTO_HIDE_MS,
      Math.max(0, PULLED_CHANGES_AUTO_HIDE_MS - (hidesAt - Date.now()))
    )
  )
  return (
    <span
      className="pointer-events-none absolute bottom-0 left-0 h-px w-full origin-left bg-blue-500/60"
      style={{
        animation: `pulled-changes-drain ${PULLED_CHANGES_AUTO_HIDE_MS}ms linear -${elapsed}ms forwards`
      }}
      aria-hidden="true"
      data-testid="pulled-changes-timer"
    />
  )
}

interface PulledFileRowProps {
  file: GitPullFile
  worktreePath: string
  /** The folder is said by a group header above the row. */
  hideFolder?: boolean
  onOpen: (file: GitPullFile) => void
}

const PulledFileRow = memo(function PulledFileRow({
  file,
  worktreePath,
  hideFolder,
  onOpen
}: PulledFileRowProps): React.JSX.Element {
  const name = fileNameOf(file.path)
  const folder = folderOf(file.path)
  const extension = name.includes('.') ? '.' + name.split('.').pop() : null
  const tabState = useFileTabState(diffTabAbsolutePath({ worktreePath, filePath: file.path }))

  return (
    <button
      type="button"
      className={cn(
        'relative flex w-full items-center gap-1.5 px-2 py-0.5 text-left hover:bg-accent/30',
        activeTabRowClass(tabState)
      )}
      onClick={() => onOpen(file)}
      title={file.path}
      data-testid={`pulled-file-${file.path}`}
    >
      <OpenTabIndicator state={tabState} />
      <FileIcon name={name} extension={extension} isDirectory={false} className="h-3.5 w-3.5" />
      <span className="min-w-0 shrink truncate text-xs">{name}</span>
      {!hideFolder && folder && (
        <span className="min-w-0 flex-1 basis-0 truncate text-[10px] text-muted-foreground">
          {folder}
        </span>
      )}
      <span className="ml-auto flex shrink-0 items-center gap-1.5">
        {file.binary ? (
          <span className="font-mono text-[10px] text-muted-foreground">bin</span>
        ) : (
          <LineCounts additions={file.additions} deletions={file.deletions} />
        )}
        <span
          className={cn('w-2 text-center font-mono text-[10px]', STATUS_CLASS[file.status])}
          title={STATUS_TITLE[file.status]}
        >
          {file.status}
        </span>
      </span>
    </button>
  )
})

interface PulledViewProps {
  worktreePath: string
  pulled: PulledChangesEntry
  className?: string
}

/** The pull in one line. Opens the list again; from there it stays until dismissed. */
function PulledLine({ worktreePath, pulled, className }: PulledViewProps): React.JSX.Element {
  const { summary } = pulled
  const ago = usePulledAgo(pulled.pulledAt)
  const expand = usePulledChangesStore((s) => s.expand)
  const dismiss = usePulledChangesStore((s) => s.dismiss)

  return (
    <div
      className={cn('flex h-7 shrink-0 items-center border-b border-border bg-muted/30', className)}
      data-testid="pulled-changes-line"
    >
      <button
        type="button"
        className="flex h-full min-w-0 flex-1 items-center gap-1.5 pl-2 pr-1 text-left text-xs text-muted-foreground hover:text-foreground"
        onClick={() => expand(worktreePath)}
        title="Show the files of the last pull"
        aria-expanded={false}
        data-testid="pulled-changes-expand"
      >
        <ChevronRight className="h-3 w-3 shrink-0" />
        <ArrowDown className="h-3 w-3 shrink-0 text-blue-500" />
        <span className="truncate">
          Pulled <span className="text-foreground">{pulledFilesLabel(summary.fileCount)}</span>
        </span>
        <LineCounts additions={summary.insertions} deletions={summary.deletions} />
        <span className="ml-auto shrink-0 text-[10px]">{ago}</span>
      </button>
      <button
        type="button"
        className="mr-1 flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent/50 hover:text-foreground"
        onClick={() => dismiss(worktreePath)}
        title="Dismiss"
        aria-label="Dismiss the last pull"
        data-testid="pulled-changes-dismiss"
      >
        <X className="h-3 w-3" />
      </button>
    </div>
  )
}

/** The files the pull changed, above the worktree's own changes. */
function PulledList({ worktreePath, pulled, className }: PulledViewProps): React.JSX.Element {
  const { summary } = pulled
  const ago = usePulledAgo(pulled.pulledAt)
  const collapse = usePulledChangesStore((s) => s.collapse)
  const dismiss = usePulledChangesStore((s) => s.dismiss)
  const holdOpen = usePulledChangesStore((s) => s.holdOpen)
  const release = usePulledChangesStore((s) => s.release)

  const [showAll, setShowAll] = useState(false)
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(new Set())

  const grouped = summary.files.length >= PULLED_FILES_GROUP_FROM
  const groups = useMemo(
    () => (grouped ? groupPulledFiles(summary.files) : []),
    [grouped, summary.files]
  )
  const preview = !grouped && !showAll && summary.files.length > PULLED_FILES_INLINE_LIMIT
  const flatFiles = preview ? summary.files.slice(0, PULLED_FILES_PREVIEW) : summary.files
  const unlisted = summary.fileCount - summary.files.length

  const toggleGroup = useCallback((key: string) => {
    setOpenGroups((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  const openFile = useCallback(
    (file: GitPullFile) => {
      // The same view as a branch comparison: the file as it was before the pull against
      // the file as it is now.
      useFileViewerStore.getState().setActiveDiff({
        worktreePath,
        filePath: file.path,
        fileName: fileNameOf(file.path),
        staged: false,
        isUntracked: false,
        isNewFile: false,
        compareBranch: summary.from.slice(0, COMPARE_SHA_LENGTH)
      })
    },
    [worktreePath, summary.from]
  )

  return (
    <div
      className={cn(
        'relative flex flex-col border-b border-l-2 border-border border-l-blue-500',
        'bg-gradient-to-r from-blue-500/[0.07] to-transparent',
        // In a short panel the list gives way and scrolls, so that the worktree's own
        // changes below it (the next element) always keep a few rows.
        'min-h-[5.25rem] shrink [&+*]:min-h-16',
        className
      )}
      // The pointer over the list stops its timer; leaving starts it over.
      onMouseEnter={() => holdOpen(worktreePath)}
      onMouseLeave={() => release(worktreePath)}
      data-testid="pulled-changes"
    >
      <div className="flex h-7 shrink-0 items-center">
        <button
          type="button"
          className="flex h-full min-w-0 flex-1 items-center gap-1.5 pl-1.5 pr-1 text-left text-xs font-medium hover:bg-accent/30"
          onClick={() => collapse(worktreePath)}
          title="Fold the pulled files into one line"
          aria-expanded
          data-testid="pulled-changes-collapse"
        >
          <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
          <ArrowDown className="h-3 w-3 shrink-0 text-blue-500" />
          <span>Pulled</span>
          <span
            className="rounded bg-muted px-1 py-0.5 text-[10px] font-normal"
            data-testid="pulled-changes-count"
          >
            {formatCount(summary.fileCount)}
          </span>
          <LineCounts
            additions={summary.insertions}
            deletions={summary.deletions}
            className="ml-auto"
          />
        </button>
        <button
          type="button"
          className="mr-1 flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent/50 hover:text-foreground"
          onClick={() => dismiss(worktreePath)}
          title="Dismiss"
          aria-label="Dismiss the pulled files"
          data-testid="pulled-changes-dismiss"
        >
          <X className="h-3 w-3" />
        </button>
      </div>
      <div className="shrink-0 truncate pb-1.5 pl-[22px] pr-2 text-[10px] text-muted-foreground">
        {summary.commits > 0 ? `${pulledCommitsLabel(summary.commits)} · ` : ''}
        {ago}
      </div>

      <div
        className="max-h-80 min-h-0 flex-1 overflow-y-auto pb-1"
        data-testid="pulled-changes-files"
      >
        {grouped
          ? groups.map((group) => {
              const open = openGroups.has(group.key)
              return (
                <div key={group.key}>
                  <button
                    type="button"
                    className="flex h-6 w-full items-center gap-1.5 px-2 text-left text-xs hover:bg-accent/30"
                    onClick={() => toggleGroup(group.key)}
                    title={group.other ? undefined : group.key || 'Files at the top level'}
                    aria-expanded={open}
                    data-testid={`pulled-group-${group.label}`}
                  >
                    {open ? (
                      <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
                    ) : (
                      <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" />
                    )}
                    <span className="min-w-0 truncate">{group.label}</span>
                    <span className="rounded bg-muted px-1 py-0.5 text-[10px]">
                      {formatCount(group.files.length)}
                    </span>
                    <LineCounts
                      additions={group.additions}
                      deletions={group.deletions}
                      className="ml-auto"
                    />
                  </button>
                  {open && (
                    <div className="pl-3">
                      {group.files.map((file) => (
                        <PulledFileRow
                          key={file.path}
                          file={file}
                          worktreePath={worktreePath}
                          hideFolder={!group.other}
                          onOpen={openFile}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )
            })
          : flatFiles.map((file) => (
              <PulledFileRow
                key={file.path}
                file={file}
                worktreePath={worktreePath}
                onOpen={openFile}
              />
            ))}
        {preview && (
          <button
            type="button"
            className="flex h-6 w-full items-center gap-1 pl-[22px] pr-2 text-left text-[11px] text-muted-foreground hover:bg-accent/30 hover:text-foreground"
            onClick={() => setShowAll(true)}
            data-testid="pulled-changes-show-all"
          >
            <ChevronRight className="h-3 w-3 shrink-0" />
            Show all {pulledFilesLabel(summary.files.length)}
          </button>
        )}
        {unlisted > 0 && (
          <div
            className="pl-[22px] pr-2 pt-0.5 text-[10px] text-muted-foreground"
            data-testid="pulled-changes-unlisted"
          >
            and {pulledFilesLabel(unlisted)} more, not listed
          </div>
        )}
      </div>

      {pulled.hidesAt != null && <HideTimerBar key={pulled.hidesAt} hidesAt={pulled.hidesAt} />}
    </div>
  )
}

interface PulledChangesProps {
  worktreePath: string
  className?: string
}

/**
 * What the worktree's last pull brought in, at the top of the Changes panel: the list of
 * files, or (once the list has hidden itself, or was folded) one line that opens it again.
 * Nothing when no pull is remembered, and when the "After a pull" setting is off.
 */
export function PulledChanges({
  worktreePath,
  className
}: PulledChangesProps): React.JSX.Element | null {
  const pulled = usePulledChangesStore((s) => s.byWorktree[worktreePath])
  const display = useSettingsStore((s) => normalizePulledChangesDisplay(s.pulledChangesDisplay))

  if (!pulled || display === 'off') return null

  // Keyed by the pull: a new one starts with its own folders closed and its own timer bar.
  const key = `${pulled.summary.to}:${pulled.pulledAt}`
  return pulled.view === 'line' ? (
    <PulledLine key={key} worktreePath={worktreePath} pulled={pulled} className={className} />
  ) : (
    <PulledList key={key} worktreePath={worktreePath} pulled={pulled} className={className} />
  )
}
