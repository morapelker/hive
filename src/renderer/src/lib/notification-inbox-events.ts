// The rules live in shared code: a Hive server running on its own applies the same ones.
export {
  buildInboxNotification,
  inboxBody,
  inboxKindForTransition,
  type InboxEventContext
} from '@shared/inbox-events'
