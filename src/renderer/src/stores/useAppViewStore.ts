import { create } from 'zustand'

/**
 * Top-level app views reachable from the sidebar nav (next to the Pinned Board).
 * `null` means the normal workspace pane (sessions / boards / files) owns the main pane.
 */
export type AppView = 'agents' | 'automations'

interface AppViewState {
  activeAppView: AppView | null
  openAppView: (view: AppView) => void
  closeAppView: () => void
  /** Open `view`, or close it when it is already the active one. */
  toggleAppView: (view: AppView) => void
}

export const useAppViewStore = create<AppViewState>()((set, get) => ({
  activeAppView: null,
  openAppView: (view) => set({ activeAppView: view }),
  closeAppView: () => {
    if (get().activeAppView !== null) set({ activeAppView: null })
  },
  toggleAppView: (view) => set({ activeAppView: get().activeAppView === view ? null : view })
}))
