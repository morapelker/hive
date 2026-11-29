// Each sound slot keeps its own custom file.

import { afterEach, describe, expect, it } from 'vitest'
import { clearCustomSound, getCustomSound, saveCustomSound } from './notification-sounds'

const wav = (name: string, byte: number): File =>
  new File([new Uint8Array([byte, byte, byte])], name, { type: 'audio/wav' })

afterEach(() => {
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
})
