import { create } from 'zustand'
import type {
  AutomationInput,
  AutomationRun,
  AutomationWithLatestRun
} from '@shared/automations/types'
import { automationsApi } from '@/api/automations-api'
import { useConnectionStore } from './useConnectionStore'
import { useWorktreeStore } from './useWorktreeStore'

interface AutomationsState {
  automations: AutomationWithLatestRun[]
  loaded: boolean
  selectedId: string | null
  /** Runs of the automation shown in the detail pane. */
  runs: AutomationRun[]
  loadError: string | null

  select: (id: string | null) => void
  refresh: () => Promise<void>
  /** Create (`id` null) or update. Rejects with the server's validation message. */
  save: (id: string | null, input: AutomationInput) => Promise<void>
  setEnabled: (id: string, enabled: boolean) => Promise<void>
  remove: (id: string) => Promise<void>
  runNow: (id: string) => Promise<void>
  deleteRun: (runId: string) => Promise<void>
}

/** Run connections already looked up this session (see `syncRunWorktrees`). */
const requestedConnections = new Set<string>()

export const useAutomationsStore = create<AutomationsState>()((set, get) => {
  /** Worktrees a run created in the main process are not in the sidebar yet: load them. */
  const syncRunWorktrees = (
    automations: AutomationWithLatestRun[],
    runs: AutomationRun[]
  ): void => {
    const known = useWorktreeStore.getState().worktreesByProject
    const staleProjects = new Set<string>()
    const check = (projectId: string, worktreeId: string | null): void => {
      if (!worktreeId) return
      const list = known.get(projectId) ?? []
      if (!list.some((w) => w.id === worktreeId)) staleProjects.add(projectId)
    }
    for (const automation of automations) {
      check(automation.project_id, automation.latest_run?.worktree_id ?? null)
    }
    const selected = automations.find((a) => a.id === get().selectedId)
    if (selected) for (const run of runs) check(selected.project_id, run.worktree_id)
    for (const projectId of staleProjects) {
      void useWorktreeStore.getState().loadWorktrees(projectId, { force: true })
    }

    // Same for a connection a run created: load it, and the worktrees it was made from.
    const knownConnections = new Set(useConnectionStore.getState().connections.map((c) => c.id))
    const staleConnections = new Set<string>()
    const checkConnection = (connectionId: string | null | undefined): void => {
      if (!connectionId || knownConnections.has(connectionId)) return
      // Ask once per connection: a deleted one would otherwise be re-requested on every refresh.
      if (requestedConnections.has(connectionId)) return
      requestedConnections.add(connectionId)
      staleConnections.add(connectionId)
    }
    for (const automation of automations) checkConnection(automation.latest_run?.connection_id)
    for (const run of runs) checkConnection(run.connection_id)
    if (staleConnections.size > 0) {
      void useConnectionStore
        .getState()
        .loadConnections()
        .then(() => {
          const memberProjects = new Set<string>()
          for (const connection of useConnectionStore.getState().connections) {
            if (!staleConnections.has(connection.id)) continue
            for (const member of connection.members) memberProjects.add(member.project_id)
          }
          for (const projectId of memberProjects) {
            void useWorktreeStore.getState().loadWorktrees(projectId, { force: true })
          }
        })
    }
  }

  const reloadRuns = async (id: string | null): Promise<AutomationRun[]> => {
    if (!id) return []
    try {
      return await automationsApi.runs(id, 50)
    } catch {
      return get().runs
    }
  }

  return {
    automations: [],
    loaded: false,
    selectedId: null,
    runs: [],
    loadError: null,

    select: (id) => {
      set({ selectedId: id, runs: [] })
      void reloadRuns(id).then((runs) => {
        if (get().selectedId === id) set({ runs })
      })
    },

    refresh: async () => {
      try {
        const selectedAtStart = get().selectedId
        const automations = await automationsApi.list()
        // Keep the selection valid: a deleted automation clears the detail pane.
        let selectedId = get().selectedId
        if (selectedId && !automations.some((a) => a.id === selectedId)) selectedId = null
        const runs = await reloadRuns(selectedId)
        // The user picked another automation while this loaded: keep their choice and let the
        // load `select` started fill its history, instead of writing this stale one back.
        if (get().selectedId !== selectedAtStart) {
          set({ automations, loaded: true, loadError: null })
          return
        }
        set({ automations, loaded: true, loadError: null, selectedId, runs })
        syncRunWorktrees(automations, runs)
      } catch (error) {
        set({
          loaded: true,
          loadError: error instanceof Error ? error.message : 'Could not load automations.'
        })
      }
    },

    save: async (id, input) => {
      const saved = id ? await automationsApi.update(id, input) : await automationsApi.create(input)
      await get().refresh()
      if (saved) get().select(saved.id)
    },

    setEnabled: async (id, enabled) => {
      await automationsApi.setEnabled(id, enabled)
      await get().refresh()
    },

    remove: async (id) => {
      await automationsApi.delete(id)
      if (get().selectedId === id) set({ selectedId: null, runs: [] })
      await get().refresh()
    },

    runNow: async (id) => {
      await automationsApi.runNow(id)
      await get().refresh()
    },

    deleteRun: async (runId) => {
      await automationsApi.deleteRun(runId)
      await get().refresh()
    }
  }
})
