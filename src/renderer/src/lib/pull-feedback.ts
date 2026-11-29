import { toast } from '@/lib/toast'
import {
  normalizePulledChangesDisplay,
  pullSuccessToast,
  type PullOutcome
} from '@/lib/pulled-changes'
import { useSettingsStore } from '@/stores/useSettingsStore'

/**
 * The toast of a pull that worked, from wherever it was started (the Pull button, the
 * shortcut, the command palette, the menu). What it says follows the "After a pull" setting.
 */
export function toastPullSuccess(outcome: PullOutcome): void {
  const display = normalizePulledChangesDisplay(useSettingsStore.getState().pulledChangesDisplay)
  const { message, description } = pullSuccessToast(outcome, display)
  if (description) toast.success(message, { description })
  else toast.success(message)
}
