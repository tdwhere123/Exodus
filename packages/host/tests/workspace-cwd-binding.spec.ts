import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { FAKE_MODEL, FAKE_PROVIDER, guestPrincipal } from '@exodus/native-chain'
import { parseHostResult, parseWorkspaceResult, type WorkspaceSurfaceMethod } from '@exodus/protocol'
import { mainBindingForBot } from '../src/bindings.ts'
import { bootExodusHost, type ExodusHostChain } from '../src/boot.ts'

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

    const updated = await invokeHost('setBindingCwd', { bindingId: initialBinding.bindingId, cwd: externalDir }) as {
      bindingId: string
      cwd: string | null
      version: number
    }
    expect(updated.cwd).toBe(externalDir)
    expect(updated.version).toBe(initialBinding.version + 1)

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
})
