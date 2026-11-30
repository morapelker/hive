// The automation editor: what it runs on (a project or a connection), how a connection run gets
// its workspace, and picking the agent and model.

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AutomationInput, AutomationWithLatestRun } from '@shared/automations/types'

vi.mock('@/components/kanban/WorktreePickerModal', () => ({
  resolveQuickLaunchModel: () => ({
    sdk: 'claude-code-cli',
    model: { providerID: 'claude-code', modelID: 'sonnet', variant: 'medium' }
  })
}))
vi.mock('@/components/sessions/ModelSelector', () => ({
  ModelSelector: ({
    agentSdkOverride,
    value,
    onChange
  }: {
    agentSdkOverride: string
    value: { modelID: string } | null
    onChange: (model: { providerID: string; modelID: string; variant?: string }) => void
  }) => (
    <button
      type="button"
      data-testid="model-selector"
      data-sdk={agentSdkOverride}
      onClick={() => onChange({ providerID: 'claude-code', modelID: 'haiku', variant: 'low' })}
    >
      {value?.modelID ?? 'default'}
    </button>
  )
}))

import { AutomationDialog } from './AutomationDialog'
import { useAutomationsStore } from '@/stores/useAutomationsStore'
import { useConnectionStore } from '@/stores/useConnectionStore'
import { useProjectStore } from '@/stores/useProjectStore'
import { useSettingsStore } from '@/stores/useSettingsStore'
import { useWorktreeStore } from '@/stores/useWorktreeStore'

const save = vi.fn(async (_id: string | null, _input: AutomationInput) => undefined)
const saved = (): AutomationInput => save.mock.calls[0][1]

const connection = (id: string, name: string, overrides: Record<string, unknown> = {}) => ({
  id,
  name,
  custom_name: null,
  status: 'active',
  members: [
    { project_id: 'p1', project_name: 'alpha' },
    { project_id: 'p2', project_name: 'beta' }
  ],
  ...overrides
})

beforeEach(() => {
  save.mockClear()
  useAutomationsStore.setState({ save } as never)
  useProjectStore.setState({
    projects: [
      { id: 'p1', name: 'alpha', kind: 'git' },
      { id: 'p2', name: 'beta', kind: 'git' },
      { id: 'saved', name: 'alpha and beta', kind: 'connection' }
    ],
    selectedProjectId: 'p1'
  } as never)
  useConnectionStore.setState({
    connections: [
      connection('c1', 'alpha + beta'),
      connection('c2', 'alpha + beta', { custom_name: 'Release train' }),
      connection('c3', 'old', { status: 'archived' })
    ],
    loadConnections: vi.fn(async () => undefined)
  } as never)
  useWorktreeStore.setState({
    worktreesByProject: new Map([['p1', [{ id: 'w1', name: 'main', branch_name: 'main' }]]]),
    loadWorktrees: vi.fn(async () => undefined)
  } as never)
  useSettingsStore.setState({
    availableAgentSdks: { opencode: true, claude: true, codex: false },
    selectedModel: null,
    selectedModelByProvider: {}
  } as never)
})

afterEach(cleanup)

const open = (automation: AutomationWithLatestRun | null = null): void => {
  render(<AutomationDialog automation={automation} onClose={vi.fn()} />)
}
const fill = (): void => {
  fireEvent.change(screen.getByTestId('automation-name'), { target: { value: 'Audit' } })
  fireEvent.change(screen.getByTestId('automation-prompt'), { target: { value: 'Do it' } })
}
const submit = async (): Promise<void> => {
  fireEvent.click(screen.getByTestId('automation-save'))
  await waitFor(() => expect(save).toHaveBeenCalledOnce())
}

describe('Runs on', () => {
  it('lists git projects and live connections, by custom name when there is one', () => {
    open()
    const groups = within(screen.getByTestId('automation-project')).getAllByRole('group')
    expect(groups.map((g) => g.getAttribute('label'))).toEqual([
      'Projects',
      'Connections (several projects)'
    ])
    expect(
      within(groups[0])
        .getAllByRole('option')
        .map((o) => o.textContent)
    ).toEqual(['alpha', 'beta'])
    expect(
      within(groups[1])
        .getAllByRole('option')
        .map((o) => o.textContent)
    ).toEqual(['alpha + beta', 'Release train'])
  })

  it('saves a project automation without a connection', async () => {
    open()
    fill()
    await submit()
    expect(saved()).toMatchObject({ project_id: 'p1', connection_id: null })
  })

  it('offers connection run modes instead of worktree and branch for a connection', async () => {
    open()
    fill()
    fireEvent.change(screen.getByTestId('automation-project'), { target: { value: 'c:c1' } })

    expect(
      within(screen.getByTestId('automation-workspace'))
        .getAllByRole('option')
        .map((o) => o.textContent)
    ).toEqual(['A new connection each run', 'This connection'])
    expect(screen.queryByTestId('automation-base-note')).not.toBeInTheDocument()
    expect(screen.getByTestId('automation-connection-note')).toHaveTextContent(
      'A fresh worktree from the latest default branch of alpha, beta'
    )

    fireEvent.change(screen.getByTestId('automation-workspace'), { target: { value: 'existing' } })
    expect(screen.queryByTestId('automation-worktree')).not.toBeInTheDocument()
    expect(screen.getByTestId('automation-connection-note')).toHaveTextContent(
      'In the connection as it is (alpha, beta).'
    )

    await submit()
    expect(saved()).toMatchObject({
      connection_id: 'c1',
      workspace_mode: 'existing',
      worktree_id: null,
      base_branch: null
    })
  })

  it('drops the connection when switching back to a project', async () => {
    open()
    fill()
    fireEvent.change(screen.getByTestId('automation-project'), { target: { value: 'c:c1' } })
    fireEvent.change(screen.getByTestId('automation-project'), { target: { value: 'p:p2' } })
    expect(screen.getByTestId('automation-base-note')).toHaveTextContent(
      "Starts from the repository's default branch"
    )
    await submit()
    expect(saved()).toMatchObject({ project_id: 'p2', connection_id: null })
  })

  it('keeps showing a connection that was deleted since, so the automation can be re-pointed', () => {
    open({
      id: 'a1',
      name: 'Old',
      project_id: 'p1',
      prompt: 'x',
      agent_sdk: 'claude-code',
      model_provider_id: null,
      model_id: null,
      model_variant: null,
      mode: 'plan',
      workspace_mode: 'existing',
      worktree_id: null,
      connection_id: 'gone',
      base_branch: null,
      schedule_preset: 'daily',
      schedule_time: '09:00',
      schedule_day: 1,
      schedule_cron: '0 9 * * *',
      timezone: 'UTC',
      enabled: true,
      missed_grace_minutes: 720
    } as AutomationWithLatestRun)
    const target = screen.getByTestId('automation-project') as HTMLSelectElement
    expect(target.value).toBe('c:gone')
    expect(target.selectedOptions[0].textContent).toBe('Deleted connection')
  })
})

describe('Missed times', () => {
  it('explains what the catch-up limit does, and what 0 means', () => {
    open()
    expect(screen.getByTestId('automation-grace-hint')).toHaveTextContent('logged as missed')
    fireEvent.change(screen.getByTestId('automation-grace'), { target: { value: '0' } })
    expect(screen.getByTestId('automation-grace-hint')).toHaveTextContent('about a minute of slack')
  })
})

describe('Agent and model', () => {
  it('starts from the default model, mapped to the agent that can run unattended', () => {
    open()
    expect((screen.getByTestId('automation-agent-sdk') as HTMLSelectElement).value).toBe(
      'claude-code'
    )
    expect(screen.getByTestId('model-selector')).toHaveTextContent('sonnet')
  })

  it('offers only installed agents', () => {
    open()
    expect(
      within(screen.getByTestId('automation-agent-sdk'))
        .getAllByRole('option')
        .map((o) => o.textContent)
    ).toEqual(['Claude Code', 'OpenCode'])
  })

  it('saves the model picked in the model list', async () => {
    open()
    fill()
    fireEvent.click(screen.getByTestId('model-selector'))
    await submit()
    expect(saved()).toMatchObject({
      agent_sdk: 'claude-code',
      model_provider_id: 'claude-code',
      model_id: 'haiku',
      model_variant: 'low'
    })
  })

  it('switches the model list to the chosen agent and drops the other agent’s model', async () => {
    open()
    fill()
    fireEvent.change(screen.getByTestId('automation-agent-sdk'), { target: { value: 'opencode' } })
    expect(screen.getByTestId('model-selector')).toHaveAttribute('data-sdk', 'opencode')
    await submit()
    expect(saved()).toMatchObject({
      agent_sdk: 'opencode',
      model_provider_id: null,
      model_id: null,
      model_variant: null
    })
  })
})
