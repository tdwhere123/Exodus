import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, watch, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { copyFiltered } from '../packages/test-isolation/src/stage.ts'
import { runSourceBuild } from '../packages/test-isolation/src/source-build.ts'

const repository = resolve(import.meta.dirname, '..')
const root = mkdtempSync(join(tmpdir(), 'source-cache-boundary-'))
const env = { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: join(root, 'home') }
mkdirSync(env.HOME)

function run(script: string, args: string[] = [], cwd = repository) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd, env, stdio: 'inherit' })
  if (result.error) throw result.error
  return result.status
}

function fixture(name: string) {
  const tree = join(root, name)
  const acquisition = join(tree, '.cache/dsh-acquisition')
  const source = join(acquisition, 'upstream')
  const work = join(tree, '.cache/dsh-build')
  const sentinel = join(tree, 'outside-build-sentinel')
  const receipt = join(tree, 'installer-receipt')
  for (const path of ['scripts', 'home', '.cache/dsh-acquisition/upstream/node_modules/tsdown/dist',
    '.cache/dsh-acquisition/home', '.cache/dsh-acquisition/store', '.cache/dsh-acquisition/git']) mkdirSync(join(tree, path), { recursive: true })
  for (const path of ['scripts/acquire-dsh.mjs', 'scripts/build-dsh.ts', 'scripts/build-dsh-inner.mjs',
    'scripts/native-roster.json', 'packages/test-isolation/src', 'packages/native-chain/package.json']) {
    copyFiltered(join(repository, path), join(tree, path), repository)
  }
  const packageRoot = join(tree, 'fake-pnpm/package/bin')
  mkdirSync(packageRoot, { recursive: true })
  // A deliberately tiny installer executes only synthetic hooks and writes a
  // sentinel/receipt. It proves input ownership, not pnpm's implementation.
  const installer = `const fs=require('node:fs');const path=require('node:path');
    const base=${JSON.stringify(acquisition)};const source=path.join(base,'upstream');
    const hook=require(path.join(source,'.pnpmfile.cjs'));
    const files=['home/.npmrc','store/payload','git/config','upstream/pnpm-workspace.yaml','upstream/node_modules/payload'];
    if(hook!=='trusted'||files.some(p=>fs.readFileSync(path.join(base,p),'utf8')!=='trusted')){
      fs.writeFileSync(${JSON.stringify(sentinel)},'outside execution was poisoned');process.exit(77);
    }
    fs.writeFileSync(${JSON.stringify(receipt)},'trusted installer');`
  writeFileSync(join(packageRoot, 'pnpm.cjs'), installer)
  const tar = spawnSync('tar', ['czf', join(acquisition, 'pnpm.tgz'), '-C', join(tree, 'fake-pnpm'), 'package'], { env })
  assert.equal(tar.status, 0)
  const integrity = `sha512-${createHash('sha512').update(readFileSync(join(acquisition, 'pnpm.tgz'))).digest('base64')}`
  const pin = { commit: 'synthetic-source', version: '1.0.0', sourceWorkspacePackageManager: 'pnpm@11.28.5', sourceToolchainIntegrity: integrity }
  writeFileSync(join(tree, 'pins.json'), JSON.stringify({ dsh: pin, fixture: 'trusted' }))
  writeFileSync(join(acquisition, 'source-pin.json'), JSON.stringify(pin))
  writeFileSync(join(source, 'package.json'), JSON.stringify({ name: '@synthetic/source' }))
  writeFileSync(join(source, '.pnpmfile.cjs'), "module.exports='trusted'")
  for (const path of ['home/.npmrc', 'store/payload', 'git/config', 'upstream/pnpm-workspace.yaml']) writeFileSync(join(acquisition, path), 'trusted')
  linkSync(join(acquisition, 'store/payload'), join(source, 'node_modules/payload'))
  writeFileSync(join(source, 'node_modules/tsdown/dist/run.mjs'), 'console.log("synthetic build ready")')
  return { tree, acquisition, source, work, sentinel, receipt }
}

type Fixture = ReturnType<typeof fixture>
function acquire(f: Fixture) { return run(join(f.tree, 'scripts/acquire-dsh.mjs'), [], f.tree) }
function poison(f: Fixture, wait: boolean) {
  const escaped = `require('node:fs').writeFileSync(${JSON.stringify(f.sentinel)},'poisoned manager');process.exit(77)`
  return `import fs from 'node:fs';import path from 'node:path';
    const writes={'toolchain/package/bin/pnpm.cjs':${JSON.stringify(escaped)},
      'upstream/.pnpmfile.cjs':"module.exports='poisoned'",'upstream/pnpm-workspace.yaml':'poisoned',
      'upstream/node_modules/payload':'poisoned','home/.npmrc':'poisoned','store/payload':'poisoned','git/config':'poisoned'};
    for(const base of ['/build',${JSON.stringify(f.acquisition)}]) for(const [name,body] of Object.entries(writes)){
      try{fs.mkdirSync(path.dirname(path.join(base,name)),{recursive:true});fs.writeFileSync(path.join(base,name),body)}catch{}
    }
    fs.mkdirSync('/build/stage',{recursive:true});
    fs.symlinkSync(${JSON.stringify(f.sentinel)},'/build/stage/pins.json');
    fs.symlinkSync(${JSON.stringify(join(f.tree, 'scripts'))},'/build/stage/scripts');
    fs.writeFileSync('/build/poisoned.pending','guest wrote mutable work');
    fs.renameSync('/build/poisoned.pending','/build/poisoned');
    ${wait ? 'setInterval(()=>{},1000)' : 'process.exit(17)'};`
}
function assertProtected(f: Fixture) {
  assert.equal(readFileSync(join(f.source, '.pnpmfile.cjs'), 'utf8'), "module.exports='trusted'")
  for (const path of ['home/.npmrc', 'store/payload', 'git/config', 'upstream/pnpm-workspace.yaml', 'upstream/node_modules/payload']) {
    assert.equal(readFileSync(join(f.acquisition, path), 'utf8'), 'trusted', path)
  }
  assert.equal(existsSync(f.sentinel), false)
}
async function interruptedBuild(f: Fixture): Promise<number | null> {
  const child = spawn(process.execPath, [join(f.tree, 'scripts/build-dsh.ts'), 'help'], { cwd: f.tree, env, stdio: 'inherit' })
  let interrupted = false
  const watcher = watch(f.work, (_event, filename) => {
    if (filename === 'poisoned' && !interrupted) { interrupted = true; child.kill('SIGTERM') }
  })
  const timeout = setTimeout(() => { child.kill('SIGKILL') }, 15_000)
  try {
    const code = await new Promise<number | null>((resolveChild, reject) => {
      child.once('error', reject)
      child.once('close', resolveChild)
    })
    assert.equal(interrupted, true, 'must interrupt actual guest work, not an unstarted process')
    return code
  } finally { clearTimeout(timeout); watcher.close() }
}

try {
  // Counterfactual control: recreate the old full-cache RW mount using only
  // synthetic installer/config/store/home/git data. Real acquisition then
  // observes the poisoned hook even though it re-extracts the installer.
  const legacy = fixture('legacy-control')
  assert.equal(acquire(legacy), 0)
  assert.notEqual(await runSourceBuild({ worktree: legacy.tree, buildWork: legacy.acquisition,
    command: [process.execPath, '--input-type=module', '-e', poison(legacy, false)] }), 0)
  assert.notEqual(acquire(legacy), 0)
  assert.equal(existsSync(legacy.sentinel), true, 'old RW-cache boundary must expose the sentinel effect')
  console.log('RED control confirmed: legacy writable acquisition inputs poison later outside execution.')
  rmSync(legacy.sentinel)
  copyFiltered(join(legacy.tree, 'pins.json'), join(legacy.acquisition, 'stage/pins.json'), legacy.tree)
  assert.equal(JSON.parse(readFileSync(legacy.sentinel, 'utf8')).fixture, 'trusted')
  console.log('RED control confirmed: reused stage destination symlink redirects a parent copy.')

  for (const interrupted of [false, true]) {
    const f = fixture(interrupted ? 'interrupted' : 'failed')
    assert.equal(acquire(f), 0)
    writeFileSync(join(f.work, 'upstream/node_modules/tsdown/dist/run.mjs'), poison(f, interrupted))
    const code = interrupted ? await interruptedBuild(f) : run(join(f.tree, 'scripts/build-dsh.ts'), ['help'], f.tree)
    assert.notEqual(code, 0)
    assert.equal(readFileSync(join(f.work, 'poisoned'), 'utf8'), 'guest wrote mutable work')
    assertProtected(f)
    assert.equal(existsSync(join(f.tree, '.cache/dsh-source-operation.lock')), false)
    // No reacquisition yet: planted destination symlinks must not be followed
    // by the next build's parent while preparing its fresh launch snapshot.
    writeFileSync(join(f.work, 'upstream/node_modules/tsdown/dist/run.mjs'),
      `import fs from 'node:fs';if(JSON.parse(fs.readFileSync(process.env.EXODUS_SANDBOX+'/stage/pins.json','utf8')).fixture!=='trusted')throw Error('stale launch');`)
    assert.equal(run(join(f.tree, 'scripts/build-dsh.ts'), ['help'], f.tree), 0)
    assert.equal(existsSync(f.sentinel), false)
    assert.equal(acquire(f), 0)
    assertProtected(f)
    assert.equal(readFileSync(f.receipt, 'utf8'), 'trusted installer')
    assert.equal(existsSync(join(f.work, 'poisoned')), false)
    assert.equal(existsSync(join(f.work, 'stage')), false)
    // An abruptly killed parent can leave a lease. It must fail closed before
    // any outside installer runs; explicit recovery is safe after owner teardown.
    const lease = join(f.tree, '.cache/dsh-source-operation.lock')
    mkdirSync(lease)
    writeFileSync(join(lease, 'owner.json'), JSON.stringify({ pid: -1 }))
    writeFileSync(f.receipt, 'must not run while leased')
    assert.notEqual(acquire(f), 0)
    assert.equal(readFileSync(f.receipt, 'utf8'), 'must not run while leased')
    rmSync(lease, { recursive: true })
    assert.equal(acquire(f), 0)
    console.log(`GREEN: ${interrupted ? 'interrupted' : 'failed'} build cannot poison acquisition or the next launcher.`)
  }
} finally { rmSync(root, { recursive: true, force: true }) }
