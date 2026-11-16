import {
  existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, expect, it, vi } from 'vitest'
import { promoteClientBuild } from '../src/client-artifacts.ts'

vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return { ...fs, renameSync: vi.fn(fs.renameSync) }
})

const roots: string[] = []
afterEach(() => {
  vi.mocked(renameSync).mockReset()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'client-artifacts-'))
  roots.push(root)
  const stage = join(root, 'stage')
  const checkout = join(root, 'checkout')
  for (const base of [stage, checkout]) {
    mkdirSync(join(base, 'packages/native-client/lib'), { recursive: true })
    mkdirSync(join(base, 'scripts'))
  }
  const source = join(stage, 'packages/native-client/lib')
  const accepted = join(checkout, 'packages/native-client/lib')
  const sentinel = join(checkout, 'scripts/install-dependencies.mjs')
  writeFileSync(sentinel, 'synthetic trusted script')
  writeFileSync(join(source, 'index.js'), 'new output')
  writeFileSync(join(accepted, 'index.js'), 'accepted output')
  return { root, stage, checkout, source, accepted, sentinel }
}

it('replaces the entire artifact tree without overwriting old child symlink targets', () => {
  const f = fixture()
  writeFileSync(join(f.accepted, 'stale.js'), 'stale')
  symlinkSync('../../../scripts', join(f.accepted, 'pivot'))
  mkdirSync(join(f.source, 'pivot'))
  writeFileSync(join(f.source, 'pivot/install-dependencies.mjs'), 'synthetic payload')
  promoteClientBuild(f.stage, f.checkout)
  expect(readFileSync(f.sentinel, 'utf8')).toBe('synthetic trusted script')
  expect(lstatSync(join(f.accepted, 'pivot')).isDirectory()).toBe(true)
  expect(readFileSync(join(f.accepted, 'pivot/install-dependencies.mjs'), 'utf8')).toBe('synthetic payload')
  expect(existsSync(join(f.accepted, 'stale.js'))).toBe(false)
  expect(readFileSync(join(f.accepted, 'index.js'), 'utf8')).toBe('new output')
  expect(readdirSync(join(f.checkout, 'packages/native-client'))).toEqual(['lib'])
})

it.each(['../../../scripts', 'index.js', '/tmp/synthetic-outside', 'missing'])('rejects a build link to %s and preserves prior output across the next build', target => {
  const f = fixture()
  symlinkSync(target, join(f.source, 'pivot'))
  expect(() => promoteClientBuild(f.stage, f.checkout)).toThrow(/not a link/)
  expect(readFileSync(join(f.accepted, 'index.js'), 'utf8')).toBe('accepted output')
  expect(existsSync(join(f.accepted, 'pivot'))).toBe(false)
  expect(readdirSync(join(f.checkout, 'packages/native-client'))).toEqual(['lib'])
  rmSync(join(f.source, 'pivot'))
  mkdirSync(join(f.source, 'pivot'))
  writeFileSync(join(f.source, 'pivot/install-dependencies.mjs'), 'synthetic payload')
  promoteClientBuild(f.stage, f.checkout)
  expect(readFileSync(f.sentinel, 'utf8')).toBe('synthetic trusted script')
})

it.each(['source', 'destination'])('rejects a linked %s artifact root', side => {
  const f = fixture()
  const lib = side === 'source' ? f.source : f.accepted
  rmSync(lib, { recursive: true })
  symlinkSync('../../../scripts', lib)
  expect(() => promoteClientBuild(f.stage, f.checkout)).toThrow(/not a link/)
  expect(readFileSync(f.sentinel, 'utf8')).toBe('synthetic trusted script')
})

it.each(['stage', 'checkout'])('rejects a linked %s parent without writing outside the artifact location', side => {
  const f = fixture()
  const root = side === 'stage' ? f.stage : f.checkout
  const parent = join(root, 'packages/native-client')
  const moved = join(f.root, 'redirected-client')
  renameSync(parent, moved)
  symlinkSync(moved, parent)
  expect(() => promoteClientBuild(f.stage, f.checkout)).toThrow(/not a link/)
  const accepted = side === 'checkout' ? join(moved, 'lib') : f.accepted
  expect(readFileSync(join(accepted, 'index.js'), 'utf8')).toBe('accepted output')
})

it.each([false, true])('preserves prior artifacts when publication fails, including failed rollback=%s', async failedRollback => {
  const f = fixture()
  const fs = await vi.importActual<typeof import('node:fs')>('node:fs')
  vi.mocked(renameSync).mockImplementation((source, destination) => {
    if (String(source).endsWith('/next') || (failedRollback && String(source).endsWith('/previous'))) {
      throw new Error('synthetic publication failure')
    }
    fs.renameSync(source, destination)
  })
  expect(() => promoteClientBuild(f.stage, f.checkout)).toThrow('synthetic publication failure')
  if (failedRollback) {
    const temporary = readdirSync(join(f.checkout, 'packages/native-client')).find(name => name.startsWith('.client-artifacts-'))!
    const retained = join(f.checkout, 'packages/native-client', temporary, 'previous/index.js')
    expect(readFileSync(retained, 'utf8')).toBe('accepted output')
  } else {
    expect(readFileSync(join(f.accepted, 'index.js'), 'utf8')).toBe('accepted output')
    expect(readdirSync(join(f.checkout, 'packages/native-client'))).toEqual(['lib'])
  }
  expect(readFileSync(f.sentinel, 'utf8')).toBe('synthetic trusted script')
})

it('rejects missing output, hardlinks and special files without replacing prior artifacts', () => {
  const f = fixture()
  rmSync(f.source, { recursive: true })
  expect(() => promoteClientBuild(f.stage, f.checkout)).toThrow()
  mkdirSync(f.source)
  linkSync(f.sentinel, join(f.source, 'linked.js'))
  expect(() => promoteClientBuild(f.stage, f.checkout)).toThrow(/not a link/)
  rmSync(join(f.source, 'linked.js'))
  expect(spawnSync('mkfifo', [join(f.source, 'pipe')]).status).toBe(0)
  expect(() => promoteClientBuild(f.stage, f.checkout)).toThrow(/special file/)
  expect(readFileSync(join(f.accepted, 'index.js'), 'utf8')).toBe('accepted output')
  expect(readFileSync(f.sentinel, 'utf8')).toBe('synthetic trusted script')
})
