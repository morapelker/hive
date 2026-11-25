/**
 * `git pull` on a repository that was never told how to pull. With the local branch and its
 * remote both holding commits the other lacks, git (2.33 and later) refuses to pick between a
 * merge and a rebase and stops with "Need to specify how to reconcile divergent branches",
 * until one of `pull.rebase` / `pull.ff` is set. The app's answer is the merge, git's own
 * default before it started asking.
 */

/** The command that settles it, as shown to the user. */
export const PULL_STRATEGY_COMMAND = 'git config pull.rebase false'

/** The same command as arguments to `git`. */
export const PULL_STRATEGY_CONFIG_ARGS: readonly string[] = ['config', 'pull.rebase', 'false']

/**
 * Whether a failed pull stopped for want of that setting. The first pattern is git's fatal
 * line; the second is the command its hint suggests, which stays as it is where the rest of
 * the message is translated.
 */
export function isMissingPullStrategyError(message: string | null | undefined): boolean {
  if (!message) return false
  return (
    /need to specify how to reconcile divergent branches/i.test(message) ||
    /git config pull\.rebase false/.test(message)
  )
}
