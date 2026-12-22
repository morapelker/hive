import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Pencil, Plus, Trash2, Zap } from 'lucide-react'
import { cn } from '@/lib/utils'
import { toast } from '@/lib/toast'
import { useSettingsStore } from '@/stores/useSettingsStore'
import {
  FOLLOWUP_SHORTCUTS_MAX,
  FOLLOWUP_SHORTCUT_PROMPT_MAX,
  FOLLOWUP_SHORTCUT_TITLE_MAX,
  followupShortcutButtonColorClass,
  nextFollowupShortcutColor,
  normalizeFollowupShortcutPrompt,
  normalizeFollowupShortcutTitle,
  sanitizeFollowupShortcuts,
  type FollowupShortcut,
  type FollowupShortcutDraft
} from '@/lib/followup-shortcuts'
import { isComposingKeyboardEvent } from '@/lib/message-composer-shortcuts'
import { submitShortcutLabel } from '@/lib/shortcut-labels'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { ShortcutHint } from '@/components/ui/shortcut-hint'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import type { TicketLabelColor } from '@shared/lib/ticket-labels'
import { TicketLabelColorPicker } from './TicketLabelColorPicker'

/** Geometry of a shortcut button; the colour comes from followupShortcutButtonColorClass. */
const SHORTCUT_BUTTON_BASE =
  'inline-flex h-7 max-w-[200px] min-w-0 shrink-0 items-center rounded-md border px-2.5 text-xs font-medium select-none outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50'

/** Which shortcut the editor holds: a new one, or a saved one by id. */
type EditorTarget = { kind: 'new' } | { kind: 'edit'; id: string }

function writeShortcuts(next: FollowupShortcut[]): void {
  void useSettingsStore.getState().updateSetting('followupShortcuts', next)
}

interface FollowupShortcutsBarProps {
  /** A shortcut was clicked: send its prompt to the ticket's agent. */
  onSend: (shortcut: FollowupShortcut) => void
  /** A send is under way: the shortcut buttons wait for it. */
  sending?: boolean
  className?: string
}

/**
 * The follow-up shortcuts of a ticket's review dialog: the saved prompts as coloured buttons
 * (a click sends the prompt, right-click edits) and the button that adds one. The caller pins
 * it under the sidebar's scrolling content, so it shows whatever the sidebar holds; its own
 * rows are capped and scroll, with the add button outside them, so many shortcuts neither
 * push it off the screen nor hide the way to add another.
 */
export function FollowupShortcutsBar({
  onSend,
  sending = false,
  className
}: FollowupShortcutsBarProps) {
  const stored = useSettingsStore((s) => s.followupShortcuts)
  const shortcuts = useMemo(() => sanitizeFollowupShortcuts(stored), [stored])
  const [editor, setEditor] = useState<EditorTarget | null>(null)
  // An edit not yet saved: a click elsewhere (the session, to read while writing the prompt)
  // then leaves the editor open instead of dropping what was typed
  const [editorDirty, setEditorDirty] = useState(false)

  const editing = editor?.kind === 'edit' ? shortcuts.find((s) => s.id === editor.id) : undefined
  // The shortcut being edited was deleted meanwhile (another window): nothing left to edit
  const editorOpen = editor !== null && (editor.kind === 'new' || editing !== undefined)
  const atLimit = shortcuts.length >= FOLLOWUP_SHORTCUTS_MAX

  const closeEditor = useCallback(() => {
    setEditor(null)
    setEditorDirty(false)
  }, [])

  const handleSave = useCallback(
    (draft: FollowupShortcutDraft) => {
      // The list as it is now, not as it was when the editor opened
      const current = sanitizeFollowupShortcuts(useSettingsStore.getState().followupShortcuts)
      if (editor?.kind === 'edit') {
        writeShortcuts(current.map((s) => (s.id === editor.id ? { ...s, ...draft } : s)))
      } else {
        writeShortcuts([...current, { id: crypto.randomUUID(), ...draft }])
      }
      closeEditor()
    },
    [editor, closeEditor]
  )

  const handleDelete = useCallback(
    (id: string) => {
      const current = sanitizeFollowupShortcuts(useSettingsStore.getState().followupShortcuts)
      const index = current.findIndex((s) => s.id === id)
      if (index === -1) return
      const removed = current[index]
      writeShortcuts(current.filter((s) => s.id !== id))
      if (editor?.kind === 'edit' && editor.id === id) closeEditor()
      toast.success(`Deleted “${removed.title}”`, {
        action: {
          label: 'Undo',
          onClick: () => {
            const latest = sanitizeFollowupShortcuts(useSettingsStore.getState().followupShortcuts)
            if (latest.some((s) => s.id === removed.id)) return
            const next = [...latest]
            next.splice(Math.min(index, next.length), 0, removed)
            writeShortcuts(next)
          }
        }
      })
    },
    [editor, closeEditor]
  )

  const handleMove = useCallback((id: string, delta: -1 | 1) => {
    const current = sanitizeFollowupShortcuts(useSettingsStore.getState().followupShortcuts)
    const index = current.findIndex((s) => s.id === id)
    const target = index + delta
    if (index === -1 || target < 0 || target >= current.length) return
    const next = [...current]
    ;[next[index], next[target]] = [next[target], next[index]]
    writeShortcuts(next)
  }, [])

  return (
    <div
      data-testid="followup-shortcuts-bar"
      className={cn('shrink-0 border-t border-border/60 bg-muted/20 px-6 py-2.5', className)}
    >
      <Popover
        open={editorOpen}
        onOpenChange={(open) => {
          if (!open) closeEditor()
        }}
      >
        <PopoverAnchor asChild>
          <div className="flex items-start gap-2">
            {/* The buttons wrap onto at most three rows, then scroll: the bar stays a strip.
                The padding leaves room for the focus rings the scroll box would clip. */}
            <div
              data-testid="followup-shortcuts-list"
              className="-m-1 flex max-h-[104px] min-w-0 flex-1 flex-wrap items-center gap-1.5 overflow-y-auto p-1"
            >
              {shortcuts.length === 0 ? (
                <p className="flex min-h-7 min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                  <Zap className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">
                    Save a prompt you send often as a one-click button
                  </span>
                </p>
              ) : (
                <TooltipProvider delayDuration={350}>
                  {shortcuts.map((shortcut, index) => (
                    <ShortcutButton
                      key={shortcut.id}
                      shortcut={shortcut}
                      disabled={sending}
                      isFirst={index === 0}
                      isLast={index === shortcuts.length - 1}
                      onSend={() => onSend(shortcut)}
                      onEdit={() => {
                        setEditorDirty(false)
                        setEditor({ kind: 'edit', id: shortcut.id })
                      }}
                      onMove={(delta) => handleMove(shortcut.id, delta)}
                      onDelete={() => handleDelete(shortcut.id)}
                    />
                  ))}
                </TooltipProvider>
              )}
            </div>
            <button
              type="button"
              data-testid="followup-shortcut-add-btn"
              aria-label="New follow-up shortcut"
              title={
                atLimit
                  ? `At most ${FOLLOWUP_SHORTCUTS_MAX} shortcuts: delete one to add another`
                  : 'New follow-up shortcut'
              }
              disabled={atLimit}
              onClick={() => {
                setEditorDirty(false)
                setEditor({ kind: 'new' })
              }}
              className={cn(
                'inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-dashed border-border px-2 text-xs font-medium text-muted-foreground outline-none transition-colors',
                'hover:border-muted-foreground/50 hover:bg-accent/50 hover:text-foreground',
                'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background',
                'disabled:pointer-events-none disabled:opacity-50',
                editorOpen && editor?.kind === 'new' && 'border-muted-foreground/50 text-foreground'
              )}
            >
              <Plus className="h-3.5 w-3.5" />
              {shortcuts.length === 0 ? 'Add shortcut' : 'New'}
            </button>
          </div>
        </PopoverAnchor>
        {/* Portaled outside the dialog, so it opts out of the Tab shortcuts on its own */}
        <PopoverContent
          side="top"
          align="start"
          // Clear of the bar's own padding and top border
          sideOffset={18}
          collisionPadding={12}
          data-tab-navigates=""
          data-testid="followup-shortcut-editor"
          className="w-[var(--radix-popover-trigger-width)] min-w-[320px] p-3"
          onInteractOutside={(e) => {
            if (editorDirty) e.preventDefault()
          }}
        >
          {editorOpen && editor && (
            <ShortcutEditor
              key={editor.kind === 'edit' ? editor.id : 'new'}
              initial={
                editing ?? { title: '', prompt: '', color: nextFollowupShortcutColor(shortcuts) }
              }
              isNew={editor.kind === 'new'}
              onDirtyChange={setEditorDirty}
              onSave={handleSave}
              onCancel={closeEditor}
              onDelete={editing ? () => handleDelete(editing.id) : undefined}
            />
          )}
        </PopoverContent>
      </Popover>
    </div>
  )
}

interface ShortcutButtonProps {
  shortcut: FollowupShortcut
  disabled: boolean
  isFirst: boolean
  isLast: boolean
  onSend: () => void
  onEdit: () => void
  onMove: (delta: -1 | 1) => void
  onDelete: () => void
}

/**
 * One saved shortcut. A click sends it; hovering shows the prompt it sends, so a click is
 * never a guess; right-click (or the context-menu key) edits, reorders and deletes.
 */
function ShortcutButton({
  shortcut,
  disabled,
  isFirst,
  isLast,
  onSend,
  onEdit,
  onMove,
  onDelete
}: ShortcutButtonProps) {
  // "Edit…" opens the editor, which takes the focus. The closing menu would hand the focus
  // back to this button, and the editor would read that as a click elsewhere and close.
  const openingEditor = useRef(false)

  return (
    <ContextMenu>
      <Tooltip>
        <ContextMenuTrigger asChild>
          <TooltipTrigger asChild>
            <button
              type="button"
              data-testid={`followup-shortcut-${shortcut.id}`}
              data-color={shortcut.color}
              aria-label={`Send “${shortcut.title}”`}
              disabled={disabled}
              onClick={onSend}
              className={cn(SHORTCUT_BUTTON_BASE, followupShortcutButtonColorClass(shortcut.color))}
            >
              <span className="truncate">{shortcut.title}</span>
            </button>
          </TooltipTrigger>
        </ContextMenuTrigger>
        <TooltipContent
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={12}
          className="max-w-[340px] text-left text-wrap"
        >
          <p className="line-clamp-6 whitespace-pre-wrap break-words font-mono text-[11px] font-normal leading-snug">
            {shortcut.prompt}
          </p>
          <p className="mt-1 text-[10px] font-normal opacity-60">
            Click to send · Right-click to edit
          </p>
        </TooltipContent>
      </Tooltip>
      <ContextMenuContent
        data-testid={`followup-shortcut-menu-${shortcut.id}`}
        onCloseAutoFocus={(e) => {
          if (openingEditor.current) e.preventDefault()
          openingEditor.current = false
        }}
      >
        <ContextMenuItem
          data-testid="followup-shortcut-menu-edit"
          onSelect={() => {
            openingEditor.current = true
            onEdit()
          }}
        >
          <Pencil className="h-3.5 w-3.5" />
          Edit…
        </ContextMenuItem>
        <ContextMenuItem disabled={isFirst} onSelect={() => onMove(-1)}>
          <ArrowLeft className="h-3.5 w-3.5" />
          Move left
        </ContextMenuItem>
        <ContextMenuItem disabled={isLast} onSelect={() => onMove(1)}>
          <ArrowRight className="h-3.5 w-3.5" />
          Move right
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          data-testid="followup-shortcut-menu-delete"
          onSelect={onDelete}
          className="text-destructive focus:text-destructive"
        >
          <Trash2 className="h-3.5 w-3.5" />
          Delete
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

interface ShortcutEditorProps {
  initial: FollowupShortcutDraft
  isNew: boolean
  onDirtyChange: (dirty: boolean) => void
  onSave: (draft: FollowupShortcutDraft) => void
  onCancel: () => void
  /** Only for a saved shortcut. */
  onDelete?: () => void
}

/**
 * The form of one shortcut: title, colour, prompt, with the button it makes drawn live.
 * Enter in the title goes on to the prompt; Cmd/Ctrl+Enter saves from either field.
 */
function ShortcutEditor({
  initial,
  isNew,
  onDirtyChange,
  onSave,
  onCancel,
  onDelete
}: ShortcutEditorProps) {
  const [title, setTitle] = useState(initial.title)
  const [color, setColor] = useState<TicketLabelColor>(initial.color)
  const [prompt, setPrompt] = useState(initial.prompt)
  const [promptEl, setPromptEl] = useState<HTMLTextAreaElement | null>(null)

  const normalizedTitle = normalizeFollowupShortcutTitle(title)
  const normalizedPrompt = normalizeFollowupShortcutPrompt(prompt)
  const canSave = normalizedTitle.length > 0 && normalizedPrompt.length > 0
  const dirty = title !== initial.title || prompt !== initial.prompt || color !== initial.color

  useEffect(() => {
    onDirtyChange(dirty)
  }, [dirty, onDirtyChange])

  const submit = (): void => {
    if (!canSave) return
    onSave({ title: normalizedTitle, color, prompt: normalizedPrompt })
  }

  const handleKeyDown = (e: React.KeyboardEvent): void => {
    if (isComposingKeyboardEvent(e.nativeEvent)) return
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      e.stopPropagation()
      submit()
    }
  }

  const handleTitleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (isComposingKeyboardEvent(e.nativeEvent)) return
    if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey) {
      e.preventDefault()
      promptEl?.focus()
    }
  }

  return (
    <div className="flex flex-col gap-3" onKeyDown={handleKeyDown}>
      <div className="flex min-h-7 items-center justify-between gap-3">
        <p className="text-sm font-medium">{isNew ? 'New shortcut' : 'Edit shortcut'}</p>
        {/* The button as it will show in the bar */}
        <span
          data-testid="followup-shortcut-preview"
          aria-hidden="true"
          className={cn(
            SHORTCUT_BUTTON_BASE,
            followupShortcutButtonColorClass(color),
            'pointer-events-none',
            normalizedTitle.length === 0 && 'opacity-60'
          )}
        >
          <span className="truncate">{normalizedTitle || 'Title'}</span>
        </span>
      </div>

      <div className="flex flex-col gap-1.5">
        <label
          htmlFor="followup-shortcut-title"
          className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground"
        >
          Title
        </label>
        <Input
          id="followup-shortcut-title"
          data-testid="followup-shortcut-title-input"
          value={title}
          maxLength={FOLLOWUP_SHORTCUT_TITLE_MAX}
          placeholder="e.g. Production"
          autoComplete="off"
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={handleTitleKeyDown}
          className="h-8 text-xs"
        />
      </div>

      <div className="flex flex-col gap-1">
        <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
          Colour
        </span>
        <TicketLabelColorPicker
          value={color}
          onChange={setColor}
          ariaLabel="Colour of the shortcut"
          testIdPrefix="followup-shortcut-color"
          className="-ml-1"
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <label
          htmlFor="followup-shortcut-prompt"
          className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground"
        >
          Prompt
        </label>
        <Textarea
          id="followup-shortcut-prompt"
          ref={setPromptEl}
          data-testid="followup-shortcut-prompt-input"
          value={prompt}
          maxLength={FOLLOWUP_SHORTCUT_PROMPT_MAX}
          rows={4}
          placeholder="What the agent is told, e.g. commit and merge to main, then push and let me know when it's live"
          onChange={(e) => setPrompt(e.target.value)}
          className="max-h-[40vh] resize-y font-mono text-xs leading-relaxed"
        />
      </div>

      <div className="flex items-center gap-2">
        {onDelete && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="followup-shortcut-delete-btn"
            onClick={onDelete}
            className="gap-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Delete
          </Button>
        )}
        <div className="ml-auto flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="followup-shortcut-cancel-btn"
            onClick={onCancel}
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            data-testid="followup-shortcut-save-btn"
            disabled={!canSave || (!isNew && !dirty)}
            onClick={submit}
          >
            {isNew ? 'Add' : 'Save'}
            <ShortcutHint label={submitShortcutLabel()} />
          </Button>
        </div>
      </div>
    </div>
  )
}
