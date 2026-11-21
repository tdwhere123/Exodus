import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { mountNativeBrowser } from '@exodus/native-chain'
import type { DeepSeekAccountStateView, ModelProviderConnectionView } from '@exodus/protocol'
import { mainBindingForBot } from '../src/bindings.ts'
import { bootExodusHost, type ExodusHostChain } from '../src/boot.ts'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const fn of cleanups.splice(0)) {
    await fn()
  }
})

function createMockDeepSeekPlatform() {
  const token = 'ds_oauth_loopback_secret_123456'
  let lastRedirectUri: string | null = null
  let lastState: string | null = null
  let logoutCount = 0
  let cancelCount = 0
  const inferenceAuthHeaders: (string | undefined)[] = []

  let origin = ''
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', origin || 'http://127.0.0.1')
    const okEnvelope = (bizData: unknown) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ code: 0, data: { biz_code: 0, biz_data: bizData } }))
    }

    if (req.method === 'POST' && url.pathname === '/auth-api/v0/dsh/auth_init') {
      let body = ''
      req.setEncoding('utf8')
      req.on('data', chunk => { body += chunk })
      req.on('end', () => {
        const parsed = JSON.parse(body) as { state: string, redirect_uri: string }
        lastState = parsed.state
        lastRedirectUri = parsed.redirect_uri
        okEnvelope({
          authorize_url: `${origin}/dsh/authorize?state=${encodeURIComponent(parsed.state)}`,
          authorize_id: 'auth-loop-1',
          expires_in: 300,
        })
      })
      return
    }
    if (req.method === 'POST' && url.pathname === '/auth-api/v0/dsh/auth_exchange') {
      okEnvelope({
        token,
        authorized_url: `${origin}/dsh/authorized`,
        user: {
          id: 'uid-loop-1',
          email: 'm***@example.com',
          id_profile: { name: 'Loopback DeepSeek User', picture: null },
        },
      })
      return
    }
    if (req.method === 'POST' && url.pathname === '/auth-api/v0/dsh/auth_cancel') {
      cancelCount += 1
      okEnvelope({})
      return
    }
    if (req.method === 'GET' && url.pathname === '/auth-api/v0/users/current') {
      if (req.headers['x-dsh-auth-token'] !== token) { res.writeHead(401).end(); return }
      okEnvelope({
        id: 'uid-loop-1',
        email: 'm***@example.com',
        id_profile: { name: 'Loopback DeepSeek User', picture: null },
      })
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/v0/users/get_user_summary') {
      if (req.headers['x-dsh-auth-token'] !== token) { res.writeHead(401).end(); return }
      okEnvelope({
        normal_wallets: [{ currency: 'CNY', balance: '88.50' }],
        bonus_wallets: [],
      })
      return
    }
    if (req.method === 'POST' && url.pathname === '/auth-api/v0/users/logout') {
      logoutCount += 1
      okEnvelope({})
      return
    }
    if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
      inferenceAuthHeaders.push(req.headers.authorization)
      if (req.headers.authorization !== `Bearer ${token}`) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: 'unauthorized' } }))
        return
      }
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' })
      res.write(`data: ${JSON.stringify({ id: '1', choices: [{ index: 0, delta: { content: 'oauth-reply-ok' }, finish_reason: 'stop' }] })}\n\n`)
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }
    res.writeHead(404).end()
  })

  return new Promise<{
    readonly origin: string
    readonly token: string
    readonly inferenceAuthHeaders: readonly (string | undefined)[]
    getLogoutCount(): number
    getCancelCount(): number
    getLastRedirect(): { readonly redirectUri: string | null, readonly state: string | null }
    close(): Promise<void>
  }>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo
      origin = `http://127.0.0.1:${addr.port}`
      resolve({
        origin,
        token,
        inferenceAuthHeaders,
        getLogoutCount: () => logoutCount,
        getCancelCount: () => cancelCount,
        getLastRedirect: () => ({ redirectUri: lastRedirectUri, state: lastState }),
        close: () => new Promise<void>(done => { server.close(() => done()) }),
      })
    })
  })
}

describe('DeepSeek Account OAuth and credential file import', () => {
  it('completes browser OAuth callback, activates catalog & inference, and signs out cleanly', async () => {
    const home = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'exodus-oauth-'))
    const platform = await createMockDeepSeekPlatform()
    const chain: ExodusHostChain = await bootExodusHost(home, {
      accountConfig: {
        platformOrigin: platform.origin,
        harnessOrigin: platform.origin,
        inferenceOrigin: platform.origin,
        allowLoopbackHttp: true,
        rewriteBrowserOrigin: true,
      },
    })
    const browserHost = await mountNativeBrowser(chain.chain)
    const { ctx } = chain.chain
    const owner = ctx.connection.createPeer({ principal: { kind: 'owner' } })
    cleanups.push(async () => {
      await owner.dispose()
      await chain.dispose()
      await platform.close()
      rmSync(home, { recursive: true, force: true })
    })

    const invokeModels = <T>(method: string, request: unknown) =>
      ctx.typertGateway.invoke({ peer: owner, namespace: 'exodus-models', method, args: { request } }) as Promise<T>

    // 1. Initial signed-out state
    const initial = await invokeModels<DeepSeekAccountStateView>('getAccountState', {})
    expect(initial).toMatchObject({ available: true, signedIn: false, signingIn: false })

    // 2. Start & cancel sign-in
    const cancelledStart = await invokeModels<DeepSeekAccountStateView>('startAccountSignIn', {
      callbackOrigin: browserHost.origin,
    })
    expect(cancelledStart.signingIn).toBe(true)
    expect(cancelledStart.attemptId).toBeTruthy()
    expect(cancelledStart.signInUrl).toContain(`${platform.origin}/dsh/authorize`)
    const cancelled = await invokeModels<DeepSeekAccountStateView>('cancelAccountSignIn', {
      attemptId: cancelledStart.attemptId!,
    })
    expect(cancelled.signingIn).toBe(false)
    expect(cancelled.signedIn).toBe(false)
    await expect.poll(() => platform.getCancelCount()).toBe(1)

    // 3. Start sign-in and simulate browser callback redirect to /oauth/callback on mounted webServer
    const started = await invokeModels<DeepSeekAccountStateView>('startAccountSignIn', {
      callbackOrigin: browserHost.origin,
    })
    expect(started.signingIn).toBe(true)
    const { redirectUri, state } = platform.getLastRedirect()
    expect(redirectUri).toBe(`${browserHost.origin}/oauth/callback`)

    const callbackUrl = new URL(redirectUri!)
    callbackUrl.searchParams.set('code', 'code-loop-999')
    callbackUrl.searchParams.set('state', state!)
    const callbackRes = await fetch(callbackUrl, { redirect: 'manual' })
    expect(callbackRes.status).toBe(302)
    expect(callbackRes.headers.get('location')).toContain(`${platform.origin}/dsh/authorized`)

    // 4. Account state shows user profile & balance, never leaking token; catalog & connection are ready
    const signedIn = await invokeModels<DeepSeekAccountStateView>('getAccountState', {})
    expect(JSON.stringify(signedIn)).not.toContain(platform.token)
    expect(signedIn).toMatchObject({
      available: true,
      signedIn: true,
      signingIn: false,
      userName: 'Loopback DeepSeek User',
      balanceText: '88.50 CNY',
    })

    const connections = await invokeModels<readonly ModelProviderConnectionView[]>('listConnections', {})
    const dsConn = connections.find(c => c.providerId === 'deepseek')
    expect(dsConn?.registered).toBe(true)
    expect(dsConn?.credential).toMatchObject({ configured: true, source: 'deepseek_account' })
    expect(await chain.host.catalog()).toContainEqual(expect.objectContaining({ providerId: 'deepseek', modelId: 'deepseek-chat' }))

    // 5. Inference uses the DeepSeek Account bearer token
    const bot = await chain.host.createBot({
      requestId: 'oauth-bot',
      name: 'OAuthBot',
      defaultProviderId: 'deepseek',
      defaultModelId: 'deepseek-chat',
      defaultEffort: 'off',
    })
    const binding = mainBindingForBot(chain.host.store, bot.botId)!
    await chain.host.send({ requestId: 'oauth-send', botId: bot.botId, text: 'hello oauth' })
    await ctx.agents.get(binding.dshSessionId as never)!.whenIdle()
    expect(platform.inferenceAuthHeaders).toEqual([`Bearer ${platform.token}`])
    const events = await chain.host.native.readSessionEvents(binding.dshSessionId)
    expect(JSON.stringify(events.findLast(ev => ev.type === 'assistant/message')?.data)).toContain('oauth-reply-ok')

    // 6. Sign out clears grant, unregisters deepseek, and triggers platform logout
    const signedOut = await invokeModels<DeepSeekAccountStateView>('signOutAccount', {})
    expect(signedOut.signedIn).toBe(false)
    expect((await chain.host.catalog()).some(c => c.providerId === 'deepseek')).toBe(false)
    await expect.poll(() => platform.getLogoutCount()).toBeGreaterThanOrEqual(1)

    const pending = await invokeModels<DeepSeekAccountStateView>('startAccountSignIn', { callbackOrigin: browserHost.origin })
    expect(pending.signingIn).toBe(true)
    const pendingCallback = new URL('/oauth/callback', browserHost.origin)
    expect((await fetch(pendingCallback)).status).toBe(400)
    await chain.unloadHost()
    expect((await fetch(pendingCallback)).status).toBe(404)
    expect(ctx.get('deepseekAccount')).toBeUndefined()
    expect(ctx.get('authorization')).toBeUndefined()
  }, 30_000)

  it('imports JSON, KEY=VALUE, and raw credential files with 0600 storage and rejects symlinks and oversized files', async () => {
    const base = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'exodus-cred-import-'))
    const home = join(base, 'home')
    const chain: ExodusHostChain = await bootExodusHost(home)
    const { ctx } = chain.chain
    const owner = ctx.connection.createPeer({ principal: { kind: 'owner' } })
    cleanups.push(async () => {
      await owner.dispose()
      await chain.dispose()
      rmSync(base, { recursive: true, force: true })
    })

    const invokeModels = <T>(method: string, request: unknown) =>
      ctx.typertGateway.invoke({ peer: owner, namespace: 'exodus-models', method, args: { request } }) as Promise<T>

    expect(ctx.get('webServer')).toBeUndefined()
    await expect(invokeModels('startAccountSignIn', { callbackOrigin: 'http://127.0.0.1:4567' })).resolves.toMatchObject({
      signedIn: false, signingIn: false, signInUrl: null, error: 'protocol',
    })

    // 1. JSON with tokens.access_token
    const jsonFile = join(base, 'auth.json')
    const jsonSecret = 'sk-imported-json-token-777'
    writeFileSync(jsonFile, JSON.stringify({ tokens: { access_token: jsonSecret } }), 'utf8')
    const jsonRes = await invokeModels<ModelProviderConnectionView>('importCredentialFile', {
      providerId: 'openai',
      filePath: jsonFile,
    })
    expect(JSON.stringify(jsonRes)).not.toContain(jsonSecret)
    expect(jsonRes.registered).toBe(true)
    expect(jsonRes.credential.configured).toBe(true)
    expect((await ctx.credentials.resolve(credentialRef('OPENAI_API_KEY')))?.value).toBe(jsonSecret)
    const credFileMode = statSync(join(home, '.dsh', '.credentials.yaml')).mode & 0o777
    expect(credFileMode).toBe(0o600)

    // 2. KEY=VALUE env-style file
    const envFile = join(base, 'keys.env')
    const envSecret = 'sk-imported-env-secret-888'
    writeFileSync(envFile, `# comment\nexport ANTHROPIC_API_KEY="${envSecret}"\n`, 'utf8')
    const envRes = await invokeModels<ModelProviderConnectionView>('importCredentialFile', {
      providerId: 'anthropic',
      filePath: envFile,
    })
    expect(JSON.stringify(envRes)).not.toContain(envSecret)
    expect((await ctx.credentials.resolve(credentialRef('ANTHROPIC_API_KEY')))?.value).toBe(envSecret)

    const rawFile = join(base, 'raw.key')
    const rawSecret = 'test-raw-credential-42'
    writeFileSync(rawFile, rawSecret)
    expect(JSON.stringify(await invokeModels('importCredentialFile', { providerId: 'gemini', filePath: rawFile }))).not.toContain(rawSecret)
    expect((await ctx.credentials.resolve(credentialRef('GEMINI_API_KEY')))?.value).toBe(rawSecret)

    // 3. Reject symlinks, relative paths, and >65536 byte files
    const symlinkFile = join(base, 'symlink-auth.json')
    symlinkSync(jsonFile, symlinkFile)
    await expect(invokeModels('importCredentialFile', { providerId: 'gemini', filePath: symlinkFile })).rejects.toThrow(/symbolic link/)
    const directoryLink = join(base, 'linked-directory')
    symlinkSync(base, directoryLink)
    await expect(invokeModels('importCredentialFile', { providerId: 'gemini', filePath: join(directoryLink, 'auth.json') })).rejects.toThrow(/symbolic link/)
    await expect(invokeModels('importCredentialFile', { providerId: 'gemini', filePath: 'relative/auth.json' })).rejects.toThrow(/absolute/)

    const hugeFile = join(base, 'huge.txt')
    writeFileSync(hugeFile, 'x'.repeat(65_537), 'utf8')
    await expect(invokeModels('importCredentialFile', { providerId: 'gemini', filePath: hugeFile })).rejects.toThrow(/65536/)

    // Never leaks imported secrets into SQLite
    const sqliteBytes = readFileSync(join(home, 'exodus.sqlite'))
    expect(sqliteBytes.includes(Buffer.from(jsonSecret, 'utf8'))).toBe(false)
    expect(sqliteBytes.includes(Buffer.from(envSecret, 'utf8'))).toBe(false)
    expect(sqliteBytes.includes(Buffer.from(rawSecret, 'utf8'))).toBe(false)
  }, 30_000)
})
