import { Effect } from 'effect'
import { z } from 'zod'
import {
  getClaudeAccountEmail,
  getOpenAIAccountEmail
} from '../../../main/services/account-service'
import {
  loginCancel,
  loginStart,
  loginStatus
} from '../../../main/services/login-service'
import { testCodeServer } from '../../../main/services/claude-auto-login'
import {
  listSavedAccounts,
  removeSavedAccount,
  switchAccount
} from '../../../main/services/saved-usage-orchestrator'
import {
  exportAccountShare,
  importAccountShareFromLink,
  type ExportedAccountShare,
  type ImportedAccountShare
} from '../../../main/services/account-share-service'
import type { SignInQueue } from '../../../main/services/claude-sign-in-queue'
import {
  SIGN_IN_QUEUE_LOCAL_METHODS,
  SignInQueueAddParamsSchema,
  SignInQueueCancelParamsSchema,
  type QueueSignInResult,
  type SignInQueueSnapshot
} from '../../../shared/types/sign-in-queue'
import type { LoginStatusDTO, SavedAccountDTO, UsageProvider } from '../../../shared/types/usage'
import type { RpcHandler } from '../router'

export interface AccountOpsRpcService {
  readonly getClaudeEmail: () => Effect.Effect<string | null, unknown, never>
  readonly getOpenAIEmail: () => Effect.Effect<string | null, unknown, never>
  readonly listSaved: (provider?: UsageProvider) => Effect.Effect<SavedAccountDTO[], unknown, never>
  readonly removeSaved: (accountId: string) => Effect.Effect<boolean, unknown, never>
  readonly switchAccount: (
    accountId: string
  ) => Effect.Effect<{ success: boolean; error?: string }, unknown, never>
  readonly loginStart: (
    provider: UsageProvider,
    email?: string
  ) => Effect.Effect<{ loginId: string }, unknown, never>
  readonly loginStatus: (loginId: string) => Effect.Effect<LoginStatusDTO, unknown, never>
  readonly loginCancel: (loginId: string) => Effect.Effect<boolean, unknown, never>
  readonly autoSignInTest: (input: {
    codeServerUrl: string
    apiToken: string
  }) => Effect.Effect<{ ok: boolean; message: string }, unknown, never>
  readonly exportShare: (accountId: string) => Effect.Effect<ExportedAccountShare, unknown, never>
  readonly importShare: (url: string) => Effect.Effect<ImportedAccountShare, unknown, never>
  // The sign-in queue (Settings › Accounts › "Refresh sign-ins").
  readonly signInQueue: () => Effect.Effect<SignInQueueSnapshot, unknown, never>
  /** Takes a waiting account out, or cancels the sign-in that is running. */
  readonly signInQueueCancel: (itemId: string) => Effect.Effect<boolean, unknown, never>
  /** Cancels everything that waits or runs; answers how many that was. */
  readonly signInQueueCancelAll: () => Effect.Effect<number, unknown, never>
  /**
   * Adds saved accounts to the queue, to sign in to them again: each one's sign-in replaces its
   * stored tokens. Answered at once; that no sign-ins can run is answered as a value.
   */
  readonly signInQueueAdd: (emails: string[]) => Effect.Effect<QueueSignInResult, unknown, never>
}

const emptyParamsSchema = z.union([z.object({}).strict(), z.undefined(), z.null()])
const listSavedParamsSchema = z
  .object({
    provider: z.enum(['anthropic', 'openai']).optional()
  })
  .strict()
const removeSavedParamsSchema = z.object({ accountId: z.string() }).strict()
const switchAccountParamsSchema = z.object({ accountId: z.string() }).strict()
const loginStartParamsSchema = z
  .object({
    provider: z.enum(['anthropic', 'openai']),
    email: z.string().optional()
  })
  .strict()
const loginStatusParamsSchema = z.object({ loginId: z.string() }).strict()
const loginCancelParamsSchema = z.object({ loginId: z.string() }).strict()
const autoSignInTestParamsSchema = z
  .object({ codeServerUrl: z.string().min(1), apiToken: z.string() })
  .strict()
const exportShareParamsSchema = z.object({ accountId: z.string() }).strict()
const importShareParamsSchema = z.object({ url: z.string() }).strict()

// The one sign-in queue of this process, reached on first use only: the queue drives
// login-service, and the router stays constructible (in tests too) without loading it.
const signInQueue = async (): Promise<SignInQueue> => {
  const { getSignInQueue } = await import('../../../main/services/claude-sign-in-queue')
  return getSignInQueue()
}

export const makeLiveAccountOpsRpcService = (): AccountOpsRpcService => ({
  getClaudeEmail: () =>
    Effect.tryPromise({
      try: () => getClaudeAccountEmail(),
      catch: (cause) => cause
    }),
  getOpenAIEmail: () =>
    Effect.tryPromise({
      try: () => getOpenAIAccountEmail(),
      catch: (cause) => cause
    }),
  listSaved: (provider) =>
    Effect.tryPromise({
      try: () => listSavedAccounts(provider),
      catch: (cause) => cause
    }),
  removeSaved: (accountId) =>
    Effect.tryPromise({
      try: () => removeSavedAccount(accountId),
      catch: (cause) => cause
    }),
  switchAccount: (accountId) =>
    Effect.tryPromise({
      try: () => switchAccount(accountId),
      catch: (cause) => cause
    }),
  loginStart: (provider, email) =>
    Effect.tryPromise({
      try: () => loginStart(provider, email),
      catch: (cause) => cause
    }),
  loginStatus: (loginId) =>
    Effect.try({
      try: () => loginStatus(loginId),
      catch: (cause) => cause
    }),
  loginCancel: (loginId) =>
    Effect.tryPromise({
      try: () => loginCancel(loginId),
      catch: (cause) => cause
    }),
  autoSignInTest: (input) =>
    Effect.tryPromise({
      try: () =>
        testCodeServer({ baseUrl: input.codeServerUrl, apiToken: input.apiToken || undefined }),
      catch: (cause) => cause
    }),
  exportShare: (accountId) =>
    Effect.tryPromise({
      try: () => exportAccountShare(accountId),
      catch: (cause) => cause
    }),
  importShare: (url) =>
    Effect.tryPromise({
      try: () => importAccountShareFromLink(url),
      catch: (cause) => cause
    }),
  signInQueue: () =>
    Effect.tryPromise({
      try: async () => (await signInQueue()).snapshot(),
      catch: (cause) => cause
    }),
  signInQueueCancel: (itemId) =>
    Effect.tryPromise({
      try: async () => (await signInQueue()).cancel(itemId),
      catch: (cause) => cause
    }),
  signInQueueCancelAll: () =>
    Effect.tryPromise({
      try: async () => (await signInQueue()).cancelAll(),
      catch: (cause) => cause
    }),
  signInQueueAdd: (emails) =>
    Effect.tryPromise({
      try: async () => (await signInQueue()).enqueue(emails),
      catch: (cause) => cause
    })
})

export const makeAccountOpsRpcHandlers = (
  service: AccountOpsRpcService = makeLiveAccountOpsRpcService()
): ReadonlyMap<string, RpcHandler> =>
  new Map<string, RpcHandler>([
    [
      'accountOps.getClaudeEmail',
      (params) =>
        Effect.gen(function* () {
          yield* Effect.try({
            try: () => emptyParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.getClaudeEmail()
        })
    ],
    [
      'accountOps.getOpenAIEmail',
      (params) =>
        Effect.gen(function* () {
          yield* Effect.try({
            try: () => emptyParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.getOpenAIEmail()
        })
    ],
    [
      'accountOps.listSaved',
      (params) =>
        Effect.gen(function* () {
          const { provider } = yield* Effect.try({
            try: () => listSavedParamsSchema.parse(params ?? {}),
            catch: (cause) => cause
          })
          return yield* service.listSaved(provider)
        })
    ],
    [
      'accountOps.removeSaved',
      (params) =>
        Effect.gen(function* () {
          const { accountId } = yield* Effect.try({
            try: () => removeSavedParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.removeSaved(accountId)
        })
    ],
    [
      'accountOps.switchAccount',
      (params) =>
        Effect.gen(function* () {
          const { accountId } = yield* Effect.try({
            try: () => switchAccountParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.switchAccount(accountId)
        })
    ],
    [
      'accountOps.loginStart',
      (params) =>
        Effect.gen(function* () {
          const { provider, email } = yield* Effect.try({
            try: () => loginStartParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.loginStart(provider, email)
        })
    ],
    [
      'accountOps.loginStatus',
      (params) =>
        Effect.gen(function* () {
          const { loginId } = yield* Effect.try({
            try: () => loginStatusParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.loginStatus(loginId)
        })
    ],
    [
      'accountOps.loginCancel',
      (params) =>
        Effect.gen(function* () {
          const { loginId } = yield* Effect.try({
            try: () => loginCancelParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.loginCancel(loginId)
        })
    ],
    [
      'accountOps.autoSignInTest',
      (params) =>
        Effect.gen(function* () {
          const input = yield* Effect.try({
            try: () => autoSignInTestParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.autoSignInTest(input)
        })
    ],
    [
      'accountOps.exportShare',
      (params) =>
        Effect.gen(function* () {
          const { accountId } = yield* Effect.try({
            try: () => exportShareParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.exportShare(accountId)
        })
    ],
    [
      'accountOps.importShare',
      (params) =>
        Effect.gen(function* () {
          const { url } = yield* Effect.try({
            try: () => importShareParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.importShare(url)
        })
    ],
    [
      SIGN_IN_QUEUE_LOCAL_METHODS.get,
      (params) =>
        Effect.gen(function* () {
          yield* Effect.try({
            try: () => emptyParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.signInQueue()
        })
    ],
    [
      SIGN_IN_QUEUE_LOCAL_METHODS.cancel,
      (params) =>
        Effect.gen(function* () {
          const { itemId } = yield* Effect.try({
            try: () => SignInQueueCancelParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.signInQueueCancel(itemId)
        })
    ],
    [
      SIGN_IN_QUEUE_LOCAL_METHODS.cancelAll,
      (params) =>
        Effect.gen(function* () {
          yield* Effect.try({
            try: () => emptyParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.signInQueueCancelAll()
        })
    ],
    [
      SIGN_IN_QUEUE_LOCAL_METHODS.add,
      (params) =>
        Effect.gen(function* () {
          const { emails } = yield* Effect.try({
            try: () => SignInQueueAddParamsSchema.parse(params),
            catch: (cause) => cause
          })
          return yield* service.signInQueueAdd(emails)
        })
    ]
  ])
