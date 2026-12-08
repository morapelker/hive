// For tests only: an RPC client that keeps a test's requests apart from the app's own.
//
// The settings store loads itself 200 ms after it is first imported, through whichever RPC
// client is installed at that moment (`useSettingsStore.ts`, "Load from database on startup"),
// and every test that imports the usage store imports it too. In a slow run that load lands in
// the middle of a test, where its requests would be counted as the test's own, or after a test
// has taken its client away, where it throws and Vitest reports an unhandled error of the file.
//
// With this double the test's `request` is asked for the account operations (`accountOps.*`)
// and for nothing else. Every other request never
// reaches the test: it is answered with nothing, or with the answer in `QUIET_ANSWERS` where
// the app reads into what it gets. So "`request` was not called" in a test that uses this
// double says that no account operation was asked, and says nothing about other requests. A test leaves the quiet client behind instead of no client at
// all.
//
//   beforeEach(() => installRpcTestDouble({ request }))
//   afterEach(() => leaveQuietRpcClient())
import type { ServerEvent } from '@shared/rpc/protocol'
import { setRendererRpcClient, type RendererRpcClient } from '@/api/rpc-client'

interface RpcTestDouble {
  /** Asked for `accountOps.*` only, with the arguments the client was given. */
  readonly request: (method: string, ...rest: never[]) => unknown
  readonly subscribe?: (channel: string, listener: (event: ServerEvent) => void) => unknown
  /** As the real client: called when the socket to the server opens again. */
  readonly onOpen?: (listener: () => void) => unknown
}

const isOwnMethod = (method: string): boolean => method.startsWith('accountOps.')

/**
 * What the app's own requests are answered where "nothing" would make it log an error. The
 * settings store's startup load reads `.success` of the first thing it asks for, the custom
 * commands file (`loadSettingsFromDatabase` in `useSettingsStore.ts`); "not loaded" sends it
 * on to the defaults, as an empty database does. Its other requests take nothing for an answer.
 */
const QUIET_ANSWERS: Readonly<Record<string, unknown>> = {
  'settingsOps.loadCustomCommandsFile': { success: false }
}

export const installRpcTestDouble = (double: RpcTestDouble): void => {
  const client = {
    request: async (method: string, ...rest: unknown[]): Promise<unknown> =>
      isOwnMethod(method) ? double.request(method, ...(rest as never[])) : QUIET_ANSWERS[method],
    subscribe: double.subscribe ?? (() => () => undefined),
    ...(double.onOpen ? { onOpen: double.onOpen } : {})
  }
  setRendererRpcClient(client as unknown as RendererRpcClient)
}

/** What a test leaves installed when it ends: a client that passes no request on to a test. */
export const leaveQuietRpcClient = (): void => installRpcTestDouble({ request: () => undefined })
