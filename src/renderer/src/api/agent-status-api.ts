import type { AgentStatusHistoryRow, AgentStatusSync } from '@shared/agent-status-history'
import { getRendererRpcClient } from './rpc-client'

export const agentStatusApi = {
  /** Save changed agent statuses and drop cleared ones. */
  sync: async (sync: AgentStatusSync): Promise<void> => {
    await getRendererRpcClient().request<null>('agentStatus.sync', sync)
  },
  /** Statuses saved within the retention window, joined with their session. */
  history: async (): Promise<AgentStatusHistoryRow[]> =>
    getRendererRpcClient().request<AgentStatusHistoryRow[]>('agentStatus.history', {})
}
