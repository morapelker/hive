import type { HiveClient } from './hive-client'
import { getRendererRpcClient } from './rpc-client'

/** A listener for every (re)connect of the RPC socket; a no-op while there is no client. */
export const onRpcOpen = (listener: () => void): (() => void) => {
  try {
    const client = getRendererRpcClient() as Partial<Pick<HiveClient, 'onOpen'>>
    if (typeof client.onOpen === 'function') return client.onOpen(listener)
  } catch {
    // No RPC client yet (tests).
  }
  return () => {}
}
