import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { closeDatabase, getDatabase } from '../../db'
import type { Project, TicketShortcutTag } from '../../db'
import { getKanbanBackendForProject, moveKanbanTicketToProject } from '../kanban-backend'

/**
 * The shortcut tag (shared/lib/ticket-shortcut-tag.ts) through the kanban backends: it
 * round-trips on internal and markdown boards, lives only in the local runtime row of a
 * markdown card (never in its .md file, which agents read), stays on the ticket through column
 * changes with its flight ended, and is not carried to a copy or to another project.
 */
describe('Kanban ticket shortcut tag', () => {
  const tempDirs: string[] = []
  let internalProject: Project
  let otherProject: Project
  let markdownProject: Project

  const inFlight: TicketShortcutTag = { title: 'Production', color: 'green', in_flight: true }
  const settled: TicketShortcutTag = { title: 'Production', color: 'green', in_flight: false }

  beforeEach(() => {
    const dbDir = mkdtempSync(join(tmpdir(), 'hive-shortcut-tag-db-'))
    const markdownDir = mkdtempSync(join(tmpdir(), 'hive-shortcut-tag-md-project-'))
    tempDirs.push(dbDir, markdownDir)
    process.env.HIVE_SERVER_DB_PATH = join(dbDir, 'hive.db')
    closeDatabase()
    const db = getDatabase()
    internalProject = db.createProject({
      name: 'Internal Project',
      path: '/tmp/hive-shortcut-tag-internal-project'
    })
    otherProject = db.createProject({
      name: 'Other Project',
      path: '/tmp/hive-shortcut-tag-other-project'
    })
    markdownProject = db.createProject({ name: 'Markdown Project', path: markdownDir })
    db.updateProjectKanbanStorageMode(markdownProject.id, 'markdown')
  })

  afterEach(() => {
    closeDatabase()
    delete process.env.HIVE_SERVER_DB_PATH
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  const markdownFolder = (): string => join(markdownProject.path, 'docs', 'kanban')

  const markdownFiles = (): string[] =>
    readdirSync(markdownFolder())
      .filter((name) => name.endsWith('.md'))
      .map((name) => join(markdownFolder(), name))

  const expectNoTagText = (contents: string): void => {
    expect(contents).not.toMatch(/shortcut/i)
    expect(contents).not.toContain('Production')
    expect(contents).not.toContain('in_flight')
  }

  for (const kind of ['internal', 'markdown'] as const) {
    describe(`${kind} backend`, () => {
      const projectOf = (): Project => (kind === 'internal' ? internalProject : markdownProject)

      const createInProgress = async (): Promise<string> => {
        const project = projectOf()
        const created = await getKanbanBackendForProject(project.id).create(project.id, {
          project_id: project.id,
          title: 'A ticket',
          column: 'in_progress'
        })
        return created.id
      }

      it('has no tag, and no such key, on a ticket no shortcut was sent to', async () => {
        const project = projectOf()
        const backend = getKanbanBackendForProject(project.id)
        const id = await createInProgress()

        const fetched = await backend.get(project.id, id)
        expect(fetched?.shortcut_tag ?? null).toBeNull()
        expect(JSON.parse(JSON.stringify(fetched))).not.toHaveProperty('shortcut_tag')
      })

      it('round-trips the tag, and null takes it away', async () => {
        const project = projectOf()
        const backend = getKanbanBackendForProject(project.id)
        const id = await createInProgress()

        const tagged = await backend.update(project.id, id, { shortcut_tag: inFlight })
        expect(tagged?.shortcut_tag).toEqual(inFlight)
        const listed = await backend.list(project.id, false)
        expect(listed.find((ticket) => ticket.id === id)?.shortcut_tag).toEqual(inFlight)

        // An unrelated update keeps it as it is
        await backend.update(project.id, id, { mode: 'build', plan_ready: false })
        expect((await backend.get(project.id, id))?.shortcut_tag).toEqual(inFlight)

        const cleared = await backend.update(project.id, id, { shortcut_tag: null })
        expect(cleared?.shortcut_tag ?? null).toBeNull()
        expect((await backend.get(project.id, id))?.shortcut_tag ?? null).toBeNull()
      })

      it('normalises what it stores', async () => {
        const project = projectOf()
        const backend = getKanbanBackendForProject(project.id)
        const id = await createInProgress()

        const tagged = await backend.update(project.id, id, {
          shortcut_tag: { title: '  Ship   it ', color: 'Not A Token', in_flight: true }
        })
        expect(tagged?.shortcut_tag).toEqual({ title: 'Ship it', color: 'gray', in_flight: true })
      })

      it('keeps the tag through a move, with its flight ended', async () => {
        const project = projectOf()
        const backend = getKanbanBackendForProject(project.id)
        const id = await createInProgress()
        await backend.update(project.id, id, { shortcut_tag: inFlight })

        // Within the column: the turn the shortcut started still runs
        const reordered = await backend.move(project.id, id, 'in_progress', 7)
        expect(reordered?.shortcut_tag).toEqual(inFlight)

        const moved = await backend.move(project.id, id, 'review', 0)
        expect(moved?.shortcut_tag).toEqual(settled)

        // Back to work without a new tag: it stays what it was, and is not in flight again
        const back = await backend.move(project.id, id, 'in_progress', 0)
        expect(back?.shortcut_tag).toEqual(settled)
        expect((await backend.get(project.id, id))?.shortcut_tag).toEqual(settled)
      })

      it('ends the flight on an update that changes the column, unless the update says the tag', async () => {
        const project = projectOf()
        const backend = getKanbanBackendForProject(project.id)
        const id = await createInProgress()
        await backend.update(project.id, id, { shortcut_tag: inFlight })

        const moved = await backend.update(project.id, id, { column: 'review' })
        expect(moved?.shortcut_tag).toEqual(settled)

        const retagged = await backend.update(project.id, id, {
          column: 'in_progress',
          shortcut_tag: { title: 'Run tests', color: 'purple', in_flight: true }
        })
        expect(retagged?.shortcut_tag).toEqual({
          title: 'Run tests',
          color: 'purple',
          in_flight: true
        })

        const cleared = await backend.update(project.id, id, {
          column: 'review',
          shortcut_tag: null
        })
        expect(cleared?.shortcut_tag ?? null).toBeNull()
      })

      it('does not copy the tag to a duplicate', async () => {
        const project = projectOf()
        const backend = getKanbanBackendForProject(project.id)
        const id = await createInProgress()
        await backend.update(project.id, id, { shortcut_tag: inFlight })

        const duplicate = await backend.duplicate(project.id, id)
        expect(duplicate.shortcut_tag ?? null).toBeNull()
        expect((await backend.get(project.id, id))?.shortcut_tag).toEqual(inFlight)
      })
    })
  }

  describe('markdown backend', () => {
    it('keeps the tag in the runtime row only: the .md file never changes for a tag write', async () => {
      const backend = getKanbanBackendForProject(markdownProject.id)
      const created = await backend.create(markdownProject.id, {
        project_id: markdownProject.id,
        title: 'Markdown card',
        description: 'Body text',
        column: 'in_progress'
      })
      const [cardPath] = markdownFiles()
      const before = readFileSync(cardPath)

      await backend.update(markdownProject.id, created.id, { shortcut_tag: inFlight })
      expect(readFileSync(cardPath)).toEqual(before)

      const row = getDatabase()
        .getRawDb()
        .prepare(
          'SELECT shortcut_tag FROM markdown_kanban_card_state WHERE project_id = ? AND card_id = ?'
        )
        .get(markdownProject.id, created.id) as { shortcut_tag: string }
      expect(JSON.parse(row.shortcut_tag)).toEqual(inFlight)

      // The move rewrites the card file, without the tag
      await backend.move(markdownProject.id, created.id, 'review', 0)
      expectNoTagText(readFileSync(markdownFiles()[0], 'utf-8'))
    })

    it('ends the flight when the column is changed outside the app', async () => {
      const backend = getKanbanBackendForProject(markdownProject.id)
      const created = await backend.create(markdownProject.id, {
        project_id: markdownProject.id,
        title: 'Markdown card',
        column: 'in_progress'
      })
      await backend.update(markdownProject.id, created.id, { shortcut_tag: inFlight })

      // External edit: rewrite the frontmatter column directly on disk
      const [cardPath] = markdownFiles()
      const raw = readFileSync(cardPath, 'utf-8')
      expect(raw).toMatch(/^column: in_progress$/m)
      writeFileSync(cardPath, raw.replace(/^column: in_progress$/m, 'column: review'))

      const listed = await backend.list(markdownProject.id, false)
      const ticket = listed.find((t) => t.id === created.id)
      expect(ticket?.column).toBe('review')
      expect(ticket?.shortcut_tag).toEqual(settled)
      expect((await backend.get(markdownProject.id, created.id))?.shortcut_tag).toEqual(settled)
    })
  })

  describe('a ticket moved to another project', () => {
    it('leaves the tag behind with the session it was about', async () => {
      const backend = getKanbanBackendForProject(internalProject.id)
      const created = await backend.create(internalProject.id, {
        project_id: internalProject.id,
        title: 'Moving ticket',
        column: 'review'
      })
      await backend.update(internalProject.id, created.id, { shortcut_tag: settled })

      const moved = await moveKanbanTicketToProject(internalProject.id, created.id, otherProject.id)
      expect(moved?.project_id).toBe(otherProject.id)
      expect(moved?.shortcut_tag ?? null).toBeNull()
      expect(getDatabase().getKanbanTicket(created.id)?.shortcut_tag ?? null).toBeNull()
    })
  })
})
