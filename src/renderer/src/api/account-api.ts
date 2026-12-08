import type { LoginStatusDTO, SavedAccountDTO, UsageProvider } from '@shared/types/usage'
import {
  SHARED_ACCOUNT_IMPORTED_CHANNEL,
  type SharedAccountImportedPayload
} from '@shared/app-events'
import type { ServerEvent } from '@shared/rpc/protocol'
import {
  SIGN_IN_QUEUE_CHANNEL,
  SIGN_IN_QUEUE_LOCAL_METHODS,
  parseQueueSignInResult,
  parseSignInQueueSnapshot,
  type QueueSignInEmailResult,
  type SignInQueueSnapshot,
  type SignInQueueUnavailableReason
} from '@shared/types/sign-in-queue'
import { getRendererRpcClient } from './rpc-client'

export interface ExportedAccountShare {
  provider: UsageProvider
  email: string
  encryptedPayload: string
  key: string
}

export interface ImportedAccountShare {
  provider: UsageProvider
  email: string
  /** Rotated Hive Enterprise token from the claim; apply it to the settings store. */
  refreshedAuthToken?: string
}

/** What the server answered to `accountOps.signInQueueAdd`. */
export type SignInQueueAddResult =
  | { readonly accepted: true; readonly results: QueueSignInEmailResult[] }
  | { readonly accepted: false; readonly reason?: SignInQueueUnavailableReason }

export const accountApi = {
  getClaudeEmail: async (): Promise<string | null> =>
    getRendererRpcClient().request<string | null>('accountOps.getClaudeEmail', {}),
  getOpenAIEmail: async (): Promise<string | null> =>
    getRendererRpcClient().request<string | null>('accountOps.getOpenAIEmail', {}),
  listSaved: async (provider?: UsageProvider): Promise<SavedAccountDTO[]> =>
    getRendererRpcClient().request<SavedAccountDTO[]>('accountOps.listSaved', { provider }),
  removeSaved: async (accountId: string): Promise<boolean> =>
    getRendererRpcClient().request<boolean>('accountOps.removeSaved', { accountId }),
  switchAccount: async (accountId: string): Promise<{ success: boolean; error?: string }> =>
    getRendererRpcClient().request<{ success: boolean; error?: string }>(
      'accountOps.switchAccount',
      { accountId }
    ),
  loginStart: async (provider: UsageProvider, email?: string): Promise<{ loginId: string }> =>
    getRendererRpcClient().request<{ loginId: string }>('accountOps.loginStart', {
      provider,
      email
    }),
  loginStatus: async (loginId: string): Promise<LoginStatusDTO> =>
    getRendererRpcClient().request<LoginStatusDTO>('accountOps.loginStatus', { loginId }),
  loginCancel: async (loginId: string): Promise<boolean> =>
    getRendererRpcClient().request<boolean>('accountOps.loginCancel', { loginId }),
  /** Ask the child (which has the network reach) whether the auto sign-in code server answers. */
  autoSignInTest: async (input: {
    codeServerUrl: string
    apiToken: string
  }): Promise<{ ok: boolean; message: string }> =>
    getRendererRpcClient().request<{ ok: boolean; message: string }>(
      'accountOps.autoSignInTest',
      input
    ),
  exportShare: async (accountId: string): Promise<ExportedAccountShare> =>
    getRendererRpcClient().request<ExportedAccountShare>('accountOps.exportShare', { accountId }),
  importShare: async (url: string): Promise<ImportedAccountShare> =>
    getRendererRpcClient().request<ImportedAccountShare>('accountOps.importShare', { url }),
  onSharedAccountImported: (
    callback: (payload: SharedAccountImportedPayload) => void
  ): (() => void) =>
    getRendererRpcClient().subscribe(SHARED_ACCOUNT_IMPORTED_CHANNEL, (event: ServerEvent) => {
      const data = event.payload as Partial<SharedAccountImportedPayload> | null
      if (data && (data.provider === 'anthropic' || data.provider === 'openai')) {
        callback({ provider: data.provider, email: data.email ?? '' })
      }
    }),
  /** The sign-in queue ("Refresh sign-ins"). Null when the server sent anything but a snapshot. */
  signInQueue: async (): Promise<SignInQueueSnapshot | null> =>
    parseSignInQueueSnapshot(
      await getRendererRpcClient().request<unknown>(SIGN_IN_QUEUE_LOCAL_METHODS.get, {})
    ),
  /** Takes a waiting account out of the queue, or cancels the sign-in that is running. */
  signInQueueCancel: async (itemId: string): Promise<unknown> =>
    getRendererRpcClient().request<unknown>(SIGN_IN_QUEUE_LOCAL_METHODS.cancel, { itemId }),
  /** Cancels every account that waits or runs. */
  signInQueueCancelAll: async (): Promise<unknown> =>
    getRendererRpcClient().request<unknown>(SIGN_IN_QUEUE_LOCAL_METHODS.cancelAll, {}),
  /**
   * Signs in again to those saved Claude accounts, one after another through auto sign-in: each
   * sign-in replaces the tokens stored for its account. Answered at once with what became of
   * each address; the sign-ins run later and show in the queue. Null when the server sent
   * anything but such an answer.
   */
  signInQueueAdd: async (emails: readonly string[]): Promise<SignInQueueAddResult | null> =>
    parseQueueSignInResult(
      await getRendererRpcClient().request<unknown>(SIGN_IN_QUEUE_LOCAL_METHODS.add, {
        emails: [...emails]
      })
    ),
  /** The queue after each change, as the server publishes it; anything else is dropped. */
  onSignInQueueChanged: (callback: (snapshot: SignInQueueSnapshot) => void): (() => void) =>
    getRendererRpcClient().subscribe(SIGN_IN_QUEUE_CHANNEL, (event: ServerEvent) => {
      const snapshot = parseSignInQueueSnapshot(event.payload)
      if (snapshot) callback(snapshot)
    })
}
