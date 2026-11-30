import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const autoPull = vi.hoisted(() => ({ on: true }))
vi.mock('../worktree-ops', () => ({ getAutoPullSetting: () => autoPull.on }))

import { freshBaseRef } from './fresh-base-ref'

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()

describe('freshBaseRef', () => {
  let root: string
  let clone: string
  const db = {} as never

  beforeEach(() => {
    autoPull.on = true
    root = mkdtempSync(join(tmpdir(), 'hive-base-ref-'))
    const origin = join(root, 'origin')
    git(root, 'init', '-q', '-b', 'main', origin)
    git(
      origin,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@t',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'one'
    )
    clone = join(root, 'clone')
    git(root, 'clone', '-q', origin, clone)
    // A new commit lands on the remote after the clone: the local `main` is now behind.
    writeFileSync(join(origin, 'file.txt'), 'two')
    git(origin, 'add', 'file.txt')
    git(origin, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'two')
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('fetches and starts from the remote branch, so a run sees new commits', async () => {
    expect(await freshBaseRef(db, clone, 'main')).toBe('origin/main')
    expect(git(clone, 'log', '-1', '--format=%s', 'origin/main')).toBe('two')
  })

  it('uses the local branch when auto-pull is off', async () => {
    autoPull.on = false
    expect(await freshBaseRef(db, clone, 'main')).toBe('main')
  })

  it('uses the local branch when there is no remote', async () => {
    const lone = join(root, 'lone')
    git(root, 'init', '-q', '-b', 'main', lone)
    expect(await freshBaseRef(db, lone, 'main')).toBe('main')
  })
})
