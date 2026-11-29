import { useRef, useState } from 'react'
import { Play, Trash2, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useSettingsStore } from '@/stores/useSettingsStore'
import {
  NOTIFICATION_SOUND_CHOICES,
  clearCustomSound,
  getCustomSound,
  playNotificationSound,
  saveCustomSound,
  type CustomSound,
  type NotificationSoundChoice,
  type NotificationSoundGroup
} from '@/lib/notification-sounds'

interface SoundPickerProps {
  group: NotificationSoundGroup
  label: string
  description: string
  value: NotificationSoundChoice
  /** What the slot goes back to when its custom file is removed while selected. */
  fallback: NotificationSoundChoice
  volume: number
  onChange: (choice: NotificationSoundChoice) => void
  testId: string
}

/** One sound slot: a preset or this slot's own uploaded file. */
function SoundPicker({
  group,
  label,
  description,
  value,
  fallback,
  volume,
  onChange,
  testId
}: SoundPickerProps): React.JSX.Element {
  const [customSound, setCustomSound] = useState<CustomSound | null>(() => getCustomSound(group))
  const [error, setError] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const hasCustomSound = customSound !== null

  const handleFile = async (file: File | undefined): Promise<void> => {
    if (!file) return
    try {
      const saved = await saveCustomSound(group, file)
      setCustomSound(saved)
      setError(null)
      onChange('custom')
      playNotificationSound('custom', volume, group)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not use that file')
    }
  }

  const removeCustomSound = (): void => {
    clearCustomSound(group)
    setCustomSound(null)
    // A slot pointing at the removed file would be silent: fall back to a preset.
    if (value === 'custom') onChange(fallback)
  }

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-4">
        <div>
          <label className="text-sm font-medium">{label}</label>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={value}
            onChange={(e) => onChange(e.target.value as NotificationSoundChoice)}
            className="h-8 rounded-md border border-input bg-background px-2 text-sm"
            data-testid={testId}
          >
            {NOTIFICATION_SOUND_CHOICES.map((choice) => (
              <option
                key={choice.id}
                value={choice.id}
                disabled={choice.id === 'custom' && !hasCustomSound}
              >
                {choice.label}
              </option>
            ))}
          </select>
          <Button
            variant="outline"
            size="icon-xs"
            title="Play"
            disabled={value === 'none' || (value === 'custom' && !hasCustomSound)}
            onClick={() => playNotificationSound(value, volume, group)}
            data-testid={`${testId}-play`}
          >
            <Play className="size-3.5" />
          </Button>
        </div>
      </div>
      <div className="flex items-center justify-end gap-2">
        <span
          className="truncate text-xs text-muted-foreground"
          data-testid={`${testId}-custom-name`}
        >
          {customSound ? customSound.name : 'Custom file: up to 1 MB'}
        </span>
        <input
          ref={fileInput}
          type="file"
          accept="audio/*"
          className="hidden"
          onChange={(e) => {
            void handleFile(e.target.files?.[0])
            e.target.value = ''
          }}
          data-testid={`${testId}-file`}
        />
        <Button variant="outline" size="sm" onClick={() => fileInput.current?.click()}>
          <Upload className="size-3.5" />
          {customSound ? 'Replace' : 'Upload'}
        </Button>
        {customSound && (
          <Button
            variant="ghost"
            size="icon-xs"
            title="Remove custom sound"
            onClick={removeCustomSound}
            data-testid={`${testId}-remove`}
          >
            <Trash2 className="size-3.5" />
          </Button>
        )}
      </div>
      {error && (
        <p className="text-right text-xs text-destructive" data-testid={`${testId}-error`}>
          {error}
        </p>
      )}
    </div>
  )
}

/** Settings → Notifications: sounds for the in-app notification inbox. */
export function SettingsNotifications(): React.JSX.Element {
  const enabled = useSettingsStore((s) => s.notificationSoundEnabled)
  const volume = useSettingsStore((s) => s.notificationSoundVolume)
  const doneSound = useSettingsStore((s) => s.notificationSoundDone)
  const attentionSound = useSettingsStore((s) => s.notificationSoundAttention)
  const updateSetting = useSettingsStore((s) => s.updateSetting)

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-base font-medium mb-1">Notifications</h3>
        <p className="text-sm text-muted-foreground">
          Sounds for the notification inbox (the bell in the header)
        </p>
      </div>

      <div className="flex items-center justify-between">
        <div>
          <label className="text-sm font-medium">Play sounds</label>
          <p className="text-xs text-muted-foreground">
            When an agent finishes or needs you and you are not looking at that session
          </p>
        </div>
        <button
          role="switch"
          aria-checked={enabled}
          onClick={() => updateSetting('notificationSoundEnabled', !enabled)}
          className={cn(
            'relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors',
            enabled ? 'bg-primary' : 'bg-muted'
          )}
          data-testid="notification-sound-enabled-toggle"
        >
          <span
            className={cn(
              'pointer-events-none block h-4 w-4 rounded-full bg-background ring-0 transition-transform',
              enabled ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </button>
      </div>

      <div className={cn('space-y-5', !enabled && 'pointer-events-none opacity-50')}>
        <div className="flex items-center justify-between gap-4">
          <label className="text-sm font-medium" htmlFor="notification-sound-volume">
            Volume
          </label>
          <div className="flex items-center gap-2">
            <input
              id="notification-sound-volume"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={volume}
              onChange={(e) => updateSetting('notificationSoundVolume', Number(e.target.value))}
              className="w-40"
              data-testid="notification-sound-volume"
            />
            <span className="w-9 text-right text-xs tabular-nums text-muted-foreground">
              {Math.round(volume * 100)}%
            </span>
          </div>
        </div>

        <SoundPicker
          group="done"
          label="Agent finished"
          description="A session completed its work"
          value={doneSound}
          fallback="chime"
          volume={volume}
          onChange={(choice) => updateSetting('notificationSoundDone', choice)}
          testId="notification-sound-done"
        />
        <SoundPicker
          group="attention"
          label="Agent needs you"
          description="A question, permission, command approval or plan is waiting"
          value={attentionSound}
          fallback="ping"
          volume={volume}
          onChange={(choice) => updateSetting('notificationSoundAttention', choice)}
          testId="notification-sound-attention"
        />
      </div>
    </div>
  )
}
