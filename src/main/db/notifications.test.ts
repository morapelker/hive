import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { DatabaseService } from './database'

// The notification inbox against a real SQLite file: one entry per connection, marking a
// connection or worktree read, and the upgrade of entries written before `connection_id`.

const canRunDatabaseTests = (): boolean => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const BetterSqlite = require('better-sqlite3')
    new BetterSqlite(':memory:').close()
    return true
  } catch {
    return false
  }
}

const describeIf = canRunDatabaseTests() ? describe : describe.skip

const tempDirs: string[] = []
const openDbs: DatabaseService[] = []

const makeDbPath = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'hive-notifications-'))
  tempDirs.push(dir)
  return join(dir, 'state.sqlite')
}

const openDb = (path = makeDbPath()): DatabaseService => {
  const db = new DatabaseService(path)
  db.init()
  openDbs.push(db)
  return db
}

const raw = (db: DatabaseService): Database.Database =>
  (db as unknown as { getDb(): Database.Database }).getDb()

const entry = (
  over: { session?: string; worktree?: string | null; connection?: string | null } = {}
) => ({
  kind: 'session_completed' as const,
  title: 'alpha + beta',
  body: '"Chat" completed',
  project_id: 'p1',
  worktree_id: over.worktree ?? null,
  session_id: over.session ?? 's1',
  connection_id: over.connection ?? null
})

afterEach(() => {
  for (const db of openDbs.splice(0)) db.close()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describeIf('notification inbox (database)', () => {
  it('keeps one entry per connection: the newest replaces the older ones', () => {
    const db = openDb()
    db.createNotification(entry({ session: 's1', connection: 'c1' }))
    db.createNotification(entry({ session: 's2', connection: 'c1' }))
    db.createNotification(entry({ session: 's3', connection: 'c2' }))
    const latest = db.createNotification(entry({ session: 's1', connection: 'c1' }))

    const rows = db.listNotifications()
    expect(rows).toHaveLength(2)
    expect(rows.find((r) => r.connection_id === 'c1')?.id).toBe(latest.id)
    expect(latest.connection_id).toBe('c1')
  })

  it('keeps every entry of plain worktree chats', () => {
    const db = openDb()
    db.createNotification(entry({ session: 's1', worktree: 'w1' }))
    db.createNotification(entry({ session: 's1', worktree: 'w1' }))
    expect(db.listNotifications()).toHaveLength(2)
  })

  it('marks a whole connection or worktree read, and nothing else', () => {
    const db = openDb()
    db.createNotification(entry({ session: 'c-chat', connection: 'c1' }))
    db.createNotification(entry({ session: 'w-chat', worktree: 'w1' }))
    db.createNotification(entry({ session: 'w-chat-2', worktree: 'w1' }))
    db.createNotification(entry({ session: 'elsewhere', worktree: 'w2' }))

    expect(db.markScopeNotificationsRead({ sessionId: 'other', connectionId: 'c1' })).toBe(1)
    expect(db.markScopeNotificationsRead({ sessionId: 'other', worktreeId: 'w1' })).toBe(2)
    expect(db.markScopeNotificationsRead({})).toBe(0)
    expect(db.countUnreadNotifications()).toBe(1)
    expect(db.listNotifications().find((r) => r.read_at === null)?.session_id).toBe('elsewhere')
  })

  it('deletes the entries of one session (the user replied to it)', () => {
    const db = openDb()
    db.createNotification(entry({ session: 's1', worktree: 'w1' }))
    db.createNotification(entry({ session: 's1', connection: 'c1' }))
    db.createNotification(entry({ session: 's2', worktree: 'w1' }))
    expect(db.deleteSessionNotifications('s1')).toBe(2)
    expect(db.listNotifications().map((r) => r.session_id)).toEqual(['s2'])
  })

  it('drops unread "completed" entries past the cutoff, nothing else', () => {
    const db = openDb()
    const sql = raw(db)
    db.createNotification(entry({ session: 'old-done' }))
    db.createNotification({ ...entry({ session: 'old-question' }), kind: 'question' })
    const oldRead = db.createNotification(entry({ session: 'old-read' }))
    db.setNotificationRead(oldRead.id, true)
    sql.exec("UPDATE notifications SET created_at = '2026-01-01T00:00:00.000Z'")
    db.createNotification(entry({ session: 'new-done' }))

    expect(db.deleteUnreadCompletedNotificationsBefore('2026-06-01T00:00:00.000Z')).toBe(1)
    expect(
      db
        .listNotifications()
        .map((r) => r.session_id)
        .sort()
    ).toEqual(['new-done', 'old-question', 'old-read'])
  })

  it('drops entries about a deleted session, project or connection, or an archived worktree', () => {
    const db = openDb()
    const project = db.createProject({ name: 'repo', path: '/tmp/notifications-repo' })
    const live = db.createWorktree({
      project_id: project.id,
      name: 'live',
      branch_name: 'live',
      path: '/tmp/notifications-repo-live'
    })
    const archived = db.createWorktree({
      project_id: project.id,
      name: 'old',
      branch_name: 'old',
      path: '/tmp/notifications-repo-old'
    })
    db.archiveWorktree(archived.id)
    const session = db.createSession({
      worktree_id: live.id,
      project_id: project.id,
      name: 'chat'
    })
    const keep = (over: Parameters<typeof entry>[0]) => ({
      ...entry(over),
      project_id: project.id
    })

    db.createNotification(keep({ session: session.id, worktree: live.id }))
    db.createNotification(keep({ session: 'deleted-session', worktree: live.id }))
    db.createNotification({ ...keep({ worktree: archived.id }), session_id: null })
    db.createNotification({ ...keep({ connection: 'deleted-connection' }), session_id: null })
    db.createNotification({ ...entry({}), project_id: 'deleted-project', session_id: null })

    expect(db.pruneOrphanedNotifications()).toBe(4)
    expect(db.listNotifications().map((r) => r.session_id)).toEqual([session.id])

    db.deleteSession(session.id)
    expect(db.pruneOrphanedNotifications()).toBe(1)
    expect(db.listNotifications()).toHaveLength(0)
  })

  it('upgrades older entries: takes the connection from the session, keeps the newest', () => {
    const path = makeDbPath()
    const db = openDb(path)
    const sql = raw(db)
    sql.pragma('foreign_keys = OFF')
    // The database as an older build left it: no connection_id column.
    sql.exec('DROP INDEX idx_notifications_connection')
    sql.exec('ALTER TABLE notifications DROP COLUMN connection_id')
    sql.exec(`
      INSERT INTO sessions (id, worktree_id, project_id, connection_id, name, status, created_at, updated_at)
      VALUES ('conn-chat-1', NULL, 'p1', 'c1', 'one', 'active', '2026-01-01', '2026-01-01'),
             ('conn-chat-2', NULL, 'p1', 'c1', 'two', 'active', '2026-01-01', '2026-01-01');
      INSERT INTO notifications (id, kind, title, body, project_id, worktree_id, session_id, created_at, read_at) VALUES
        ('old', 'session_completed', 't', 'b', 'p1', NULL, 'conn-chat-1', '2026-12-01T00:00:00.000Z', NULL),
        ('new', 'session_completed', 't', 'b', 'p1', NULL, 'conn-chat-2', '2026-12-01T00:01:00.000Z', NULL),
        ('wt',  'session_completed', 't', 'b', 'p1', 'w1', 'wt-chat',     '2026-12-01T00:02:00.000Z', NULL);
    `)
    db.close()
    openDbs.splice(openDbs.indexOf(db), 1)

    const reopened = openDb(path)
    const rows = reopened.listNotifications()
    expect(rows.map((r) => [r.id, r.connection_id])).toEqual([
      ['wt', null],
      ['new', 'c1']
    ])
  })
})
