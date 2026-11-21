import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { roomTurnLeaseOwner } from '../src/workspace-write-gate.ts'
import { nativeFixture } from './native-fixture.ts'
import { approvalCard, scheduleTool } from './native-tool-turn.ts'

const fixture = nativeFixture()

it('uses the frozen turn directory for workspace tools and denies private or symlink paths', async () => {
  const { home, host, chain, bot, agent } = await fixture()
  const cwd = join(home, 'project')
  const nested = join(cwd, 'nested')
  mkdirSync(nested, { recursive: true })
  mkdirSync(join(cwd, '.git'))
  mkdirSync(join(cwd, 'node_modules'))
  const outside = join(home, 'outside.txt')
  writeFileSync(outside, 'outer-canary')
  writeFileSync(join(cwd, 'sample.txt'), 'top\nneedle42\nlast\n')
  writeFileSync(join(nested, 'sample.txt'), 'needle23\n')
  writeFileSync(join(cwd, '.git', 'secret.txt'), 'needle1')
  writeFileSync(join(cwd, 'node_modules', 'secret.txt'), 'needle2')
  writeFileSync(join(cwd, 'binary.txt'), Buffer.from([1, 0, 2]))
  symlinkSync(outside, join(cwd, 'linked.txt'))

  async function invoke(name: string, args: Record<string, unknown>, label: string, directory: string | null = cwd) {
    const cursor = agent.session.snapshotEvents().length
    scheduleTool(chain, name, args, label)
    await host.send({ requestId: label, botId: bot.botId, text: label, cwd: directory })
    await agent.whenIdle()
    return JSON.stringify(agent.session.snapshotEvents().slice(cursor).filter(event => event.type === 'tool/result'))
  }

  expect(await invoke('read', { path: 'sample.txt' }, 'masked', null)).toMatch(/unknown tool/)
  const pureChat = chain.adapter.requests[0]!
  expect(pureChat.tools?.map(schema => schema.name)).not.toContain('read')
  expect(await invoke('read', { path: 'sample.txt', offset: 2, limit: 1 }, 'page')).toContain('2: needle42')
  expect(await invoke('read', { path: 'linked.txt' }, 'link')).toMatch(/symlink/)
  expect(await invoke('write', { path: 'linked.txt', content: 'replace' }, 'link-write')).toMatch(/symlink/)
  expect(await invoke('read', { path: '../outside.txt' }, 'escape')).toMatch(/parent path segments/)
  expect(await invoke('read', { path: 'binary.txt' }, 'binary')).toMatch(/binary/)
  expect(await invoke('read', { path: 'exodus.sqlite' }, 'private', home)).toMatch(/Host state is private/)
  const glob = await invoke('glob', { pattern: '**/*.txt' }, 'glob')
  expect(glob).toContain('nested/sample.txt')
  expect(glob).not.toMatch(/linked\.txt|secret\.txt/)
  const grep = await invoke('grep', { pattern: 'needle[0-9]+', include: '*.txt' }, 'grep')
  expect(grep).toContain('needle42')
  expect(grep).toContain('needle23')
  expect(grep).not.toMatch(/secret\.txt|outer-canary/)
  expect(readFileSync(outside, 'utf8')).toBe('outer-canary')
  expect(host.listActionRequired({})).toEqual([])
}, 30_000)

it('requires real owner approval for write, edit, and sandboxed Bash and projects the operation', async () => {
  const { home, host, chain, bot, binding, agent } = await fixture()
  const cwd = join(home, 'workspace')
  mkdirSync(cwd)
  const target = join(cwd, 'note.txt')
  const outside = join(home, 'outside.txt')
  writeFileSync(outside, 'outside')
  symlinkSync(outside, join(cwd, 'escape.txt'))

  async function approveTool(
    name: string, args: Record<string, unknown>, id: string, summary: string, allow: boolean, checkPending: () => void,
  ) {
    const cursor = agent.session.snapshotEvents().length
    scheduleTool(chain, name, args, id)
    await host.send({ requestId: id, botId: bot.botId, text: id, cwd })
    try {
      const item = await approvalCard(host, binding.bindingId, id)
      expect(item).toMatchObject({ kind: 'native_approval', summary, payload: { toolName: name, callId: id } })
      checkPending()
      await host.respondActionRequired({ actionId: item.actionId, expectedVersion: item.version, decision: allow ? 'allow' : 'deny' })
    } finally {
      const turn = host.native.currentTurn(agent.session.id)
      if (turn !== null && host.listActionRequired({ bindingId: binding.bindingId }).length > 0) await host.stop({ bindingId: binding.bindingId, turn })
      await agent.whenIdle()
    }
    return JSON.stringify(agent.session.snapshotEvents().slice(cursor).filter(event => event.type === 'tool/result'))
  }

  await approveTool('write', { path: 'note.txt', content: 'before' }, 'write-reject', 'write note.txt (6 bytes)', false,
    () => expect(existsSync(target)).toBe(false))
  expect(existsSync(target)).toBe(false)
  await approveTool('write', { path: 'note.txt', content: 'before' }, 'write-allow', 'write note.txt (6 bytes)', true,
    () => expect(existsSync(target)).toBe(false))
  expect(readFileSync(target, 'utf8')).toBe('before')
  await approveTool('edit', { path: 'note.txt', oldString: 'before', newString: 'after' }, 'edit-reject', 'edit note.txt', false,
    () => expect(readFileSync(target, 'utf8')).toBe('before'))
  expect(readFileSync(target, 'utf8')).toBe('before')
  await approveTool('edit', { path: 'note.txt', oldString: 'before', newString: 'after' }, 'edit-allow', 'edit note.txt', true,
    () => expect(readFileSync(target, 'utf8')).toBe('before'))
  expect(readFileSync(target, 'utf8')).toBe('after')

  const marker = join(cwd, 'shell.txt')
  const command = `test ! -e ${JSON.stringify(outside)} && test ! -e escape.txt && test -z "$EXODUS_TOOL_ENV_CANARY" && printf confined > shell.txt && pwd`
  process.env.EXODUS_TOOL_ENV_CANARY = 'withhold-me'
  try {
    await approveTool('bash', { command }, 'bash-reject', `bash: ${command} (cwd: ${cwd})`, false,
      () => expect(existsSync(marker)).toBe(false))
    expect(existsSync(marker)).toBe(false)
    const result = await approveTool('bash', { command }, 'bash-allow', `bash: ${command} (cwd: ${cwd})`, true,
      () => expect(existsSync(marker)).toBe(false))
    expect(result).toContain(cwd)
    expect(readFileSync(marker, 'utf8')).toBe('confined')
    const timed = 'sleep 5; printf late > late.txt'
    const timeout = await approveTool('bash', { command: timed, timeoutMs: 40 }, 'bash-timeout', `bash: ${timed} (cwd: ${cwd})`, true,
      () => expect(existsSync(join(cwd, 'late.txt'))).toBe(false))
    expect(timeout).toContain('timed out after 40ms')
    expect(existsSync(join(cwd, 'late.txt'))).toBe(false)
  } finally {
    delete process.env.EXODUS_TOOL_ENV_CANARY
  }
}, 30_000)

it('requires the live Room write lease and terminates the Bash namespace on Turn cancellation', async () => {
  const { home, host, chain, bot, ctx } = await fixture()
  const cwd = join(home, 'room-project')
  mkdirSync(cwd)
  const { room } = host.createRoom({ requestId: 'room-sandbox', name: 'Workspace Room', coordinatorBotId: bot.botId })
  const command = 'printf started > started.txt; sleep 10; printf late > late.txt'
  const callId = 'room-shell'
  scheduleTool(chain, 'bash', { command }, callId)
  const result = await host.sendRoomMessage({ requestId: callId, roomId: room.roomId, cwd, text: 'Use the room workspace' })
  if (result.kind !== 'accepted') throw new Error('Room Turn was not accepted')
  const delivery = result.deliveries[0]!
  const agent = ctx.agents.get(delivery.dshSessionId as never)!
  const binding = delivery.bindingId
  const wait = await approvalCard(host, binding, callId)
  const turn = host.native.currentTurn(agent.session.id)!
  try {
    const lease = host.store.db.prepare('SELECT normalized_scope FROM workspace_write_leases WHERE owner_id = ?')
    expect(lease.get(roomTurnLeaseOwner(agent.session.id, turn))).toMatchObject({ normalized_scope: cwd })
    expect(existsSync(join(cwd, 'started.txt'))).toBe(false)
    await host.respondActionRequired({ actionId: wait.actionId, expectedVersion: wait.version, decision: 'allow' })
    await vi.waitFor(() => expect(readFileSync(join(cwd, 'started.txt'), 'utf8')).toBe('started'))
  } finally {
    await host.stop({ bindingId: binding, turn })
    await agent.whenIdle()
  }
  expect(existsSync(join(cwd, 'late.txt'))).toBe(false)
  await expect.poll(() => host.store.db.prepare('SELECT 1 FROM workspace_write_leases WHERE owner_id = ?')
    .get(roomTurnLeaseOwner(agent.session.id, turn))).toBeUndefined()
  expect(JSON.stringify(chain.adapter.requests[0]?.messages)).toContain('You are the Room Coordinator')
}, 30_000)
