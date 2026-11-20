import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { focusRoomTrackNodes } from '../src/client/shell/topology-layout.ts'

it('projects focus without mutating the shared topology or leaving orphaned tracks', () => {
  const shared = [
    { id: 'root', parentId: null, kind: 'main', ownerBotId: 'alpha' },
    { id: 'user', parentId: 'root', kind: 'main', ownerBotId: 'alpha', speakerKind: 'user' },
    { id: 'reply', parentId: 'user', kind: 'main', ownerBotId: 'alpha', speakerKind: 'bot' },
    { id: 'other', parentId: 'reply', kind: 'worker', ownerBotId: 'alpha' },
    { id: 'selected', parentId: 'reply', kind: 'worker', ownerBotId: 'beta' },
  ] as const
  const focused = focusRoomTrackNodes(shared, 'beta')
  expect(focused.map(node => [node.id, node.parentId])).toEqual([
    ['root', null], ['user', 'root'], ['selected', 'user'],
  ])
  expect(shared[4].parentId).toBe('reply')
})

it('keeps focus out of CenterWorkspace and Composer properties and wires avatar clicks to local focus', () => {
  const read = (name: string) => readFileSync(new URL(`../src/client/shell/${name}.tsx`, import.meta.url), 'utf8')
  const shell = read('app-shell')
  const center = read('center-workspace')
  const identity = read('identity-stage')
  expect(shell.match(/<CenterWorkspace\b[\s\S]*?\n\s*\/>/)?.[0]).toBeDefined()
  expect(shell.match(/<CenterWorkspace\b[\s\S]*?\n\s*\/>/)?.[0]).not.toMatch(/focusedRoomBotId|setFocusedRoomBotId/)
  expect(center).not.toMatch(/focusedRoomBotId|onFocusRoomBot/)
  expect(shell).toMatch(/onFocusRoomBot=\{setFocusedRoomBotId\}/)
  expect(identity).toMatch(/onClick=\{\(\) => onFocusRoomBot\(isCoord \? null : member\.botId\)\}/)
  expect(identity).not.toMatch(/hostPort|\.request\(/)
})
