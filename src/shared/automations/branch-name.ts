const MAX_SLUG_LENGTH = 48

/** A git-safe slug of a title, used for an automation run's branch / worktree name. */
export function slugifyTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/-{2,}/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/[-._]+$/g, '')
}
