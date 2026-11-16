import { spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const root = resolve(import.meta.dirname, '..')
const home = mkdtempSync(join(tmpdir(), 'exodus-install-home-'))
const env = {
  PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home,
  npm_config_userconfig: '/dev/null', npm_config_globalconfig: '/dev/null', CI: 'true',
}
try {
  const pnpm = realpathSync(join(dirname(process.execPath), 'pnpm'))
  const version = spawnSync(pnpm, ['--version'], { env, encoding: 'utf8' })
  if (version.status !== 0 || version.stdout.trim() !== '12.3.4') throw new Error('install requires Exodus pnpm 12.3.4 beside Node')
  // pnpm 12.3.4's frozen check compares raw root file: overrides against
  // importer-relative local-tarball specifiers. Ordinary install normalizes
  // them correctly. Require byte-identical lockfile output instead of allowing
  // this installer mismatch to silently update any resolution.
  const lockPath = join(root, 'pnpm-lock.yaml')
  const lock = readFileSync(lockPath, 'utf8')
  const result = spawnSync(pnpm, ['install', '--no-frozen-lockfile', '--ignore-scripts',
    '--store-dir', join(root, '.cache/dependency-store')], { cwd: root, env, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`dependency acquisition exited ${result.status}`)
  if (readFileSync(lockPath, 'utf8') !== lock) throw new Error('dependency acquisition changed the pinned lockfile; inspect before running builds/tests')
  console.log('Dependency acquisition preserved the exact checked-in lockfile.')
} finally {
  rmSync(home, { recursive: true, force: true })
}
