import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { mountNativeBrowser } from '@exodus/native-chain'
import type { Page } from 'playwright'
import type { ExodusHostChain } from '../src/boot.ts'

export const FAKE_MARKERS = ['Exodus fake provider', 'Fake Model', 'exodus-fake'] as const
export const CHARTER_RULE = '始终以简洁温润的中文回复，并在结尾附上【苔痕】'
export const LOOPBACK_PROVIDER = 'loopback-reasoner'
export const LOOPBACK_MODEL = 'deepseek-reasoner'
export const LOOPBACK_KEY = 'sk-wave4-loopback-journey'
export const SCREENSHOT_DIR = '/home/tdwhere/.t3/userdata/providers/antigravity/ac0a3dfd6dddb20962cecff6ee5fe65e19d3923be20e52c5ab52ff877f7e4c32/antigravity-acp/brain/9a55b4e6-d047-4209-a33a-cae64f5e4e0e'

export type RecordedChat = {
  readonly body: Record<string, unknown>
  readonly authorization: string | undefined
}

export type JourneyLoopback = {
  readonly origin: string
  readonly baseURL: string
  readonly recorded: RecordedChat[]
  close(): Promise<void>
}

type ToolCall = { readonly id: string, readonly name: string, readonly args: Record<string, unknown> }

function sse(res: ServerResponse, payload: unknown): void {
  res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

function emitText(res: ServerResponse, text: string): void {
  sse(res, { id: 'wave4', choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }] })
  sse(res, { id: 'wave4', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 16, completion_tokens: 12, total_tokens: 28 } })
  res.write('data: [DONE]\n\n')
  res.end()
}

function emitTool(res: ServerResponse, call: ToolCall): void {
  const args = JSON.stringify(call.args)
  sse(res, { id: 'wave4', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: call.id, type: 'function', function: { name: call.name, arguments: '' } }] }, finish_reason: null }] })
  sse(res, { id: 'wave4', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: args } }] }, finish_reason: null }] })
  sse(res, { id: 'wave4', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
  res.write('data: [DONE]\n\n')
  res.end()
}

function scriptedReply(
  body: Record<string, unknown>,
  res: ServerResponse,
  tools: { read: boolean, write: boolean },
): void {
  const messages = Array.isArray(body.messages) ? body.messages as Record<string, unknown>[] : []
  const last = messages.at(-1)
  if (last?.role === 'tool') {
    if (tools.write) {
      emitText(res, '已在工作区写入 notes.txt，沙箱命令执行完成。')
      return
    }
    tools.write = true
    emitTool(res, { id: 'call_write', name: 'write', args: { path: 'notes.txt', content: 'sandbox-ok\n' } })
    return
  }
  const blob = JSON.stringify(messages)
  if (!tools.read && (blob.includes('README.md') || blob.includes('notes.txt'))) {
    tools.read = true
    emitTool(res, { id: 'call_read', name: 'read', args: { path: 'README.md' } })
    return
  }
  emitText(res, '我是 Moss，你的长期对话伙伴。')
}

function jsonOk(res: ServerResponse, bizData: unknown): void {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ code: 0, data: { biz_code: 0, biz_data: bizData } }))
}

function handleOauth(req: IncomingMessage, res: ServerResponse, origin: string, url: URL): boolean {
  if (req.method === 'POST' && url.pathname === '/auth-api/v0/dsh/auth_init') {
    jsonOk(res, { authorize_url: `${origin}/dsh/authorize?state=wave4`, authorize_id: 'auth-wave4', expires_in: 300 })
    return true
  }
  if (req.method === 'POST' && url.pathname === '/auth-api/v0/dsh/auth_cancel') {
    jsonOk(res, {})
    return true
  }
  if (req.method === 'GET' && url.pathname === '/auth-api/v0/users/current') {
    res.writeHead(401).end()
    return true
  }
  return false
}

export async function createJourneyLoopback(): Promise<JourneyLoopback> {
  const recorded: RecordedChat[] = []
  const tools = { read: false, write: false }
  let origin = ''
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', origin || 'http://127.0.0.1')
    if (handleOauth(req, res, origin, url)) return
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: LOOPBACK_MODEL, object: 'model' }] }))
      return
    }
    if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
      let raw = ''
      req.setEncoding('utf8')
      req.on('data', chunk => { raw += chunk })
      req.on('end', () => {
        let body: Record<string, unknown> = {}
        try { body = JSON.parse(raw) as Record<string, unknown> } catch { body = { raw } }
        recorded.push({ body, authorization: req.headers.authorization })
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' })
        scriptedReply(body, res, tools)
      })
      return
    }
    res.writeHead(404).end()
  })
  return new Promise((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo
      origin = `http://127.0.0.1:${addr.port}`
      resolveListen({
        origin,
        baseURL: `${origin}/v1`,
        recorded,
        close: () => new Promise(done => { server.close(() => done()) }),
      })
    })
  })
}

export function writeCredentialFile(filePath: string): void {
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, `${JSON.stringify({ api_key: LOOPBACK_KEY })}\n`, { mode: 0o600 })
  chmodSync(filePath, 0o600)
}

export function createCeladonGitRepo(workspaceDir: string): void {
  mkdirSync(join(workspaceDir, 'src'), { recursive: true })
  writeFileSync(join(workspaceDir, 'README.md'), '# Celadon Glass\n\nWorkspace for Moss.\n', 'utf8')
  writeFileSync(join(workspaceDir, 'src', 'hello.ts'), 'export const hello = "moss"\n', 'utf8')
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'Wave4 Journey',
    GIT_AUTHOR_EMAIL: 'wave4@example.com',
    GIT_COMMITTER_NAME: 'Wave4 Journey',
    GIT_COMMITTER_EMAIL: 'wave4@example.com',
  }
  execFileSync('git', ['init', '-b', 'feat/celadon-glass'], { cwd: workspaceDir, env, stdio: 'ignore' })
  execFileSync('git', ['add', 'README.md', 'src/hello.ts'], { cwd: workspaceDir, env, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'seed celadon workspace'], { cwd: workspaceDir, env, stdio: 'ignore' })
}

export async function launchLiveBrowser(chain: ExodusHostChain['chain']): Promise<{
  readonly browser: Awaited<ReturnType<Awaited<typeof import('playwright')>['chromium']['launch']>>
  readonly page: Page
  readonly entryUrl: string
  readonly errors: string[]
  close(): Promise<void>
}> {
  process.env.PLAYWRIGHT_BROWSERS_PATH = resolve('.cache/browser')
  const { chromium } = await import('playwright')
  const { entryUrl } = await mountNativeBrowser(chain)
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(20_000)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Network.overrideNetworkState', {
    offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1, connectionType: 'ethernet',
  })
  await cdp.detach()
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  const url = new URL(entryUrl)
  url.hash = 'mode=live'
  await page.goto(url.toString())
  await page.locator('[data-exodus-shell="true"][data-mode="live"]').waitFor({ timeout: 20_000 })
  return {
    browser,
    page,
    entryUrl: url.toString(),
    errors,
    async close() { await browser.close() },
  }
}

export async function saveWave4Shot(page: Page, name: string): Promise<void> {
  const dirs = [SCREENSHOT_DIR]
  if (process.env.EXODUS_SANDBOX) dirs.push(join(process.env.EXODUS_SANDBOX, 'wave4-screenshots'))
  dirs.push(join(resolve('.'), '.cache', 'wave4-screenshots'))
  let saved = 0
  for (const dir of dirs) {
    try {
      mkdirSync(dir, { recursive: true })
      await page.screenshot({ path: join(dir, name), type: 'png' })
      saved += 1
    } catch { /* confined /home is tmpfs; keep other writable targets */ }
  }
  if (saved === 0) throw new Error(`failed to write screenshot ${name}`)
}

export function haystackHasFake(text: string): boolean {
  return FAKE_MARKERS.some(marker => text.includes(marker))
}
