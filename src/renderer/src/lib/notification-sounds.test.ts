// Each sound slot keeps its own custom file.

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearCustomSound,
  getCustomSound,
  playNotificationSound,
  saveCustomSound
} from './notification-sounds'

/**
 * A minimal Web Audio stand-in, installed once: the module keeps the first AudioContext it
 * creates. Tests set how decoding behaves and read how many tones were started.
 */
const audio = vi.hoisted(() => ({
  oscillators: 0,
  decode: (): Promise<unknown> => Promise.resolve({})
}))
vi.hoisted(() => {
  const param = { setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {}, value: 0 }
  class FakeContext {
    currentTime = 0
    destination = {}
    resume = (): Promise<void> => Promise.resolve()
    decodeAudioData = (): Promise<unknown> => audio.decode()
    createOscillator(): unknown {
      audio.oscillators++
      return { type: '', frequency: param, connect: (n: unknown) => n, start() {}, stop() {} }
    }
    createGain(): unknown {
      return { gain: param, connect: (n: unknown) => n }
    }
  }
  ;(globalThis as { AudioContext?: unknown }).AudioContext = FakeContext
})

const wav = (name: string, byte: number): File =>
  new File([new Uint8Array([byte, byte, byte])], name, { type: 'audio/wav' })

afterEach(() => {
  audio.oscillators = 0
  audio.decode = () => Promise.resolve({})
  clearCustomSound('done')
  clearCustomSound('attention')
})

describe('custom notification sounds', () => {
  it('stores one file per slot', async () => {
    await saveCustomSound('done', wav('done.wav', 1))
    await saveCustomSound('attention', wav('attention.wav', 2))

    expect(getCustomSound('done')?.name).toBe('done.wav')
    expect(getCustomSound('attention')?.name).toBe('attention.wav')
    expect(getCustomSound('done')?.dataUrl).not.toBe(getCustomSound('attention')?.dataUrl)
  })

  it('removes only the slot asked for', async () => {
    await saveCustomSound('done', wav('done.wav', 1))
    await saveCustomSound('attention', wav('attention.wav', 2))
    clearCustomSound('done')

    expect(getCustomSound('done')).toBeNull()
    expect(getCustomSound('attention')?.name).toBe('attention.wav')
  })

  it('rejects files that are not audio', async () => {
    const text = new File(['hi'], 'notes.txt', { type: 'text/plain' })
    await expect(saveCustomSound('done', text)).rejects.toThrow('Choose an audio file')
    expect(getCustomSound('done')).toBeNull()
  })

  it('refuses a file Web Audio cannot decode and keeps the previous one', async () => {
    await saveCustomSound('done', wav('good.wav', 1))
    audio.decode = () => Promise.reject(new Error('bad data'))
    await expect(saveCustomSound('done', wav('broken.wav', 9))).rejects.toThrow(
      'This file cannot be played'
    )
    expect(getCustomSound('done')?.name).toBe('good.wav')
  })

  it('plays the built-in sound when "Custom file" is chosen but this browser has no file', () => {
    playNotificationSound('custom', 0.5, 'attention')
    expect(audio.oscillators).toBeGreaterThan(0)
  })
})
