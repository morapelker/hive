import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { latestDefaultBase } from './fresh-base-ref'

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
const commit = (cwd: string, message: string): void => {
  writeFileSync(join(cwd, `${message}.txt`), message)
  git(cwd, 'add', '.')
  git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', message)
}

describe('latestDefaultBase', () => {
  let root: string
  let origin: string
  let clone: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'hive-base-ref-'))
    origin = join(root, 'origin')
    git(root, 'init', '-q', '-b', 'main', origin)
    commit(origin, 'one')
    clone = join(root, 'clone')
    git(root, 'clone', '-q', origin, clone)
    // A new commit lands on the remote after the clone: the local `main` is now behind.
    commit(origin, 'two')
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('fetches and starts from the remote default branch, so a run sees new commits', async () => {
    expect(await latestDefaultBase(clone, 'main')).toEqual({ branch: 'main', ref: 'origin/main' })
    expect(git(clone, 'log', '-1', '--format=%s', 'origin/main')).toBe('two')
  })

  it('ignores a feature branch checked out in the project folder', async () => {
    git(clone, 'checkout', '-q', '-b', 'vlc-1-feature')
    commit(clone, 'feature')
    expect(await latestDefaultBase(clone, 'vlc-1-feature')).toEqual({
      branch: 'main',
      ref: 'origin/main'
    })
  })

  it('follows a remote whose default branch is not main', async () => {
    git(origin, 'branch', '-q', '-m', 'main', 'develop')
    const other = join(root, 'other')
    git(root, 'clone', '-q', origin, other)
    expect(await latestDefaultBase(other, 'whatever')).toEqual({
      branch: 'develop',
      ref: 'origin/develop'
    })
  })

  it('follows a new remote default branch in a clone that tracks only main', async () => {
    const narrow = join(root, 'narrow')
    git(root, 'clone', '-q', '--single-branch', '--branch', 'main', `file://${origin}`, narrow)
    git(origin, 'checkout', '-q', '-b', 'develop')
    commit(origin, 'dev')
    git(origin, 'symbolic-ref', 'HEAD', 'refs/heads/develop')
    expect(await latestDefaultBase(narrow, 'main')).toEqual({
      branch: 'develop',
      ref: 'origin/develop'
    })
    expect(git(narrow, 'log', '-1', '--format=%s', 'origin/develop')).toBe('dev')
  })

  it('leaves out local unpushed commits', async () => {
    commit(clone, 'local')
    expect((await latestDefaultBase(clone, 'main')).ref).toBe('origin/main')
  })

  it('uses the local main when there is no remote', async () => {
    const lone = join(root, 'lone')
    git(root, 'init', '-q', '-b', 'main', lone)
    commit(lone, 'solo')
    git(lone, 'checkout', '-q', '-b', 'feature')
    expect(await latestDefaultBase(lone, 'feature')).toEqual({ branch: 'main', ref: 'main' })
  })
})
