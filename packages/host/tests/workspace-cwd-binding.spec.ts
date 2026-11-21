import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FAKE_MODEL, FAKE_PROVIDER, guestPrincipal } from '@exodus/native-chain'
import { parseHostResult, parseWorkspaceResult, type WorkspaceSurfaceMethod } from '@exodus/protocol'
import { mainBindingForBot } from '../src/bindings.ts'
import { bootExodusHost, type ExodusHostChain } from '../src/boot.ts'
import { approvalCard, scheduleTool } from './native-tool-turn.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    await fn()
  }
})

describe('interactive directory browsing and live setBindingCwd', () => {
  it('browses directories, binds an external cwd with persistence, inherits cwd on send, and clears back to null', async () => {
    const base = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'exodus-cwd-bind-'))
    const home = join(base, 'home')
    const externalDir = join(base, 'external-project')
    const subA = join(base, 'alpha-dir')
    const subHidden = join(base, '.hidden-dir')
    const linkDir = join(base, 'symlink-dir')
    mkdirSync(home, { recursive: true })
    mkdirSync(join(externalDir, 'src'), { recursive: true })
    mkdirSync(subA, { recursive: true })
    mkdirSync(subHidden, { recursive: true })
    writeFileSync(join(externalDir, 'src', 'hello.ts'), 'export const greeting = "external"\n', 'utf8')
    symlinkSync(externalDir, linkDir)

    const chain: ExodusHostChain = await bootExodusHost(home, { testFakeProvider: true })
    const { ctx } = chain.chain
    const owner = ctx.connection.createPeer({ principal: { kind: 'owner' } })
    const guest = ctx.connection.createPeer({ principal: guestPrincipal() })
    cleanups.push(async () => {
      await Promise.all([owner.dispose(), guest.dispose()])
      await chain.dispose()
      rmSync(base, { recursive: true, force: true })
    })

    const invokeWorkspace = async <K extends WorkspaceSurfaceMethod>(method: K, request: unknown, peer = owner) => {
      const raw = await ctx.typertGateway.invoke({ peer, namespace: 'exodus-workspace', method, args: { request } })
      return parseWorkspaceResult(method, raw)
    }
    const invokeHost = async (method: string, request: unknown, peer = owner) => {
      const raw = await ctx.typertGateway.invoke({ peer, namespace: 'exodus', method, args: { request } })
      return parseHostResult(method as never, raw)
    }

    // 1. listDirectories returns sorted non-hidden directories, ancestors, and denies symlinks/relative/guest
    const listed = await invokeWorkspace('listDirectories', { path: base })
    expect(listed.status).toBe('ok')
    if (listed.status !== 'ok') throw new Error('expected ok listDirectories')
    expect(listed.value.currentPath).toBe(base)
    expect(listed.value.entries.map(e => e.name)).toEqual(['alpha-dir', 'external-project', 'home'])
    expect(listed.value.ancestors.at(-1)?.path).toBe(base)
    expect(await invokeWorkspace('listDirectories', { path: linkDir })).toMatchObject({ status: 'denied', reason: 'symlink_denied' })
    expect(await invokeWorkspace('listDirectories', { path: join(linkDir, 'src') })).toMatchObject({ status: 'denied', reason: 'symlink_denied' })
    expect(await invokeWorkspace('listDirectories', { path: 'relative/path' })).toMatchObject({ status: 'denied', reason: 'path_not_absolute' })
    await expect(invokeWorkspace('listDirectories', { path: base }, guest)).rejects.toMatchObject({ code: 'remote-access/denied' })

    // 2. Create Bot with null cwd, then bind externalDir via setBindingCwd RPC
    const bot = await chain.host.createBot({
      requestId: 'cwd-bot',
      name: 'CwdBot',
      defaultProviderId: FAKE_PROVIDER,
      defaultModelId: FAKE_MODEL,
      defaultEffort: 'low',
    })
    const initialBinding = mainBindingForBot(chain.host.store, bot.botId)!
    expect(initialBinding.cwd).toBeNull()

    // Symlink cwd must be rejected
    await expect(invokeHost('setBindingCwd', { bindingId: initialBinding.bindingId, cwd: linkDir })).rejects.toThrow(/symbolic link/)
    await expect(invokeHost('setBindingCwd', { bindingId: initialBinding.bindingId, cwd: externalDir }, guest)).rejects.toMatchObject({ code: 'remote-access/denied' })

    const updated = await invokeHost('setBindingCwd', {
      bindingId: initialBinding.bindingId, cwd: externalDir, expectedVersion: initialBinding.version,
    }) as {
      bindingId: string
      cwd: string | null
      version: number
    }
    expect(updated.cwd).toBe(externalDir)
    expect(updated.version).toBe(initialBinding.version + 1)
    await expect(invokeHost('setBindingCwd', {
      bindingId: initialBinding.bindingId, cwd: subA, expectedVersion: initialBinding.version,
    })).rejects.toThrow(/version .* does not match/)

    // 3. External root is authorized in workspace-surface RPCs
    const treeRes = await invokeWorkspace('tree', { bindingId: initialBinding.bindingId })
    expect(treeRes.status).toBe('ok')
    if (treeRes.status !== 'ok') throw new Error('expected ok tree for bound external dir')
    expect(treeRes.value.resolvedRoot).toBe(externalDir)
    expect(treeRes.value.files.map(f => f.path)).toContain('src/hello.ts')

    const fileRes = await invokeWorkspace('readFile', { bindingId: initialBinding.bindingId, path: 'src/hello.ts' })
    expect(fileRes.status).toBe('ok')
    if (fileRes.status !== 'ok') throw new Error('expected ok readFile for bound external dir')
    expect(fileRes.value.content).toContain('external')

    // 4. host.send with omitted cwd inherits binding.cwd, while explicit cwd: null stays null
    const inheritedSend = await chain.host.send({
      requestId: 'send-inherit-cwd',
      botId: bot.botId,
      text: 'Inspect bound cwd',
    })
    expect(inheritedSend.snapshot.cwd).toBe(externalDir)

    const pureChatSend = await chain.host.send({
      requestId: 'send-explicit-null-cwd',
      botId: bot.botId,
      cwd: null,
      text: 'Pure chat turn',
    })
    expect(pureChatSend.snapshot.cwd).toBeNull()

    // 5. Clear binding cwd back to null -> omitted cwd returns to null
    const cleared = await invokeHost('setBindingCwd', { bindingId: initialBinding.bindingId, cwd: null }) as {
      cwd: string | null
      version: number
    }
    expect(cleared.cwd).toBeNull()
    expect(cleared.version).toBe(updated.version + 1)

    const afterClearSend = await chain.host.send({
      requestId: 'send-after-clear-cwd',
      botId: bot.botId,
      text: 'After clearing cwd',
    })
    expect(afterClearSend.snapshot.cwd).toBeNull()
  }, 30_000)

  it('restores the exact DSH writable root for a cold Session and requires approval before writing', async () => {
    const base = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'exodus-cwd-restart-'))
    const home = join(base, 'home')
    const cwd = join(base, 'external')
    mkdirSync(cwd)
    let chain = await bootExodusHost(home, { testFakeProvider: true })
    cleanups.push(async () => {
      await chain.dispose()
      rmSync(base, { recursive: true, force: true })
    })
    const bot = await chain.host.createBot({ name: 'Recovered', defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL })
    const binding = mainBindingForBot(chain.host.store, bot.botId)!
    chain.host.setBindingCwd({ bindingId: binding.bindingId, cwd })
    await chain.dispose()
    chain = await bootExodusHost(home, { testFakeProvider: true })
    const { host, chain: { ctx } } = chain
    expect(ctx.agents.get(binding.dshSessionId as never)).toBeUndefined()
    const resolved = await ctx.sessionController.resolveAgent(binding.dshSessionId as never)
    if ('error' in resolved) throw resolved.error
    const { agent } = resolved
    const roots = () => ctx.sandboxPolicy.resolve({ session: agent.session }).additionalWritableRoots
    expect(roots()).toEqual([cwd])
    const path = join(cwd, 'note.txt')
    for (const decision of ['deny', 'allow'] as const) {
      const id = `restart-${decision}`
      scheduleTool(chain.chain, 'write', { path: 'note.txt', content: 'recovered' }, id)
      await host.send({ requestId: id, botId: bot.botId, text: 'write a note' })
      const item = await approvalCard(host, binding.bindingId, id)
      expect(existsSync(path)).toBe(false)
      await host.respondActionRequired({ actionId: item.actionId, expectedVersion: item.version, decision })
      await agent.whenIdle()
    }
    expect(readFileSync(path, 'utf8')).toBe('recovered')

    const { room } = host.createRoom({ requestId: 'external-room', name: 'External Room', coordinatorBotId: bot.botId })
    const sent = await host.sendRoomMessage({ requestId: 'external-room-send', roomId: room.roomId, cwd, text: 'Use the project' })
    expect(sent.kind).toBe('accepted')
    if (sent.kind !== 'accepted') throw new Error('Room delivery rejected')
    await ctx.agents.get(sent.deliveries[0]!.dshSessionId as never)?.whenIdle()

    host.setBindingCwd({ bindingId: binding.bindingId, cwd: null })
    expect(roots() ?? []).toEqual([])
  }, 30_000)

  it('keeps a saved root identity when its directory is replaced by a symlink', async () => {
    const base = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'exodus-cwd-root-'))
    const cwd = join(base, 'project')
    const renamed = join(base, 'renamed')
    mkdirSync(cwd)
    const chain = await bootExodusHost(join(base, 'home'), { testFakeProvider: true })
    cleanups.push(async () => {
      await chain.dispose()
      rmSync(base, { recursive: true, force: true })
    })
    const bot = await chain.host.createBot({ name: 'Root', defaultProviderId: FAKE_PROVIDER, defaultModelId: FAKE_MODEL })
    const binding = mainBindingForBot(chain.host.store, bot.botId)!
    chain.host.setBindingCwd({ bindingId: binding.bindingId, cwd })
    renameSync(cwd, renamed)
    symlinkSync(renamed, cwd)
    const { ctx } = chain.chain
    const owner = ctx.connection.createPeer({ principal: { kind: 'owner' } })
    try {
      for (const method of ['tree', 'gitDiff', 'ideContext', 'readFile'] as const) {
        const request = method === 'readFile' ? { bindingId: binding.bindingId, path: 'note.txt' } : { bindingId: binding.bindingId }
        const raw = await ctx.typertGateway.invoke({ peer: owner, namespace: 'exodus-workspace', method, args: { request } })
        expect(parseWorkspaceResult(method, raw)).toMatchObject({ status: 'denied', reason: 'symlink_denied' })
      }
      await expect(chain.host.send({ requestId: 'missing-root', botId: bot.botId, text: 'Use the project' })).rejects.toThrow(/symbolic links/)
    } finally { await owner.dispose() }
  }, 30_000)
})
