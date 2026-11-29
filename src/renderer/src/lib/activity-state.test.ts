import { describe, expect, it } from 'vitest'
import { activityStateToDot, sessionStatusLabel, statusToActivityState } from './activity-state'

describe('statusToActivityState', () => {
  it.each([
    ['working', 'running'],
    ['planning', 'running'],
    ['answering', 'attention'],
    ['permission', 'attention'],
    ['command_approval', 'attention'],
    ['plan_ready', 'attention'],
    ['completed', 'done'],
    ['unread', 'done'],
    [null, 'idle']
  ] as const)('maps %s to %s', (status, expected) => {
    expect(statusToActivityState(status)).toBe(expected)
  })
})

describe('activityStateToDot', () => {
  it('uses the sidebar dot vocabulary', () => {
    expect(activityStateToDot('running')).toBe('working')
    expect(activityStateToDot('attention')).toBe('question')
    expect(activityStateToDot('done')).toBe('done')
    expect(activityStateToDot('idle')).toBe('idle')
  })
})

describe('sessionStatusLabel', () => {
  it('describes what a blocked agent is waiting for', () => {
    expect(sessionStatusLabel('permission')).toBe('Waiting for permission')
    expect(sessionStatusLabel(null)).toBe('Idle')
  })
})
