import { spawnSync } from 'node:child_process'
import { readFileSync, mkdirSync, realpathSync, symlinkSync, existsSync, globSync, writeFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const stage = process.cwd()
// The launcher snapshot is fresh per invocation; only build work persists.
const source = '/build/upstream'
const pin = JSON.parse(readFileSync('pins.json', 'utf8')).dsh
process.chdir(source)
const patchDir = join(stage, 'patches/dsh')
if (existsSync(patchDir)) {
  for (const name of readdirSync(patchDir).filter(file => file.endsWith('.patch')).sort()) {
    const patch = join(patchDir, name)
    const already = spawnSync('git', ['apply', '--reverse', '--check', patch], { cwd: source, stdio: 'ignore' })
    if (already.status === 0) {
      console.log('DSH patch already applied:', name)
      continue
    }
    console.log('DSH patch:', name)
    const applied = spawnSync('git', ['apply', '--whitespace=nowarn', patch], { cwd: source, stdio: 'inherit' })
    if (applied.error) throw applied.error
    if (applied.status !== 0) throw new Error(`DSH patch ${name} failed`)
  }
}
// /usr/bin/cc uses /etc/alternatives on Debian; expose its resolved binary,
// not the host /etc tree, inside the already-owned build root.
const tools = resolve(source, '../build-bin')
mkdirSync(tools, { recursive: true })
if (!existsSync(join(tools, 'cc'))) symlinkSync(realpathSync('/usr/bin/gcc'), join(tools, 'cc'))
process.env.PATH = `${tools}:${join(source, 'node_modules/.bin')}:${process.env.PATH}`
process.env.UV_THREADPOOL_SIZE = '2'
process.env.RAYON_NUM_THREADS = '2'
process.env.DSH_CLIENT_COMMIT_HASH = pin.commit
process.env.DSH_CLIENT_VERSION = pin.version
process.env.DSH_CLIENT_BUILD_PROFILE = 'local'
function node(args) {
  console.log('DSH build:', args.join(' '))
  const child = spawnSync(process.execPath, args, { stdio: 'inherit' })
  if (child.error) throw child.error
  if (child.status !== 0) throw new Error(`DSH build exited ${child.status}`)
}
const mode = process.argv[2] ?? 'contracts'
if (mode === 'help') {
  node(['node_modules/tsdown/dist/run.mjs', '--help'])
} else if (mode === 'contracts') {
  node(['native/system/scripts/build.ts', '--host-addon-only'])
  node(['--import', './node_modules/tsx/dist/esm/index.mjs', 'scripts/generate-typert.ts'])
  const { referencedProjectsCompilerArgs } = await import(pathToFileURL(join(source, 'scripts/compile-referenced-projects.ts')))
  for (const face of ['host', 'client']) {
    node(referencedProjectsCompilerArgs(source, face).map(arg => arg === '--max-old-space-size=8192' ? '--max-old-space-size=4096' : arg))
  }
} else if (mode === 'bundle') {
  const manifests = new Map(globSync(['vendor/*/package.json', 'packages/*/*/package.json', 'native/system/packages/*/package.json', 'apps/web/package.json'], { cwd: source }).map(path => {
    const manifest = JSON.parse(readFileSync(join(source, path), 'utf8'))
    return [manifest.name, { ...manifest, directory: dirnameOf(path) }]
  }))
  const selected = new Set([
    ...JSON.parse(readFileSync(join(stage, 'scripts/native-roster.json'), 'utf8')),
    ...Object.keys(JSON.parse(readFileSync(join(stage, 'packages/native-chain/package.json'), 'utf8')).dependencies).filter(name => manifests.has(name)),
  ])
  // The native Remote assembly consumes generated compiled owner artifacts.
  const remotes = readFileSync('packages/api/remotes/src/client/index.ts', 'utf8')
  for (const match of remotes.matchAll(/from ['"](@deepseek-ai\/[^'"]+)\/remote['"]/g)) selected.add(match[1])
  for (const name of selected) {
    const manifest = manifests.get(name)
    if (!manifest) throw new Error(`source package missing: ${name}`)
    for (const dependency of Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies, ...manifest.optionalDependencies })) {
      if (manifests.has(dependency)) selected.add(dependency)
    }
  }
  // Static-linked shell libraries keep build-time ESM imports of these pure
  // libraries; build those normal exports before final Vite assembly too.
  selected.add('@deepseek-ai/dsh-util-code-language')
  const names = [...selected].filter(name => name !== '@deepseek-ai/dsh-web-frontend' && !manifests.get(name).directory.startsWith('native/')).sort()
  for (const face of ['host', 'client']) {
    const active = face === 'host' ? names : names.filter(name => manifests.get(name).dsh?.client || ['@deepseek-ai/dsh-client-store', '@deepseek-ai/dsh-client-ui-slots', '@deepseek-ai/dsh-client-ui-primitives', '@deepseek-ai/dsh-client-ui-dockkit', '@deepseek-ai/dsh-client-web'].includes(name))
    // At most four package configs per process, not the entire workspace.
    for (let index = 0; index < active.length; index += 4) {
      const directories = active.slice(index, index + 4).map(name => manifests.get(name).directory)
      const options = { configLoader: 'native', env: { DSH_BUILD_FACE: face }, filter: directories, logLevel: 'warn' }
      node(['--input-type=module', '-e', `import { build } from './node_modules/tsdown/dist/index.mjs'; await build(${JSON.stringify(options)})`])
    }
  }
  // Keep the upstream production shell/configuration; omit only its separate
  // worker-preview entry and companion preview.html emitter, not used by a Host.
  node(['--input-type=module', '-e', `
    import { build } from './apps/web/node_modules/vite/dist/node/index.js';
    import config from './apps/web/vite.config.ts';
    await build({ ...config, configFile: false, root: 'apps/web',
      plugins: config.plugins.filter(plugin => plugin.name !== 'dsh-emit-preview-page'),
      build: { ...config.build, rollupOptions: { ...config.build.rollupOptions,
        input: { index: config.build.rollupOptions.input.index } } } });
  `])
  writeFileSync(resolve(source, '../selected-packages.json'), JSON.stringify([...selected].map(name => ({ name, directory: manifests.get(name).directory })), null, 2))
} else if (mode === 'pack') {
  const selected = JSON.parse(readFileSync(resolve(source, '../selected-packages.json'), 'utf8'))
  const destination = resolve(source, '../artifacts')
  mkdirSync(destination, { recursive: true })
  for (const item of selected) {
    // This is a Linux/glibc baseline, not a multi-platform native release.
    // Pack normal files without release-only full-platform prepack checks.
    node(['node_modules/pnpm/bin/pnpm.cjs', '--dir', item.directory, 'pack', '--config.ignore-scripts=true', '--pack-destination', destination])
  }
} else {
  throw new Error(`unknown build phase: ${mode}`)
}
function dirnameOf(path) { return path.slice(0, path.lastIndexOf('/')) }
