import { describe, expect, it } from 'vitest'
import type { AutomationInput } from '../../../shared/automations/types'
import { buildAutomationWrite, type AutomationLookups } from './automation-input'

const NOW = Date.parse('2026-11-19T10:15:00Z')

const lookups: AutomationLookups = {
  projectExists: (id) => id === 'p1' || id === 'p2',
  worktreeProjectId: (id) => (id === 'w1' ? 'p1' : null),
  connectionProjectId: (id) => (id === 'c1' ? 'p-conn' : null)
}

const input = (overrides: Partial<AutomationInput> = {}): AutomationInput => ({
  name: '  Daily audit  ',
  project_id: 'p1',
  prompt: '  Audit the repo  ',
  agent_sdk: 'claude-code',
  model_provider_id: 'claude-code',
  model_id: 'sonnet',
  model_variant: 'medium',
  mode: 'build',
  workspace_mode: 'new_per_run',
  worktree_id: null,
  connection_id: null,
  base_branch: ' main ',
  schedule: { preset: 'daily', time: '09:00', day: 1, cron: '' },
  timezone: 'UTC',
  enabled: true,
  missed_grace_minutes: 720,
  ...overrides
})

describe('buildAutomationWrite', () => {
  it('trims fields, compiles the cron and computes the next run', () => {
    const result = buildAutomationWrite(input(), NOW, lookups)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.write).toMatchObject({
      name: 'Daily audit',
      prompt: 'Audit the repo',
      base_branch: 'main',
      schedule_cron: '0 9 * * *',
      next_run_at: Date.parse('2026-11-20T09:00:00Z'),
      worktree_id: null
    })
  })

  it('uses the time zone for the next run', () => {
    // 10:15Z is 05:15 in New York, so today's 09:00 local (14:00Z) is still ahead.
    const result = buildAutomationWrite(input({ timezone: 'America/New_York' }), NOW, lookups)
    expect(result.ok && result.write.next_run_at).toBe(Date.parse('2026-11-19T14:00:00Z'))
  })

  it('gives a paused automation no next run, so resuming recomputes it', () => {
    const result = buildAutomationWrite(input({ enabled: false }), NOW, lookups)
    expect(result.ok && result.write.next_run_at).toBeNull()
  })

  it('requires an existing worktree of the same project in existing mode', () => {
    expect(buildAutomationWrite(input({ workspace_mode: 'existing' }), NOW, lookups)).toMatchObject(
      {
        ok: false,
        error: expect.stringContaining('worktree')
      }
    )
    expect(
      buildAutomationWrite(input({ workspace_mode: 'existing', worktree_id: 'gone' }), NOW, lookups)
    ).toMatchObject({ ok: false, error: expect.stringContaining('no longer exists') })
    expect(
      buildAutomationWrite(
        input({ workspace_mode: 'existing', worktree_id: 'w1', project_id: 'p2' }),
        NOW,
        lookups
      )
    ).toMatchObject({ ok: false, error: expect.stringContaining('different project') })
    const ok = buildAutomationWrite(
      input({ workspace_mode: 'existing', worktree_id: 'w1', base_branch: 'main' }),
      NOW,
      lookups
    )
    // A base branch is meaningless for an existing worktree and is dropped.
    expect(ok.ok && ok.write).toMatchObject({ worktree_id: 'w1', base_branch: null })
  })

  it.each([
    ['empty name', { name: '   ' }, 'name'],
    ['long name', { name: 'x'.repeat(81) }, 'at most 80'],
    ['empty prompt', { prompt: ' ' }, 'prompt'],
    ['huge prompt', { prompt: 'x'.repeat(20001) }, 'at most'],
    ['unknown project', { project_id: 'nope' }, 'project'],
    ['half a model', { model_id: null }, 'provider and a model'],
    ['bad time zone', { timezone: 'Mars/Base' }, 'time zone'],
    ['bad time', { schedule: { preset: 'daily', time: '25:00', day: 1, cron: '' } }, 'Time'],
    [
      'bad cron',
      { schedule: { preset: 'custom', time: '09:00', day: 1, cron: '* * *' } },
      '5 fields'
    ],
    [
      'never fires',
      { schedule: { preset: 'custom', time: '09:00', day: 1, cron: '0 0 31 2 *' } },
      'never fires'
    ],
    ['negative grace', { missed_grace_minutes: -1 }, 'grace'],
    ['huge grace', { missed_grace_minutes: 100000 }, 'grace']
  ] as const)('rejects %s', (_name, overrides, fragment) => {
    const result = buildAutomationWrite(input(overrides as Partial<AutomationInput>), NOW, lookups)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error).toContain(fragment)
  })

  it('allows an impossible schedule while paused (nothing to fire)', () => {
    const result = buildAutomationWrite(
      input({
        enabled: false,
        schedule: { preset: 'custom', time: '09:00', day: 1, cron: '0 0 31 2 *' }
      }),
      NOW,
      lookups
    )
    expect(result.ok).toBe(true)
  })
})

describe('buildAutomationWrite on a connection', () => {
  it('files the automation under the connection’s project and drops worktree and branch', () => {
    const result = buildAutomationWrite(
      input({ connection_id: 'c1', project_id: 'whatever', worktree_id: 'w1' }),
      NOW,
      lookups
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.write).toMatchObject({
      project_id: 'p-conn',
      connection_id: 'c1',
      worktree_id: null,
      base_branch: null,
      workspace_mode: 'new_per_run'
    })
  })

  it('does not ask for a worktree when the runs use the connection itself', () => {
    const result = buildAutomationWrite(
      input({ connection_id: 'c1', workspace_mode: 'existing' }),
      NOW,
      lookups
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.write).toMatchObject({ connection_id: 'c1', workspace_mode: 'existing' })
  })

  it('rejects a connection that no longer exists', () => {
    const result = buildAutomationWrite(input({ connection_id: 'gone' }), NOW, lookups)
    expect(result).toEqual({ ok: false, error: 'That connection no longer exists.' })
  })

  it('leaves a project automation without a connection', () => {
    const result = buildAutomationWrite(input(), NOW, lookups)
    expect(result.ok && result.write.connection_id).toBe(null)
  })
})
