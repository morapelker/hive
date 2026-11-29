import { LocateFixed } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useShortcutStore } from '@/stores/useShortcutStore'
import { formatBinding, getShortcutDefinition } from '@/lib/keyboard-shortcuts'
import { revealActiveWorkspace } from '@/lib/reveal-active-workspace'
import {
  SIDEBAR_HEADER_ACTION_BUTTON,
  SIDEBAR_HEADER_ACTION_ICON,
  SIDEBAR_HEADER_ACTION_ICON_STROKE
} from '@/components/sidebar'

/** Sidebar header control: scroll to the active workspace and flash it. */
export function RevealWorkspaceButton(): React.JSX.Element {
  const binding =
    useShortcutStore((s) => s.customBindings['nav:reveal-active-workspace']) ??
    getShortcutDefinition('nav:reveal-active-workspace')?.defaultBinding
  const title = binding
    ? `Reveal active workspace (${formatBinding(binding)})`
    : 'Reveal active workspace'

  return (
    <Button
      variant="ghost"
      size="icon-xs"
      className={SIDEBAR_HEADER_ACTION_BUTTON}
      title={title}
      onClick={() => void revealActiveWorkspace()}
      data-testid="reveal-active-workspace-button"
    >
      <LocateFixed
        className={SIDEBAR_HEADER_ACTION_ICON}
        strokeWidth={SIDEBAR_HEADER_ACTION_ICON_STROKE}
      />
    </Button>
  )
}
