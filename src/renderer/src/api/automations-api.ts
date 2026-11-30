import {
  AUTOMATIONS_CHANGED_CHANNEL,
  type Automation,
  type AutomationInput,
  type AutomationRun,
  type AutomationWithLatestRun
} from '@shared/automations/types'
import { getRendererRpcClient } from './rpc-client'

export const automationsApi = {
  list: async (): Promise<AutomationWithLatestRun[]> =>
    getRendererRpcClient().request<AutomationWithLatestRun[]>('automations.list', {}),
  create: async (data: AutomationInput): Promise<Automation> =>
    getRendererRpcClient().request<Automation>('automations.create', data),
  update: async (id: string, data: AutomationInput): Promise<Automation | null> =>
    getRendererRpcClient().request<Automation | null>('automations.update', { id, data }),
  setEnabled: async (id: string, enabled: boolean): Promise<Automation | null> =>
    getRendererRpcClient().request<Automation | null>('automations.setEnabled', { id, enabled }),
  delete: async (id: string): Promise<boolean> =>
    getRendererRpcClient().request<boolean>('automations.delete', { id }),
  runNow: async (id: string): Promise<AutomationRun | null> =>
    getRendererRpcClient().request<AutomationRun | null>('automations.runNow', { id }),
  runs: async (id: string, limit?: number): Promise<AutomationRun[]> =>
    getRendererRpcClient().request<AutomationRun[]>(
      'automations.runs',
      limit === undefined ? { id } : { id, limit }
    ),
  deleteRun: async (runId: string): Promise<boolean> =>
    getRendererRpcClient().request<boolean>('automations.deleteRun', { runId }),
  /** Fires after any change to automations or their runs, from any client or the scheduler. */
  onChanged: (callback: () => void): (() => void) =>
    getRendererRpcClient().subscribe(AUTOMATIONS_CHANGED_CHANNEL, () => callback())
}
