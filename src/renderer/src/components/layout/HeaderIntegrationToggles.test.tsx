// The Telegram and Discord header buttons only show once the integration is set up.

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { HeaderTelegramToggle } from './HeaderTelegramToggle'
import { HeaderDiscordToggle } from './HeaderDiscordToggle'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useDiscordStore } from '@/stores/useDiscordStore'

vi.mock('@/components/discord/DiscordProvisionModal', () => ({
  DiscordProvisionModal: () => null
}))

afterEach(() => {
  cleanup()
  useSettingsStore.setState({ telegramConfig: null } as never)
  useDiscordStore.setState({ configured: false })
})

const renderToggles = (): void => {
  render(
    <TooltipProvider>
      <HeaderTelegramToggle />
      <HeaderDiscordToggle />
    </TooltipProvider>
  )
}

describe('integration toggles in the header', () => {
  it('are hidden while not configured', () => {
    useSettingsStore.setState({ telegramConfig: null } as never)
    useDiscordStore.setState({ configured: false })
    renderToggles()
    expect(screen.queryByTestId('telegram-forwarding-toggle')).not.toBeInTheDocument()
    expect(screen.queryByTestId('discord-provision-toggle')).not.toBeInTheDocument()
  })

  it('show once configured', () => {
    useSettingsStore.setState({ telegramConfig: { botToken: 't', chatId: 'c' } } as never)
    useDiscordStore.setState({ configured: true })
    renderToggles()
    expect(screen.getByTestId('telegram-forwarding-toggle')).toBeInTheDocument()
    expect(screen.getByTestId('discord-provision-toggle')).toBeInTheDocument()
  })
})
