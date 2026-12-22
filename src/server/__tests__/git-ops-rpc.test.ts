import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Effect } from 'effect'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeDesktopCommandResult, type DesktopCommandRequest } from '@shared/desktop-command'
import { cleanupBranchWatchers } from '../../main/services/branch-watcher'
import { cleanupWorktreeWatchers } from '../../main/services/worktree-watcher'
import { makeLiveGitOpsRpcService } from '../rpc/domains/git-ops'

vi.mock('electron', () => ({
  app: {
    getPath: (name: string): string => {
      if (name === 'home') return '/tmp/hive-test-mock-home'
      return `/tmp/hive-test-mock-${name}`
    },
    getVersion: (): string => '1.1.10',
    quit: (): void => {}
  },
  shell: {
    showItemInFolder: vi.fn()
  }
}))

const originalProcessSend = process.send
const originalProcessOn = process.on
const originalProcessOff = process.off

describe('git ops RPC domain', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    await cleanupWorktreeWatchers()
    await cleanupBranchWatchers()
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
    if (originalProcessSend) process.send = originalProcessSend
    else delete process.send
  })

  const makeTempDir = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'hive-git-ops-rpc-'))
    tempDirs.push(dir)
    return dir
  }

  const git = (cwd: string, args: string[]): void => {
    execFileSync('git', args, { cwd, stdio: 'ignore' })
  }

  it('returns an empty successful status for non-git directories', async () => {
    const dir = makeTempDir()
    const service = makeLiveGitOpsRpcService()

    const result = await Effect.runPromise(service.getFileStatuses(dir))

    expect(result).toEqual({ success: true, files: [] })
  })

  it('returns staged, unstaged, and untracked file statuses from a git worktree', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])

    writeFileSync(join(dir, 'tracked.txt'), 'changed\n')
    writeFileSync(join(dir, 'staged.txt'), 'staged\n')
    git(dir, ['add', 'staged.txt'])
    writeFileSync(join(dir, 'untracked.txt'), 'untracked\n')

    const service = makeLiveGitOpsRpcService()
    const result = await Effect.runPromise(service.getFileStatuses(dir))

    expect(result.success).toBe(true)
    expect(result.files).toEqual(
      expect.arrayContaining([
        {
          path: join(dir, 'tracked.txt'),
          relativePath: 'tracked.txt',
          status: 'M',
          staged: false
        },
        {
          path: join(dir, 'staged.txt'),
          relativePath: 'staged.txt',
          status: 'A',
          staged: true
        },
        {
          path: join(dir, 'untracked.txt'),
          relativePath: 'untracked.txt',
          status: '?',
          staged: false
        }
      ])
    )
  })

  it('returns branch info from a git worktree', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    git(dir, ['branch', '-M', 'main'])

    const service = makeLiveGitOpsRpcService()
    const result = await Effect.runPromise(service.getBranchInfo(dir))

    expect(result).toEqual({
      success: true,
      branch: {
        name: 'main',
        tracking: null,
        ahead: 0,
        behind: 0
      }
    })
  })

  it('stages a file in a git worktree', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    writeFileSync(join(dir, 'tracked.txt'), 'changed\n')

    const service = makeLiveGitOpsRpcService()
    const result = await Effect.runPromise(service.stageFile(dir, 'tracked.txt'))
    const status = await Effect.runPromise(service.getFileStatuses(dir))

    expect(result).toEqual({ success: true })
    expect(status.files).toEqual(
      expect.arrayContaining([
        {
          path: join(dir, 'tracked.txt'),
          relativePath: 'tracked.txt',
          status: 'M',
          staged: true
        }
      ])
    )
  })

  it('stages all changes in a git worktree', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    writeFileSync(join(dir, 'tracked.txt'), 'changed\n')
    writeFileSync(join(dir, 'new.txt'), 'new\n')

    const service = makeLiveGitOpsRpcService()
    const result = await Effect.runPromise(service.stageAll(dir))
    const status = await Effect.runPromise(service.getFileStatuses(dir))

    expect(result).toEqual({ success: true })
    expect(status.files).toEqual(
      expect.arrayContaining([
        {
          path: join(dir, 'tracked.txt'),
          relativePath: 'tracked.txt',
          status: 'M',
          staged: true
        },
        {
          path: join(dir, 'new.txt'),
          relativePath: 'new.txt',
          status: 'A',
          staged: true
        }
      ])
    )
  })

  it('unstages all staged changes in a git worktree', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    writeFileSync(join(dir, 'tracked.txt'), 'changed\n')
    writeFileSync(join(dir, 'new.txt'), 'new\n')
    git(dir, ['add', '-A'])

    const service = makeLiveGitOpsRpcService()
    const result = await Effect.runPromise(service.unstageAll(dir))
    const status = await Effect.runPromise(service.getFileStatuses(dir))

    expect(result).toEqual({ success: true })
    expect(status.files).toEqual(
      expect.arrayContaining([
        {
          path: join(dir, 'tracked.txt'),
          relativePath: 'tracked.txt',
          status: 'M',
          staged: false
        },
        {
          path: join(dir, 'new.txt'),
          relativePath: 'new.txt',
          status: '?',
          staged: false
        }
      ])
    )
  })

  it('stages a single hunk patch in a git worktree', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    writeFileSync(join(dir, 'tracked.txt'), 'changed\n')
    const patch = execFileSync('git', ['diff', '--unified=0', '--', 'tracked.txt'], {
      cwd: dir,
      encoding: 'utf8'
    })

    const service = makeLiveGitOpsRpcService()
    const result = await Effect.runPromise(service.stageHunk(dir, patch))
    const cachedDiff = execFileSync('git', ['diff', '--cached', '--', 'tracked.txt'], {
      cwd: dir,
      encoding: 'utf8'
    })

    expect(result).toEqual({ success: true })
    expect(cachedDiff).toContain('-original')
    expect(cachedDiff).toContain('+changed')
    await expect(Effect.runPromise(service.stageHunk(dir, 'not a patch'))).resolves.toEqual(
      expect.objectContaining({
        success: false,
        error: expect.any(String)
      })
    )
  })

  it('unstages a single hunk patch in a git worktree', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    writeFileSync(join(dir, 'tracked.txt'), 'changed\n')
    git(dir, ['add', 'tracked.txt'])
    const patch = execFileSync('git', ['diff', '--cached', '--unified=0', '--', 'tracked.txt'], {
      cwd: dir,
      encoding: 'utf8'
    })

    const service = makeLiveGitOpsRpcService()
    const result = await Effect.runPromise(service.unstageHunk(dir, patch))
    const cachedDiff = execFileSync('git', ['diff', '--cached', '--', 'tracked.txt'], {
      cwd: dir,
      encoding: 'utf8'
    })
    const worktreeDiff = execFileSync('git', ['diff', '--', 'tracked.txt'], {
      cwd: dir,
      encoding: 'utf8'
    })

    expect(result).toEqual({ success: true })
    expect(cachedDiff).toBe('')
    expect(worktreeDiff).toContain('-original')
    expect(worktreeDiff).toContain('+changed')
    await expect(Effect.runPromise(service.unstageHunk(dir, 'not a patch'))).resolves.toEqual(
      expect.objectContaining({
        success: false,
        error: expect.any(String)
      })
    )
  })

  it('reverts a single hunk patch in a git worktree', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    writeFileSync(join(dir, 'tracked.txt'), 'changed\n')
    const patch = execFileSync('git', ['diff', '--unified=0', '--', 'tracked.txt'], {
      cwd: dir,
      encoding: 'utf8'
    })

    const service = makeLiveGitOpsRpcService()
    const result = await Effect.runPromise(service.revertHunk(dir, patch))
    const content = readFileSync(join(dir, 'tracked.txt'), 'utf8')
    const worktreeDiff = execFileSync('git', ['diff', '--', 'tracked.txt'], {
      cwd: dir,
      encoding: 'utf8'
    })

    expect(result).toEqual({ success: true })
    expect(content).toBe('original\n')
    expect(worktreeDiff).toBe('')
    await expect(Effect.runPromise(service.revertHunk(dir, 'not a patch'))).resolves.toEqual(
      expect.objectContaining({
        success: false,
        error: expect.any(String)
      })
    )
  })

  it('commits staged changes in a git worktree', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])

    const track = vi.fn()
    const service = makeLiveGitOpsRpcService({ track })
    const result = await Effect.runPromise(service.commit(dir, 'initial commit'))
    const head = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: dir,
      encoding: 'utf8'
    }).trim()

    expect(result).toEqual({ success: true, commitHash: head })
    expect(track).toHaveBeenCalledWith('git_commit_made')
  })

  it('returns the legacy commit validation error for an empty commit message', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])

    const service = makeLiveGitOpsRpcService()
    const result = await Effect.runPromise(service.commit(dir, '   '))

    expect(result).toEqual({ success: false, error: 'Commit message is required' })
  })

  it('pushes committed changes to the default remote and current branch', async () => {
    const dir = makeTempDir()
    const remoteDir = makeTempDir()
    git(remoteDir, ['init', '--bare'])
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    git(dir, ['branch', '-M', 'main'])
    git(dir, ['remote', 'add', 'origin', remoteDir])
    const head = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: dir,
      encoding: 'utf8'
    }).trim()

    const track = vi.fn()
    const service = makeLiveGitOpsRpcService({ track })
    const result = await Effect.runPromise(service.push(dir))
    const remoteHead = execFileSync('git', ['rev-parse', 'main'], {
      cwd: remoteDir,
      encoding: 'utf8'
    }).trim()

    expect(result).toEqual({ success: true, pushed: true })
    expect(remoteHead).toBe(head)
    expect(track).toHaveBeenCalledWith('git_push_made')
  })

  it('pulls committed changes from the default remote and current branch', async () => {
    const remoteDir = makeTempDir()
    const seedDir = makeTempDir()
    const dir = makeTempDir()
    git(remoteDir, ['init', '--bare'])
    git(seedDir, ['init'])
    git(seedDir, ['config', 'user.email', 'hive@example.test'])
    git(seedDir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(seedDir, 'tracked.txt'), 'original\n')
    git(seedDir, ['add', 'tracked.txt'])
    git(seedDir, ['commit', '-m', 'initial'])
    git(seedDir, ['branch', '-M', 'main'])
    git(seedDir, ['remote', 'add', 'origin', remoteDir])
    git(seedDir, ['push', '-u', 'origin', 'main'])
    git(remoteDir, ['symbolic-ref', 'HEAD', 'refs/heads/main'])
    rmSync(dir, { recursive: true, force: true })
    execFileSync('git', ['clone', remoteDir, dir], { stdio: 'ignore' })

    writeFileSync(join(seedDir, 'tracked.txt'), 'updated\n')
    git(seedDir, ['add', 'tracked.txt'])
    git(seedDir, ['commit', '-m', 'update tracked'])
    git(seedDir, ['push', 'origin', 'main'])

    const service = makeLiveGitOpsRpcService()
    const result = await Effect.runPromise(service.pull(dir))

    expect(result).toMatchObject({ success: true, updated: true })
    expect(readFileSync(join(dir, 'tracked.txt'), 'utf8')).toBe('updated\n')
  })

  // Each test builds a remote, a seed and a clone and pulls: room for a busy machine.
  describe('what a pull reports of what it brought in', { timeout: 30_000 }, () => {
    const savedEnv = {
      GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
      GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM
    }

    // The developer's own gitconfig must not decide between merge and rebase here.
    beforeEach(() => {
      const emptyConfig = join(makeTempDir(), 'gitconfig')
      writeFileSync(emptyConfig, '')
      process.env.GIT_CONFIG_GLOBAL = emptyConfig
      process.env.GIT_CONFIG_NOSYSTEM = '1'
    })

    afterEach(() => {
      for (const [name, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    })

    const revParse = (cwd: string, ref: string): string =>
      execFileSync('git', ['rev-parse', ref], { cwd, encoding: 'utf8' }).trim()

    const identify = (cwd: string): void => {
      git(cwd, ['config', 'user.email', 'hive@example.test'])
      git(cwd, ['config', 'user.name', 'Hive Test'])
    }

    const commitAll = (cwd: string, message: string): void => {
      git(cwd, ['add', '-A'])
      git(cwd, ['commit', '-m', message])
    }

    /** A seed that pushes to a bare remote, and a clone of that remote level with it. */
    const seedAndClone = (): { seedDir: string; dir: string } => {
      const remoteDir = makeTempDir()
      const seedDir = makeTempDir()
      const dir = makeTempDir()
      git(remoteDir, ['init', '--bare'])
      git(seedDir, ['init'])
      identify(seedDir)
      writeFileSync(join(seedDir, 'kept.txt'), 'one\ntwo\nthree\n')
      writeFileSync(join(seedDir, 'doomed.txt'), 'gone soon\n')
      commitAll(seedDir, 'initial')
      git(seedDir, ['branch', '-M', 'main'])
      git(seedDir, ['remote', 'add', 'origin', remoteDir])
      git(seedDir, ['push', '-u', 'origin', 'main'])
      git(remoteDir, ['symbolic-ref', 'HEAD', 'refs/heads/main'])
      rmSync(dir, { recursive: true, force: true })
      execFileSync('git', ['clone', remoteDir, dir], { stdio: 'ignore' })
      identify(dir)
      return { seedDir, dir }
    }

    /** Two commits on origin: a file changed, one added in a folder, one deleted, one binary. */
    const pushTwoCommits = (seedDir: string): void => {
      writeFileSync(join(seedDir, 'kept.txt'), 'one\nTWO\nthree\nfour\n')
      commitAll(seedDir, 'change kept')
      mkdirSync(join(seedDir, 'src'))
      writeFileSync(join(seedDir, 'src', 'new file.ts'), 'export const a = 1\nexport const b = 2\n')
      rmSync(join(seedDir, 'doomed.txt'))
      writeFileSync(join(seedDir, 'logo.bin'), Buffer.from([0, 1, 2, 0, 255, 254, 0, 3]))
      commitAll(seedDir, 'add, delete, binary')
      git(seedDir, ['push', 'origin', 'main'])
    }

    const pulledFiles = [
      { path: 'doomed.txt', status: 'D', additions: 0, deletions: 1, binary: false },
      { path: 'kept.txt', status: 'M', additions: 2, deletions: 1, binary: false },
      { path: 'logo.bin', status: 'A', additions: 0, deletions: 0, binary: true },
      { path: 'src/new file.ts', status: 'A', additions: 2, deletions: 0, binary: false }
    ]

    it('lists the commits and files of a fast-forward, with exact line counts', async () => {
      const { seedDir, dir } = seedAndClone()
      const before = revParse(dir, 'HEAD')
      pushTwoCommits(seedDir)

      const result = await Effect.runPromise(makeLiveGitOpsRpcService().pull(dir))

      expect(result).toEqual({
        success: true,
        updated: true,
        summary: {
          from: before,
          to: revParse(seedDir, 'HEAD'),
          commits: 2,
          fileCount: 4,
          insertions: 4,
          deletions: 2,
          files: pulledFiles
        }
      })
    })

    it('reports nothing when the branch was already up to date', async () => {
      const { dir } = seedAndClone()

      const result = await Effect.runPromise(makeLiveGitOpsRpcService().pull(dir))

      expect(result).toEqual({ success: true, updated: false })
    })

    it('leaves the local commit and the merge commit out of a pull that merges', async () => {
      const { seedDir, dir } = seedAndClone()
      git(dir, ['config', 'pull.rebase', 'false'])
      writeFileSync(join(dir, 'local.txt'), 'my own work\n')
      commitAll(dir, 'local work')
      const before = revParse(dir, 'HEAD')
      pushTwoCommits(seedDir)

      const result = await Effect.runPromise(makeLiveGitOpsRpcService().pull(dir))

      // HEAD is now a merge commit, two commits past origin's own
      expect(revParse(dir, 'HEAD')).not.toBe(revParse(seedDir, 'HEAD'))
      expect(result.summary).toMatchObject({
        from: before,
        to: revParse(dir, 'HEAD'),
        commits: 2,
        fileCount: 4,
        files: pulledFiles
      })
      expect(result.summary?.files.map((f) => f.path)).not.toContain('local.txt')
    })

    it('reports a pull that rebases, of which git itself prints no file list', async () => {
      const { seedDir, dir } = seedAndClone()
      git(dir, ['config', 'pull.rebase', 'true'])
      writeFileSync(join(dir, 'local.txt'), 'my own work\n')
      commitAll(dir, 'local work')
      const before = revParse(dir, 'HEAD')
      pushTwoCommits(seedDir)

      const result = await Effect.runPromise(makeLiveGitOpsRpcService().pull(dir))

      expect(result.success).toBe(true)
      expect(result.updated).toBe(true)
      expect(result.summary).toMatchObject({
        from: before,
        commits: 2,
        fileCount: 4,
        insertions: 4,
        deletions: 2,
        files: pulledFiles
      })
    })
  })

  // Each test builds a remote, a seed and a clone and pulls twice: room for a busy machine.
  describe('pull on a repository with no pull strategy', { timeout: 30_000 }, () => {
    const savedEnv = {
      GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
      GIT_CONFIG_NOSYSTEM: process.env.GIT_CONFIG_NOSYSTEM
    }

    // The developer's own gitconfig may already hold a pull.rebase: these repositories must
    // see none, as a fresh machine's would.
    beforeEach(() => {
      const emptyConfig = join(makeTempDir(), 'gitconfig')
      writeFileSync(emptyConfig, '')
      process.env.GIT_CONFIG_GLOBAL = emptyConfig
      process.env.GIT_CONFIG_NOSYSTEM = '1'
    })

    afterEach(() => {
      for (const [name, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
    })

    const configOf = (cwd: string, name: string): string => {
      try {
        return execFileSync('git', ['config', '--get', name], { cwd, encoding: 'utf8' }).trim()
      } catch {
        return ''
      }
    }

    const commitFile = (cwd: string, file: string, content: string): void => {
      writeFileSync(join(cwd, file), content)
      git(cwd, ['add', file])
      git(cwd, ['commit', '-m', `${file}: ${content.trim()}`])
    }

    /** A clone whose main and origin/main each hold a commit the other lacks, in different files. */
    const divergedClone = (): string => {
      const remoteDir = makeTempDir()
      const seedDir = makeTempDir()
      const dir = makeTempDir()
      git(remoteDir, ['init', '--bare'])
      git(seedDir, ['init'])
      git(seedDir, ['config', 'user.email', 'hive@example.test'])
      git(seedDir, ['config', 'user.name', 'Hive Test'])
      commitFile(seedDir, 'tracked.txt', 'original\n')
      git(seedDir, ['branch', '-M', 'main'])
      git(seedDir, ['remote', 'add', 'origin', remoteDir])
      git(seedDir, ['push', '-u', 'origin', 'main'])
      git(remoteDir, ['symbolic-ref', 'HEAD', 'refs/heads/main'])
      rmSync(dir, { recursive: true, force: true })
      execFileSync('git', ['clone', remoteDir, dir], { stdio: 'ignore' })
      git(dir, ['config', 'user.email', 'hive@example.test'])
      git(dir, ['config', 'user.name', 'Hive Test'])
      commitFile(seedDir, 'tracked.txt', 'updated on origin\n')
      git(seedDir, ['push', 'origin', 'main'])
      commitFile(dir, 'local.txt', 'local work\n')
      return dir
    }

    it('reports the refusal as a missing pull strategy and leaves the config alone', async () => {
      const dir = divergedClone()

      const result = await Effect.runPromise(makeLiveGitOpsRpcService().pull(dir))

      expect(result).toEqual({
        success: false,
        needsPullStrategy: true,
        error: expect.stringMatching(/need to specify how to reconcile divergent branches/i)
      })
      expect(configOf(dir, 'pull.rebase')).toBe('')
      expect(readFileSync(join(dir, 'tracked.txt'), 'utf8')).toBe('original\n')
    })

    it('asked to, sets pull.rebase false and pulls again', async () => {
      const dir = divergedClone()

      const result = await Effect.runPromise(
        makeLiveGitOpsRpcService().pull(dir, undefined, undefined, undefined, true)
      )

      expect(result).toMatchObject({ success: true, updated: true })
      expect(result.summary?.files.map((f) => f.path)).toEqual(['tracked.txt'])
      expect(configOf(dir, 'pull.rebase')).toBe('false')
      expect(readFileSync(join(dir, 'tracked.txt'), 'utf8')).toBe('updated on origin\n')
      expect(readFileSync(join(dir, 'local.txt'), 'utf8')).toBe('local work\n')

      // Set once, the next pull needs no help.
      const again = await Effect.runPromise(makeLiveGitOpsRpcService().pull(dir))
      expect(again).toEqual({ success: true, updated: false })
    })

    it('asked to, still leaves the config alone when the pull needs nothing', async () => {
      const dir = divergedClone()
      git(dir, ['reset', '--hard', 'HEAD~1'])

      const result = await Effect.runPromise(
        makeLiveGitOpsRpcService().pull(dir, undefined, undefined, undefined, true)
      )

      expect(result).toMatchObject({ success: true, updated: true })
      expect(configOf(dir, 'pull.rebase')).toBe('')
    })

    it('does not take another failure for a missing pull strategy', async () => {
      const dir = divergedClone()

      const result = await Effect.runPromise(
        makeLiveGitOpsRpcService().pull(dir, 'origin', 'no-such-branch', undefined, true)
      )

      expect(result.success).toBe(false)
      expect(result.needsPullStrategy).toBeUndefined()
      expect(configOf(dir, 'pull.rebase')).toBe('')
    })
  })

  describe('syncBranchWithOrigin', () => {
    const revParse = (cwd: string, ref: string): string =>
      execFileSync('git', ['rev-parse', ref], { cwd, encoding: 'utf8' }).trim()

    const commit = (cwd: string, content: string): void => {
      writeFileSync(join(cwd, 'tracked.txt'), content)
      git(cwd, ['add', 'tracked.txt'])
      git(cwd, ['commit', '-m', content.trim()])
    }

    /** A clone of a repo whose origin/main is one commit ahead of the clone's local main. */
    const cloneBehindOrigin = (): { dir: string; seedDir: string; originHead: string } => {
      const remoteDir = makeTempDir()
      const seedDir = makeTempDir()
      const dir = makeTempDir()
      git(remoteDir, ['init', '--bare'])
      git(seedDir, ['init'])
      git(seedDir, ['config', 'user.email', 'hive@example.test'])
      git(seedDir, ['config', 'user.name', 'Hive Test'])
      commit(seedDir, 'original\n')
      git(seedDir, ['branch', '-M', 'main'])
      git(seedDir, ['remote', 'add', 'origin', remoteDir])
      git(seedDir, ['push', '-u', 'origin', 'main'])
      git(remoteDir, ['symbolic-ref', 'HEAD', 'refs/heads/main'])
      rmSync(dir, { recursive: true, force: true })
      execFileSync('git', ['clone', remoteDir, dir], { stdio: 'ignore' })
      git(dir, ['config', 'user.email', 'hive@example.test'])
      git(dir, ['config', 'user.name', 'Hive Test'])
      commit(seedDir, 'merged on origin\n')
      git(seedDir, ['push', 'origin', 'main'])
      return { dir, seedDir, originHead: revParse(seedDir, 'HEAD') }
    }

    it('pulls the branch where it is checked out, not in the worktree the call came from', async () => {
      const { dir, originHead } = cloneBehindOrigin()
      const featureDir = join(makeTempDir(), 'feature')
      git(dir, ['worktree', 'add', '-b', 'feature', featureDir])
      const featureHead = revParse(featureDir, 'HEAD')

      const result = await Effect.runPromise(
        makeLiveGitOpsRpcService().syncBranchWithOrigin(featureDir, 'main')
      )

      expect(result).toEqual({ success: true, updated: true })
      expect(revParse(dir, 'main')).toBe(originHead)
      expect(readFileSync(join(dir, 'tracked.txt'), 'utf8')).toBe('merged on origin\n')
      // A plain `git pull origin main` from here would have merged main into feature
      expect(revParse(featureDir, 'HEAD')).toBe(featureHead)
    })

    it('fast-forwards a branch that is checked out nowhere', async () => {
      const { dir, originHead } = cloneBehindOrigin()
      git(dir, ['checkout', '-b', 'feature'])
      const featureHead = revParse(dir, 'HEAD')

      const result = await Effect.runPromise(
        makeLiveGitOpsRpcService().syncBranchWithOrigin(dir, 'main')
      )

      expect(result).toEqual({ success: true, updated: true })
      expect(revParse(dir, 'main')).toBe(originHead)
      expect(revParse(dir, 'HEAD')).toBe(featureHead)
    })

    it('reports a local branch that is already level as not updated', async () => {
      const { dir } = cloneBehindOrigin()
      git(dir, ['pull', 'origin', 'main'])

      const result = await Effect.runPromise(
        makeLiveGitOpsRpcService().syncBranchWithOrigin(dir, 'main')
      )

      expect(result).toEqual({ success: true, updated: false })
    })

    it('keeps local commits on a branch ahead of origin', async () => {
      const { dir } = cloneBehindOrigin()
      git(dir, ['pull', 'origin', 'main'])
      commit(dir, 'merged locally, not pushed\n')
      const localHead = revParse(dir, 'HEAD')

      const result = await Effect.runPromise(
        makeLiveGitOpsRpcService().syncBranchWithOrigin(dir, 'main')
      )

      expect(result).toEqual({ success: true, updated: false })
      expect(revParse(dir, 'main')).toBe(localHead)
    })

    it('reports a diverged branch and leaves it as it was, with no merge in progress', async () => {
      const { dir } = cloneBehindOrigin()
      commit(dir, 'merged locally, not pushed\n')
      const localHead = revParse(dir, 'HEAD')

      const result = await Effect.runPromise(
        makeLiveGitOpsRpcService().syncBranchWithOrigin(dir, 'main')
      )

      expect(result).toEqual({
        success: false,
        updated: false,
        error: expect.stringMatching(/not possible to fast-forward/i)
      })
      expect(revParse(dir, 'main')).toBe(localHead)
      expect(existsSync(join(dir, '.git', 'MERGE_HEAD'))).toBe(false)
      expect(readFileSync(join(dir, 'tracked.txt'), 'utf8')).toBe('merged locally, not pushed\n')
    })

    it.each([
      ['merge.autoStash', [['merge.autoStash', 'true']]],
      [
        'pull.rebase with rebase.autoStash',
        [
          ['pull.rebase', 'true'],
          ['rebase.autoStash', 'true']
        ]
      ]
    ])(
      'with %s, leaves edits that overlap the incoming commits alone instead of stashing them into conflict markers',
      async (_name, config) => {
        const { dir } = cloneBehindOrigin()
        for (const [key, value] of config) git(dir, ['config', key, value])
        writeFileSync(join(dir, 'tracked.txt'), 'edited, not committed\n')
        const localHead = revParse(dir, 'HEAD')

        const result = await Effect.runPromise(
          makeLiveGitOpsRpcService().syncBranchWithOrigin(dir, 'main')
        )

        expect(result).toEqual({
          success: false,
          updated: false,
          error: expect.stringMatching(/would be overwritten/i)
        })
        expect(revParse(dir, 'main')).toBe(localHead)
        expect(readFileSync(join(dir, 'tracked.txt'), 'utf8')).toBe('edited, not committed\n')
        const statusOf = (args: string[]): string =>
          execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
        expect(statusOf(['status', '--porcelain'])).toBe('M tracked.txt')
        expect(statusOf(['stash', 'list'])).toBe('')
      }
    )

    it('with pull.rebase, still fast-forwards past edits the incoming commits do not touch', async () => {
      const { dir, originHead } = cloneBehindOrigin()
      git(dir, ['config', 'pull.rebase', 'true'])
      writeFileSync(join(dir, 'other.txt'), 'seed\n')
      git(dir, ['add', 'other.txt'])
      git(dir, ['commit', '-m', 'other file'])
      git(dir, ['push', 'origin', 'HEAD:side'])
      git(dir, ['reset', '--hard', 'HEAD~1'])
      writeFileSync(join(dir, 'untouched.txt'), 'edited, not committed\n')
      git(dir, ['add', 'untouched.txt'])

      const result = await Effect.runPromise(
        makeLiveGitOpsRpcService().syncBranchWithOrigin(dir, 'main')
      )

      expect(result).toEqual({ success: true, updated: true })
      expect(revParse(dir, 'main')).toBe(originHead)
      expect(readFileSync(join(dir, 'untouched.txt'), 'utf8')).toBe('edited, not committed\n')
    })

    it('does nothing without an origin', async () => {
      const dir = makeTempDir()
      git(dir, ['init'])
      git(dir, ['config', 'user.email', 'hive@example.test'])
      git(dir, ['config', 'user.name', 'Hive Test'])
      commit(dir, 'original\n')
      git(dir, ['branch', '-M', 'main'])

      const result = await Effect.runPromise(
        makeLiveGitOpsRpcService().syncBranchWithOrigin(dir, 'main')
      )

      expect(result).toEqual({ success: true, updated: false })
    })
  })

  it('merges a branch into the current git worktree branch', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    git(dir, ['branch', '-M', 'main'])
    git(dir, ['checkout', '-b', 'feature'])
    writeFileSync(join(dir, 'feature.txt'), 'feature\n')
    git(dir, ['add', 'feature.txt'])
    git(dir, ['commit', '-m', 'add feature'])
    git(dir, ['checkout', 'main'])

    const service = makeLiveGitOpsRpcService()
    const result = await Effect.runPromise(service.merge(dir, 'feature'))

    expect(result).toEqual({ success: true })
    expect(readFileSync(join(dir, 'feature.txt'), 'utf8')).toBe('feature\n')
  })

  it('aborts an in-progress merge in a git worktree', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'conflict.txt'), 'original\n')
    git(dir, ['add', 'conflict.txt'])
    git(dir, ['commit', '-m', 'initial'])
    git(dir, ['branch', '-M', 'main'])
    git(dir, ['checkout', '-b', 'feature'])
    writeFileSync(join(dir, 'conflict.txt'), 'feature\n')
    git(dir, ['add', 'conflict.txt'])
    git(dir, ['commit', '-m', 'feature change'])
    git(dir, ['checkout', 'main'])
    writeFileSync(join(dir, 'conflict.txt'), 'main\n')
    git(dir, ['add', 'conflict.txt'])
    git(dir, ['commit', '-m', 'main change'])

    try {
      execFileSync('git', ['merge', 'feature'], { cwd: dir, stdio: 'ignore' })
    } catch {
      // Expected: the branches modify the same line and leave an in-progress merge.
    }
    expect(existsSync(join(dir, '.git', 'MERGE_HEAD'))).toBe(true)

    const service = makeLiveGitOpsRpcService()
    const result = await Effect.runPromise(service.mergeAbort(dir))

    expect(result).toEqual({ success: true })
    expect(existsSync(join(dir, '.git', 'MERGE_HEAD'))).toBe(false)
    expect(readFileSync(join(dir, 'conflict.txt'), 'utf8')).toBe('main\n')
  })

  it('detects uncommitted changes in a git worktree', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])

    const service = makeLiveGitOpsRpcService()
    await expect(Effect.runPromise(service.hasUncommittedChanges(dir))).resolves.toBe(false)

    writeFileSync(join(dir, 'tracked.txt'), 'changed\n')

    await expect(Effect.runPromise(service.hasUncommittedChanges(dir))).resolves.toBe(true)
    await expect(
      Effect.runPromise(service.hasUncommittedChanges(join(dir, 'missing')))
    ).resolves.toBe(false)
  })

  it('returns branch diff short stats for commits ahead of a base branch', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    git(dir, ['branch', '-M', 'main'])
    git(dir, ['checkout', '-b', 'feature'])
    writeFileSync(join(dir, 'feature.txt'), 'feature\n')
    git(dir, ['add', 'feature.txt'])
    git(dir, ['commit', '-m', 'add feature'])

    const service = makeLiveGitOpsRpcService()
    const result = await Effect.runPromise(service.branchDiffShortStat(dir, 'main'))

    expect(result).toEqual({
      success: true,
      filesChanged: 1,
      insertions: 1,
      deletions: 0,
      commitsAhead: 1,
      contentMerged: false
    })
  })

  it('reports a squash-merged branch as content-merged, its commits still counted', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    git(dir, ['branch', '-M', 'main'])
    git(dir, ['checkout', '-b', 'feature'])
    writeFileSync(join(dir, 'feature.txt'), 'feature\n')
    git(dir, ['add', 'feature.txt'])
    git(dir, ['commit', '-m', 'add feature'])
    writeFileSync(join(dir, 'tracked.txt'), 'changed\n')
    git(dir, ['commit', '-am', 'change tracked'])
    git(dir, ['checkout', 'main'])
    git(dir, ['merge', '--squash', 'feature'])
    git(dir, ['commit', '-m', 'feature (#1)'])
    writeFileSync(join(dir, 'later.txt'), 'later\n')
    git(dir, ['add', 'later.txt'])
    git(dir, ['commit', '-m', 'main moves on'])
    git(dir, ['checkout', 'feature'])

    const service = makeLiveGitOpsRpcService()

    await expect(Effect.runPromise(service.branchDiffShortStat(dir, 'main'))).resolves.toEqual({
      success: true,
      filesChanged: 2,
      insertions: 2,
      deletions: 1,
      commitsAhead: 2,
      contentMerged: true
    })

    // One more commit on the branch: there is something to merge again
    writeFileSync(join(dir, 'extra.txt'), 'extra\n')
    git(dir, ['add', 'extra.txt'])
    git(dir, ['commit', '-m', 'one more thing'])

    await expect(
      Effect.runPromise(service.branchDiffShortStat(dir, 'main'))
    ).resolves.toMatchObject({ success: true, commitsAhead: 3, contentMerged: false })
  })

  it('returns tracked and untracked file diffs from a git worktree', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])

    writeFileSync(join(dir, 'tracked.txt'), 'changed\n')
    writeFileSync(join(dir, 'new.txt'), 'created\n')

    const service = makeLiveGitOpsRpcService()

    const tracked = await Effect.runPromise(service.getDiff(dir, 'tracked.txt', false, false, 1))
    expect(tracked).toEqual(
      expect.objectContaining({
        success: true,
        fileName: 'tracked.txt'
      })
    )
    expect(tracked.diff).toContain('diff --git a/tracked.txt b/tracked.txt')
    expect(tracked.diff).toContain('-original')
    expect(tracked.diff).toContain('+changed')

    const untracked = await Effect.runPromise(service.getDiff(dir, 'new.txt', false, true))
    expect(untracked).toEqual(
      expect.objectContaining({
        success: true,
        fileName: 'new.txt'
      })
    )
    expect(untracked.diff).toContain('new file mode 100644')
    expect(untracked.diff).toContain('+++ b/new.txt')
    expect(untracked.diff).toContain('+created')
  })

  it('lists local and remote branches with checkout status', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    git(dir, ['branch', '-M', 'main'])
    git(dir, ['branch', 'feature'])
    git(dir, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])

    const service = makeLiveGitOpsRpcService()
    const result = await Effect.runPromise(service.listBranchesWithStatus(dir))

    expect(result).toEqual({
      success: true,
      branches: expect.arrayContaining([
        {
          name: 'main',
          isRemote: false,
          isCheckedOut: true,
          worktreePath: dir
        },
        {
          name: 'feature',
          isRemote: false,
          isCheckedOut: false,
          worktreePath: undefined
        },
        {
          name: 'origin/main',
          isRemote: true,
          isCheckedOut: false,
          worktreePath: undefined
        }
      ])
    })
  })

  it('reads file content from a worktree path', async () => {
    const dir = makeTempDir()
    writeFileSync(join(dir, 'plain.txt'), 'hello\n')

    const service = makeLiveGitOpsRpcService()
    const result = await Effect.runPromise(service.getFileContent(dir, 'plain.txt'))

    expect(result).toEqual({
      success: true,
      content: 'hello\n'
    })
    await expect(Effect.runPromise(service.getFileContent(dir, 'missing.txt'))).resolves.toEqual(
      expect.objectContaining({
        success: false,
        content: null,
        error: expect.any(String)
      })
    )
  })

  it('reads file content from a git ref', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'committed\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    writeFileSync(join(dir, 'tracked.txt'), 'indexed\n')
    git(dir, ['add', 'tracked.txt'])
    writeFileSync(join(dir, 'tracked.txt'), 'working\n')

    const service = makeLiveGitOpsRpcService()

    await expect(
      Effect.runPromise(service.getRefContent(dir, 'HEAD', 'tracked.txt'))
    ).resolves.toEqual({
      success: true,
      content: 'committed\n'
    })
    await expect(Effect.runPromise(service.getRefContent(dir, '', 'tracked.txt'))).resolves.toEqual(
      {
        success: true,
        content: 'indexed\n'
      }
    )
    await expect(
      Effect.runPromise(service.getRefContent(dir, 'HEAD', 'missing.txt'))
    ).resolves.toEqual(
      expect.objectContaining({
        success: false,
        error: expect.any(String)
      })
    )
  })

  it('reads file content from a branch merge base', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'base\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    git(dir, ['branch', '-M', 'main'])
    git(dir, ['checkout', '-b', 'feature'])
    writeFileSync(join(dir, 'tracked.txt'), 'feature\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'feature changes'])

    const service = makeLiveGitOpsRpcService()

    await expect(
      Effect.runPromise(service.getBranchBaseContent(dir, 'main', 'tracked.txt'))
    ).resolves.toEqual({
      success: true,
      content: 'base\n'
    })
    await expect(
      Effect.runPromise(service.getBranchBaseContent(dir, '-bad', 'tracked.txt'))
    ).resolves.toEqual({
      success: false,
      error: 'Invalid branch name'
    })
  })

  it('reads file content as base64 from a branch merge base', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'image.png'), Buffer.from('base-binary'))
    git(dir, ['add', 'image.png'])
    git(dir, ['commit', '-m', 'initial'])
    git(dir, ['branch', '-M', 'main'])
    git(dir, ['checkout', '-b', 'feature'])
    writeFileSync(join(dir, 'image.png'), Buffer.from('feature-binary'))
    git(dir, ['add', 'image.png'])
    git(dir, ['commit', '-m', 'feature changes'])

    const service = makeLiveGitOpsRpcService()

    await expect(
      Effect.runPromise(service.getBranchBaseContentBase64(dir, 'main', 'image.png'))
    ).resolves.toEqual({
      success: true,
      data: Buffer.from('base-binary').toString('base64'),
      mimeType: 'image/png'
    })
    await expect(
      Effect.runPromise(service.getBranchBaseContentBase64(dir, '-bad', 'image.png'))
    ).resolves.toEqual({
      success: false,
      error: 'Invalid branch name'
    })
  })

  it('reads file content as base64 from a git ref', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'image.png'), Buffer.from('committed-binary'))
    git(dir, ['add', 'image.png'])
    git(dir, ['commit', '-m', 'initial'])
    writeFileSync(join(dir, 'image.png'), Buffer.from('indexed-binary'))
    git(dir, ['add', 'image.png'])
    writeFileSync(join(dir, 'image.png'), Buffer.from('working-binary'))

    const service = makeLiveGitOpsRpcService()

    await expect(
      Effect.runPromise(service.getRefContentBase64(dir, 'HEAD', 'image.png'))
    ).resolves.toEqual({
      success: true,
      data: Buffer.from('committed-binary').toString('base64'),
      mimeType: 'image/png'
    })
    await expect(
      Effect.runPromise(service.getRefContentBase64(dir, '', 'image.png'))
    ).resolves.toEqual({
      success: true,
      data: Buffer.from('indexed-binary').toString('base64'),
      mimeType: 'image/png'
    })
    await expect(
      Effect.runPromise(service.getRefContentBase64(dir, 'HEAD', 'missing.png'))
    ).resolves.toEqual(
      expect.objectContaining({
        success: false,
        error: expect.any(String)
      })
    )
  })

  it('reads file content as base64 from a worktree path', async () => {
    const dir = makeTempDir()
    writeFileSync(join(dir, 'image.png'), Buffer.from('hello'))

    const service = makeLiveGitOpsRpcService()
    const result = await Effect.runPromise(service.getFileContentBase64(dir, 'image.png'))

    expect(result).toEqual({
      success: true,
      data: 'aGVsbG8=',
      mimeType: 'image/png'
    })
    await expect(
      Effect.runPromise(service.getFileContentBase64(dir, 'missing.png'))
    ).resolves.toEqual(
      expect.objectContaining({
        success: false,
        error: 'File does not exist'
      })
    )
  })

  it('returns the configured remote URL for a git worktree', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['remote', 'add', 'origin', 'https://github.com/example/hive.git'])

    const service = makeLiveGitOpsRpcService()

    await expect(Effect.runPromise(service.getRemoteUrl(dir))).resolves.toEqual({
      success: true,
      url: 'https://github.com/example/hive.git',
      remote: 'origin'
    })
    await expect(Effect.runPromise(service.getRemoteUrl(dir, 'upstream'))).resolves.toEqual({
      success: true,
      url: null,
      remote: null
    })
  })

  it('lists the commits only a detached worktree can reach', async () => {
    const dir = makeTempDir()
    git(dir, ['init', '-b', 'main'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'one\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    const detached = join(makeTempDir(), 'detached')
    git(dir, ['worktree', 'add', '--detach', detached])

    const service = makeLiveGitOpsRpcService()

    // Freshly detached at main's tip: everything is still on a branch.
    await expect(Effect.runPromise(service.getUnreachableCommits(detached))).resolves.toEqual({
      success: true,
      count: 0,
      commits: []
    })

    for (const subject of ['first stray commit', 'second stray commit']) {
      writeFileSync(join(detached, 'tracked.txt'), `${subject}\n`)
      git(detached, ['commit', '-am', subject])
    }

    await expect(Effect.runPromise(service.getUnreachableCommits(detached))).resolves.toEqual({
      success: true,
      count: 2,
      commits: [
        { hash: expect.stringMatching(/^[0-9a-f]{7,}$/), subject: 'second stray commit' },
        { hash: expect.stringMatching(/^[0-9a-f]{7,}$/), subject: 'first stray commit' }
      ]
    })
    // The same commits are safe once a branch points at them.
    git(detached, ['branch', 'rescued'])
    await expect(Effect.runPromise(service.getUnreachableCommits(detached))).resolves.toMatchObject(
      { success: true, count: 0 }
    )
    // A worktree on a branch never has any.
    await expect(Effect.runPromise(service.getUnreachableCommits(dir))).resolves.toMatchObject({
      success: true,
      count: 0
    })
  })

  it('reports a failed unreachable-commit check instead of throwing', async () => {
    const service = makeLiveGitOpsRpcService()

    await expect(
      Effect.runPromise(service.getUnreachableCommits(join(makeTempDir(), 'missing')))
    ).resolves.toMatchObject({ success: false, error: expect.any(String) })
  })

  it('returns diff stats for staged, unstaged, and untracked files', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'one\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    writeFileSync(join(dir, 'tracked.txt'), 'one\ntwo\n')
    git(dir, ['add', 'tracked.txt'])
    writeFileSync(join(dir, 'tracked.txt'), 'one\ntwo\nthree\n')
    writeFileSync(join(dir, 'untracked.txt'), 'alpha\nbeta')

    const service = makeLiveGitOpsRpcService()
    const result = await Effect.runPromise(service.getDiffStat(dir))

    expect(result).toEqual({
      success: true,
      files: expect.arrayContaining([
        { path: 'tracked.txt', additions: 2, deletions: 0, binary: false },
        { path: 'untracked.txt', additions: 2, deletions: 0, binary: false }
      ])
    })
  })

  it('returns merge-base branch diff files for a git worktree', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    git(dir, ['branch', '-M', 'main'])
    git(dir, ['checkout', '-b', 'feature'])
    writeFileSync(join(dir, 'tracked.txt'), 'changed\n')
    writeFileSync(join(dir, 'new.txt'), 'created\n')
    git(dir, ['add', 'tracked.txt', 'new.txt'])
    git(dir, ['commit', '-m', 'feature changes'])

    const service = makeLiveGitOpsRpcService()

    await expect(Effect.runPromise(service.getBranchDiffFiles(dir, 'main'))).resolves.toEqual({
      success: true,
      files: expect.arrayContaining([
        {
          relativePath: 'tracked.txt',
          status: 'M',
          additions: 1,
          deletions: 1,
          binary: false
        },
        {
          relativePath: 'new.txt',
          status: 'A',
          additions: 1,
          deletions: 0,
          binary: false
        }
      ])
    })
    await expect(Effect.runPromise(service.getBranchDiffFiles(dir, '-bad'))).resolves.toEqual({
      success: false,
      error: 'Invalid branch name'
    })
  })

  it('returns a merge-base branch file diff for a git worktree', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    git(dir, ['branch', '-M', 'main'])
    git(dir, ['checkout', '-b', 'feature'])
    writeFileSync(join(dir, 'tracked.txt'), 'changed\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'feature changes'])

    const service = makeLiveGitOpsRpcService()
    const result = await Effect.runPromise(service.getBranchFileDiff(dir, 'main', 'tracked.txt'))

    expect(result).toEqual(
      expect.objectContaining({
        success: true
      })
    )
    expect(result.diff).toContain('diff --git a/tracked.txt b/tracked.txt')
    expect(result.diff).toContain('-original')
    expect(result.diff).toContain('+changed')
    await expect(
      Effect.runPromise(service.getBranchFileDiff(dir, '-bad', 'tracked.txt'))
    ).resolves.toEqual({
      success: false,
      error: 'Invalid branch name'
    })
  })

  it('returns commit and diff summaries for a branch range', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    git(dir, ['branch', '-M', 'main'])
    git(dir, ['checkout', '-b', 'feature'])
    writeFileSync(join(dir, 'tracked.txt'), 'changed\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'feature changes'])

    const service = makeLiveGitOpsRpcService()
    const result = await Effect.runPromise(service.getRangeDiff(dir, 'main'))

    expect(result.commitSummary).toContain('feature changes')
    expect(result.diffSummary).toContain('tracked.txt')
    expect(result.diffPatch).toContain('diff --git a/tracked.txt b/tracked.txt')
    expect(result.diffPatch).toContain('-original')
    expect(result.diffPatch).toContain('+changed')
    expect(result.commitCount).toBe(1)
    await expect(Effect.runPromise(service.getRangeDiff(dir, '-bad'))).resolves.toEqual({
      commitSummary: '',
      diffSummary: '',
      diffPatch: '',
      commitCount: 0
    })
  })

  it('reports whether the current branch needs to be pushed', async () => {
    const remoteDir = makeTempDir()
    git(remoteDir, ['init', '--bare'])

    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    git(dir, ['branch', '-M', 'main'])
    git(dir, ['remote', 'add', 'origin', remoteDir])
    git(dir, ['push', '-u', 'origin', 'main'])

    const service = makeLiveGitOpsRpcService()
    await expect(Effect.runPromise(service.needsPush(dir))).resolves.toBe(false)

    writeFileSync(join(dir, 'tracked.txt'), 'changed\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'local changes'])

    await expect(Effect.runPromise(service.needsPush(dir))).resolves.toBe(true)
  })

  it('treats missing upstream push state as needing a push', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])

    const service = makeLiveGitOpsRpcService()

    await expect(Effect.runPromise(service.needsPush(dir))).resolves.toBe(true)
  })

  it('creates a pull request using the GitHub CLI and a temporary body file', async () => {
    const calls: Array<{ file: string; args: ReadonlyArray<string>; cwd: string }> = []
    let bodyFileContent = ''
    const runCommand = vi.fn(
      async (file: string, args: ReadonlyArray<string>, options: { cwd: string }) => {
        calls.push({ file, args, cwd: options.cwd })
        const bodyFileIndex = args.indexOf('--body-file')
        if (bodyFileIndex >= 0) {
          bodyFileContent = readFileSync(args[bodyFileIndex + 1], 'utf-8')
        }
        return { stdout: 'https://github.com/acme/hive/pull/42\n', stderr: '' }
      }
    )
    const service = makeLiveGitOpsRpcService({ runCommand })

    const result = await Effect.runPromise(
      service.createPR('/tmp/hive', 'origin/main', 'Add RPC', 'Body text')
    )

    expect(result).toEqual({
      success: true,
      url: 'https://github.com/acme/hive/pull/42',
      number: 42
    })
    expect(bodyFileContent).toBe('Body text')
    expect(calls).toEqual([
      {
        file: 'gh',
        args: [
          'pr',
          'create',
          '--base',
          'main',
          '--title',
          'Add RPC',
          '--body-file',
          expect.stringContaining('body.md')
        ],
        cwd: '/tmp/hive'
      }
    ])
  })

  it('returns existing pull request details when gh reports one already exists', async () => {
    const runCommand = vi.fn(async () => {
      throw new Error(
        'a pull request already exists for branch: https://github.com/acme/hive/pull/77'
      )
    })
    const service = makeLiveGitOpsRpcService({ runCommand })

    await expect(
      Effect.runPromise(service.createPR('/tmp/hive', 'main', 'Add RPC', 'Body text'))
    ).resolves.toEqual({
      success: false,
      error: 'a pull request already exists for branch: https://github.com/acme/hive/pull/77',
      url: 'https://github.com/acme/hive/pull/77',
      number: 77
    })
    await expect(
      Effect.runPromise(service.createPR('/tmp/hive', '-bad', 'Add RPC', 'Body text'))
    ).resolves.toEqual({
      success: false,
      error: 'Invalid branch name'
    })
  })

  it('generates pull request content with git range context', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    git(dir, ['branch', '-M', 'main'])
    git(dir, ['checkout', '-b', 'feature/pr-content'])

    const runCommand = vi.fn(
      async (_file: string, args: ReadonlyArray<string>, _options: { cwd: string }) => {
        if (args[0] === 'log') return { stdout: 'abc123 Add RPC\n', stderr: '' }
        if (args.join(' ') === 'diff --stat main...HEAD') {
          return { stdout: ' tracked.txt | 2 +-\n', stderr: '' }
        }
        if (args.join(' ') === 'diff --patch --minimal main...HEAD') {
          return { stdout: 'diff --git a/tracked.txt b/tracked.txt\n', stderr: '' }
        }
        return { stdout: '', stderr: '' }
      }
    )
    const generatePRContent = vi.fn(async () => ({
      title: 'Add RPC',
      body: '## Summary\n- Added RPC\n## Testing\n- Vitest'
    }))
    const service = makeLiveGitOpsRpcService({ runCommand, generatePRContent })

    const result = await Effect.runPromise(service.generatePRContent(dir, 'main', 'codex'))

    expect(result).toEqual({
      success: true,
      title: 'Add RPC',
      body: '## Summary\n- Added RPC\n## Testing\n- Vitest'
    })
    expect(generatePRContent).toHaveBeenCalledWith({
      baseBranch: 'main',
      headBranch: 'feature/pr-content',
      commitSummary: 'abc123 Add RPC\n',
      diffSummary: ' tracked.txt | 2 +-\n',
      diffPatch: 'diff --git a/tracked.txt b/tracked.txt\n',
      provider: 'codex',
      cwd: dir
    })
    expect(runCommand).toHaveBeenCalledWith('git', ['log', '--oneline', 'main..HEAD'], {
      cwd: dir,
      maxBuffer: undefined
    })
    expect(runCommand).toHaveBeenCalledWith('git', ['diff', '--stat', 'main...HEAD'], {
      cwd: dir,
      maxBuffer: undefined
    })
    expect(runCommand).toHaveBeenCalledWith(
      'git',
      ['diff', '--patch', '--minimal', 'main...HEAD'],
      { cwd: dir, maxBuffer: 120 * 1024 }
    )
  })

  it('forwards model and effort overrides to the PR content generator', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    git(dir, ['branch', '-M', 'main'])
    git(dir, ['checkout', '-b', 'feature/pr-content'])

    const runCommand = vi.fn(async () => ({ stdout: '', stderr: '' }))
    const generatePRContent = vi.fn(async () => ({ title: 'Add RPC', body: 'Body' }))
    const service = makeLiveGitOpsRpcService({ runCommand, generatePRContent })

    await Effect.runPromise(service.generatePRContent(dir, 'main', 'claude-code', 'sonnet', 'high'))

    expect(generatePRContent).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'claude-code',
        model: 'sonnet',
        effort: 'high'
      })
    )
  })

  it('rejects providers that cannot generate pull request content', async () => {
    const generatePRContent = vi.fn(async () => ({ title: 'unused', body: 'unused' }))
    const service = makeLiveGitOpsRpcService({ generatePRContent })

    await expect(
      Effect.runPromise(service.generatePRContent('/tmp/hive', 'main', 'terminal'))
    ).resolves.toEqual({
      success: false,
      error: "Provider 'terminal' does not support PR content generation"
    })
    await expect(
      Effect.runPromise(service.generatePRContent('/tmp/hive', 'main', 'unknown'))
    ).resolves.toEqual({
      success: false,
      error: 'Invalid provider: unknown'
    })
    expect(generatePRContent).not.toHaveBeenCalled()
  })

  it('merges a pull request and syncs the local target branch', async () => {
    const calls: Array<{ file: string; args: ReadonlyArray<string>; cwd: string }> = []
    const runCommand = vi.fn(
      async (file: string, args: ReadonlyArray<string>, options: { cwd: string }) => {
        calls.push({ file, args, cwd: options.cwd })
        if (file === 'gh' && args[0] === 'pr' && args[1] === 'view') {
          return { stdout: 'main\n', stderr: '' }
        }
        if (file === 'git' && args.join(' ') === 'worktree list --porcelain') {
          return {
            stdout: ['worktree /tmp/hive-main', 'HEAD abc123', 'branch refs/heads/main'].join('\n'),
            stderr: ''
          }
        }
        if (file === 'git' && args.join(' ') === 'branch --show-current') {
          return { stdout: 'feature\n', stderr: '' }
        }
        return { stdout: '', stderr: '' }
      }
    )

    const service = makeLiveGitOpsRpcService({ runCommand })
    const result = await Effect.runPromise(service.prMerge('/tmp/hive-feature', 123))

    expect(result).toEqual({ success: true })
    expect(calls).toEqual([
      {
        file: 'gh',
        args: ['pr', 'merge', '123', '--merge'],
        cwd: '/tmp/hive-feature'
      },
      {
        file: 'gh',
        args: ['pr', 'view', '123', '--json', 'baseRefName', '-q', '.baseRefName'],
        cwd: '/tmp/hive-feature'
      },
      {
        file: 'git',
        args: ['worktree', 'list', '--porcelain'],
        cwd: '/tmp/hive-feature'
      },
      {
        file: 'git',
        args: ['branch', '--show-current'],
        cwd: '/tmp/hive-feature'
      },
      {
        file: 'git',
        args: ['merge', 'feature'],
        cwd: '/tmp/hive-main'
      }
    ])
  })

  it('checks whether a branch is merged into HEAD', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'initial\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    git(dir, ['branch', '-M', 'main'])
    git(dir, ['checkout', '-b', 'feature'])
    writeFileSync(join(dir, 'feature.txt'), 'feature\n')
    git(dir, ['add', 'feature.txt'])
    git(dir, ['commit', '-m', 'feature'])
    git(dir, ['checkout', 'main'])

    const service = makeLiveGitOpsRpcService()
    await expect(Effect.runPromise(service.isBranchMerged(dir, 'feature'))).resolves.toEqual({
      success: true,
      isMerged: false,
      contentMerged: false
    })

    git(dir, ['merge', 'feature'])

    await expect(Effect.runPromise(service.isBranchMerged(dir, 'feature'))).resolves.toEqual({
      success: true,
      isMerged: true,
      contentMerged: false
    })
    await expect(Effect.runPromise(service.isBranchMerged(dir, 'missing'))).resolves.toEqual({
      success: true,
      isMerged: false,
      contentMerged: false
    })
  })

  it('reports a squash-merged branch as content-merged into HEAD, not as merged', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'initial\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    git(dir, ['branch', '-M', 'main'])
    git(dir, ['checkout', '-b', 'feature'])
    writeFileSync(join(dir, 'feature.txt'), 'feature\n')
    git(dir, ['add', 'feature.txt'])
    git(dir, ['commit', '-m', 'feature'])
    git(dir, ['checkout', 'main'])
    git(dir, ['merge', '--squash', 'feature'])
    git(dir, ['commit', '-m', 'feature (#1)'])

    const service = makeLiveGitOpsRpcService()

    await expect(Effect.runPromise(service.isBranchMerged(dir, 'feature'))).resolves.toEqual({
      success: true,
      isMerged: false,
      contentMerged: true
    })
  })

  it('deletes a local branch', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'initial\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    git(dir, ['branch', 'feature'])

    const service = makeLiveGitOpsRpcService()
    await expect(Effect.runPromise(service.deleteBranch(dir, 'feature'))).resolves.toEqual({
      success: true
    })

    const branches = execFileSync('git', ['branch', '--list', 'feature'], {
      cwd: dir,
      encoding: 'utf8'
    })
    expect(branches.trim()).toBe('')

    const missing = await Effect.runPromise(service.deleteBranch(dir, 'missing'))
    expect(missing.success).toBe(false)
    expect(missing.error).toEqual(expect.any(String))
  })

  it('lists open pull requests through gh CLI', async () => {
    const calls: Array<{ file: string; args: ReadonlyArray<string>; cwd: string }> = []
    const runCommand = vi.fn(
      async (file: string, args: ReadonlyArray<string>, options: { cwd: string }) => {
        calls.push({ file, args, cwd: options.cwd })
        if (
          file === 'gh' &&
          args.join(' ') ===
            'pr list --json number,title,author,headRefName --state open --limit 100'
        ) {
          return {
            stdout: JSON.stringify([
              {
                number: 123,
                title: 'Add RPC',
                author: { login: 'mor' },
                headRefName: 'feature/rpc'
              }
            ]),
            stderr: ''
          }
        }
        return { stdout: '', stderr: '' }
      }
    )

    const service = makeLiveGitOpsRpcService({ runCommand })
    await expect(Effect.runPromise(service.listPRs('/tmp/hive'))).resolves.toEqual({
      success: true,
      prs: [{ number: 123, title: 'Add RPC', author: 'mor', headRefName: 'feature/rpc' }]
    })
    expect(calls).toEqual([
      { file: 'git', args: ['fetch', 'origin'], cwd: '/tmp/hive' },
      {
        file: 'gh',
        args: [
          'pr',
          'list',
          '--json',
          'number,title,author,headRefName',
          '--state',
          'open',
          '--limit',
          '100'
        ],
        cwd: '/tmp/hive'
      }
    ])
  })

  it('gets pull request state through gh CLI', async () => {
    const calls: Array<{ file: string; args: ReadonlyArray<string>; cwd: string }> = []
    const runCommand = vi.fn(
      async (file: string, args: ReadonlyArray<string>, options: { cwd: string }) => {
        calls.push({ file, args, cwd: options.cwd })
        return { stdout: JSON.stringify({ state: 'OPEN', title: 'Add RPC' }), stderr: '' }
      }
    )

    const service = makeLiveGitOpsRpcService({ runCommand })
    await expect(Effect.runPromise(service.getPRState('/tmp/hive', 123))).resolves.toEqual({
      success: true,
      state: 'OPEN',
      title: 'Add RPC'
    })
    expect(calls).toEqual([
      {
        file: 'gh',
        args: ['pr', 'view', '123', '--json', 'state,title'],
        cwd: '/tmp/hive'
      }
    ])
  })

  it('gets pull request review comments through gh GraphQL', async () => {
    const calls: Array<{
      file: string
      args: ReadonlyArray<string>
      cwd: string
      maxBuffer?: number
    }> = []
    const runCommand = vi.fn(
      async (
        file: string,
        args: ReadonlyArray<string>,
        options: { cwd: string; maxBuffer?: number }
      ) => {
        calls.push({ file, args, cwd: options.cwd, maxBuffer: options.maxBuffer })
        if (
          file === 'gh' &&
          args.join(' ') === 'repo view --json nameWithOwner -q .nameWithOwner'
        ) {
          return { stdout: 'owner/repo\n', stderr: '' }
        }
        if (file === 'gh' && args[0] === 'api' && args[1] === 'graphql') {
          return {
            stdout: JSON.stringify({
              data: {
                repository: {
                  pullRequest: {
                    baseRefName: 'main',
                    reviewThreads: {
                      nodes: [
                        {
                          isResolved: false,
                          isOutdated: false,
                          diffSide: 'RIGHT',
                          comments: {
                            nodes: [
                              {
                                databaseId: 101,
                                body: 'Looks good',
                                bodyHTML: '<p>Looks good</p>',
                                author: {
                                  login: 'mor',
                                  avatarUrl: 'https://example.com/avatar.png'
                                },
                                path: 'src/App.tsx',
                                line: 10,
                                originalLine: 9,
                                diffHunk: '@@ -1 +1 @@',
                                createdAt: '2026-05-27T00:00:00Z',
                                updatedAt: '2026-05-27T00:00:00Z',
                                subjectType: 'LINE',
                                pullRequestReview: { databaseId: 500 }
                              },
                              {
                                databaseId: 102,
                                body: 'Reply',
                                bodyHTML: '<p>Reply</p>',
                                author: null,
                                path: 'src/App.tsx',
                                line: 11,
                                originalLine: 10,
                                diffHunk: '@@ -1 +1 @@',
                                createdAt: '2026-05-27T00:01:00Z',
                                updatedAt: '2026-05-27T00:01:00Z',
                                subjectType: 'FILE',
                                pullRequestReview: null
                              }
                            ]
                          }
                        }
                      ]
                    }
                  }
                }
              }
            }),
            stderr: ''
          }
        }
        return { stdout: '', stderr: '' }
      }
    )

    const service = makeLiveGitOpsRpcService({ runCommand })
    await expect(Effect.runPromise(service.getPRReviewComments('/tmp/hive', 123))).resolves.toEqual(
      {
        success: true,
        baseBranch: 'main',
        comments: [
          {
            id: 101,
            body: 'Looks good',
            bodyHTML: '<p>Looks good</p>',
            path: 'src/App.tsx',
            line: 10,
            originalLine: 9,
            side: 'RIGHT',
            diffHunk: '@@ -1 +1 @@',
            user: { login: 'mor', avatarUrl: 'https://example.com/avatar.png' },
            createdAt: '2026-05-27T00:00:00Z',
            updatedAt: '2026-05-27T00:00:00Z',
            inReplyToId: null,
            pullRequestReviewId: 500,
            subjectType: 'line'
          },
          {
            id: 102,
            body: 'Reply',
            bodyHTML: '<p>Reply</p>',
            path: 'src/App.tsx',
            line: 11,
            originalLine: 10,
            side: 'RIGHT',
            diffHunk: '@@ -1 +1 @@',
            user: { login: 'ghost', avatarUrl: '' },
            createdAt: '2026-05-27T00:01:00Z',
            updatedAt: '2026-05-27T00:01:00Z',
            inReplyToId: 101,
            pullRequestReviewId: null,
            subjectType: 'file'
          }
        ]
      }
    )
    expect(calls[0]).toEqual({
      file: 'gh',
      args: ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'],
      cwd: '/tmp/hive',
      maxBuffer: undefined
    })
    expect(calls[1]).toEqual({
      file: 'gh',
      args: expect.arrayContaining([
        'api',
        'graphql',
        '-F',
        'owner=owner',
        '-F',
        'repo=repo',
        '-F',
        'pr=123'
      ]),
      cwd: '/tmp/hive',
      maxBuffer: 10 * 1024 * 1024
    })
  })

  it('unstages a file in a git worktree', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    writeFileSync(join(dir, 'tracked.txt'), 'changed\n')
    git(dir, ['add', 'tracked.txt'])

    const service = makeLiveGitOpsRpcService()
    const result = await Effect.runPromise(service.unstageFile(dir, 'tracked.txt'))
    const status = await Effect.runPromise(service.getFileStatuses(dir))

    expect(result).toEqual({ success: true })
    expect(status.files).toEqual(
      expect.arrayContaining([
        {
          path: join(dir, 'tracked.txt'),
          relativePath: 'tracked.txt',
          status: 'M',
          staged: false
        }
      ])
    )
  })

  it('discards tracked file changes in a git worktree', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    writeFileSync(join(dir, 'tracked.txt'), 'changed\n')

    const service = makeLiveGitOpsRpcService()
    const result = await Effect.runPromise(service.discardChanges(dir, 'tracked.txt'))
    const status = await Effect.runPromise(service.getFileStatuses(dir))

    expect(result).toBeNull()
    expect(readFileSync(join(dir, 'tracked.txt'), 'utf8')).toBe('original\n')
    expect(status.files).toEqual([])
  })

  it('deletes untracked files when discarding changes', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    git(dir, ['config', 'user.email', 'hive@example.test'])
    git(dir, ['config', 'user.name', 'Hive Test'])
    writeFileSync(join(dir, 'tracked.txt'), 'original\n')
    git(dir, ['add', 'tracked.txt'])
    git(dir, ['commit', '-m', 'initial'])
    const untrackedPath = join(dir, 'untracked.txt')
    writeFileSync(untrackedPath, 'untracked\n')

    const service = makeLiveGitOpsRpcService()
    const result = await Effect.runPromise(service.discardChanges(dir, 'untracked.txt'))
    const status = await Effect.runPromise(service.getFileStatuses(dir))

    expect(result).toBeNull()
    expect(existsSync(untrackedPath)).toBe(false)
    expect(status.files).toEqual([])
  })

  it('adds a pattern to .gitignore once', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    const service = makeLiveGitOpsRpcService()

    await expect(Effect.runPromise(service.addToGitignore(dir, 'dist/'))).resolves.toEqual({
      success: true
    })
    await expect(Effect.runPromise(service.addToGitignore(dir, 'dist/'))).resolves.toEqual({
      success: true
    })

    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toBe('dist/\n')
  })

  it('appends a pattern to an existing .gitignore', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    writeFileSync(join(dir, '.gitignore'), 'node_modules/\n')

    const service = makeLiveGitOpsRpcService()
    const result = await Effect.runPromise(service.addToGitignore(dir, 'dist/'))

    expect(result).toEqual({ success: true })
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toBe('node_modules/\ndist/\n')
  })

  it('returns an error when opening a missing file in an editor', async () => {
    const dir = makeTempDir()
    const service = makeLiveGitOpsRpcService()

    const result = await Effect.runPromise(service.openInEditor(join(dir, 'missing.txt')))

    expect(result).toEqual({ success: false, error: 'Path does not exist' })
  })

  it('shows a file in the platform file manager', async () => {
    const sentMessages: DesktopCommandRequest[] = []
    const messageListeners: Array<(message: unknown) => void> = []
    const onSpy = vi.spyOn(process, 'on').mockImplementation((event, listener) => {
      if (event === 'message') {
        messageListeners.push(listener as (message: unknown) => void)
        return process
      }
      return originalProcessOn.call(process, event, listener)
    })
    const offSpy = vi.spyOn(process, 'off').mockImplementation((event, listener) => {
      if (event === 'message') {
        const index = messageListeners.indexOf(listener as (message: unknown) => void)
        if (index !== -1) messageListeners.splice(index, 1)
        return process
      }
      return originalProcessOff.call(process, event, listener)
    })
    process.send = vi.fn((message: unknown, callback?: (error: Error | null) => void) => {
      const request = message as DesktopCommandRequest
      sentMessages.push(request)
      setImmediate(() => {
        messageListeners[0]?.(
          makeDesktopCommandResult(request.id, { ok: true, value: { success: true } })
        )
      })
      callback?.(null)
      return true
    }) as typeof process.send
    const service = makeLiveGitOpsRpcService()

    try {
      const result = await Effect.runPromise(service.showInFinder('/tmp/hive/src/App.tsx'))

      expect(result).toEqual({ success: true })
      expect(sentMessages).toEqual([
        expect.objectContaining({
          command: 'gitShowInFinder',
          payload: { filePath: '/tmp/hive/src/App.tsx' }
        })
      ])
    } finally {
      onSpy.mockRestore()
      offSpy.mockRestore()
    }
  })

  it('returns an operation error when showing a file in the platform file manager fails', async () => {
    const messageListeners: Array<(message: unknown) => void> = []
    const onSpy = vi.spyOn(process, 'on').mockImplementation((event, listener) => {
      if (event === 'message') {
        messageListeners.push(listener as (message: unknown) => void)
        return process
      }
      return originalProcessOn.call(process, event, listener)
    })
    const offSpy = vi.spyOn(process, 'off').mockImplementation((event, listener) => {
      if (event === 'message') {
        const index = messageListeners.indexOf(listener as (message: unknown) => void)
        if (index !== -1) messageListeners.splice(index, 1)
        return process
      }
      return originalProcessOff.call(process, event, listener)
    })
    process.send = vi.fn((message: unknown, callback?: (error: Error | null) => void) => {
      const request = message as DesktopCommandRequest
      setImmediate(() => {
        messageListeners[0]?.(
          makeDesktopCommandResult(request.id, {
            ok: true,
            value: { success: false, error: 'cannot reveal path' }
          })
        )
      })
      callback?.(null)
      return true
    }) as typeof process.send
    const service = makeLiveGitOpsRpcService()

    try {
      const result = await Effect.runPromise(service.showInFinder('/tmp/hive/src/App.tsx'))

      expect(result).toEqual({ success: false, error: 'cannot reveal path' })
    } finally {
      onSpy.mockRestore()
      offSpy.mockRestore()
    }
  })

  it('starts git worktree watching in the server runtime instead of the desktop command bridge', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    process.send = vi.fn() as typeof process.send
    const service = makeLiveGitOpsRpcService()

    const result = await Effect.runPromise(service.watchWorktree(dir))

    expect(result).toEqual({ success: true })
    expect(process.send).not.toHaveBeenCalled()
  })

  it('stops git worktree watching in the server runtime instead of the desktop command bridge', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    process.send = vi.fn() as typeof process.send
    const service = makeLiveGitOpsRpcService()

    await Effect.runPromise(service.watchWorktree(dir))
    const result = await Effect.runPromise(service.unwatchWorktree(dir))

    expect(result).toEqual({ success: true })
    expect(process.send).not.toHaveBeenCalled()
  })

  it('starts git branch watching in the server runtime instead of the desktop command bridge', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    process.send = vi.fn() as typeof process.send
    const service = makeLiveGitOpsRpcService()

    const result = await Effect.runPromise(service.watchBranch(dir))

    expect(result).toEqual({ success: true })
    expect(process.send).not.toHaveBeenCalled()
  })

  it('stops git branch watching in the server runtime instead of the desktop command bridge', async () => {
    const dir = makeTempDir()
    git(dir, ['init'])
    process.send = vi.fn() as typeof process.send
    const service = makeLiveGitOpsRpcService()

    await Effect.runPromise(service.watchBranch(dir))
    const result = await Effect.runPromise(service.unwatchBranch(dir))

    expect(result).toEqual({ success: true })
    expect(process.send).not.toHaveBeenCalled()
  })
})

describe('git ops RPC domain — GitLab dispatch', () => {
  const GITLAB_FORGE = {
    forge: 'gitlab' as const,
    remote: {
      forge: 'gitlab' as const,
      protocol: 'scp' as const,
      host: 'gitlab.tedooo.com',
      port: null,
      path: 'backend/a-team'
    },
    remoteUrl: 'git@gitlab.tedooo.com:backend/a-team.git'
  }
  const resolveForge = async (): Promise<typeof GITLAB_FORGE> => GITLAB_FORGE

  it('creates a merge request through glab for GitLab remotes', async () => {
    const calls: Array<{ file: string; args: ReadonlyArray<string> }> = []
    const runCommand = vi.fn(async (file: string, args: ReadonlyArray<string>) => {
      calls.push({ file, args })
      return {
        stdout: 'https://gitlab.tedooo.com/backend/a-team/-/merge_requests/13\n',
        stderr: ''
      }
    })
    const service = makeLiveGitOpsRpcService({ runCommand, resolveForge })

    const result = await Effect.runPromise(
      service.createPR('/tmp/hive', 'origin/main', 'Add RPC', 'Body text')
    )

    expect(result).toEqual({
      success: true,
      url: 'https://gitlab.tedooo.com/backend/a-team/-/merge_requests/13',
      number: 13
    })
    expect(calls).toEqual([
      {
        file: 'glab',
        args: [
          'mr',
          'create',
          '--target-branch',
          'main',
          '--title',
          'Add RPC',
          '--description',
          'Body text',
          '--yes'
        ]
      }
    ])
  })

  it('returns existing merge request details when glab reports a conflict', async () => {
    const runCommand = vi.fn(async (file: string, args: ReadonlyArray<string>) => {
      if (file === 'glab' && args[1] === 'create') {
        throw Object.assign(new Error('exit status 1'), {
          stderr:
            'ERROR: 409 Conflict: Another open merge request already exists for this source branch: !4'
        })
      }
      if (file === 'git') return { stdout: 'feat\n', stderr: '' }
      return { stdout: '', stderr: '' }
    })
    const service = makeLiveGitOpsRpcService({ runCommand, resolveForge })

    const result = await Effect.runPromise(
      service.createPR('/tmp/hive', 'main', 'Add RPC', 'Body text')
    )

    expect(result.success).toBe(false)
    expect(result.number).toBe(4)
    expect(result.url).toBe('https://gitlab.tedooo.com/backend/a-team/-/merge_requests/4')
  })

  it('merges a merge request via glab and syncs the local target branch', async () => {
    const calls: Array<{ file: string; args: ReadonlyArray<string> }> = []
    const runCommand = vi.fn(async (file: string, args: ReadonlyArray<string>) => {
      calls.push({ file, args })
      if (file === 'glab' && args[1] === 'view') {
        return {
          stdout: JSON.stringify({ iid: 12, title: 'T', state: 'merged', target_branch: 'main' }),
          stderr: ''
        }
      }
      if (file === 'git' && args.join(' ') === 'worktree list --porcelain') {
        return {
          stdout: ['worktree /tmp/hive-main', 'HEAD abc123', 'branch refs/heads/main'].join('\n'),
          stderr: ''
        }
      }
      if (file === 'git' && args.join(' ') === 'branch --show-current') {
        return { stdout: 'feature\n', stderr: '' }
      }
      return { stdout: '', stderr: '' }
    })
    const service = makeLiveGitOpsRpcService({ runCommand, resolveForge })

    const result = await Effect.runPromise(service.prMerge('/tmp/hive-feature', 12))

    expect(result).toEqual({ success: true })
    expect(calls[0]).toEqual({
      file: 'glab',
      args: ['mr', 'merge', '12', '--yes', '--auto-merge=false']
    })
    expect(calls.some((c) => c.file === 'git' && c.args[0] === 'worktree')).toBe(true)
    expect(calls.at(-1)).toEqual({ file: 'git', args: ['merge', 'feature'], cwd: undefined })
  })

  it('lists open merge requests via glab mr list', async () => {
    const runCommand = vi.fn(async (file: string, args: ReadonlyArray<string>) => {
      if (file === 'git') return { stdout: '', stderr: '' }
      if (file === 'glab' && args[1] === 'list') {
        return {
          stdout: JSON.stringify([
            {
              iid: 5,
              title: 'Five',
              state: 'opened',
              source_branch: 'f5',
              author: { username: 'mor' }
            }
          ]),
          stderr: ''
        }
      }
      throw new Error(`unexpected ${file} ${args.join(' ')}`)
    })
    const service = makeLiveGitOpsRpcService({ runCommand, resolveForge })

    await expect(Effect.runPromise(service.listPRs('/tmp/hive'))).resolves.toEqual({
      success: true,
      prs: [{ number: 5, title: 'Five', author: 'mor', headRefName: 'f5' }]
    })
  })

  it('reads merge request state via glab mr view', async () => {
    const runCommand = vi.fn(async () => ({
      stdout: JSON.stringify({ iid: 12, title: 'The MR', state: 'opened' }),
      stderr: ''
    }))
    const service = makeLiveGitOpsRpcService({ runCommand, resolveForge })

    await expect(Effect.runPromise(service.getPRState('/tmp/hive', 12))).resolves.toEqual({
      success: true,
      state: 'OPEN',
      title: 'The MR'
    })
  })

  it('fetches merge request review comments via glab api graphql', async () => {
    const runCommand = vi.fn(async (file: string, args: ReadonlyArray<string>) => {
      expect(file).toBe('glab')
      expect(args.slice(0, 2)).toEqual(['api', 'graphql'])
      return {
        stdout: JSON.stringify({
          data: {
            project: {
              mergeRequest: {
                targetBranch: 'main',
                discussions: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [
                    {
                      notes: {
                        nodes: [
                          {
                            id: 'gid://gitlab/DiffNote/321',
                            body: 'nit',
                            bodyHtml: '<p>nit</p>',
                            system: false,
                            createdAt: '2026-08-19T10:00:00Z',
                            updatedAt: '2026-08-19T10:00:00Z',
                            author: { username: 'rev', avatarUrl: '/uploads/a.png' },
                            position: {
                              positionType: 'text',
                              newPath: 'src/a.ts',
                              oldPath: 'src/a.ts',
                              newLine: 7,
                              oldLine: null
                            }
                          }
                        ]
                      }
                    }
                  ]
                }
              }
            }
          }
        }),
        stderr: ''
      }
    })
    const service = makeLiveGitOpsRpcService({ runCommand, resolveForge })

    const result = await Effect.runPromise(service.getPRReviewComments('/tmp/hive', 12))

    expect(result.success).toBe(true)
    expect(result.baseBranch).toBe('main')
    expect(result.comments).toEqual([
      {
        id: 321,
        body: 'nit',
        bodyHTML: '<p>nit</p>',
        path: 'src/a.ts',
        line: 7,
        originalLine: null,
        side: 'RIGHT',
        diffHunk: '',
        user: { login: 'rev', avatarUrl: 'https://gitlab.tedooo.com/uploads/a.png' },
        createdAt: '2026-08-19T10:00:00Z',
        updatedAt: '2026-08-19T10:00:00Z',
        inReplyToId: null,
        pullRequestReviewId: null,
        subjectType: 'line'
      }
    ])
  })

  it('reports glab-not-installed errors from listPRs', async () => {
    const runCommand = vi.fn(async (file: string) => {
      if (file === 'git') return { stdout: '', stderr: '' }
      throw Object.assign(new Error('spawn glab ENOENT'), { code: 'ENOENT' })
    })
    const service = makeLiveGitOpsRpcService({ runCommand, resolveForge })

    await expect(Effect.runPromise(service.listPRs('/tmp/hive'))).resolves.toEqual({
      success: false,
      prs: [],
      error: 'GitLab CLI (glab) is not installed'
    })
  })
})
