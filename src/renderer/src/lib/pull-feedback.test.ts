import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() }
}))

import { toast } from '@/lib/toast'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { toastPullSuccess } from './pull-feedback'

const SUMMARY = {
  from: 'a'.repeat(40),
  to: 'b'.repeat(40),
  commits: 7,
  fileCount: 12,
  insertions: 1103,
  deletions: 63,
  files: []
}

describe('toastPullSuccess', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useSettingsStore.setState({ pulledChangesDisplay: 'auto-hide' })
  })

  it('tells what the pull brought in', () => {
    toastPullSuccess({ success: true, updated: true, summary: SUMMARY })

    expect(toast.success).toHaveBeenCalledTimes(1)
    expect(toast.success).toHaveBeenCalledWith('Pulled 7 commits', {
      description: '12 files · +1,103 −63'
    })
  })

  it('tells that there was nothing to pull', () => {
    toastPullSuccess({ success: true, updated: false })

    expect(toast.success).toHaveBeenCalledWith('Already up to date')
  })

  it("is exactly the app's old toast with the setting off", () => {
    useSettingsStore.setState({ pulledChangesDisplay: 'off' })

    toastPullSuccess({ success: true, updated: true, summary: SUMMARY })
    toastPullSuccess({ success: true, updated: false })

    expect(vi.mocked(toast.success).mock.calls).toEqual([
      ['Pulled successfully'],
      ['Pulled successfully']
    ])
  })
})
