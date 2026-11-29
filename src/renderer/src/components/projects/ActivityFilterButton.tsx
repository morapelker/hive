import { Activity } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useFilterStore } from '@/stores/useFilterStore'
import { cn } from '@/lib/utils'
import {
  ACTIVITY_STATES,
  activityStateDescription,
  activityStateLabel,
  activityStateToDot,
  type ActivityState
} from '@/lib/activity-state'
import {
  AgentStateDot,
  SIDEBAR_HEADER_ACTION_BUTTON,
  SIDEBAR_HEADER_ACTION_ICON,
  SIDEBAR_HEADER_ACTION_ICON_STROKE
} from '@/components/sidebar'

/** Sidebar "View activity" control: filter worktrees by running / needs attention / done / idle. */
export function ActivityFilterButton(): React.JSX.Element {
  const activeStates = useFilterStore((s) => s.activeActivityStates)
  const toggleActivityState = useFilterStore((s) => s.toggleActivityState)
  const clearActivityStates = useFilterStore((s) => s.clearActivityStates)
  const isFiltering = activeStates.length > 0
  const filterSummary = activeStates.map(activityStateLabel).join(', ')

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          className={cn(
            SIDEBAR_HEADER_ACTION_BUTTON,
            'relative',
            // A filtered sidebar must look filtered: a tinted, ringed button and a count.
            isFiltering &&
              'bg-primary/20 text-primary ring-1 ring-primary/60 hover:bg-primary/30 hover:text-primary'
          )}
          title={isFiltering ? `Filtering by ${filterSummary}. Click to change.` : 'View activity'}
          aria-label={isFiltering ? `Filtering by ${filterSummary}` : 'View activity'}
          aria-pressed={isFiltering}
          data-testid="activity-filter-button"
        >
          <Activity
            className={SIDEBAR_HEADER_ACTION_ICON}
            strokeWidth={isFiltering ? 2.5 : SIDEBAR_HEADER_ACTION_ICON_STROKE}
          />
          {isFiltering && (
            <span
              className="absolute -right-1 -top-1 flex size-3.5 items-center justify-center rounded-full bg-primary text-[9px] font-semibold leading-none text-primary-foreground"
              data-testid="activity-filter-count"
            >
              {activeStates.length}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-1" data-testid="activity-filter-popover">
        <div className="px-2 py-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          Show worktrees that are
        </div>
        {ACTIVITY_STATES.map((state: ActivityState) => {
          const selected = activeStates.includes(state)
          return (
            <button
              key={state}
              type="button"
              role="menuitemcheckbox"
              aria-checked={selected}
              onClick={() => toggleActivityState(state)}
              className={cn(
                'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-[13px]',
                'hover:bg-accent/70',
                selected && 'bg-accent text-accent-foreground'
              )}
              data-testid={`activity-filter-${state}`}
            >
              <AgentStateDot state={activityStateToDot(state)} size="md" />
              <span className="min-w-0 flex-1">
                <span className="block">{activityStateLabel(state)}</span>
                <span className="block truncate text-[11px] leading-tight text-muted-foreground">
                  {activityStateDescription(state)}
                </span>
              </span>
              {selected && <span className="text-[11px] text-muted-foreground">on</span>}
            </button>
          )
        })}
        {isFiltering && (
          <button
            type="button"
            onClick={clearActivityStates}
            className="mt-1 w-full rounded-sm px-2 py-1.5 text-left text-[12px] text-muted-foreground hover:bg-accent/70"
            data-testid="activity-filter-clear"
          >
            Clear filter
          </button>
        )}
      </PopoverContent>
    </Popover>
  )
}
