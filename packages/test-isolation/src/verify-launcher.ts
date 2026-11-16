import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { createConnection, createServer } from 'node:net'
import { once } from 'node:events'
import { stageWorktree } from './stage.ts'
import { listenHostCanaries } from './host-canary.ts'
import { resolveNodeBind } from './runtime-binds.ts'
import { confineAndRun } from './sandbox.ts'

const here = dirname(fileURLToPath(import.meta.url))
const worktree = dirname(dirname(dirname(here)))
const node = process.execPath
const runTs = join(here, 'run.ts')
const innerTs = join(here, 'inner.ts')

function assert(ok: boolean, message: string): void {
  if (!ok) throw new Error(message)
}

function isolationLeftovers(): string[] {
  return readdirSync(tmpdir()).filter(name => name.startsWith('exodus-isolation-'))
}

async function stageFixture(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'exodus-stage-src-'))
  const dest = mkdtempSync(join(tmpdir(), 'exodus-stage-dst-'))
  const outside = mkdtempSync(join(tmpdir(), 'exodus-synth-secret-'))
  const sockDir = join(root, 'packages', 'nested')
  mkdirSync(join(root, 'packages', 'nested', '.claude'), { recursive: true })
  mkdirSync(join(root, 'node_modules', 'pkg', 'node_modules', 'hidden'), { recursive: true })
  writeFileSync(join(outside, 'secret.txt'), 'SYNTHETIC_CANARY_NOT_USER_DATA\n')
  writeFileSync(join(root, 'pins.json'), '{}\n')
  writeFileSync(join(root, 'package.json'), '{}\n')
  writeFileSync(join(root, 'packages', 'nested', '.env-local'), 'SYNTHETIC\n')
  writeFileSync(join(root, 'packages', 'nested', '.envrc'), 'SYNTHETIC\n')
  writeFileSync(join(root, 'packages', 'nested', '.claude', 'x'), 'SYNTHETIC\n')
  writeFileSync(join(root, 'node_modules', 'pkg', '.env'), 'SYNTHETIC\n')
  writeFileSync(join(root, 'node_modules', 'pkg', 'node_modules', 'hidden', '.env.production'), 'SYNTHETIC\n')
  writeFileSync(join(root, 'node_modules', 'pkg', 'ok.js'), 'ok\n')
  writeFileSync(join(root, 'packages', 'ok.txt'), 'ok\n')
  symlinkSync(join(outside, 'secret.txt'), join(root, 'packages', 'escape'))
  const sock = createServer()
  sock.listen(join(sockDir, 'app.sock'))
  await once(sock, 'listening')
  try {
    stageWorktree(root, dest)
    assert(!existsSync(join(dest, 'packages', 'nested', '.env-local')), 'staged .env-local')
    assert(!existsSync(join(dest, 'packages', 'nested', '.envrc')), 'staged .envrc')
    assert(!existsSync(join(dest, 'packages', 'nested', '.claude')), 'staged .claude')
    assert(!existsSync(join(dest, 'packages', 'nested', 'app.sock')), 'staged unix socket')
    assert(!existsSync(join(dest, 'node_modules', 'pkg', '.env')), 'staged node_modules .env')
    assert(
      !existsSync(join(dest, 'node_modules', 'pkg', 'node_modules', 'hidden', '.env.production')),
      'staged nested node_modules .env.production',
    )
    assert(existsSync(join(dest, 'node_modules', 'pkg', 'ok.js')), 'kept nested package file')
    assert(existsSync(join(dest, 'packages', 'ok.txt')), 'kept ordinary file')
    assert(!existsSync(join(dest, 'packages', 'escape')), 'escaped symlink was copied')
  } finally {
    sock.close()
    rmSync(root, { recursive: true, force: true })
    rmSync(dest, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
}

function nodeBindIsNarrow(): void {
  const bind = resolveNodeBind(node, process.env.HOME ?? worktree)
  assert(bind.executable.endsWith('/node') || bind.executable.endsWith('/nodejs'), 'node bind is the executable')
  assert(bind.pathDir !== process.env.HOME, 'node bind is not $HOME')
}

async function spoofInnerFails(): Promise<void> {
  const canaries = await listenHostCanaries()
  try {
    const result = spawnSync(node, [
      '--experimental-strip-types',
      innerTs,
      node,
      '-e',
      'console.log("spoof-ran")',
    ], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        HOME: '/tmp/exodus-spoof-home',
        EXODUS_SANDBOX: '/tmp/exodus-spoof-home',
        DSH_HOME: '/tmp/exodus-spoof-home',
        TMPDIR: '/tmp/exodus-spoof-home',
        XDG_CONFIG_HOME: '/tmp/exodus-spoof-home',
        EXODUS_HOST_TCP_CANARY: `${canaries.tcpHost}:${String(canaries.tcpPort)}`,
        EXODUS_HOST_UDS_CANARY: canaries.udsPath,
      },
    })
    assert(result.status !== 0, 'direct inner.ts without bwrap must fail pid-1/bwrap check')
    assert(!String(result.stdout ?? '').includes('spoof-ran'), 'direct inner.ts must not run the command')
  } finally {
    canaries.close()
  }
}

function runPublicLauncher(script: string): ReturnType<typeof spawnSync> {
  return spawnSync(node, [
    '--experimental-strip-types',
    runTs,
    node,
    '-e',
    script,
  ], { encoding: 'utf8', cwd: worktree })
}

function confinedSuccessAndNonzero(): void {
  const before = new Set(isolationLeftovers())
  const ok = runPublicLauncher('console.log("confined-ok")')
  assert(ok.status === 0, `confined run failed: ${ok.stderr || ok.stdout}`)
  assert(String(ok.stdout).includes('confined-ok'), 'confined command did not run')
  const nonzero = runPublicLauncher('process.exit(7)')
  assert(nonzero.status === 7, `expected child status 7, got ${String(nonzero.status)}`)
  for (const name of isolationLeftovers()) {
    assert(before.has(name), `sandbox leftover ${name}`)
  }
}

async function setupFailureCleansSandbox(): Promise<void> {
  const before = new Set(isolationLeftovers())
  try {
    await confineAndRun({
      worktree,
      command: [node, '-e', 'console.log("should-not-run")'],
      execPath: join(tmpdir(), 'exodus-missing-node'),
      hostHome: homedir(),
      uid: process.getuid?.() ?? 1000,
      gid: process.getgid?.() ?? 1000,
    })
    throw new Error('setup was expected to fail')
  } catch (error) {
    if (error instanceof Error && error.message === 'setup was expected to fail') throw error
  }
  for (const name of isolationLeftovers()) {
    assert(before.has(name), `sandbox leftover after setup failure ${name}`)
  }
}

async function hostCanaryStillLiveFromParent(): Promise<void> {
  const canaries = await listenHostCanaries()
  try {
    await new Promise<void>((resolve, reject) => {
      const socket = createConnection({ host: canaries.tcpHost, port: canaries.tcpPort }, () => {
        socket.end()
        resolve()
      })
      socket.on('error', reject)
    })
  } finally {
    canaries.close()
  }
}

async function confinedClientCollection(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'exodus-client-collection-'))
  const lib = join(root, 'packages/native-client/lib')
  const sentinel = join(root, 'scripts/install-dependencies.mjs')
  mkdirSync(lib, { recursive: true })
  mkdirSync(join(root, 'scripts'))
  cpSync(here, join(root, 'packages/test-isolation/src'), { recursive: true })
  writeFileSync(sentinel, 'synthetic trusted script')
  writeFileSync(join(lib, 'index.js'), 'previous')
  const prepare = `const fs = require('node:fs'); const lib = 'packages/native-client/lib';
    fs.rmSync(lib, { recursive: true, force: true }); fs.mkdirSync(lib, { recursive: true });`
  const run = (script: string) => confineAndRun({
    worktree: root, collectClientBuild: true,
    command: [node, '-e', prepare + script], execPath: node, hostHome: homedir(),
    uid: process.getuid?.() ?? 1000, gid: process.getgid?.() ?? 1000,
  })
  try {
    assert(await run(`fs.writeFileSync(lib + '/index.js', 'accepted');`) === 0, 'Client build success failed')
    assert(readFileSync(join(lib, 'index.js'), 'utf8') === 'accepted', 'Client build was not collected')
    assert(await run(`fs.writeFileSync(lib + '/index.js', 'failed'); process.exit(7);`) === 7, 'lost failed build status')
    assert(readFileSync(join(lib, 'index.js'), 'utf8') === 'accepted', 'failed build replaced prior artifacts')
    let denied = false
    try {
      await run(`fs.writeFileSync(lib + '/index.js', 'unsafe'); fs.symlinkSync('../../../scripts', lib + '/pivot');`)
    } catch (error) {
      denied = error instanceof Error && error.message.includes('not a link')
    }
    assert(denied, 'confined Client output symlink was not rejected')
    assert(readFileSync(join(lib, 'index.js'), 'utf8') === 'accepted', 'denied build replaced prior artifacts')
    assert(!existsSync(join(lib, 'pivot')), 'denied build published its link')
    assert(await run(`fs.mkdirSync(lib + '/pivot'); fs.writeFileSync(lib + '/pivot/install-dependencies.mjs', 'synthetic payload');`) === 0,
      'follow-up Client build failed')
    assert(readFileSync(sentinel, 'utf8') === 'synthetic trusted script', 'cross-build output escaped lib')
    console.log('confined Client collection success, failure, link denial and cross-build recovery passed')
  } finally { rmSync(root, { recursive: true, force: true }) }
}

async function main(): Promise<void> {
  await stageFixture()
  await confinedClientCollection()
  nodeBindIsNarrow()
  await hostCanaryStillLiveFromParent()
  await spoofInnerFails()
  confinedSuccessAndNonzero()
  await setupFailureCleansSandbox()
  console.log('isolation launcher checks passed')
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
