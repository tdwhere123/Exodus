import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { copyFiltered } from './stage.ts'

/** The lease is outside every build mount, including its aliases. */
export async function withSourceOperation<T>(cacheParent: string, operation: () => Promise<T>): Promise<T> {
  mkdirSync(cacheParent, { recursive: true })
  const lease = join(cacheParent, 'dsh-source-operation.lock')
  try {
    mkdirSync(lease)
  } catch (error) {
    throw new Error('source operation already active, or interrupted owner left a lease; inspect its owner.json before recovery', { cause: error })
  }
  try {
    writeFileSync(join(lease, 'owner.json'), JSON.stringify({ pid: process.pid }))
    return await operation()
  } finally {
    rmSync(lease, { recursive: true, force: true })
  }
}

/** Publish copies, never store-hardlinks or a reused build-created destination. */
export function resetSourceWork(cacheParent: string, acquiredSource: string): void {
  const next = mkdtempSync(join(cacheParent, '.dsh-build-next-'))
  try {
    copyFiltered(acquiredSource, join(next, 'upstream'), acquiredSource)
    // rm does not follow build-created symlinks. The fresh destination has
    // never been mounted in a guest, so copying cannot follow planted targets.
    rmSync(join(cacheParent, 'dsh-build'), { recursive: true, force: true })
    renameSync(next, join(cacheParent, 'dsh-build'))
  } finally {
    rmSync(next, { recursive: true, force: true })
  }
}
