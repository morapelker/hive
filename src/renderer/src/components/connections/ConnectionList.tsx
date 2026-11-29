import { useEffect, useState, useCallback, useMemo } from 'react'
import { useRevealRequestStore } from '@/lib/reveal-active-workspace'
import { Link } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useConnectionStore, useFilterStore, useProjectStore, useSpaceStore } from '@/stores'
import { filterProjects } from '@/lib/project-filter'
import {
  SECTION_HEADER_ICON,
  SECTION_HEADER_WRAPPER_STICKY,
  SECTION_HEADER_WRAPPER_STICKY_TOP,
  SidebarSectionHeader
} from '@/components/sidebar'
import { useSidebarConnections } from '@/lib/connection-archive'
import { ConnectionItem } from './ConnectionItem'
import { ManageConnectionWorktreesDialog } from './ManageConnectionWorktreesDialog'

export function ConnectionList(): React.JSX.Element | null {
  // A connection being archived keeps its row until the last of its worktrees is gone
  const connections = useSidebarConnections()
  const loadConnections = useConnectionStore((s) => s.loadConnections)
  const [isCollapsed, setIsCollapsed] = useState(false)

  // State for managing worktrees of an existing connection
  const [manageConnectionId, setManageConnectionId] = useState<string | null>(null)

  useEffect(() => {
    loadConnections()
  }, [loadConnections])

  const handleManageWorktrees = useCallback((connectionId: string) => {
    setManageConnectionId(connectionId)
  }, [])

  const handleCloseManageDialog = useCallback(() => {
    setManageConnectionId(null)
  }, [])

  const connectionModeActive = useConnectionStore((s) => s.connectionModeActive)

  // Sidebar filter: a connection matches iff at least one of its projects matches
  const filterQuery = useFilterStore((s) => s.debouncedFilterQuery)
  const activeLanguages = useFilterStore((s) => s.activeLanguages)
  const projects = useProjectStore((s) => s.projects)
  const activeSpaceId = useSpaceStore((s) => s.activeSpaceId)
  const projectSpaceMap = useSpaceStore((s) => s.projectSpaceMap)
  const filterActive = !!filterQuery.trim() || activeLanguages.length > 0 || activeSpaceId !== null

  const visibleConnections = useMemo(() => {
    // Instances of a saved-connection project live under that project in the
    // sidebar — the generic Connections section only shows ad-hoc connections.
    const adHocConnections = connections.filter((c) => !c.saved_project_id)
    if (!filterActive) return adHocConnections
    const matchingProjectIds = new Set(
      filterProjects(projects, {
        filterQuery,
        activeLanguages,
        activeSpaceId,
        projectSpaceMap
      }).map((fp) => fp.project.id)
    )
    return adHocConnections.filter((connection) =>
      connection.members?.some((m) => matchingProjectIds.has(m.project_id))
    )
  }, [
    filterActive,
    connections,
    projects,
    filterQuery,
    activeLanguages,
    activeSpaceId,
    projectSpaceMap
  ])

  // The connection:rename shortcut renames through a row's inline edit. When the request is
  // for a connection in this (collapsed) section and no other row took it -- e.g. it was
  // selected from Recent -- expand so its row mounts and claims the request.
  const pendingRenameConnectionId = useConnectionStore((s) => s.pendingRenameConnectionId)
  useEffect(() => {
    if (!isCollapsed || !pendingRenameConnectionId) return
    // Read fresh: a Pinned row earlier in the sidebar may already have claimed it
    if (useConnectionStore.getState().pendingRenameConnectionId !== pendingRenameConnectionId)
      return
    if (visibleConnections.some((c) => c.id === pendingRenameConnectionId)) {
      setIsCollapsed(false)
    }
  }, [isCollapsed, pendingRenameConnectionId, visibleConnections])

  // "Reveal active workspace" asked for a connection in this collapsed section: expand it.
  const revealConnectionId = useRevealRequestStore((s) => s.connectionId)
  useEffect(() => {
    if (isCollapsed && revealConnectionId && visibleConnections.some((c) => c.id === revealConnectionId)) {
      setIsCollapsed(false)
    }
  }, [isCollapsed, revealConnectionId, visibleConnections])

  if (visibleConnections.length === 0 || connectionModeActive) {
    return null
  }

  return (
    // Orca virtual-row rhythm: ROW_GAP (6px) between header and every card; the
    // trailing pb-2.5 (= ROW_GAP + GROUP_HEADER_TOP_MARGIN) gives the next
    // section header its 6px gap + pt-1 spacer.
    <div data-testid="connection-list" className="flex flex-col gap-1.5 pb-2.5">
      {/* Sticky wrapper is ours (not the kit's `sticky` prop) so the header keeps its data-testid. */}
      <div
        className={cn(SECTION_HEADER_WRAPPER_STICKY, SECTION_HEADER_WRAPPER_STICKY_TOP)}
        data-testid="connections-section-header"
      >
        <SidebarSectionHeader
          icon={<Link className={SECTION_HEADER_ICON} />}
          label="Connections"
          count={visibleConnections.length}
          expanded={!isCollapsed}
          onToggle={() => setIsCollapsed((collapsed) => !collapsed)}
        />
      </div>

      {/* Connection items */}
      {!isCollapsed && (
        <div className="flex flex-col gap-1.5" data-testid="connections-list-items">
          {visibleConnections.map((connection) => (
            <ConnectionItem
              key={connection.id}
              connection={connection}
              onManageWorktrees={handleManageWorktrees}
            />
          ))}
        </div>
      )}

      {/* Manage connection worktrees dialog */}
      {manageConnectionId && (
        <ManageConnectionWorktreesDialog
          connectionId={manageConnectionId}
          open={!!manageConnectionId}
          onOpenChange={(open) => {
            if (!open) handleCloseManageDialog()
          }}
        />
      )}
    </div>
  )
}
