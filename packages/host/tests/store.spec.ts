import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HostStore } from '../src/store.ts'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('host store', () => {
  it('opens WAL mode and applies forward migrations with a settings row', () => {
    const dir = mkdtempSync(join(tmpdir(), 'exodus-store-'))
    dirs.push(dir)
    const store = new HostStore(join(dir, 'exodus.sqlite'))
    expect(store.journalMode()).toBe('wal')
    const settings = store.db.prepare(
      'SELECT primary_bot_id, permission_preset_ref, global_emergency_stop, version FROM workspace_settings WHERE id = 1',
    ).get() as {
      primary_bot_id: string | null
      permission_preset_ref: string
      global_emergency_stop: number
      version: number
    }
    expect(settings.primary_bot_id).toBeNull()
    expect(settings.permission_preset_ref).toBe('workspace-write-ask')
    expect(settings.global_emergency_stop).toBe(0)
    expect(settings.version).toBe(0)
    const migrations = store.db.prepare('SELECT id FROM schema_migrations').all() as { id: number }[]
    expect(migrations.map(row => row.id)).toEqual([1, 2, 3, 4])
    store.close()
  })

  it('rolls back a failed short transaction', () => {
    const dir = mkdtempSync(join(tmpdir(), 'exodus-store-'))
    dirs.push(dir)
    const store = new HostStore(join(dir, 'exodus.sqlite'))
    expect(() => store.transact(() => {
      store.appendEvent('probe', { ok: true })
      throw new Error('boom')
    })).toThrow('boom')
    const count = store.db.prepare('SELECT COUNT(*) AS n FROM event_log').get() as { n: number }
    expect(count.n).toBe(0)
    store.close()
  })

  it('refuses a second live Host owner and releases ownership only after close', () => {
    const dir = mkdtempSync(join(tmpdir(), 'host-owner-'))
    dirs.push(dir)
    const path = join(dir, 'owner.sqlite')
    const first = new HostStore(path)
    expect(() => new HostStore(path)).toThrow(/another Host/)
    first.close()
    const successor = new HostStore(path)
    successor.close()
  })
})
