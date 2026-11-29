import { useState } from 'react'
import { Hash } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DiscordProvisionModal } from '@/components/discord/DiscordProvisionModal'
import { cn } from '@/lib/utils'
import { useDiscordStore } from '@/stores/useDiscordStore'

/** Hidden until Discord is set up in Settings → Discord. */
export function HeaderDiscordToggle(): React.JSX.Element | null {
  const [open, setOpen] = useState(false)
  const { configured, enabled, refresh } = useDiscordStore()

  if (!configured) return null

  const trigger = (
    <Button
      variant="ghost"
      size="icon"
      onClick={() => setOpen(true)}
      className={cn(
        'size-6 rounded-md text-muted-foreground hover:bg-accent hover:text-foreground',
        enabled && 'bg-accent text-foreground hover:bg-accent'
      )}
      title="Discord provisioning"
      data-testid="discord-provision-toggle"
    >
      <Hash className="h-4 w-4" />
    </Button>
  )

  return (
    <>
      {trigger}
      <DiscordProvisionModal
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (next) refresh().catch(() => {})
        }}
      />
    </>
  )
}
