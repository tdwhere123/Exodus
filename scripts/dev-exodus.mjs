import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

if (!process.execArgv.includes('--experimental-transform-types')) {
  const result = spawnSync(
    process.execPath,
    ['--experimental-transform-types', '--no-warnings', ...process.argv.slice(1)],
    { stdio: 'inherit' },
  )
  if (result.error) throw result.error
  process.exit(result.status ?? 1)
}

const [{ mountExodusHost }, { mountNativeBrowser }, { FAKE_MODEL, FAKE_PROVIDER }, { bootHost }] = await Promise.all([
  import('../packages/host/src/index.ts'),
  import('../packages/native-chain/src/browser-host.ts'),
  import('../packages/native-chain/src/fake-llm.ts'),
  import('../packages/native-chain/src/host-boot.ts'),
])

const root = resolve(import.meta.dirname, '..')
const smoke = process.argv.includes('--smoke')
const preview = process.argv.includes('--preview')
const rawPort = process.env.EXODUS_PORT ?? '0'
const port = Number.parseInt(rawPort, 10)
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error(`Invalid EXODUS_PORT: ${rawPort}`)
}

function withMode(rawUrl, mode) {
  const url = new URL(rawUrl)
  url.hash = `mode=${mode}`
  return url.toString()
}

function waitForShutdownSignal() {
  return new Promise(resolveSignal => {
    const onSignal = () => {
      process.off('SIGINT', onSignal)
      process.off('SIGTERM', onSignal)
      resolveSignal()
    }
    process.on('SIGINT', onSignal)
    process.on('SIGTERM', onSignal)
  })
}

const buildArgs = preview
  ? [join(root, 'scripts/build-client.mjs'), '--preview']
  : [join(root, 'scripts/build-client.mjs')]
execFileSync(process.execPath, buildArgs, {
  cwd: root,
  env: preview ? { ...process.env, EXODUS_PREVIEW: '1' } : process.env,
  stdio: 'inherit',
})

const home = smoke
  ? mkdtempSync(join(tmpdir(), 'exodus-dev-smoke-'))
  : resolve(root, process.env.EXODUS_HOME ?? '.local/exodus-dev')
const workspaceRoot = resolve(process.env.EXODUS_WORKSPACE ?? process.cwd())

mkdirSync(home, { recursive: true })

let plugin
let chain

try {
  chain = await bootHost(home)
  plugin = await mountExodusHost(chain.ctx, {
    databasePath: join(home, 'exodus.sqlite'),
    workspaceRoot,
  })
  await plugin.host.ready

  let seededNote = 'reused existing Bots'
  if (plugin.host.listBots().length === 0) {
    const bot = await plugin.host.createBot({
      requestId: 'dev-seed-bot-moss',
      name: 'Moss',
      defaultProviderId: FAKE_PROVIDER,
      defaultModelId: FAKE_MODEL,
      defaultEffort: 'low',
    })
    seededNote = `seeded initial Bot ${bot.name} (${bot.botId})`
  }

  const { origin, entryUrl } = await mountNativeBrowser(chain, { port })
  const liveUrl = withMode(entryUrl, 'live')

  console.log(`Exodus dev ready (${origin})`)
  console.log(`Home:      ${home}`)
  console.log(`Workspace: ${workspaceRoot}`)
  console.log(`Bots:      ${plugin.host.listBots().length} (${seededNote})`)
  console.log(`Direct URL: ${entryUrl}`)
  console.log(`Live URL:   ${liveUrl}`)
  if (preview) {
    console.log(`Mock URL:   ${withMode(entryUrl, 'mock')}`)
  }

  if (smoke) {
    const entryRes = await fetch(entryUrl, { redirect: 'manual' })
    if (entryRes.status !== 200 && entryRes.status !== 302 && entryRes.status !== 303) {
      throw new Error(`Dev smoke check failed: entry URL returned ${entryRes.status}`)
    }
    const capRes = await fetch(`${origin}/exodus/capabilities`)
    if (capRes.status !== 200) {
      throw new Error(`Dev smoke check failed: capabilities returned ${capRes.status}`)
    }
    const cap = await capRes.json()
    if (cap?.exodusHost !== true) {
      throw new Error(`Dev smoke check failed: expected exodusHost=true, got ${JSON.stringify(cap)}`)
    }
    const fontRes = await fetch(`${origin}/exodus/fonts/fonts.css`)
    if (fontRes.status !== 200) {
      throw new Error(`Dev smoke check failed: fonts.css returned ${fontRes.status}`)
    }
    const css = await fontRes.text()
    if (!css.includes('Inter Variable')) {
      throw new Error('Dev smoke check failed: fonts.css missing Inter Variable')
    }
    console.log('Dev smoke check passed (entry auth ok, capabilities ok, /exodus/fonts/fonts.css 200).')
  } else {
    console.log('Press Ctrl+C to stop Exodus dev server.')
    await waitForShutdownSignal()
  }
} finally {
  await plugin?.dispose().catch(() => undefined)
  await chain?.dispose().catch(() => undefined)
  if (smoke) {
    rmSync(home, { recursive: true, force: true })
  }
}
