import { mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { streamHostEvents } from '../src/event-stream.ts'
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
    expect(migrations.map(row => row.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18])
    store.close()
  })

  it('adds rich UI tables when reopening the previous schema', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rich-ui-upgrade-'))
    dirs.push(dir)
    const path = join(dir, 'host.sqlite')
    const first = new HostStore(path)
    first.db.exec(`
      DROP TABLE rich_ui_actions;
      DROP TABLE rich_ui_datasets;
      DROP TABLE rich_ui_items;
      DROP TABLE rich_ui_views;
      DELETE FROM schema_migrations WHERE id = 12;
    `)
    first.appendEvent('before-upgrade', {})
    first.close()
    const upgraded = new HostStore(path)
    try {
      expect(upgraded.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB 'rich_ui_*' ORDER BY name").all())
        .toEqual(['actions', 'datasets', 'items', 'views'].map(name => ({ name: `rich_ui_${name}` })))
      expect(upgraded.db.prepare('SELECT type FROM event_log').get()).toEqual({ type: 'before-upgrade' })
    } finally {
      upgraded.close()
    }
  })

  it('notifies event listeners only after a committed append', () => {
    const dir = mkdtempSync(join(tmpdir(), 'exodus-store-events-'))
    dirs.push(dir)
    const store = new HostStore(join(dir, 'exodus.sqlite'))
    const seen: string[] = []
    const stop = store.onEvent(event => { seen.push(event.type) })
    expect(() => store.transact(() => {
      store.appendEvent('probe', { ok: true })
      throw new Error('boom')
    })).toThrow('boom')
    expect(seen).toEqual([])
    store.transact(() => { store.appendEvent('committed', { ok: true }) })
    expect(seen).toEqual(['committed'])
    stop()
    store.transact(() => { store.appendEvent('after-unlisten', { ok: true }) })
    expect(seen).toEqual(['committed'])
    store.close()
  })

  it('streams committed events and unlistens when aborted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'exodus-store-stream-'))
    dirs.push(dir)
    const store = new HostStore(join(dir, 'exodus.sqlite'))
    store.transact(() => { store.appendEvent('past', { ok: true }) })
    const ac = new AbortController()
    const seen: string[] = []
    const consume = (async () => {
      for await (const event of streamHostEvents(store, 0, ac.signal)) {
        seen.push(event.type)
        if (event.type === 'past') ac.abort()
      }
    })()
    await consume
    expect(seen).toContain('past')
    store.transact(() => { store.appendEvent('after-abort', { ok: true }) })
    expect(seen).not.toContain('after-abort')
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

  it('refuses a contended database before applying pending schema migrations', () => {
    const dir = mkdtempSync(join(tmpdir(), 'host-owner-migrate-'))
    dirs.push(dir)
    const path = join(dir, 'older.sqlite')
    const first = new HostStore(path)
    first.db.exec('DROP TABLE work_items; DELETE FROM schema_migrations WHERE id >= 5')
    expect(() => new HostStore(path)).toThrow(/another Host/)
    const check = new DatabaseSync(path)
    const migrations = check.prepare('SELECT id FROM schema_migrations ORDER BY id').all() as { id: number }[]
    const table = check.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'work_items'").get()
    expect(migrations.map(row => row.id)).toEqual([1, 2, 3, 4])
    expect(table).toBeUndefined()
    check.close()
    first.close()
  })

  it('applies room collaboration tables and indexes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'exodus-store-room-'))
    dirs.push(dir)
    const store = new HostStore(join(dir, 'exodus.sqlite'))
    const tables = (store.db.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'room%' ORDER BY name`,
    ).all() as { name: string }[]).map(row => row.name)
    expect(tables).toEqual([
      'room_bounded_summaries',
      'room_consumption_ledger',
      'room_delegation_chains',
      'room_deliveries',
      'room_members',
      'room_message_read_state',
      'room_messages',
      'room_publication_cutoffs',
      'room_replay_dependencies',
      'room_send_requests',
      'room_session_intents',
      'rooms',
    ])
    const indexes = (store.db.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'index' AND name IN (
        'room_messages_binding_turn_step', 'room_messages_native_message', 'room_deliveries_request'
      ) ORDER BY name`,
    ).all() as { name: string }[]).map(row => row.name)
    expect(indexes).toEqual([
      'room_deliveries_request',
      'room_messages_binding_turn_step',
      'room_messages_native_message',
    ])
    store.close()
  })

  it.each(['routine_occurrences', 'routine_dispatches'])('upgrades the previous %s schema and preserves its receipts', table => {
    const dir = mkdtempSync(join(tmpdir(), 'routine-upgrade-'))
    dirs.push(dir)
    const path = join(dir, 'host.sqlite')
    const first = new HostStore(path)
    first.db.exec(`
      DELETE FROM schema_migrations WHERE id = 7;
      DROP TABLE routine_occurrences;
      CREATE TABLE ${table} (
        routine_id TEXT NOT NULL, dedupe_key TEXT PRIMARY KEY, occurrence_at INTEGER, delivery_id TEXT,
        status TEXT NOT NULL, reason TEXT, created_at INTEGER NOT NULL
      );
      INSERT INTO ${table} VALUES ('one', 'same', 1, 'delivery-one', 'dispatched', NULL, 2);
    `)
    first.close()
    const upgraded = new HostStore(path)
    try {
      upgraded.db.exec("INSERT INTO routine_occurrences VALUES ('two', 'same', 3, 'delivery-two', 'dispatched', NULL, 4)")
      expect(upgraded.db.prepare('SELECT routine_id, dedupe_key, delivery_id FROM routine_occurrences ORDER BY routine_id').all()).toEqual([
        { routine_id: 'one', dedupe_key: 'same', delivery_id: 'delivery-one' },
        { routine_id: 'two', dedupe_key: 'same', delivery_id: 'delivery-two' },
      ])
      expect(() => upgraded.db.exec("INSERT INTO routine_occurrences VALUES ('one','same',NULL,NULL,'missed',NULL,5)")).toThrow(/UNIQUE/)
    } finally {
      upgraded.close()
    }
  })
})
