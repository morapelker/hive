import { describe, expect, it } from 'vitest'
import {
  isMissingPullStrategyError,
  PULL_STRATEGY_COMMAND,
  PULL_STRATEGY_CONFIG_ARGS
} from './git-pull-strategy'

// What git 2.50 prints for `git pull origin main` on diverged branches with nothing configured.
const GIT_REFUSAL = `From /tmp/origin
 * branch            main       -> FETCH_HEAD
hint: You have divergent branches and need to specify how to reconcile them.
hint: You can do so by running one of the following commands sometime before
hint: your next pull:
hint:
hint:   git config pull.rebase false  # merge
hint:   git config pull.rebase true   # rebase
hint:   git config pull.ff only       # fast-forward only
hint:
hint: You can replace "git config" with "git config --global" to set a default
hint: preference for all repositories. You can also pass --rebase, --no-rebase,
hint: or --ff-only on the command line to override the configured default per
hint: invocation.
fatal: Need to specify how to reconcile divergent branches.`

describe('isMissingPullStrategyError', () => {
  it('recognises the refusal git prints', () => {
    expect(isMissingPullStrategyError(GIT_REFUSAL)).toBe(true)
  })

  it('recognises the fatal line alone, as with the hints switched off', () => {
    expect(
      isMissingPullStrategyError('fatal: Need to specify how to reconcile divergent branches.')
    ).toBe(true)
  })

  it('recognises a translated refusal by the command in its hint', () => {
    expect(
      isMissingPullStrategyError(
        'Hinweis:   git config pull.rebase false  # Merge\nfatal: Es muss angegeben werden, wie abweichende Branches zusammengeführt werden sollen.'
      )
    ).toBe(true)
  })

  it('leaves other pull failures alone', () => {
    expect(isMissingPullStrategyError('fatal: Not possible to fast-forward, aborting.')).toBe(false)
    expect(
      isMissingPullStrategyError('CONFLICT (content): Merge conflict in README.md')
    ).toBe(false)
    expect(isMissingPullStrategyError("fatal: couldn't find remote ref main")).toBe(false)
    expect(isMissingPullStrategyError('')).toBe(false)
    expect(isMissingPullStrategyError(undefined)).toBe(false)
  })
})

describe('the pull strategy command', () => {
  it('is the same command shown and run', () => {
    expect(`git ${PULL_STRATEGY_CONFIG_ARGS.join(' ')}`).toBe(PULL_STRATEGY_COMMAND)
  })
})
