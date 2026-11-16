import { createHash } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it } from 'vitest'
import { ingestSourceArtifacts, type SourceArtifact } from '../src/source-artifact-ingestion.ts'
import { withSourceOperation } from '../src/source-cache.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'source-ingestion-'))
  roots.push(root)
  const work = join(root, 'dsh-build')
  const artifacts = join(work, 'artifacts')
  const accepted = join(root, 'dsh-artifacts')
  mkdirSync(artifacts, { recursive: true })
  mkdirSync(accepted)
  return { root, work, artifacts, accepted }
}
function pin(filename: string, bytes: string): SourceArtifact {
  return { name: `@synthetic/${filename.slice(0, -4)}`, filename, version: '1.0.0',
    integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}` }
}

it('ignores build-created selection/package metadata and publishes only pinned regular artifacts', async () => {
  const f = fixture()
  writeFileSync(join(f.artifacts, 'one.tgz'), 'verified')
  writeFileSync(join(f.work, 'selected-packages.json'), '{"directory":"../../outside","name":"../../../victim"}')
  symlinkSync(join(f.root, 'synthetic-protected'), join(f.work, 'upstream'))
  await withSourceOperation(f.root, async () => {
    expect(ingestSourceArtifacts(f.work, f.accepted, [pin('one.tgz', 'verified')])).toHaveLength(1)
  })
  expect(readFileSync(join(f.accepted, 'one.tgz'), 'utf8')).toBe('verified')
})

it.each([false, true])('rejects artifact file links before reading or publishing, including record=%s', record => {
  for (const hardlink of [false, true]) {
    const f = fixture()
    const protectedFile = join(f.root, 'synthetic-protected')
    writeFileSync(protectedFile, 'sentinel')
    writeFileSync(join(f.accepted, 'one.tgz'), 'accepted')
    if (hardlink) linkSync(protectedFile, join(f.artifacts, 'one.tgz'))
    else symlinkSync(protectedFile, join(f.artifacts, 'one.tgz'))
    expect(() => ingestSourceArtifacts(f.work, f.accepted, [pin('one.tgz', 'sentinel')], record)).toThrow(/owned regular data/)
    expect(readFileSync(join(f.accepted, 'one.tgz'), 'utf8')).toBe('accepted')
    expect(readFileSync(protectedFile, 'utf8')).toBe('sentinel')
  }
})

it.each([false, true])('rejects directory links and traversal even while record=%s', record => {
  const f = fixture()
  rmSync(f.artifacts, { recursive: true })
  symlinkSync(f.accepted, f.artifacts)
  expect(() => ingestSourceArtifacts(f.work, f.accepted, [pin('one.tgz', '')], record)).toThrow(/owned directory/)
  expect(() => ingestSourceArtifacts(f.work, f.accepted, [pin('../escape.tgz', '')], record)).toThrow(/invalid trusted artifact pin/)
})

it.each([false, true])('rejects a dangling accepted-cache link before publication, including record=%s', record => {
  const f = fixture()
  writeFileSync(join(f.artifacts, 'one.tgz'), 'verified')
  rmSync(f.accepted, { recursive: true })
  const protectedDirectory = join(f.root, 'synthetic-outside')
  symlinkSync(protectedDirectory, f.accepted)
  expect(() => ingestSourceArtifacts(f.work, f.accepted, [pin('one.tgz', 'verified')], record)).toThrow(/owned directory/)
  expect(existsSync(join(protectedDirectory, 'one.tgz'))).toBe(false)
})

it('preserves the entire accepted cache when a later artifact hash fails', () => {
  const f = fixture()
  for (const filename of ['one.tgz', 'two.tgz']) writeFileSync(join(f.accepted, filename), 'accepted')
  writeFileSync(join(f.artifacts, 'one.tgz'), 'new-one')
  writeFileSync(join(f.artifacts, 'two.tgz'), 'invalid')
  expect(() => ingestSourceArtifacts(f.work, f.accepted, [pin('one.tgz', 'new-one'), pin('two.tgz', 'new-two')])).toThrow(/integrity mismatch/)
  for (const filename of ['one.tgz', 'two.tgz']) expect(readFileSync(join(f.accepted, filename), 'utf8')).toBe('accepted')
})
