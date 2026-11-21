import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Browser } from 'playwright'
import { bootHost, FAKE_MODEL, FAKE_PROVIDER, guestPrincipal, mountNativeBrowser } from '@exodus/native-chain'
import { parseWorkspaceResult, type WorkspaceSurfaceMethod } from '@exodus/protocol'
import { mountExodusHost } from '../src/plugin.ts'

function git(cwd: string, args: readonly string[]): void {
  execFileSync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 'Test Author',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test Author',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
    stdio: 'ignore',
  })
}

function createTempGitWorkspace(baseTempDir: string): {
  readonly workspaceDir: string
  readonly outsideFile: string
} {
  const workspaceDir = join(baseTempDir, 'repo')
  const outsideFile = join(baseTempDir, 'outside.txt')
  mkdirSync(join(workspaceDir, 'src'), { recursive: true })
  mkdirSync(join(workspaceDir, 'assets'), { recursive: true })
  mkdirSync(join(workspaceDir, 'node_modules', 'pkg'), { recursive: true })
  mkdirSync(join(workspaceDir, '.local'), { recursive: true })

  writeFileSync(outsideFile, 'SECRET_OUTSIDE_WORKSPACE\n', 'utf8')
  writeFileSync(join(workspaceDir, 'README.md'), '# Demo Workspace\n\nInitial overview.\n', 'utf8')
  writeFileSync(join(workspaceDir, 'src', 'app.ts'), 'export const version = 1\nexport const label = "alpha"\n', 'utf8')
  writeFileSync(join(workspaceDir, 'src', 'notes.md'), '# Architecture Notes\n\n- Real read-only preview\n- Strictly contained\n', 'utf8')
  writeFileSync(join(workspaceDir, 'node_modules', 'pkg', 'index.js'), 'module.exports = {}\n', 'utf8')
  writeFileSync(join(workspaceDir, '.local', 'internal.txt'), 'skip me\n', 'utf8')
  writeFileSync(join(workspaceDir, 'assets', 'bin.dat'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]))

  git(workspaceDir, ['init', '-b', 'main'])
  git(workspaceDir, ['add', 'README.md', 'src/app.ts', 'src/notes.md'])
  git(workspaceDir, ['commit', '-m', 'initial commit'])

  // Unstaged tracked edit + untracked text file + adversarial symlinks
  writeFileSync(join(workspaceDir, 'src', 'app.ts'), 'export const version = 2\nexport const label = "beta"\nexport const live = true\n', 'utf8')
  writeFileSync(join(workspaceDir, 'src', 'new-feature.ts'), 'export function greet(): string {\n  return "hello"\n}\n', 'utf8')
  symlinkSync(outsideFile, join(workspaceDir, 'link-escape.txt'))
  symlinkSync('/etc/hosts', join(workspaceDir, 'link-hosts'))

  return { workspaceDir, outsideFile }
}

async function bootTempWorkspaceHost(homeDir: string, workspaceDir: string) {
  const chain = await bootHost(homeDir, { testFakeProvider: true })
  const plugin = await mountExodusHost(chain.ctx, {
    databasePath: join(homeDir, 'exodus.sqlite'),
    workspaceRoot: workspaceDir,
  })
  return {
    chain,
    host: plugin.host,
    async dispose() {
      await plugin.dispose()
      await chain.dispose()
    },
  }
}

describe('authorized WorkspaceSurfacePort (exodus-workspace/*) and live IDE workbench', () => {
  it('reads tree, file, gitDiff, ideContext and denies traversal, symlink escapes, binaries, and guest access', async () => {
    const tempBase = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'exodus-ws-rpc-'))
    const nonGitDir = join(tempBase, 'plain-dir')
    mkdirSync(nonGitDir, { recursive: true })
    const { workspaceDir } = createTempGitWorkspace(tempBase)
    const homeDir = join(workspaceDir, 'host-data')
    mkdirSync(homeDir)
    writeFileSync(join(homeDir, 'local-state.txt'), 'private Host test data')

    const fixture = await bootTempWorkspaceHost(homeDir, workspaceDir)
    const { ctx } = fixture.chain
    const owner = ctx.connection.createPeer({ principal: { kind: 'owner' } })
    const guest = ctx.connection.createPeer({ principal: guestPrincipal() })
    const invoke = async <K extends WorkspaceSurfaceMethod>(method: K, request: unknown, peer = owner) => {
      const raw = await ctx.typertGateway.invoke({ peer, namespace: 'exodus-workspace', method, args: { request } })
      return parseWorkspaceResult(method, raw)
    }

    try {
      // 1. Tree: real files & git markers, skipping node_modules/.local/.git/symlinks
      const treeRes = await invoke('tree', {})
      expect(treeRes.status).toBe('ok')
      if (treeRes.status !== 'ok') throw new Error('expected ok tree')
      expect(treeRes.dataSource).toBe('live')
      expect(treeRes.value.branch).toBe('main')
      const paths = treeRes.value.files.map(f => f.path)
      expect(paths).toContain('README.md')
      expect(paths).toContain('src/app.ts')
      expect(paths).toContain('src/notes.md')
      expect(paths).toContain('src/new-feature.ts')
      expect(paths.some(p => p.includes('node_modules') || p.includes('.local') || p.includes('.git'))).toBe(false)
      expect(paths).not.toContain('link-escape.txt')
      expect(paths).not.toContain('link-hosts')
      expect(paths).not.toContain('host-data/local-state.txt')

      // 2. readFile: real UTF-8 + sha256 version fingerprint
      const mdRes = await invoke('readFile', { path: 'src/notes.md' })
      expect(mdRes.status).toBe('ok')
      if (mdRes.status !== 'ok') throw new Error('expected ok readFile')
      expect(mdRes.value.language).toBe('markdown')
      expect(mdRes.value.content).toContain('# Architecture Notes')
      expect(mdRes.value.version).toMatch(/^[a-f0-9]{64}$/)
      expect(mdRes.value.truncated).toBe(false)

      // 3. Adversarial containment checks (traversal, absolute outside, symlinks, NUL binary, bad cwd)
      await expect(invoke('readFile', { path: '../outside.txt' })).resolves.toEqual({
        status: 'denied', dataSource: 'live', reason: 'path_outside_workspace',
      })
      await expect(invoke('readFile', { path: '/etc/hosts' })).resolves.toEqual({
        status: 'denied', dataSource: 'live', reason: 'path_outside_workspace',
      })
      await expect(invoke('readFile', { path: 'link-escape.txt' })).resolves.toEqual({
        status: 'denied', dataSource: 'live', reason: 'symlink_denied',
      })
      await expect(invoke('readFile', { path: 'link-hosts' })).resolves.toEqual({
        status: 'denied', dataSource: 'live', reason: 'symlink_denied',
      })
      await expect(invoke('readFile', { path: 'assets/bin.dat' })).resolves.toEqual({
        status: 'denied', dataSource: 'live', reason: 'binary_not_supported',
      })
      await expect(invoke('readFile', { path: 'host-data/local-state.txt' })).resolves.toMatchObject({
        status: 'denied', reason: 'host_state_private',
      })
      await expect(invoke('tree', { cwd: '../' })).resolves.toEqual({
        status: 'denied', dataSource: 'live', reason: 'path_outside_workspace',
      })

      // 4. gitDiff: tracked modification + untracked addition with line numbers
      const diffRes = await invoke('gitDiff', {})
      expect(diffRes.status).toBe('ok')
      if (diffRes.status !== 'ok') throw new Error('expected ok gitDiff')
      expect(diffRes.value.isGitRepo).toBe(true)
      expect(diffRes.value.branch).toBe('main')
      expect(diffRes.value.totalAdded).toBeGreaterThan(0)
      expect(diffRes.value.totalDeleted).toBeGreaterThan(0)
      const appDiff = diffRes.value.files.find(f => f.path === 'src/app.ts')
      expect(appDiff?.status).toBe('M')
      expect(appDiff?.hunks[0]?.lines.some(l => l.type === 'add' && l.code.includes('live = true'))).toBe(true)
      expect(diffRes.value.files.some(f => f.path === 'src/new-feature.ts' && f.status === 'A')).toBe(true)
      expect(diffRes.value.files.some(f => f.path.startsWith('host-data/'))).toBe(false)

      // 5. ideContext: honest read-only git summary, never faking a PR
      const ctxRes = await invoke('ideContext', {})
      expect(ctxRes.status).toBe('ok')
      if (ctxRes.status !== 'ok') throw new Error('expected ok ideContext')
      expect(ctxRes.value.git.isGitRepo).toBe(true)
      expect(ctxRes.value.git.branch).toBe('main')
      expect(ctxRes.value.git.hasPullRequest).toBe(false)
      expect(ctxRes.value.git.changedFiles).toBeGreaterThanOrEqual(2)

      // 6. Non-git workspace gracefully reports isGitRepo: false
      const plainSubdir = join(workspaceDir, 'plain-sub')
      mkdirSync(plainSubdir, { recursive: true })
      const plainHome = join(tempBase, 'plain-home')
      mkdirSync(plainHome, { recursive: true })
      const plainFixture = await bootTempWorkspaceHost(plainHome, nonGitDir)
      const plainOwner = plainFixture.chain.ctx.connection.createPeer({ principal: { kind: 'owner' } })
      try {
        const plainDiff = parseWorkspaceResult(
          'gitDiff',
          await plainFixture.chain.ctx.typertGateway.invoke({
            peer: plainOwner, namespace: 'exodus-workspace', method: 'gitDiff', args: { request: {} },
          }),
        )
        expect(plainDiff).toEqual({
          status: 'ok',
          dataSource: 'live',
          value: { isGitRepo: false, branch: null, compareRef: null, totalAdded: 0, totalDeleted: 0, files: [] },
        })
      } finally {
        await plainOwner.dispose()
        await plainFixture.dispose()
      }

      // 7. Principal & schema enforcement
      await expect(invoke('tree', {}, guest)).rejects.toMatchObject({ code: 'remote-access/denied' })
      await expect(invoke('tree', { extraField: true })).rejects.toMatchObject({ code: 'gateway/input-invalid' })
    } finally {
      await Promise.all([owner.dispose(), guest.dispose()])
      await fixture.dispose()
      rmSync(tempBase, { recursive: true, force: true })
    }
  }, 30_000)

  it('wires #mode=live IDE files/preview/changes/terminal/pr and Composer @file over real Chromium & ExodusHost', async () => {
    const browsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH || resolve('.cache/browser')
    process.env.PLAYWRIGHT_BROWSERS_PATH = browsersPath
    const { chromium } = await import('playwright')
    const tempBase = mkdtempSync(join(process.env.DSH_HOME ?? tmpdir(), 'exodus-ws-e2e-'))
    const homeDir = join(tempBase, 'home')
    mkdirSync(homeDir, { recursive: true })
    const { workspaceDir } = createTempGitWorkspace(tempBase)
    const fixture = await bootTempWorkspaceHost(homeDir, workspaceDir)
    let browser: Browser | undefined
    const errors: string[] = []

    try {
      await fixture.host.createBot({
        requestId: 'ws-e2e-bot',
        name: 'WorkspaceBot',
        avatarSpec: { kind: 'hue', hueIndex: 1 },
        defaultProviderId: FAKE_PROVIDER,
        defaultModelId: FAKE_MODEL,
        defaultEffort: 'low',
      })

      const { entryUrl } = await mountNativeBrowser(fixture.chain)
      browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
      page.setDefaultTimeout(15_000)
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Network.overrideNetworkState', {
        offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1, connectionType: 'ethernet',
      })
      await cdp.detach()
      page.on('pageerror', err => errors.push(err.message))
      page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })

      const liveUrl = new URL(entryUrl)
      liveUrl.hash = 'mode=live'
      await page.goto(liveUrl.toString())
      await page.locator('[data-exodus-shell="true"][data-mode="live"]').waitFor({ timeout: 20_000 })

      const composerCwdBefore = await page.locator('[data-composer-cwd="true"]').textContent()

      // Open Right IDE panel -> Files tab -> filter -> open Markdown file in Preview
      await page.locator('[data-action="open-right-panel"]').click()
      await page.locator('[data-right-panel="true"]').waitFor()
      await page.locator('[data-right-tab="files"]').click()
      await page.locator('[data-tree-path="src/notes.md"]').waitFor()

      await page.locator('[data-ide-file-filter="true"]').fill('notes')
      await page.locator('[data-tree-path="src/notes.md"]').click()
      await page.locator('[data-ide-pane="preview"][data-preview-path="src/notes.md"]').waitFor()
      await page.locator('.ex-preview-canvas').getByText('Architecture Notes').waitFor()
      // Previewing files must never mutate Composer cwd
      expect(await page.locator('[data-composer-cwd="true"]').textContent()).toBe(composerCwdBefore)

      // Changes tab -> real git diff hunks -> open diff file in Preview
      await page.locator('[data-right-tab="changes"]').click()
      await page.locator('[data-diff-file="src/app.ts"]').waitFor()
      await page.locator('[data-diff-file="src/app.ts"]').getByText('live = true').waitFor()
      await page.locator('[data-diff-file="src/app.ts"] [data-action="diff-open-preview"]').click()
      await page.locator('[data-ide-pane="preview"][data-preview-path="src/app.ts"]').waitFor()
      await page.locator('.ex-preview-code').getByText('export const version = 2').waitFor()

      // Terminal tab -> honest read-only session execution log (not unwired)
      await page.locator('[data-right-tab="terminal"]').click()
      await page.locator('[data-ide-pane="terminal"]').getByRole('tab', { name: '会话执行日志' }).waitFor()
      await page.locator('[data-ide-pane="terminal"]').getByText('当前会话暂无命令或工具执行记录').waitFor()
      expect(await page.locator('[data-ide-pane="terminal"] [data-ide-unwired="true"]').count()).toBe(0)

      // PR tab -> real branch summary, honest no-PR state (zero fake PR)
      await page.locator('[data-right-tab="pr"]').click()
      await page.locator('[data-ide-pane="pr"][data-has-pr="false"]').waitFor()
      await page.locator('[data-ide-pane="pr"]').getByText('当前分支未检测到关联 Pull Request').waitFor()

      // Close Right panel -> verify Composer @file candidates load real workspace files
      await page.locator('[data-action="close-right-panel"]').click()
      await page.locator('button[aria-label="快速引用文件或成员"]').click()
      await page.locator('[data-composer-menu="mention"]').waitFor()
      await page.locator('[data-composer-file-candidate="src/notes.md"]').waitFor()
      expect(await page.locator('[data-composer-menu="mention"]').textContent()).not.toContain('实时目录文件候选暂未接通')
      await page.locator('[data-composer-file-candidate="src/notes.md"]').click()
      await page.locator('[data-composer-tray="true"] [data-attachment-kind="file"]').getByText('notes.md').waitFor()

      expect(errors).toEqual([])
    } finally {
      try { await browser?.close() } finally {
        try { await fixture.dispose() } finally {
          rmSync(tempBase, { recursive: true, force: true })
        }
      }
    }
  }, 60_000)
})
