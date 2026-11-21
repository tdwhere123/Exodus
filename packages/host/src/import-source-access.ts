import { realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import {
  importSessionKey,
  sourceRef,
  type ExternalSourceView,
  type ImportSessionKey,
  type ImportToolAuthorization,
  type ImportToolEntry,
  type ImportToolKind,
  type RedactedText,
  type SourceRef,
} from '@exodus/protocol'
import { buildPreviewFromSegments, renderRedactedExcerpt } from './import-redactor.ts'
import { readRedactedOccurrences, verifyFilePrefix, type LedgerCursor } from './import-scanner.ts'
import type { HostStore } from './store.ts'

export type ToolGrantRow = {
  readonly tool: string
  readonly authorization: string
  readonly root_path: string | null
}

type LedgerSourceRow = {
  readonly session_key: string
  readonly tool: string
  readonly source_ref: string
  readonly source_path: string | null
  readonly file_inode: string | null
  readonly last_byte_offset: number
  readonly last_prefix_sha256: string | null
  readonly last_line_count: number
  readonly last_record_digest: string
  readonly redaction_version: number
  readonly withdrawn_at: number | null
}

export type AuthorizedImportSourceResult =
  | { readonly status: 'ok', readonly source: ExternalSourceView, readonly spans: RedactedText }
  | {
    readonly status: 'denied'
    readonly reason: 'source_not_found' | 'source_withdrawn' | 'tool_authorization_revoked' | 'path_outside_granted_root'
  }

function isContainedInRoot(rootPath: string, candidatePath: string): boolean {
  const rel = relative(rootPath, candidatePath)
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

export function readToolGrant(store: HostStore, tool: ImportToolKind): ToolGrantRow | undefined {
  return store.db.prepare('SELECT tool, authorization, root_path FROM import_tool_grants WHERE tool = ?')
    .get(tool) as ToolGrantRow | undefined
}

export function readLedgerByKey(store: HostStore, key: ImportSessionKey): LedgerCursor | undefined {
  const row = store.db.prepare(
    'SELECT session_key, source_ref, last_byte_offset, last_prefix_sha256, last_line_count, last_record_digest, withdrawn_at FROM import_ledger_sources WHERE session_key = ?',
  ).get(key) as Omit<LedgerSourceRow, 'tool' | 'source_path' | 'file_inode' | 'redaction_version'> | undefined
  if (row === undefined) return undefined
  return {
    sessionKey: importSessionKey(row.session_key),
    sourceRef: sourceRef(row.source_ref),
    lastByteOffset: row.last_byte_offset,
    lastPrefixSha256: row.last_prefix_sha256,
    lastLineCount: row.last_line_count,
    lastRecordDigest: row.last_record_digest,
    withdrawnAt: row.withdrawn_at,
  }
}

export function setImportToolGrant(
  store: HostStore,
  tool: ImportToolKind,
  authorization: ImportToolAuthorization,
  rootPath: string | null,
): ImportToolEntry {
  const now = Date.now()
  const normalizedRoot = rootPath !== null && rootPath.trim().length > 0 ? resolve(rootPath.trim()) : null
  store.transact(() => {
    store.db.prepare(`
      INSERT INTO import_tool_grants (tool, authorization, root_path, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(tool) DO UPDATE SET authorization = excluded.authorization, root_path = excluded.root_path, updated_at = excluded.updated_at
    `).run(tool, authorization, normalizedRoot, now)
  })
  return { tool, authorization, rootPath: normalizedRoot }
}

export function withdrawImportSource(store: HostStore, key: ImportSessionKey): boolean {
  const now = Date.now()
  return store.transact(() => {
    const result = store.db.prepare(
      'UPDATE import_ledger_sources SET withdrawn_at = COALESCE(withdrawn_at, ?), updated_at = ? WHERE session_key = ?',
    ).run(now, now, key)
    return Number(result.changes) > 0
  })
}

/**
 * Re-verifies tool authorization, root containment, file identity, and redaction
 * before reading a bounded excerpt from the original local JSONL source. Never
 * searches disk when the original file has been moved or deleted.
 */
export function readAuthorizedImportSource(
  store: HostStore,
  ref: SourceRef,
  options: { readonly maxChars?: number } = {},
): AuthorizedImportSourceResult {
  const row = store.db.prepare(
    'SELECT session_key, tool, source_ref, source_path, file_inode, last_byte_offset, last_prefix_sha256, last_line_count, last_record_digest, redaction_version, withdrawn_at FROM import_ledger_sources WHERE source_ref = ?',
  ).get(ref) as LedgerSourceRow | undefined
  if (row === undefined) return { status: 'denied', reason: 'source_not_found' }
  if (row.withdrawn_at !== null) return { status: 'denied', reason: 'source_withdrawn' }

  const tool = row.tool as ImportToolKind
  const grant = readToolGrant(store, tool)
  if (grant === undefined || grant.authorization !== 'granted' || grant.root_path === null) {
    return { status: 'denied', reason: 'tool_authorization_revoked' }
  }
  const unavailable: ExternalSourceView = {
    kind: 'external',
    sourceRef: sourceRef(row.source_ref),
    origin: tool,
    originalPath: row.source_path,
    available: false,
    excerpt: '',
  }
  if (row.source_path === null) return { status: 'ok', source: unavailable, spans: [] }

  let realGrantRoot: string
  try { realGrantRoot = realpathSync(grant.root_path) } catch { return { status: 'ok', source: unavailable, spans: [] } }
  if (!isContainedInRoot(realGrantRoot, resolve(row.source_path))) {
    return { status: 'denied', reason: 'path_outside_granted_root' }
  }

  let realSourcePath: string
  try { realSourcePath = realpathSync(row.source_path) } catch { return { status: 'ok', source: unavailable, spans: [] } }
  if (!isContainedInRoot(realGrantRoot, realSourcePath)) {
    return { status: 'denied', reason: 'path_outside_granted_root' }
  }

  const verified = verifyFilePrefix(row.source_path, row.last_byte_offset)
  const inodeMatches = row.file_inode === null || (verified.ok && verified.inode === row.file_inode)
  const digestMatches = row.last_prefix_sha256 === null || (verified.ok && verified.sha256 === row.last_prefix_sha256)
  if (!verified.ok || !inodeMatches || !digestMatches) {
    return { status: 'ok', source: unavailable, spans: [] }
  }

  const occurrences = readRedactedOccurrences(row.source_path, tool, row.last_byte_offset, 0)
  const spans = buildPreviewFromSegments(occurrences.map(occ => occ.spans), options.maxChars ?? 600, false)
  return {
    status: 'ok',
    source: {
      kind: 'external',
      sourceRef: sourceRef(row.source_ref),
      origin: tool,
      originalPath: row.source_path,
      available: true,
      excerpt: renderRedactedExcerpt(spans),
    },
    spans,
  }
}
