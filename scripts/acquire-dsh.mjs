import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { resetSourceWork, withSourceOperation } from '../packages/test-isolation/src/source-cache.ts'

const root = resolve(import.meta.dirname, '..')
const pin = JSON.parse(readFileSync(join(root, 'pins.json'), 'utf8')).dsh
const parent = join(root, '.cache')
await withSourceOperation(parent, async () => {
  // No path in this private acquisition tree is ever mounted in a build.
  // In particular, never migrate inputs from the legacy build-writable cache.
  const cache = join(parent, 'dsh-acquisition')
  for (const name of ['home', 'xdg-config', 'xdg-cache']) mkdirSync(join(cache, name), { recursive: true })
  const env = {
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: join(cache, 'home'),
    XDG_CONFIG_HOME: join(cache, 'xdg-config'), XDG_CACHE_HOME: join(cache, 'xdg-cache'),
    npm_config_userconfig: '/dev/null', npm_config_globalconfig: '/dev/null', CI: 'true',
    ELECTRON_SKIP_BINARY_DOWNLOAD: '1', PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1',
  }
  function run(command, args, cwd = cache) {
    const result = spawnSync(command, args, { cwd, env, stdio: 'inherit' })
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error(`${command} exited ${result.status}`)
  }
  const version = pin.sourceWorkspacePackageManager.split('@')[1]
  const tar = join(cache, 'pnpm.tgz')
  if (!existsSync(tar)) {
    const response = await fetch(`https://registry.npmjs.org/pnpm/-/pnpm-${version}.tgz`)
    if (!response.ok) throw new Error(`pnpm acquisition returned HTTP ${response.status}`)
    writeFileSync(tar, Buffer.from(await response.arrayBuffer()))
  }
  const integrity = `sha512-${createHash('sha512').update(readFileSync(tar)).digest('base64')}`
  if (integrity !== pin.sourceToolchainIntegrity) throw new Error('pnpm archive differs from the checked-in toolchain pin')
  const toolchain = join(cache, 'toolchain')
  rmSync(toolchain, { recursive: true, force: true })
  mkdirSync(toolchain)
  run('tar', ['xzf', tar, '-C', toolchain])
  const pnpm = join(toolchain, 'package/bin/pnpm.cjs')
  const source = join(cache, 'upstream')
  if (!existsSync(join(source, 'package.json'))) {
    const local = process.argv[2]
    const git = local ? resolve(local) : join(cache, 'git')
    if (!local) {
      run('git', ['init', git])
      run('git', ['-C', git, 'fetch', '--depth=1', pin.git, pin.commit])
    }
    const archive = join(cache, 'source.tar')
    run('git', ['-C', git, 'archive', '--format=tar', `--output=${archive}`, pin.commit])
    mkdirSync(source, { recursive: true })
    run('tar', ['xf', archive, '-C', source])
    writeFileSync(join(cache, 'source-pin.json'), JSON.stringify(pin, null, 2))
  }
  if (JSON.parse(readFileSync(join(cache, 'source-pin.json'), 'utf8')).commit !== pin.commit) {
    throw new Error('stale private acquisition source; inspect before changing the source pin')
  }
  run(process.execPath, [pnpm, 'install', '--frozen-lockfile', '--ignore-scripts', '--network-concurrency=4', '--child-concurrency=1', '--store-dir', join(cache, 'store')], source)
  resetSourceWork(parent, source)
  console.log('Acquired private source dependencies; published independent, disposable build copies.')
})
