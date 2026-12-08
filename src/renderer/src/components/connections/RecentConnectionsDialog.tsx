import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { FolderPlus, Folders, Link, Loader2, Search, StickyNote, Trash2, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { subsequenceMatch } from '@/lib/subsequence-match'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { useConnectionStore, useProjectStore } from '@/stores'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { connectionApi } from '@/api/connection-api'
import { toast } from '@/lib/toast'
import { formatRelativeTime } from '@/lib/format-utils'
import { parseMemberProjectIds } from '@/lib/connection-project'
import type { RecentConnectionEntry, RecentConnectionProject } from '@shared/types/connection'
import { canonicalizeWorktreeName, sanitizeWorktreeNameInput } from '@shared/types/branch-utils'
import { CreateTaskIcon } from './CreateTaskIcon'
import {
  applyCreateProgress,
  createTaskLabel,
  planCreateTasks,
  type CreateTask
} from './connection-create-tasks'

interface RecentConnectionsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

// Row id for the pinned "create from selected projects" row, which has no
// backing recent-connection entry.
const SELECTED_COMBO_ID = '__selected-projects__'

// A connection project in the project panel: one row that ticks all of its member projects.
interface ProjectGroup {
  id: string
  name: string
  memberIds: string[]
  memberNames: string[]
}

type ProjectPanelRow =
  | { kind: 'group'; group: ProjectGroup }
  | { kind: 'project'; project: RecentConnectionProject }

export function RecentConnectionsDialog({
  open,
  onOpenChange
}: RecentConnectionsDialogProps): React.JSX.Element {
  const quickCreateConnection = useConnectionStore((s) => s.quickCreateConnection)
  const createConnectionProject = useConnectionStore((s) => s.createConnectionProject)
  const storeProjects = useProjectStore((s) => s.projects)

  const [entries, setEntries] = useState<RecentConnectionEntry[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [isCreating, setIsCreating] = useState(false)
  // What Create makes of the selected row: a connection (new worktrees in each project) or a
  // connection project over those projects (no worktrees). Each has its own fields in the
  // footer; every open starts on a connection.
  const [createMode, setCreateMode] = useState<'connection' | 'project'>('connection')
  const [isCreatingProject, setIsCreatingProject] = useState(false)
  // The checklist of the creation under way; null whenever the picker is showing.
  const [createTasks, setCreateTasks] = useState<CreateTask[] | null>(null)
  // Why the last Create made nothing, shown over the picker it returned to.
  const [createError, setCreateError] = useState<string | null>(null)
  // Which of the two Create buttons that error is about
  const [createErrorKind, setCreateErrorKind] = useState<'connection' | 'project'>('connection')
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const [projectFilter, setProjectFilter] = useState('')
  const [selectedProjectIds, setSelectedProjectIds] = useState<Set<string>>(new Set())
  // Pull each project's base branch from origin before its worktree is cut. A setting, shared
  // with the "Go to project" switcher's switch: on until switched off, then off until switched
  // back on, here or there.
  const autoPull = useSettingsStore((s) => s.pullBeforeConnection)
  const updateSetting = useSettingsStore((s) => s.updateSetting)
  // Optional display name for the new connection (blank keeps the derived "A + B" name)
  const [connectionName, setConnectionName] = useState('')
  // Optional branch name shared by the new worktree of every project (blank keeps a breed
  // name each)
  const [worktreeName, setWorktreeName] = useState('')
  // Optional name for the new project (blank keeps the derived "A + B" name)
  const [projectName, setProjectName] = useState('')
  // Keyboard cursor in the project panel (index into projectPanelRows), shown while the
  // project filter input has focus
  const [highlightedProjectIndex, setHighlightedProjectIndex] = useState(0)
  const [projectFilterFocused, setProjectFilterFocused] = useState(false)
  const projectListRef = useRef<HTMLDivElement>(null)
  const connectionListRef = useRef<HTMLDivElement>(null)

  // Inline note edit state
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null)
  const [noteInput, setNoteInput] = useState('')
  const noteInputRef = useRef<HTMLInputElement>(null)
  const noteBlurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const noteIntentionalCloseRef = useRef(false)
  const noteEditStartRef = useRef(0)

  useEffect(() => {
    if (!open) return

    setSelectedId(null)
    setIsCreating(false)
    setIsCreatingProject(false)
    setCreateTasks(null)
    setCreateError(null)
    setError(null)
    setEntries([])
    setIsLoading(true)
    setFilter('')
    setProjectFilter('')
    setSelectedProjectIds(new Set())
    setEditingNoteId(null)
    setCreateMode('connection')
    setConnectionName('')
    setWorktreeName('')
    setProjectName('')
    setHighlightedProjectIndex(0)
    // Closing unmounts the inputs without a blur, so the flag would survive to the next open
    setProjectFilterFocused(false)

    connectionApi
      .getRecentConnections()
      .then((result) => {
        if (result.success) {
          setEntries(result.entries ?? [])
        } else {
          setEntries([])
          setError(result.error || 'Failed to load recent connections')
        }
      })
      .catch((err) => {
        setEntries([])
        setError(err instanceof Error ? err.message : 'Failed to load recent connections')
      })
      .finally(() => {
        setIsLoading(false)
      })
  }, [open])

  // Every project in the app (current name/path wins), plus any project that only
  // survives inside a recent connection entry (e.g. since removed from the app) --
  // so brand-new combinations are creatable, not just previously-used ones.
  const allProjects = useMemo(() => {
    const byId = new Map<string, RecentConnectionProject>()
    for (const project of storeProjects) {
      // Connection projects can't be members of a connection themselves
      if (project.kind === 'connection') continue
      byId.set(project.id, { id: project.id, name: project.name, path: project.path })
    }
    for (const entry of entries) {
      for (const project of entry.projects) {
        if (!byId.has(project.id)) byId.set(project.id, project)
      }
    }
    return Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name))
  }, [storeProjects, entries])

  // Connection projects, listed above the projects: ticking one ticks its member projects, so
  // a whole project goes into a connection in one pick. Only members still in the app count.
  const projectGroups = useMemo(() => {
    const namesById = new Map(allProjects.map((project) => [project.id, project.name]))
    const groups: ProjectGroup[] = []
    for (const project of storeProjects) {
      if (project.kind !== 'connection') continue
      const memberIds = parseMemberProjectIds(project.member_project_ids).filter((id) =>
        namesById.has(id)
      )
      if (memberIds.length === 0) continue
      groups.push({
        id: project.id,
        name: project.name,
        memberIds,
        memberNames: memberIds.map((id) => namesById.get(id)!)
      })
    }
    return groups.sort((a, b) => a.name.localeCompare(b.name))
  }, [storeProjects, allProjects])

  // Same fuzzy matching + ranking as the sidebar project filter. A connection project matches
  // on its name and, on a tie, comes before the projects.
  const projectPanelRows = useMemo<ProjectPanelRow[]>(() => {
    const q = projectFilter.trim()
    if (!q) {
      return [
        ...projectGroups.map((group): ProjectPanelRow => ({ kind: 'group', group })),
        ...allProjects.map((project): ProjectPanelRow => ({ kind: 'project', project }))
      ]
    }
    const scored: { row: ProjectPanelRow; score: number }[] = []
    for (const group of projectGroups) {
      const nameMatch = subsequenceMatch(q, group.name)
      if (nameMatch.matched) scored.push({ row: { kind: 'group', group }, score: nameMatch.score })
    }
    for (const project of allProjects) {
      const nameMatch = subsequenceMatch(q, project.name)
      const pathMatch = subsequenceMatch(q, project.path)
      if (!nameMatch.matched && !pathMatch.matched) continue
      scored.push({
        row: { kind: 'project', project },
        score: nameMatch.matched ? nameMatch.score : pathMatch.score + 1000
      })
    }
    return scored.sort((a, b) => a.score - b.score).map(({ row }) => row)
  }, [projectGroups, allProjects, projectFilter])

  const selectedProjects = useMemo(
    () => allProjects.filter((p) => selectedProjectIds.has(p.id)),
    [allProjects, selectedProjectIds]
  )

  const toggleProject = useCallback((projectId: string) => {
    setSelectedProjectIds((prev) => {
      const next = new Set(prev)
      if (next.has(projectId)) {
        next.delete(projectId)
      } else {
        next.add(projectId)
      }
      return next
    })
  }, [])

  // A connection project's row: ticks the members still missing, or unticks them all once
  // every one of them is ticked.
  const toggleProjectGroup = useCallback((memberIds: string[]) => {
    setSelectedProjectIds((prev) => {
      const next = new Set(prev)
      if (memberIds.every((id) => next.has(id))) {
        for (const id of memberIds) next.delete(id)
      } else {
        for (const id of memberIds) next.add(id)
      }
      return next
    })
  }, [])

  const toggleProjectPanelRow = useCallback(
    (row: ProjectPanelRow) => {
      if (row.kind === 'group') toggleProjectGroup(row.group.memberIds)
      else toggleProject(row.project.id)
    },
    [toggleProject, toggleProjectGroup]
  )

  const filteredEntries = useMemo(() => {
    let result = entries
    if (selectedProjectIds.size > 0) {
      result = result.filter((entry) => {
        const memberIds = new Set(entry.projects.map((p) => p.id))
        return Array.from(selectedProjectIds).every((id) => memberIds.has(id))
      })
    }
    const q = filter.trim().toLowerCase()
    if (!q) return result
    return result.filter((entry) =>
      `${entry.projects.map((p) => p.name).join(' + ')} ${entry.note ?? ''}`
        .toLowerCase()
        .includes(q)
    )
  }, [entries, filter, selectedProjectIds])

  // The recent connection whose project set is exactly the selection, if any
  const exactSelectionEntry = useMemo(() => {
    if (selectedProjects.length < 2) return null
    return (
      entries.find(
        (entry) =>
          entry.projects.length === selectedProjects.length &&
          entry.projects.every((p) => selectedProjectIds.has(p.id))
      ) ?? null
    )
  }, [entries, selectedProjects, selectedProjectIds])

  // With 2+ projects selected, the first row is always exactly that combination:
  // the matching recent entry pinned to the top (exempt from the text filter),
  // or a synthetic row that creates a brand-new connection from the selection.
  const showSelectionRow = selectedProjects.length >= 2 && !exactSelectionEntry

  const displayEntries = useMemo(() => {
    if (!exactSelectionEntry) return filteredEntries
    return [
      exactSelectionEntry,
      ...filteredEntries.filter((entry) => entry.id !== exactSelectionEntry.id)
    ]
  }, [filteredEntries, exactSelectionEntry])

  // Row ids in display order -- what ArrowUp/ArrowDown in the connection filter walk through
  const rowIds = useMemo(
    () => [
      ...(showSelectionRow ? [SELECTED_COMBO_ID] : []),
      ...displayEntries.map((entry) => entry.id)
    ],
    [showSelectionRow, displayEntries]
  )

  // The Create handler resolves against `entries`, so a selected row hidden by
  // the filter would still be creatable invisibly -- drop the selection instead.
  useEffect(() => {
    if (!selectedId) return
    if (selectedId === SELECTED_COMBO_ID) {
      if (!showSelectionRow) setSelectedId(null)
      return
    }
    if (!displayEntries.some((entry) => entry.id === selectedId)) {
      setSelectedId(null)
    }
  }, [displayEntries, selectedId, showSelectionRow])

  // Picking 2+ projects pre-selects the first row (exactly that combination), so Create
  // works without an extra click. Re-runs only when the picked projects change, so a
  // row the user clicks afterwards stays selected.
  const selectionKey = useMemo(
    () => Array.from(selectedProjectIds).sort().join(','),
    [selectedProjectIds]
  )
  const selectionRowId =
    selectedProjects.length >= 2 ? (exactSelectionEntry?.id ?? SELECTED_COMBO_ID) : null
  useEffect(() => {
    if (selectionRowId) setSelectedId(selectionRowId)
  }, [selectionKey, selectionRowId])

  // Typing in the connection filter selects the best (first) match, so Enter creates it
  // without reaching for the mouse. A query typed before the list loads (or one whose
  // selection got filtered out) selects the first match once there is one; a row picked
  // with the arrow keys afterwards stays selected.
  const firstRowId = rowIds[0] ?? null
  const lastFilterRef = useRef(filter)
  useEffect(() => {
    const filterChanged = lastFilterRef.current !== filter
    lastFilterRef.current = filter
    if (!filter.trim()) return
    if (filterChanged || selectedId === null) setSelectedId(firstRowId)
  }, [filter, firstRowId, selectedId])

  // Keep the project cursor on a visible row as the project filter narrows
  useEffect(() => {
    setHighlightedProjectIndex(0)
  }, [projectFilter])

  // Keep the keyboard cursors scrolled into view
  useEffect(() => {
    if (!projectFilterFocused) return
    projectListRef.current
      ?.querySelector('[data-highlighted="true"]')
      ?.scrollIntoView?.({ block: 'nearest' })
  }, [highlightedProjectIndex, projectFilterFocused])
  useEffect(() => {
    connectionListRef.current
      ?.querySelector('[data-selected="true"]')
      ?.scrollIntoView?.({ block: 'nearest' })
  }, [selectedId])

  // Focus the note input when it appears (deferred to run after the context menu closes)
  useEffect(() => {
    if (!editingNoteId) return
    requestAnimationFrame(() => {
      if (noteInputRef.current && document.activeElement !== noteInputRef.current) {
        noteInputRef.current.focus()
        noteInputRef.current.select()
      }
    })
  }, [editingNoteId])

  useEffect(() => {
    return () => {
      if (noteBlurTimerRef.current) clearTimeout(noteBlurTimerRef.current)
    }
  }, [])

  const handleCreateConnection = useCallback(async () => {
    if (isCreating || isCreatingProject) return
    const projects =
      selectedId === SELECTED_COMBO_ID
        ? selectedProjects
        : entries.find((e) => e.id === selectedId)?.projects
    if (!projects || projects.length === 0) return

    setIsCreating(true)
    setCreateError(null)
    setCreateErrorKind('connection')
    setCreateTasks(planCreateTasks(projects, autoPull))
    try {
      const customName = connectionName.trim()
      const sharedWorktreeName = canonicalizeWorktreeName(worktreeName)
      const id = await quickCreateConnection(projects, {
        ...(customName ? { customName } : {}),
        ...(sharedWorktreeName ? { worktreeName: sharedWorktreeName } : {}),
        autoPull,
        onProgress: (progress) => setCreateTasks((tasks) => applyCreateProgress(tasks, progress)),
        onError: setCreateError
      })
      if (id) {
        onOpenChange(false)
      }
    } finally {
      setIsCreating(false)
      // Back to the picker: closed by now on success, with the error over it otherwise.
      setCreateTasks(null)
    }
  }, [
    isCreating,
    isCreatingProject,
    entries,
    selectedId,
    selectedProjects,
    connectionName,
    worktreeName,
    autoPull,
    quickCreateConnection,
    onOpenChange
  ])

  // A connection project over the selected row's projects instead of a connection. No
  // worktree is cut and nothing is pulled.
  const handleCreateProject = useCallback(async () => {
    if (isCreating || isCreatingProject) return
    const projects =
      selectedId === SELECTED_COMBO_ID
        ? selectedProjects
        : entries.find((e) => e.id === selectedId)?.projects
    if (!projects || projects.length === 0) return

    setIsCreatingProject(true)
    setCreateError(null)
    setCreateErrorKind('project')
    try {
      const id = await createConnectionProject(
        projects.map((p) => p.id),
        { name: projectName, onError: setCreateError }
      )
      if (id) {
        onOpenChange(false)
      }
    } finally {
      setIsCreatingProject(false)
    }
  }, [
    isCreating,
    isCreatingProject,
    entries,
    selectedId,
    selectedProjects,
    projectName,
    createConnectionProject,
    onOpenChange
  ])

  // Enter, a double-click and the Create button all make what the footer is set to
  const handleCreate = createMode === 'project' ? handleCreateProject : handleCreateConnection

  const isBusy = isCreating || isCreatingProject

  const isModEnter = (e: React.KeyboardEvent): boolean =>
    e.key === 'Enter' && (e.metaKey || e.ctrlKey)

  // Project filter: arrows move the cursor, Enter toggles the project under it and clears
  // the query (ready for the next project), Backspace on an empty query drops the last pick.
  // Enter on an empty query creates, so "type, Enter, type, Enter, Enter" makes a connection.
  const handleProjectFilterKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.nativeEvent.isComposing || isModEnter(e)) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (projectPanelRows.length === 0) return
      const delta = e.key === 'ArrowDown' ? 1 : -1
      setHighlightedProjectIndex((i) =>
        Math.min(Math.max(i + delta, 0), projectPanelRows.length - 1)
      )
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (!projectFilter.trim() && selectedId) {
        void handleCreate()
        return
      }
      const row = projectPanelRows[highlightedProjectIndex]
      if (!row) return
      toggleProjectPanelRow(row)
      setProjectFilter('')
    } else if (e.key === 'Backspace' && !projectFilter && selectedProjects.length > 0) {
      e.preventDefault()
      // The Set keeps pick order (selectedProjects is alphabetical)
      toggleProject(Array.from(selectedProjectIds).at(-1)!)
    }
  }

  // Connection filter: arrows move the row selection, Enter creates the selected row
  const handleConnectionFilterKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.nativeEvent.isComposing || isModEnter(e)) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (rowIds.length === 0) return
      const current = selectedId ? rowIds.indexOf(selectedId) : -1
      const next =
        e.key === 'ArrowDown' ? Math.min(current + 1, rowIds.length - 1) : Math.max(current - 1, 0)
      setSelectedId(rowIds[next])
    } else if (e.key === 'Enter') {
      e.preventDefault()
      void handleCreate()
    }
  }

  const persistNote = useCallback(async (entryId: string, raw: string | null) => {
    const normalized = raw && raw.trim() ? raw.trim() : null
    try {
      const result = await connectionApi.setRecentConnectionNote(entryId, normalized)
      if (result.success) {
        setEntries((prev) =>
          prev.map((entry) => (entry.id === entryId ? { ...entry, note: normalized } : entry))
        )
      } else {
        toast.error(result.error || 'Failed to save note')
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save note')
    }
  }, [])

  const handleStartNoteEdit = useCallback((entry: RecentConnectionEntry) => {
    noteIntentionalCloseRef.current = false
    if (noteBlurTimerRef.current) clearTimeout(noteBlurTimerRef.current)
    noteEditStartRef.current = Date.now()
    setNoteInput(entry.note ?? '')
    setEditingNoteId(entry.id)
  }, [])

  const handleSaveNote = useCallback(async () => {
    if (!editingNoteId) return
    noteIntentionalCloseRef.current = true
    if (noteBlurTimerRef.current) clearTimeout(noteBlurTimerRef.current)
    try {
      await persistNote(editingNoteId, noteInput)
    } finally {
      setEditingNoteId(null)
    }
  }, [editingNoteId, noteInput, persistNote])

  const handleNoteKeyDown = useCallback(
    (e: React.KeyboardEvent): void => {
      // Keep Enter/Escape inside the row edit -- Escape would otherwise close the dialog.
      if (e.key === 'Enter') {
        e.preventDefault()
        e.stopPropagation()
        handleSaveNote()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        noteIntentionalCloseRef.current = true
        if (noteBlurTimerRef.current) clearTimeout(noteBlurTimerRef.current)
        setEditingNoteId(null)
      }
    },
    [handleSaveNote]
  )

  const handleNoteBlur = useCallback(() => {
    if (noteIntentionalCloseRef.current) {
      noteIntentionalCloseRef.current = false
      return
    }
    // The closing context menu steals focus right after the input mounts --
    // refocus instead of cancelling during that window.
    const timeSinceStart = Date.now() - noteEditStartRef.current
    if (timeSinceStart < 500) {
      setTimeout(() => {
        if (noteInputRef.current && document.activeElement !== noteInputRef.current) {
          noteInputRef.current.focus()
          noteInputRef.current.select()
        }
      }, 0)
      return
    }

    if (noteBlurTimerRef.current) clearTimeout(noteBlurTimerRef.current)
    noteBlurTimerRef.current = setTimeout(() => {
      noteBlurTimerRef.current = null
      if (document.activeElement !== noteInputRef.current) {
        setEditingNoteId(null)
      }
    }, 100)
  }, [])

  // With projects selected, the selection chips already say what's common to
  // every row -- only the remaining (unselected) projects are worth showing.
  const renderProjectsLabel = (entry: RecentConnectionEntry): React.ReactNode => {
    if (selectedProjectIds.size === 0) {
      return entry.projects.map((p) => p.name).join(' + ')
    }
    const remaining = entry.projects.filter((p) => !selectedProjectIds.has(p.id))
    if (remaining.length === 0) {
      return <span className="italic text-muted-foreground">selected projects only</span>
    }
    return `+ ${remaining.map((p) => p.name).join(' + ')}`
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-3xl"
        data-testid="recent-connections-dialog"
        // Tab / Shift+Tab move focus here instead of toggling the session's mode
        data-tab-navigates=""
        onKeyDown={(e) => {
          if (isModEnter(e)) {
            e.preventDefault()
            void handleCreate()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Link className="h-4 w-4" />
            Recent Connections
          </DialogTitle>
          <DialogDescription>
            Recreate a connection with fresh worktrees in each project.
          </DialogDescription>
          <p
            className="text-xs text-muted-foreground"
            data-testid="recent-connections-keyboard-hint"
          >
            ↑↓ select · Enter create · Shift+Tab to pick projects (Enter adds, Backspace removes)
          </p>
        </DialogHeader>

        {createTasks && (
          <div
            className="h-[384px] overflow-y-auto border rounded-md"
            data-testid="recent-connections-create-progress"
          >
            <ul className="py-1" aria-live="polite">
              {createTasks.map((task) => (
                <li
                  key={`${task.step}-${task.projectId}`}
                  className="flex items-center gap-2.5 px-3 py-2 text-sm"
                  data-testid={`recent-connections-create-task-${task.step}-${task.projectId}`}
                  data-status={task.status}
                >
                  <CreateTaskIcon status={task.status} />
                  <span
                    className={cn('truncate', task.status === 'pending' && 'text-muted-foreground')}
                  >
                    {createTaskLabel(task)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {!createTasks && selectedProjects.length > 0 && (
          <div
            className="flex flex-wrap items-center gap-1.5"
            data-testid="recent-connections-selected-projects"
          >
            {selectedProjects.map((project) => (
              <button
                key={project.id}
                onClick={() => toggleProject(project.id)}
                tabIndex={-1}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full border border-border',
                  'bg-accent/40 px-2 py-0.5 text-xs hover:bg-accent transition-colors'
                )}
                title="Remove from filter"
                data-testid={`recent-connections-selected-chip-${project.id}`}
              >
                {project.name}
                <X className="h-3 w-3 text-muted-foreground" />
              </button>
            ))}
            <button
              onClick={() => setSelectedProjectIds(new Set())}
              tabIndex={-1}
              className="text-xs text-muted-foreground hover:text-foreground transition-colors px-1"
              data-testid="recent-connections-clear-selection"
            >
              Clear
            </button>
          </div>
        )}

        {/* min-w-0: as a grid item of DialogContent this row would otherwise
            size to its content's min-width and overflow the dialog.
            The checklist takes its place while a connection is being created. */}
        <div
          className={cn('min-w-0 gap-3', createTasks ? 'hidden' : 'flex')}
          hidden={!!createTasks}
        >
          {/* Project filter panel */}
          <div className="flex w-56 shrink-0 flex-col gap-2">
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Filter projects..."
                value={projectFilter}
                onChange={(e) => setProjectFilter(e.target.value)}
                onKeyDown={handleProjectFilterKeyDown}
                onFocus={() => setProjectFilterFocused(true)}
                onBlur={() => setProjectFilterFocused(false)}
                className="pl-9"
                data-testid="recent-connections-project-filter"
              />
            </div>
            <div
              ref={projectListRef}
              className="h-[340px] overflow-y-auto border rounded-md"
              data-testid="recent-connections-project-list"
            >
              {allProjects.length === 0 ? (
                <div className="px-4 py-8 text-center text-sm text-muted-foreground">
                  No projects yet
                </div>
              ) : projectPanelRows.length === 0 ? (
                <div className="px-4 py-8 text-center text-sm text-muted-foreground">
                  No projects match your filter
                </div>
              ) : (
                <div className="py-1">
                  {projectPanelRows.map((row, index) => {
                    const highlighted = projectFilterFocused && index === highlightedProjectIndex
                    if (row.kind === 'group') {
                      const { group } = row
                      const picked = group.memberIds.filter((id) =>
                        selectedProjectIds.has(id)
                      ).length
                      const total = group.memberIds.length
                      const allPicked = picked === total
                      return (
                        <label
                          key={`group-${group.id}`}
                          title={group.memberNames.join(', ')}
                          className={cn(
                            'flex items-center gap-2.5 w-full px-3 py-1.5 text-sm cursor-pointer',
                            'hover:bg-accent/50 transition-colors',
                            allPicked && 'bg-accent/30',
                            highlighted && 'bg-accent ring-1 ring-inset ring-ring/50'
                          )}
                          data-highlighted={highlighted}
                          data-testid={`recent-connections-project-group-${group.id}`}
                        >
                          <Checkbox
                            checked={allPicked}
                            aria-checked={allPicked ? true : picked > 0 ? 'mixed' : false}
                            onCheckedChange={() => toggleProjectGroup(group.memberIds)}
                            tabIndex={-1}
                            data-testid={`recent-connections-project-group-checkbox-${group.id}`}
                          />
                          <Folders className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                          <span className="truncate">{group.name}</span>
                          <span
                            className="ml-auto shrink-0 text-xs text-muted-foreground"
                            data-testid={`recent-connections-project-group-count-${group.id}`}
                          >
                            {picked > 0 && !allPicked
                              ? `${picked} of ${total}`
                              : `${total} ${total === 1 ? 'project' : 'projects'}`}
                          </span>
                        </label>
                      )
                    }
                    const { project } = row
                    return (
                      <label
                        key={project.id}
                        className={cn(
                          'flex items-center gap-2.5 w-full px-3 py-1.5 text-sm cursor-pointer',
                          'hover:bg-accent/50 transition-colors',
                          selectedProjectIds.has(project.id) && 'bg-accent/30',
                          highlighted && 'bg-accent ring-1 ring-inset ring-ring/50'
                        )}
                        data-highlighted={highlighted}
                        data-testid={`recent-connections-project-option-${project.id}`}
                      >
                        <Checkbox
                          checked={selectedProjectIds.has(project.id)}
                          onCheckedChange={() => toggleProject(project.id)}
                          tabIndex={-1}
                          data-testid={`recent-connections-project-checkbox-${project.id}`}
                        />
                        <span className="truncate">{project.name}</span>
                      </label>
                    )
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Connection list */}
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Filter by project or note..."
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                onKeyDown={handleConnectionFilterKeyDown}
                className="pl-9"
                autoFocus
                data-testid="recent-connections-filter"
              />
            </div>

            <div ref={connectionListRef} className="h-[340px] overflow-y-auto border rounded-md">
              {error ? (
                <div
                  className="px-4 py-8 text-center text-sm text-destructive"
                  data-testid="recent-connections-error"
                >
                  {error}
                </div>
              ) : isLoading ? (
                <div
                  className="flex items-center justify-center py-8"
                  data-testid="recent-connections-loading"
                >
                  <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                </div>
              ) : entries.length === 0 && !showSelectionRow ? (
                <div
                  className="px-4 py-8 text-center text-sm text-muted-foreground"
                  data-testid="recent-connections-empty"
                >
                  No recent connections yet. Select two or more projects on the left to create one.
                </div>
              ) : displayEntries.length === 0 && !showSelectionRow ? (
                <div
                  className="px-4 py-8 text-center text-sm text-muted-foreground"
                  data-testid="recent-connections-no-match"
                >
                  No connections match your filter
                </div>
              ) : (
                <div className="py-1">
                  {showSelectionRow && (
                    <button
                      className={cn(
                        'flex flex-col w-full px-3 py-2 text-sm text-left',
                        'bg-accent/40 hover:bg-accent/60 transition-colors',
                        selectedId === SELECTED_COMBO_ID && 'bg-accent'
                      )}
                      onClick={() => setSelectedId(SELECTED_COMBO_ID)}
                      onDoubleClick={() => void handleCreate()}
                      tabIndex={-1}
                      data-selected={selectedId === SELECTED_COMBO_ID}
                      data-testid="recent-connection-row-selected-combo"
                    >
                      <span className="truncate">
                        {selectedProjects.map((p) => p.name).join(' + ')}
                      </span>
                      <span className="text-xs text-muted-foreground truncate">
                        {createMode === 'project'
                          ? 'New project from selected projects'
                          : 'New connection from selected projects'}
                      </span>
                    </button>
                  )}
                  {displayEntries.map((entry) =>
                    editingNoteId === entry.id ? (
                      <div
                        key={entry.id}
                        className="flex flex-col w-full px-3 py-2 text-sm text-left"
                      >
                        <input
                          ref={noteInputRef}
                          autoFocus
                          value={noteInput}
                          onChange={(e) => setNoteInput(e.target.value)}
                          onKeyDown={handleNoteKeyDown}
                          onBlur={handleNoteBlur}
                          onClick={(e) => e.stopPropagation()}
                          className="bg-background border border-border rounded-md px-1.5 py-0.5 text-[13px] w-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:border-ring"
                          placeholder="Add a note..."
                          data-testid="recent-connection-note-input"
                        />
                        <span className="text-xs text-muted-foreground truncate">
                          {formatRelativeTime(Date.parse(entry.last_used_at))}
                        </span>
                      </div>
                    ) : (
                      <ContextMenu key={entry.id}>
                        <ContextMenuTrigger asChild>
                          <button
                            className={cn(
                              'flex flex-col w-full px-3 py-2 text-sm text-left',
                              'hover:bg-accent/50 transition-colors',
                              selectedId === entry.id && 'bg-accent/30',
                              // The pinned exact-selection entry is special in the
                              // same way as the synthetic row -- tint it to match
                              entry.id === exactSelectionEntry?.id &&
                                (selectedId === entry.id
                                  ? 'bg-accent hover:bg-accent'
                                  : 'bg-accent/40 hover:bg-accent/60')
                            )}
                            onClick={() => setSelectedId(entry.id)}
                            onDoubleClick={() => void handleCreate()}
                            tabIndex={-1}
                            data-selected={selectedId === entry.id}
                            data-testid={`recent-connection-row-${entry.id}`}
                          >
                            <span className="truncate">
                              {entry.note && (
                                <span
                                  className="italic text-foreground"
                                  data-testid={`recent-connection-note-${entry.id}`}
                                >
                                  {entry.note}
                                  {' — '}
                                </span>
                              )}
                              {renderProjectsLabel(entry)}
                            </span>
                            <span className="text-xs text-muted-foreground truncate">
                              {formatRelativeTime(Date.parse(entry.last_used_at))}
                            </span>
                          </button>
                        </ContextMenuTrigger>
                        <ContextMenuContent className="w-52">
                          <ContextMenuItem onClick={() => handleStartNoteEdit(entry)}>
                            <StickyNote className="h-4 w-4 mr-2" />
                            {entry.note ? 'Edit note' : 'Add note'}
                          </ContextMenuItem>
                          {entry.note && (
                            <ContextMenuItem onClick={() => void persistNote(entry.id, null)}>
                              <Trash2 className="h-4 w-4 mr-2" />
                              Remove note
                            </ContextMenuItem>
                          )}
                        </ContextMenuContent>
                      </ContextMenu>
                    )
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {createError && !createTasks && (
          <div
            role="alert"
            className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            data-testid="recent-connections-create-error"
          >
            <div className="font-medium">
              {createErrorKind === 'project' ? 'Project not created' : 'Connection not created'}
            </div>
            <div className="whitespace-pre-wrap break-words">{createError}</div>
          </div>
        )}

        {/* What to create, then that choice's own fields with the Create button on one line, then
            (for a connection) the pull switch: rows as far apart as the dialog's own sections. */}
        <DialogFooter className="flex-col gap-4 sm:flex-col sm:justify-start sm:space-x-0">
          <Tabs
            value={createMode}
            onValueChange={(value) => setCreateMode(value === 'project' ? 'project' : 'connection')}
            className="self-start"
          >
            <TabsList data-testid="recent-connections-create-mode">
              <TabsTrigger
                value="connection"
                disabled={isBusy}
                title="A connection: a new worktree in each of these projects, connected together"
                data-testid="recent-connections-mode-connection"
              >
                <Link className="h-3.5 w-3.5 mr-1.5" />
                Connection
              </TabsTrigger>
              <TabsTrigger
                value="project"
                disabled={isBusy}
                title="A project over these projects, with its own board: no worktrees are created"
                data-testid="recent-connections-mode-project"
              >
                <FolderPlus className="h-3.5 w-3.5 mr-1.5" />
                Project
              </TabsTrigger>
            </TabsList>
          </Tabs>
          {createMode === 'connection' ? (
            <>
              <div className="flex min-w-0 items-center gap-2">
                <Input
                  placeholder="Connection name (optional)"
                  value={connectionName}
                  onChange={(e) => setConnectionName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !isModEnter(e) && selectedId && !isBusy) {
                      e.preventDefault()
                      void handleCreate()
                    }
                  }}
                  className="min-w-0 flex-1"
                  disabled={isBusy}
                  data-testid="recent-connections-name-input"
                />
                <Input
                  placeholder="Worktree name (optional)"
                  title="Name the new worktree and its branch the same in every project, instead of a different generated name in each"
                  value={worktreeName}
                  onChange={(e) => setWorktreeName(sanitizeWorktreeNameInput(e.target.value))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !isModEnter(e) && selectedId && !isBusy) {
                      e.preventDefault()
                      void handleCreate()
                    }
                  }}
                  className="min-w-0 flex-1"
                  disabled={isBusy}
                  data-testid="recent-connections-worktree-name-input"
                />
                <Button
                  onClick={handleCreate}
                  disabled={!selectedId || isBusy}
                  className="shrink-0"
                  data-testid="recent-connections-create-button"
                >
                  {isCreating ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      {autoPull ? 'Pulling & creating...' : 'Creating...'}
                    </>
                  ) : (
                    <>
                      <Link className="h-4 w-4 mr-2" />
                      Create
                    </>
                  )}
                </Button>
              </div>
              <label
                className="flex items-center gap-2 self-start text-sm cursor-pointer"
                title="Pull each project's base branch (usually main) from origin before creating its worktree, so the connection starts up to date"
              >
                <Switch
                  checked={autoPull}
                  onCheckedChange={(checked) => void updateSetting('pullBeforeConnection', checked)}
                  disabled={isBusy}
                  data-testid="recent-connections-auto-pull-switch"
                />
                <span>Pull latest from origin</span>
                <span className="text-xs text-muted-foreground">
                  Updates each project&apos;s base branch first
                </span>
              </label>
            </>
          ) : (
            <div className="flex min-w-0 items-center gap-2">
              <Input
                placeholder="Project name (optional)"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !isModEnter(e) && selectedId && !isBusy) {
                    e.preventDefault()
                    void handleCreate()
                  }
                }}
                className="min-w-0 flex-1"
                disabled={isBusy}
                data-testid="recent-connections-project-name-input"
              />
              <Button
                onClick={handleCreate}
                disabled={!selectedId || isBusy}
                className="shrink-0"
                data-testid="recent-connections-create-project-button"
              >
                {isCreatingProject ? (
                  <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                ) : (
                  <FolderPlus className="h-4 w-4 mr-2" />
                )}
                Create project
              </Button>
            </div>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
