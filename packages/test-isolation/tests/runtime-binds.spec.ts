import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { resolveNodeHeaders } from '../src/runtime-binds.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'node-header-bind-'))
  roots.push(root)
  const pathDir = join(root, 'node/bin')
  mkdirSync(pathDir, { recursive: true })
  mkdirSync(join(root, 'node/include'), { recursive: true })
  return { root, pathDir, executable: join(pathDir, 'node') }
}

it('binds only the active Node header directory for native compilation', () => {
  const node = fixture()
  const headers = join(node.root, 'node/include/node')
  mkdirSync(headers)
  writeFileSync(join(headers, 'node_api.h'), 'synthetic header')
  expect(resolveNodeHeaders(node)).toEqual({ source: headers, target: headers })
})

it('refuses a header symlink escaping into an unrelated directory', () => {
  const node = fixture()
  const protectedDirectory = join(node.root, 'synthetic-protected')
  mkdirSync(protectedDirectory)
  writeFileSync(join(protectedDirectory, 'node_api.h'), 'synthetic protected fixture')
  symlinkSync(protectedDirectory, join(node.root, 'node/include/node'))
  expect(() => resolveNodeHeaders(node)).toThrow(/outside the active Node installation/)
})
