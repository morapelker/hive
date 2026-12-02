import { Effect } from 'effect'
import { z } from 'zod'
import type { AppNotification, AppNotificationCreate } from '../../../main/db'
import type { NotificationReadScope } from '../../../shared/notification-inbox'
import {
  NOTIFICATIONS_CHANGED_CHANNEL,
  READ_NOTIFICATION_TTL_MS,
  UNREAD_COMPLETED_TTL_MS
} from '../../../shared/notification-inbox'
import type { EventBus } from '../../events/event-bus'
import type { RpcHandler } from '../router'

export interface NotificationsRpcService {
  readonly list: (limit?: number) => Effect.Effect<AppNotification[], unknown, never>
  readonly unreadCount: () => Effect.Effect<number, unknown, never>
  readonly create: (data: AppNotificationCreate) => Effect.Effect<AppNotification, unknown, never>
  readonly setRead: (
    id: string,
    read: boolean
  ) => Effect.Effect<AppNotification | null, unknown, never>
  readonly markAllRead: () => Effect.Effect<number, unknown, never>
  readonly markSessionRead: (sessionId: string) => Effect.Effect<number, unknown, never>
  readonly markScopeRead: (scope: NotificationReadScope) => Effect.Effect<number, unknown, never>
  readonly deleteForSession: (sessionId: string) => Effect.Effect<number, unknown, never>
  readonly delete: (id: string) => Effect.Effect<boolean, unknown, never>
  readonly clear: () => Effect.Effect<number, unknown, never>
}

const emptyParamsSchema = z.union([z.object({}).strict(), z.undefined(), z.null()])

const listParamsSchema = z.union([
  z.object({ limit: z.number().int().positive().max(500).optional() }).strict(),
  z.undefined(),
  z.null()
])

const notificationKindSchema = z.enum([
  'session_completed',
  'question',
  'permission',
  'command_approval',
  'plan_ready',
  'info'
])

const createParamsSchema = z
  .object({
    id: z.string().min(1).optional(),
    kind: notificationKindSchema,
    title: z.string().min(1),
    body: z.string(),
    project_id: z.string().nullable().optional(),
    worktree_id: z.string().nullable().optional(),
    session_id: z.string().nullable().optional(),
    connection_id: z.string().nullable().optional()
  })
  .strict() satisfies z.ZodType<AppNotificationCreate>

const setReadParamsSchema = z.object({ id: z.string().min(1), read: z.boolean() }).strict()
const idParamsSchema = z.object({ id: z.string().min(1) }).strict()
const sessionParamsSchema = z.object({ sessionId: z.string().min(1) }).strict()
const scopeParamsSchema = z
  .object({
    sessionId: z.string().min(1).nullable().optional(),
    connectionId: z.string().min(1).nullable().optional(),
    worktreeId: z.string().min(1).nullable().optional()
  })
  .strict() satisfies z.ZodType<NotificationReadScope>

/**
 * Runs `work` against the database, then tells every client the inbox changed. With
 * `changed`, only when it says the result changed something.
 */
const mutate = <T>(
  eventBus: EventBus | undefined,
  work: (db: ReturnType<typeof import('../../../main/db').getDatabase>) => T,
  changed: (result: T) => boolean = () => true
): Effect.Effect<T, unknown, never> =>
  Effect.tryPromise({
    try: async () => {
      const { getDatabase } = await import('../../../main/db')
      const result = work(getDatabase())
      if (eventBus && changed(result)) {
        void Effect.runPromise(
          eventBus.publish({ channel: NOTIFICATIONS_CHANGED_CHANNEL, payload: {} })
        )
      }
      return result
    },
    catch: (cause) => cause
  })

export const makeLiveNotificationsRpcService = (eventBus?: EventBus): NotificationsRpcService => ({
  list: (limit) =>
    Effect.tryPromise({
      try: async () => {
        const { getDatabase } = await import('../../../main/db')
        const db = getDatabase()
        const now = Date.now()
        // Read entries expire an hour after they were read, unread "completed" ones a day after
        // they were made, and entries about a deleted or archived target right away.
        db.deleteNotificationsReadBefore(new Date(now - READ_NOTIFICATION_TTL_MS).toISOString())
        db.deleteUnreadCompletedNotificationsBefore(
          new Date(now - UNREAD_COMPLETED_TTL_MS).toISOString()
        )
        db.pruneOrphanedNotifications()
        return db.listNotifications(limit)
      },
      catch: (cause) => cause
    }),
  unreadCount: () =>
    Effect.tryPromise({
      try: async () => {
        const { getDatabase } = await import('../../../main/db')
        return getDatabase().countUnreadNotifications()
      },
      catch: (cause) => cause
    }),
  create: (data) => mutate(eventBus, (db) => db.createNotification(data)),
  setRead: (id, read) => mutate(eventBus, (db) => db.setNotificationRead(id, read)),
  markAllRead: () => mutate(eventBus, (db) => db.markAllNotificationsRead()),
  markSessionRead: (sessionId) =>
    mutate(eventBus, (db) => db.markSessionNotificationsRead(sessionId)),
  markScopeRead: (scope) => mutate(eventBus, (db) => db.markScopeNotificationsRead(scope)),
  // Sent on every prompt and every closed chat: stay quiet when there was nothing to delete,
  // or each of them would make every window reload the inbox.
  deleteForSession: (sessionId) =>
    mutate(
      eventBus,
      (db) => db.deleteSessionNotifications(sessionId),
      (deleted) => deleted > 0
    ),
  delete: (id) => mutate(eventBus, (db) => db.deleteNotification(id)),
  clear: () => mutate(eventBus, (db) => db.clearNotifications())
})

export const makeNotificationsRpcHandlers = (
  service: NotificationsRpcService = makeLiveNotificationsRpcService()
): ReadonlyMap<string, RpcHandler> =>
  new Map<string, RpcHandler>([
    [
      'notifications.list',
      (params) =>
        Effect.gen(function* () {
          const parsed = yield* Effect.try({
            try: () => listParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.list(parsed?.limit)
        })
    ],
    [
      'notifications.unreadCount',
      (params) =>
        Effect.gen(function* () {
          yield* Effect.try({
            try: () => emptyParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.unreadCount()
        })
    ],
    [
      'notifications.create',
      (params) =>
        Effect.gen(function* () {
          const data = yield* Effect.try({
            try: () => createParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.create(data)
        })
    ],
    [
      'notifications.setRead',
      (params) =>
        Effect.gen(function* () {
          const { id, read } = yield* Effect.try({
            try: () => setReadParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.setRead(id, read)
        })
    ],
    [
      'notifications.markAllRead',
      (params) =>
        Effect.gen(function* () {
          yield* Effect.try({
            try: () => emptyParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.markAllRead()
        })
    ],
    [
      'notifications.markSessionRead',
      (params) =>
        Effect.gen(function* () {
          const { sessionId } = yield* Effect.try({
            try: () => sessionParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.markSessionRead(sessionId)
        })
    ],
    [
      'notifications.markScopeRead',
      (params) =>
        Effect.gen(function* () {
          const scope = yield* Effect.try({
            try: () => scopeParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.markScopeRead(scope)
        })
    ],
    [
      'notifications.deleteForSession',
      (params) =>
        Effect.gen(function* () {
          const { sessionId } = yield* Effect.try({
            try: () => sessionParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.deleteForSession(sessionId)
        })
    ],
    [
      'notifications.delete',
      (params) =>
        Effect.gen(function* () {
          const { id } = yield* Effect.try({
            try: () => idParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.delete(id)
        })
    ],
    [
      'notifications.clear',
      (params) =>
        Effect.gen(function* () {
          yield* Effect.try({
            try: () => emptyParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.clear()
        })
    ]
  ])
