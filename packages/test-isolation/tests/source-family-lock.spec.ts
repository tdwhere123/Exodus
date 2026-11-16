import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, expect, it } from 'vitest'

const checker = readFileSync('scripts/check-source-artifacts.mjs', 'utf8')
const pinnedLock = readFileSync('pnpm-lock.yaml', 'utf8')
const pinnedNames = [...new Set([...pinnedLock.matchAll(/^  '(@deepseek-ai\/[^@']+)@file:\.cache\/dsh-artifacts\//gm)].map(match => match[1]!))]
const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function check(lock: string) {
  const root = mkdtempSync(join(tmpdir(), 'source-family-lock-'))
  roots.push(root)
  mkdirSync(join(root, 'scripts'))
  mkdirSync(join(root, '.cache/dsh-artifacts'), { recursive: true })
  writeFileSync(join(root, 'scripts/check-source-artifacts.mjs'), checker)
  const bytes = 'synthetic pinned artifact'
  const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`
  writeFileSync(join(root, '.cache/dsh-artifacts/synthetic.tgz'), bytes)
  writeFileSync(join(root, 'source-artifacts.json'), JSON.stringify([
    { name: '@deepseek-ai/dsh-synthetic', filename: 'synthetic.tgz', integrity },
  ]))
  writeFileSync(join(root, 'pnpm-lock.yaml'), lock)
  return spawnSync(process.execPath, [join(root, 'scripts/check-source-artifacts.mjs')], { encoding: 'utf8' })
}

it('covers exact family names as well as pinned dsh packages', () => {
  for (const name of ['cordis', 'cosmokit', 'schemastery', 'node-addon-system', 'dsh-agent']) {
    expect(pinnedNames).toContain(`@deepseek-ai/${name}`)
  }
})

it.each(pinnedNames)('rejects registry resolution for pinned family member %s', name => {
  const result = check(`packages:\n  '${name}@1.2.3':\n    resolution: {integrity: sha512-synthetic}\n`)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain(`mixed source/registry DSH package: ${name}@1.2.3`)
})

it('rejects registry resolutions that only occur in a peer-qualified snapshot', () => {
  const result = check("snapshots:\n  '@deepseek-ai/cordis@4.1.0(@deepseek-ai/cosmokit@1.9.0)': {}\n")
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('mixed source/registry DSH package')
})

it('accepts the legitimate pinned artifact lock and unrelated registry packages', () => {
  const result = check(`${pinnedLock}\n  '@unrelated/cordis@1.2.3': {}\n`)
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain('Verified 1 exact-source artifacts and no registry DSH family resolutions.')
})
