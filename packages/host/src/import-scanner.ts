import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import {
  importSessionKey,
  type ImportCandidateStatus,
  type ImportSessionKey,
  type ImportToolKind,
  type RedactedText,
  type SourceRef,
} from '@exodus/protocol'
import { digestStableJson } from './digest.ts'
import { parseToolJsonlLine } from './import-jsonl-parser.ts'
import {
  buildPreviewFromSegments,
  REDACTION_RULESET_VERSION,
  redactSingleLineLabel,
  redactText,
} from './import-redactor.ts'

export const IMPORT_PARSER_VERSION = 1
export const MAX_SCAN_BYTES_PER_FILE = 8 * 1024 * 1024
export const MAX_SCAN_FILES = 500
export const MAX_SCAN_DEPTH = 8

const OPEN_READONLY_NOFOLLOW = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)

export type LedgerCursor = {
  readonly sessionKey: ImportSessionKey
  readonly sourceRef: SourceRef
  readonly lastByteOffset: number
  readonly lastPrefixSha256: string | null
  readonly lastLineCount: number
  readonly lastRecordDigest: string
  readonly withdrawnAt: number | null
}

export type ScannedCandidate = {
  readonly sessionKey: ImportSessionKey
  readonly tool: ImportToolKind
  readonly projectLabel: string
  readonly title: string
  readonly preview: RedactedText
  readonly status: ImportCandidateStatus
  readonly messageCount: number | null
  readonly startedAt: number | null
  readonly endedAt: number | null
  readonly sourcePath: string
  readonly fileInode: string | null
  readonly fileSize: number
  readonly prefixSha256: string
  readonly lineCount: number
  readonly redactionCount: number
  readonly redactionVersion: number
  readonly recordDigest: string
}

export type RedactedImportOccurrence = {
  readonly lineNumber: number
  readonly messageId: string
  readonly role: 'user' | 'assistant'
  readonly timestamp: number | null
  readonly spans: RedactedText
  readonly redactedCount: number
}

export type PrefixVerification =
  | { readonly ok: true, readonly sha256: string, readonly fileSize: number, readonly inode: string }
  | { readonly ok: false, readonly reason: 'missing' | 'not_regular_file' | 'truncated' | 'unreadable' }

type PrefixRead = {
  readonly inode: string
  readonly scannedBytes: number
  readonly prefixSha256: string
  readonly lines: readonly string[]
  readonly buffer: Buffer
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

function readExactBytes(fd: number, count: number): Buffer {
  const buf = Buffer.allocUnsafe(count)
  let offset = 0
  while (offset < count) {
    const n = readSync(fd, buf, offset, count - offset, offset)
    if (n <= 0) break
    offset += n
  }
  return offset === count ? buf : buf.subarray(0, offset)
}

export function verifyFilePrefix(filePath: string, byteLength: number): PrefixVerification {
  let fd: number
  try {
    fd = openSync(filePath, OPEN_READONLY_NOFOLLOW)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') return { ok: false, reason: 'missing' }
    if (code === 'ELOOP') return { ok: false, reason: 'not_regular_file' }
    return { ok: false, reason: 'unreadable' }
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) return { ok: false, reason: 'not_regular_file' }
    if (stat.size < byteLength) return { ok: false, reason: 'truncated' }
    const prefix = byteLength === 0 ? Buffer.alloc(0) : readExactBytes(fd, byteLength)
    if (prefix.length < byteLength) return { ok: false, reason: 'truncated' }
    return {
      ok: true,
      sha256: sha256Hex(prefix),
      fileSize: stat.size,
      inode: `${stat.dev}:${stat.ino}`,
    }
  } catch {
    return { ok: false, reason: 'unreadable' }
  } finally {
    closeSync(fd)
  }
}

function readBoundedPrefix(filePath: string, maxBytes: number): PrefixRead | null {
  let fd: number
  try {
    fd = openSync(filePath, OPEN_READONLY_NOFOLLOW)
  } catch {
    return null
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) return null
    const toRead = Math.min(stat.size, maxBytes)
    const raw = toRead === 0 ? Buffer.alloc(0) : readExactBytes(fd, toRead)
    const lastNewline = raw.lastIndexOf(0x0a)
    const prefix = lastNewline === -1 ? Buffer.alloc(0) : raw.subarray(0, lastNewline + 1)
    const lines = prefix.length === 0
      ? []
      : prefix.toString('utf8').slice(0, -1).split('\n').map(line => (line.endsWith('\r') ? line.slice(0, -1) : line))
    return {
      inode: `${stat.dev}:${stat.ino}`,
      scannedBytes: prefix.length,
      prefixSha256: sha256Hex(prefix),
      lines,
      buffer: prefix,
    }
  } finally {
    closeSync(fd)
  }
}

function collectJsonlFiles(rootPath: string): readonly string[] {
  const stat = lstatSync(rootPath)
  if (stat.isFile()) return [rootPath]
  if (!stat.isDirectory()) return []

  const results: string[] = []
  const walk = (dir: string, depth: number): void => {
    if (depth > MAX_SCAN_DEPTH || results.length >= MAX_SCAN_FILES) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (results.length >= MAX_SCAN_FILES) break
      if (entry.isSymbolicLink()) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full, depth + 1)
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.jsonl')) {
        results.push(full)
      }
    }
  }
  walk(rootPath, 0)
  return results
}

function deriveProjectLabel(cwd: string | undefined, filePath: string, rootPath: string, tool: ImportToolKind): string {
  if (cwd !== undefined) {
    const base = basename(cwd)
    if (base.length > 0 && base !== '/') return redactSingleLineLabel(base, 64)
  }
  const parent = basename(dirname(filePath))
  if (parent.length > 0 && dirname(filePath) !== rootPath) {
    return redactSingleLineLabel(parent, 64)
  }
  return tool === 'codex_cli' ? 'Codex CLI' : 'Claude Code'
}

function classifyCandidateStatus(
  ledger: LedgerCursor | undefined,
  prefix: PrefixRead,
  lineCount: number,
  recordDigest: string,
): ImportCandidateStatus {
  if (ledger === undefined) return 'new'
  if (ledger.withdrawnAt !== null) return 'withdrawn'
  if (
    lineCount === ledger.lastLineCount
    && prefix.scannedBytes === ledger.lastByteOffset
    && prefix.prefixSha256 === ledger.lastPrefixSha256
    && recordDigest === ledger.lastRecordDigest
  ) {
    return 'imported_unchanged'
  }
  if (
    lineCount > ledger.lastLineCount
    && prefix.scannedBytes >= ledger.lastByteOffset
    && ledger.lastPrefixSha256 !== null
  ) {
    const priorSliceHash = sha256Hex(prefix.buffer.subarray(0, ledger.lastByteOffset))
    if (priorSliceHash === ledger.lastPrefixSha256) return 'changed'
  }
  return 'needs_confirmation'
}

function scanSingleFile(
  tool: ImportToolKind,
  rootPath: string,
  filePath: string,
  lookupLedger: (key: ImportSessionKey) => LedgerCursor | undefined,
  seenKeys: Set<string>,
): ScannedCandidate {
  const relPath = relative(rootPath, filePath) || basename(filePath)
  const fallbackName = basename(filePath, '.jsonl') || 'session'
  const prefix = readBoundedPrefix(filePath, MAX_SCAN_BYTES_PER_FILE)
  if (prefix === null) {
    const key = importSessionKey(`${tool}:unparseable:${sha256Hex(relPath).slice(0, 12)}`)
    return {
      sessionKey: key,
      tool,
      projectLabel: deriveProjectLabel(undefined, filePath, rootPath, tool),
      title: redactSingleLineLabel(fallbackName, 96),
      preview: [],
      status: 'unparseable',
      messageCount: null,
      startedAt: null,
      endedAt: null,
      sourcePath: filePath,
      fileInode: null,
      fileSize: 0,
      prefixSha256: sha256Hex(''),
      lineCount: 0,
      redactionCount: 0,
      redactionVersion: REDACTION_RULESET_VERSION,
      recordDigest: sha256Hex('unparseable'),
    }
  }

  let sessionId: string | undefined
  let cwd: string | undefined
  let summaryTitle: string | undefined
  let firstUserTitle: string | undefined
  let startedAt: number | null = null
  let endedAt: number | null = null
  let recognizedLines = 0
  let redactionCount = 0
  const messageDigests: string[] = []
  const previewSegments: RedactedText[] = []

  const trackTs = (ts: number | null | undefined) => {
    if (ts === null || ts === undefined) return
    if (startedAt === null || ts < startedAt) startedAt = ts
    if (endedAt === null || ts > endedAt) endedAt = ts
  }

  for (let i = 0; i < prefix.lines.length; i += 1) {
    const parsed = parseToolJsonlLine(tool, prefix.lines[i]!, i + 1)
    if (!parsed.recognized) continue
    recognizedLines += 1
    if (sessionId === undefined && parsed.sessionId !== undefined) sessionId = parsed.sessionId
    if (cwd === undefined && parsed.cwd !== undefined) cwd = parsed.cwd
    if (summaryTitle === undefined && parsed.summaryTitle !== undefined) summaryTitle = parsed.summaryTitle
    trackTs(parsed.timestamp)
    if (parsed.message !== undefined) {
      trackTs(parsed.message.timestamp)
      const redacted = redactText(parsed.message.text)
      redactionCount += redacted.redactedCount
      if (firstUserTitle === undefined && parsed.message.role === 'user') {
        firstUserTitle = parsed.message.text
      }
      if (previewSegments.length < 2) previewSegments.push(redacted.spans)
      messageDigests.push(sha256Hex(`${parsed.message.role}\0${parsed.message.messageId}\0${JSON.stringify(redacted.spans)}`))
    }
  }

  const projectLabel = deriveProjectLabel(cwd, filePath, rootPath, tool)
  if (recognizedLines === 0 && messageDigests.length === 0) {
    const key = importSessionKey(`${tool}:unparseable:${sha256Hex(relPath).slice(0, 12)}`)
    return {
      sessionKey: key,
      tool,
      projectLabel,
      title: redactSingleLineLabel(fallbackName, 96),
      preview: [],
      status: 'unparseable',
      messageCount: null,
      startedAt: null,
      endedAt: null,
      sourcePath: filePath,
      fileInode: prefix.inode,
      fileSize: prefix.scannedBytes,
      prefixSha256: prefix.prefixSha256,
      lineCount: prefix.lines.length,
      redactionCount: 0,
      redactionVersion: REDACTION_RULESET_VERSION,
      recordDigest: sha256Hex(`unparseable:${prefix.prefixSha256}`),
    }
  }

  let baseKey = `${tool}:${sessionId ?? sha256Hex(relPath).slice(0, 16)}`
  if (seenKeys.has(baseKey)) baseKey = `${baseKey}:${sha256Hex(relPath).slice(0, 8)}`
  seenKeys.add(baseKey)
  const key = importSessionKey(baseKey)

  const recordDigest = digestStableJson({
    parserVersion: IMPORT_PARSER_VERSION,
    redactionVersion: REDACTION_RULESET_VERSION,
    tool,
    sessionKey: key,
    lineCount: prefix.lines.length,
    messageCount: messageDigests.length,
    messageDigests,
  })
  const ledger = lookupLedger(key)
  const status = classifyCandidateStatus(ledger, prefix, prefix.lines.length, recordDigest)
  const title = redactSingleLineLabel(summaryTitle ?? firstUserTitle ?? fallbackName, 96) || fallbackName
  const preview = buildPreviewFromSegments(previewSegments, 220, messageDigests.length > previewSegments.length)

  return {
    sessionKey: key,
    tool,
    projectLabel,
    title,
    preview,
    status,
    messageCount: messageDigests.length,
    startedAt,
    endedAt,
    sourcePath: filePath,
    fileInode: prefix.inode,
    fileSize: prefix.scannedBytes,
    prefixSha256: prefix.prefixSha256,
    lineCount: prefix.lines.length,
    redactionCount,
    redactionVersion: REDACTION_RULESET_VERSION,
    recordDigest,
  }
}

export function scanImportRoot(
  tool: ImportToolKind,
  rootPath: string,
  lookupLedger: (key: ImportSessionKey) => LedgerCursor | undefined,
): readonly ScannedCandidate[] {
  const files = collectJsonlFiles(rootPath)
  const seenKeys = new Set<string>()
  return files.map(filePath => scanSingleFile(tool, rootPath, filePath, lookupLedger, seenKeys))
}

export function readRedactedOccurrences(
  filePath: string,
  tool: ImportToolKind,
  exactByteLength: number,
  startLineExclusive = 0,
): readonly RedactedImportOccurrence[] {
  const prefix = readBoundedPrefix(filePath, exactByteLength)
  if (prefix === null) return []
  const occurrences: RedactedImportOccurrence[] = []
  for (let i = 0; i < prefix.lines.length; i += 1) {
    const lineNumber = i + 1
    if (lineNumber <= startLineExclusive) continue
    const parsed = parseToolJsonlLine(tool, prefix.lines[i]!, lineNumber)
    if (!parsed.recognized || parsed.message === undefined) continue
    const redacted = redactText(parsed.message.text)
    occurrences.push({
      lineNumber,
      messageId: parsed.message.messageId,
      role: parsed.message.role,
      timestamp: parsed.message.timestamp,
      spans: redacted.spans,
      redactedCount: redacted.redactedCount,
    })
  }
  return occurrences
}
