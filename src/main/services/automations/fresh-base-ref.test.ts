import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { freshBaseRef } from './fresh-base-ref'

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
const commit = (cwd: string, message: string): void => {
  writeFileSync(join(cwd, `${message}.txt`), message)
  git(cwd, 'add', '.')
  git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', message)
}

describe('freshBaseRef', () => {
  let root: string
  let clone: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'hive-base-ref-'))
    const origin = join(root, 'origin')
    git(root, 'init', '-q', '-b', 'main', origin)
    commit(origin, 'one')
    clone = join(root, 'clone')
    git(root, 'clone', '-q', origin, clone)
    // A new commit lands on the remote after the clone: the local `main` is now behind.
    commit(origin, 'two')
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('fetches and starts from the remote branch, so a run sees new commits', async () => {
    expect(await freshBaseRef(clone, 'main')).toBe('origin/main')
    expect(git(clone, 'log', '-1', '--format=%s', 'origin/main')).toBe('two')
  })

  it('starts from the remote branch even when the local one has unpushed commits', async () => {
    commit(clone, 'local')
    expect(await freshBaseRef(clone, 'main')).toBe('origin/main')
  })

  it('uses the local branch when there is no remote', async () => {
    const lone = join(root, 'lone')
    git(root, 'init', '-q', '-b', 'main', lone)
    expect(await freshBaseRef(lone, 'main')).toBe('main')
  })
})
