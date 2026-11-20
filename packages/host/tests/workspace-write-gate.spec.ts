import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HostStore } from '../src/store.ts'
import {
  acquireWriteLease,
  pathsOverlap,
  releaseWriteLease,
} from '../src/workspace-write-gate.ts'

const stores: HostStore[] = []
const dirs: string[] = []
afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function open(): HostStore {
  const store = new HostStore(':memory:')
  stores.push(store)
  return store
}

function workspace(): { root: string, src: string, other: string } {
  const root = mkdtempSync(join(tmpdir(), 'exodus-write-'))
  dirs.push(root)
  return { root, src: join(root, 'src'), other: join(root, 'other') }
}

describe('workspace write gate', () => {
  it('detects overlapping parent and subdirectory write scopes', () => {
    const { root, src, other } = workspace()
    expect(pathsOverlap(root, src)).toBe(true)
    expect(pathsOverlap(src, root)).toBe(true)
    expect(pathsOverlap(root, root)).toBe(true)
    expect(pathsOverlap(src, other)).toBe(false)
    expect(pathsOverlap(root, join(root, '..cache'))).toBe(true)
    expect(pathsOverlap(join(root, '..cache'), root)).toBe(true)
  })

  it('rejects overlapping writers, allows disjoint dirs, and re-acquires the same owner epoch idempotently', () => {
    const store = open()
    const left = workspace()
    const right = workspace()
    const first = acquireWriteLease(store, { scopePath: left.root, ownerKind: 'session', ownerId: 'main-1', leaseEpoch: 1 })
    expect(first.acquired).toBe(true)
    const conflict = acquireWriteLease(store, { scopePath: left.src, ownerKind: 'session', ownerId: 'worker-1', leaseEpoch: 1 })
    expect(conflict).toMatchObject({ acquired: false, conflictOwnerId: 'main-1' })
    const disjoint = acquireWriteLease(store, { scopePath: right.root, ownerKind: 'session', ownerId: 'fork-1', leaseEpoch: 1 })
    expect(disjoint.acquired).toBe(true)
    const again = acquireWriteLease(store, { scopePath: left.root, ownerKind: 'session', ownerId: 'main-1', leaseEpoch: 1 })
    expect(again).toEqual(first)
  })

  it('releases only the matching writer and epoch', () => {
    const store = open()
    const { src, other } = workspace()
    acquireWriteLease(store, { scopePath: src, ownerKind: 'session', ownerId: 'worker-1', leaseEpoch: 3 })
    acquireWriteLease(store, { scopePath: other, ownerKind: 'session', ownerId: 'fork-1', leaseEpoch: 1 })
    releaseWriteLease(store, 'worker-1', 2)
    expect(acquireWriteLease(store, { scopePath: src, ownerKind: 'session', ownerId: 'main-1', leaseEpoch: 1 }).acquired).toBe(false)
    releaseWriteLease(store, 'worker-1', 3)
    const afterRelease = acquireWriteLease(store, { scopePath: src, ownerKind: 'session', ownerId: 'main-1', leaseEpoch: 1 })
    expect(afterRelease.acquired).toBe(true)
    expect(acquireWriteLease(store, { scopePath: other, ownerKind: 'session', ownerId: 'worker-2', leaseEpoch: 1 }).acquired).toBe(false)
  })
})
