import fs, { mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { nativeFixture } from './native-fixture.ts'

const fixture = nativeFixture()

it('injects the verified bytes when an editor replaces the pathname during prompt assembly', async () => {
  const { host, home, bot, agent, ctx, chain } = await fixture()
  const file = join(home, 'frozen.txt'), replacement = join(home, 'replacement.txt')
  writeFileSync(file, 'verified revision')
  writeFileSync(replacement, 'unverified replacement')
  let refreshing = false, swapped = false
  const refresh = ctx.systemPrompt.refreshContext.bind(ctx.systemPrompt)
  const duringAssembly = vi.spyOn(ctx.systemPrompt, 'refreshContext').mockImplementation((...args) => {
    refreshing = true
    try { return refresh(...args) } finally { refreshing = false }
  })
  const access = fs.accessSync
  const duringHistoryCheck = vi.spyOn(fs, 'accessSync').mockImplementation((path, mode) => {
    access(path, mode)
    if (refreshing && !swapped && realpathSync(path) === file) {
      renameSync(replacement, file)
      swapped = true
    }
  })
  syncBuiltinESMExports()
  try {
    const accepted = await host.send({ requestId: 'atomic-source', botId: bot.botId, text: 'read frozen source', fileRefs: [{ path: file }] })
    await agent.whenIdle()
    expect(swapped).toBe(true)
    expect(chain.adapter.requests).toHaveLength(1)
    const request = JSON.stringify(chain.adapter.requests[0])
    expect(request).toContain(`(sha256 ${accepted.snapshot.fileRefs[0]!.version}):\\nverified revision`)
    expect(request).not.toContain('unverified replacement')
  } finally {
    duringHistoryCheck.mockRestore()
    syncBuiltinESMExports()
    duringAssembly.mockRestore()
  }
}, 30_000)

it('ordinary cwd-less chat never gains native file/project cwd, and symlinked references cannot escape its authorized workspace', async () => {
  const { host, home, bot, agent, ctx } = await fixture()
  await host.send({ requestId: 'ordinary-chat', botId: bot.botId, text: 'ordinary conversation' }); await agent.whenIdle()
  const directory = ctx.get('workingDirectory') as { get(session: unknown): string }
  expect(() => directory.get(agent.session)).toThrow(/workspace/)
  await expect(host.send({ requestId: 'relative', botId: bot.botId, text: 'file', fileRefs: [{ path: 'relative.txt' }] })).rejects.toThrow(/require a workspace/)
  const outside = mkdtempSync(join(tmpdir(), 'outside-synthetic-'))
  try {
    writeFileSync(join(outside, 'secret.txt'), 'synthetic outside resource')
    symlinkSync(outside, join(home, 'escape'), 'dir')
    await expect(host.send({ requestId: 'escape', botId: bot.botId, text: 'file', cwd: home, fileRefs: [{ path: 'escape/secret.txt' }] })).rejects.toThrow(/outside/)
    expect(host.store.db.prepare('SELECT COUNT(*) AS n FROM accepted_requests').get()).toMatchObject({ n: 1 })
  } finally { rmSync(outside, { recursive: true, force: true }) }
}, 30_000)

it('blocks next-request replay when an old native resource path loses authorization, then recovers without changing identity when access is restored', async () => {
  const { host, home, bot, agent, chain } = await fixture()
  const file = join(home, 'authorized.txt')
  writeFileSync(file, 'authorized source')
  await host.send({ requestId: 'with-resource', botId: bot.botId, text: 'use source', cwd: home, fileRefs: [{ path: file }] }); await agent.whenIdle()
  expect(chain.adapter.requests).toHaveLength(1)
  rmSync(file)
  await host.send({ requestId: 'after-revocation', botId: bot.botId, text: 'continue' }); await agent.whenIdle()
  expect(chain.adapter.requests).toHaveLength(1)
  expect(agent.session.snapshotEvents().filter(event => event.type === 'turn/end').at(-1)?.data.reason.kind).toBe('error')
  writeFileSync(file, 'new authorized version')
  await host.send({ requestId: 'after-access-restore', botId: bot.botId, text: 'continue after restoring path authorization' }); await agent.whenIdle()
  expect(chain.adapter.requests).toHaveLength(2)
  expect(host.listBots().find(item => item.botId === bot.botId)?.lifecycleState).toBe('active')
}, 30_000)
