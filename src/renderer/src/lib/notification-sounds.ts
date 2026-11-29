import type { NotificationKind } from '@shared/notification-inbox'

/** `custom` plays the file uploaded for that slot (each slot has its own); the rest are synthesized (no audio assets). */
export type NotificationSoundChoice = 'none' | 'chime' | 'ping' | 'pop' | 'bell' | 'custom'

export const NOTIFICATION_SOUND_CHOICES: readonly { id: NotificationSoundChoice; label: string }[] =
  [
    { id: 'chime', label: 'Chime' },
    { id: 'ping', label: 'Ping' },
    { id: 'pop', label: 'Pop' },
    { id: 'bell', label: 'Bell' },
    { id: 'custom', label: 'Custom file' },
    { id: 'none', label: 'Silent' }
  ]

/** The two sound slots in Settings: finished work vs. an agent that needs you. */
export type NotificationSoundGroup = 'done' | 'attention'

export function soundGroupForKind(kind: NotificationKind): NotificationSoundGroup {
  switch (kind) {
    case 'question':
    case 'permission':
    case 'command_approval':
    case 'plan_ready':
      return 'attention'
    default:
      return 'done'
  }
}

// ── Custom sound (kept out of AppSettings: it is big and must not be synced on every change) ──

const customSoundStorageKey = (group: NotificationSoundGroup): string =>
  `hive-notification-custom-sound-${group}`
export const CUSTOM_SOUND_MAX_BYTES = 1_000_000

/**
 * Decoded custom files by content, so each is decoded once rather than on every
 * notification. Emptied whenever a file is replaced or removed.
 */
const decodedCustom = new Map<string, AudioBuffer>()

export interface CustomSound {
  name: string
  dataUrl: string
}

export function getCustomSound(group: NotificationSoundGroup): CustomSound | null {
  try {
    const raw = localStorage.getItem(customSoundStorageKey(group))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<CustomSound>
    return typeof parsed.name === 'string' && typeof parsed.dataUrl === 'string'
      ? { name: parsed.name, dataUrl: parsed.dataUrl }
      : null
  } catch {
    return null
  }
}

export function clearCustomSound(group: NotificationSoundGroup): void {
  try {
    decodedCustom.clear()
    localStorage.removeItem(customSoundStorageKey(group))
  } catch {
    // Storage unavailable: nothing to clear.
  }
}

/** Validate and store an uploaded audio file for one slot. Rejects with a user-readable message. */
export async function saveCustomSound(
  group: NotificationSoundGroup,
  file: File
): Promise<CustomSound> {
  if (!file.type.startsWith('audio/')) throw new Error('Choose an audio file (mp3, wav, ogg…)')
  if (file.size > CUSTOM_SOUND_MAX_BYTES) {
    throw new Error(`The file is too large (max ${Math.round(CUSTOM_SOUND_MAX_BYTES / 1000)} KB)`)
  }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('Could not read the file'))
    reader.readAsDataURL(file)
  })
  // A file Web Audio cannot decode would play nothing: refuse it and keep the previous sound.
  const ctx = getAudioContext()
  if (ctx) {
    try {
      await ctx.decodeAudioData(dataUrlBytes(dataUrl).buffer)
    } catch {
      throw new Error('This file cannot be played. Try a WAV, MP3 or M4A file.')
    }
  }
  const sound: CustomSound = { name: file.name, dataUrl }
  decodedCustom.clear()
  try {
    localStorage.setItem(customSoundStorageKey(group), JSON.stringify(sound))
  } catch {
    throw new Error('Could not store the file (storage is full)')
  }
  return sound
}

function dataUrlBytes(dataUrl: string): Uint8Array<ArrayBuffer> {
  const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
}

/** The built-in sound each slot falls back to when its custom file is missing or unplayable. */
export const DEFAULT_SOUND: Record<
  NotificationSoundGroup,
  Exclude<NotificationSoundChoice, 'none' | 'custom'>
> = {
  done: 'chime',
  attention: 'ping'
}

// ── Playback ──

let audioContext: AudioContext | null = null

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  audioContext ??= new Ctor()
  return audioContext
}

/** A sine tone with an exponential decay, starting `at` seconds from `ctx.currentTime`. */
function tone(
  ctx: AudioContext,
  {
    freq,
    at = 0,
    duration,
    gain,
    endFreq
  }: {
    freq: number
    at?: number
    duration: number
    gain: number
    endFreq?: number
  }
): void {
  const start = ctx.currentTime + at
  const osc = ctx.createOscillator()
  const amp = ctx.createGain()
  osc.type = 'sine'
  osc.frequency.setValueAtTime(freq, start)
  if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, start + duration)
  amp.gain.setValueAtTime(0.0001, start)
  amp.gain.exponentialRampToValueAtTime(Math.max(gain, 0.0002), start + 0.01)
  amp.gain.exponentialRampToValueAtTime(0.0001, start + duration)
  osc.connect(amp).connect(ctx.destination)
  osc.start(start)
  osc.stop(start + duration + 0.02)
}

function playPreset(
  choice: Exclude<NotificationSoundChoice, 'none' | 'custom'>,
  volume: number
): void {
  const ctx = getAudioContext()
  if (!ctx) return
  void ctx.resume().catch(() => {})
  const v = volume * 0.5
  switch (choice) {
    case 'chime':
      tone(ctx, { freq: 659.25, duration: 0.28, gain: v })
      tone(ctx, { freq: 880, at: 0.12, duration: 0.45, gain: v })
      break
    case 'ping':
      tone(ctx, { freq: 1046.5, duration: 0.35, gain: v })
      break
    case 'pop':
      tone(ctx, { freq: 620, endFreq: 160, duration: 0.14, gain: v * 1.4 })
      break
    case 'bell':
      tone(ctx, { freq: 880, duration: 1.1, gain: v })
      tone(ctx, { freq: 880 * 2.76, duration: 0.7, gain: v * 0.45 })
      break
  }
}

/**
 * Plays the uploaded file through Web Audio. Not `new Audio(dataUrl)`: the window's
 * Content-Security-Policy has no `media-src`, so a `data:` URL is blocked as a media source.
 */
async function playCustom(custom: CustomSound, volume: number): Promise<void> {
  const ctx = getAudioContext()
  if (!ctx) return
  await ctx.resume().catch(() => {})
  let buffer = decodedCustom.get(custom.dataUrl)
  if (!buffer) {
    buffer = await ctx.decodeAudioData(dataUrlBytes(custom.dataUrl).buffer)
    decodedCustom.set(custom.dataUrl, buffer)
  }
  const source = ctx.createBufferSource()
  const amp = ctx.createGain()
  source.buffer = buffer
  amp.gain.value = volume
  source.connect(amp).connect(ctx.destination)
  source.start()
}

/** Play a notification sound. Never throws: a sound is never worth breaking the app for. */
export function playNotificationSound(
  choice: NotificationSoundChoice,
  volume: number,
  group: NotificationSoundGroup
): void {
  if (choice === 'none') return
  const clamped = Math.min(1, Math.max(0, volume))
  if (clamped === 0) return
  try {
    if (choice === 'custom') {
      // The file lives in this browser only; another client sharing the settings may not
      // have it. Fall back to the slot's built-in sound rather than staying silent.
      const custom = getCustomSound(group)
      if (!custom) {
        playPreset(DEFAULT_SOUND[group], clamped)
        return
      }
      void playCustom(custom, clamped).catch(() => playPreset(DEFAULT_SOUND[group], clamped))
      return
    }
    playPreset(choice, clamped)
  } catch {
    // Autoplay policy, no audio device, …
  }
}
