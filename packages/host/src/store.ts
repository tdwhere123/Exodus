import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { HostEvent } from '@exodus/protocol'
import { ALAYA_ACL_MIGRATION_SQL } from './alaya-acl-schema.ts'
import { ALAYA_ENGINE_MIGRATION_SQL } from './alaya-engine-schema.ts'
import { CHARTER_PROFILE_MIGRATION_SQL } from './charter-profile-schema.ts'
import { CORE_MIGRATIONS } from './core-migrations.ts'
import { IMPORT_MIGRATION_SQL } from './import-schema.ts'
import { MODEL_CONNECTIONS_MIGRATION_SQL } from './model-connections-schema.ts'
import { RICH_UI_MIGRATION_SQL } from './rich-ui-schema.ts'
import { WORKSPACE_ROOTS_MIGRATION_SQL } from './workspace-roots-schema.ts'

const MIGRATIONS: readonly string[] = [
  ...CORE_MIGRATIONS,
  RICH_UI_MIGRATION_SQL,
  IMPORT_MIGRATION_SQL,
  MODEL_CONNECTIONS_MIGRATION_SQL,
  ALAYA_ACL_MIGRATION_SQL,
  ALAYA_ENGINE_MIGRATION_SQL,
  WORKSPACE_ROOTS_MIGRATION_SQL,
  CHARTER_PROFILE_MIGRATION_SQL,
]

function processStart(pid: number): string {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]!
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent'
    throw new Error('cannot verify previous Host execution owner', { cause: error })
  }
}

export type SqlValue = null | number | bigint | string | Uint8Array

export class HostStore {
  readonly db: DatabaseSync
  readonly databasePath: string
  readonly ownerToken = randomUUID()
  private readonly eventListeners = new Set<(event: HostEvent) => void>()
  private pendingEvents: HostEvent[] | undefined

  constructor(databasePath: string) {
    this.databasePath = databasePath
    if (databasePath !== ':memory:') {
      mkdirSync(dirname(databasePath), { recursive: true })
      this.databasePath = join(realpathSync(dirname(databasePath)), basename(databasePath))
    }
    this.db = new DatabaseSync(this.databasePath)
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('PRAGMA busy_timeout = 5000')
    this.db.exec('PRAGMA foreign_keys = ON')
    try {
      this.acquireOwner()
      this.migrate()
    } catch (error) {
      this.releaseOwnerQuietly()
      this.db.close()
      throw error
    }
  }

  private acquireOwner(): void {
    this.transact(() => {
      this.db.exec('CREATE TABLE IF NOT EXISTS host_owner (id INTEGER PRIMARY KEY CHECK(id = 1), token TEXT NOT NULL, pid INTEGER NOT NULL, started TEXT NOT NULL)')
      const old = this.db.prepare('SELECT token, pid, started FROM host_owner WHERE id = 1').get() as { token: string, pid: number, started: string } | undefined
      if (old !== undefined && processStart(old.pid) === old.started) throw new Error('another Host owns this database')
      this.db.prepare('INSERT OR REPLACE INTO host_owner VALUES (1, ?, ?, ?)').run(this.ownerToken, process.pid, processStart(process.pid))
    })
  }

  private releaseOwnerQuietly(): void {
    try {
      this.db.prepare('DELETE FROM host_owner WHERE id = 1 AND token = ?').run(this.ownerToken)
    } catch { /* host_owner may not exist if acquireOwner failed before commit */ }
  }

  journalMode(): string {
    const row = this.db.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined
    const mode = row?.journal_mode
    if (typeof mode !== 'string') throw new Error('sqlite journal_mode is missing')
    return mode.toLowerCase()
  }

  onEvent(listener: (event: HostEvent) => void): () => void {
    this.eventListeners.add(listener)
    return () => { this.eventListeners.delete(listener) }
  }

  transact<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    const batch: HostEvent[] = []
    this.pendingEvents = batch
    try {
      const result = fn()
      this.db.exec('COMMIT')
      this.pendingEvents = undefined
      this.notifyEvents(batch)
      return result
    } catch (error) {
      this.pendingEvents = undefined
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  appendEvent(type: string, payload: Readonly<Record<string, unknown>>): number {
    const createdAt = Date.now()
    const result = this.db.prepare(
      'INSERT INTO event_log (type, payload_json, created_at) VALUES (?, ?, ?)',
    ).run(type, JSON.stringify(payload), createdAt)
    const event: HostEvent = { seq: Number(result.lastInsertRowid), type, createdAt, payload }
    if (this.pendingEvents !== undefined) this.pendingEvents.push(event)
    else this.notifyEvents([event])
    return event.seq
  }

  private closed = false

  close(): void {
    if (this.closed) return
    this.closed = true
    this.eventListeners.clear()
    this.pendingEvents = undefined
    this.db.prepare('DELETE FROM host_owner WHERE id = 1 AND token = ?').run(this.ownerToken)
    this.db.close()
  }

  private notifyEvents(events: readonly HostEvent[]): void {
    if (events.length === 0 || this.eventListeners.size === 0) return
    for (const event of events) {
      for (const listener of [...this.eventListeners]) {
        try { listener(event) } catch { /* live listeners must not fail the writer */ }
      }
    }
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id INTEGER PRIMARY KEY,
        applied_at INTEGER NOT NULL
      )
    `)
    const applied = this.db.prepare('SELECT id FROM schema_migrations').all() as { id: number }[]
    const have = new Set(applied.map(row => row.id))
    for (const [index, sql] of MIGRATIONS.entries()) {
      const id = index + 1
      if (have.has(id)) continue
      this.db.exec('BEGIN IMMEDIATE')
      try {
        this.db.exec(sql)
        this.db.prepare('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)').run(id, Date.now())
        this.db.exec('COMMIT')
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
    }
  }
}
