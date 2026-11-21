import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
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
const rawPort = process.env.EXODUS_PREVIEW_PORT ?? '0'
const port = Number.parseInt(rawPort, 10)
if (!Number.isInteger(port) || port < 0 || port > 65535) {
  throw new Error(`Invalid EXODUS_PREVIEW_PORT: ${rawPort}`)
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

execFileSync(process.execPath, [join(root, 'scripts/build-client.mjs'), '--preview'], {
  cwd: root,
  env: { ...process.env, EXODUS_PREVIEW: '1' },
  stdio: 'inherit',
})

const tempHome = mkdtempSync(join(tmpdir(), 'exodus-preview-'))
let plugin
let chain

try {
  chain = await bootHost(tempHome, { testFakeProvider: true })
  plugin = await mountExodusHost(chain.ctx, {
    databasePath: join(tempHome, 'exodus.sqlite'),
    workspaceRoot: tempHome,
  })
  await plugin.host.ready

  const bot = await plugin.host.createBot({
    requestId: 'preview-seed-bot',
    name: 'Moss',
    defaultProviderId: FAKE_PROVIDER,
    defaultModelId: FAKE_MODEL,
    defaultEffort: 'low',
  })
  const { room } = plugin.host.createRoom({
    requestId: 'preview-seed-room',
    name: 'Garden Study',
    initialBotIds: [bot.botId],
    coordinatorBotId: bot.botId,
  })

  const { origin, entryUrl } = await mountNativeBrowser(chain, { port })
  const liveUrl = withMode(entryUrl, 'live')
  const mockUrl = withMode(entryUrl, 'mock')

  console.log(`Exodus preview ready (${origin})`)
  console.log(`Seeded Bot: ${bot.name} (${bot.botId}) | Room: ${room.name} (${room.roomId})`)
  console.log(`Live-Host URL:    ${liveUrl}`)
  console.log(`Mock-Gallery URL: ${mockUrl}`)

  if (smoke) {
    const response = await fetch(`${origin}/exodus/fonts/fonts.css`)
    if (response.status !== 200) {
      throw new Error(`Preview font smoke check failed with status ${response.status}`)
    }
    const css = await response.text()
    if (!css.includes('Inter Variable')) {
      throw new Error('Preview font smoke check failed: fonts.css missing Inter Variable')
    }
    console.log('Preview smoke check passed (/exodus/fonts/fonts.css 200).')
  } else {
    console.log('Press Ctrl+C to stop preview server.')
    await waitForShutdownSignal()
  }
} finally {
  await plugin?.dispose().catch(() => undefined)
  await chain?.dispose().catch(() => undefined)
  rmSync(tempHome, { recursive: true, force: true })
}
