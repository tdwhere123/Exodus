import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { HostError, invalid } from './errors.ts'
import { withScopedFile } from './scoped-files.ts'

const MAX_CREDENTIAL_FILE_BYTES = 65_536

const COMMON_CREDENTIAL_KEYS = [
  'api_key',
  'apiKey',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'DEEPSEEK_API_KEY',
  'GEMINI_API_KEY',
  'OPENROUTER_API_KEY',
  'API_KEY',
  'access_token',
  'ACCESS_TOKEN',
] as const

function pickNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function extractFromJsonObject(obj: Record<string, unknown>, preferredRef: string | null): string | null {
  if (preferredRef !== null) {
    const direct = pickNonEmptyString(obj[preferredRef])
    if (direct !== null) return direct
  }
  const tokens = obj.tokens
  if (typeof tokens === 'object' && tokens !== null && !Array.isArray(tokens)) {
    const accessToken = pickNonEmptyString((tokens as Record<string, unknown>).access_token)
    if (accessToken !== null) return accessToken
  }
  for (const key of COMMON_CREDENTIAL_KEYS) {
    const found = pickNonEmptyString(obj[key])
    if (found !== null) return found
  }
  return null
}

function unquoteEnvValue(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2) {
    const first = trimmed[0]
    const last = trimmed.at(-1)
    if ((first === '"' && last === '"') || (first === '\'' && last === '\'')) {
      return trimmed.slice(1, -1).trim()
    }
  }
  return trimmed
}

function extractFromKeyValueLines(raw: string, preferredRef: string | null): string | null {
  const entries = new Map<string, string>()
  const plainLines: string[] = []
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const normalized = line.startsWith('export ') ? line.slice('export '.length).trim() : line
    const eqIndex = normalized.indexOf('=')
    if (eqIndex > 0) {
      const key = normalized.slice(0, eqIndex).trim()
      const value = unquoteEnvValue(normalized.slice(eqIndex + 1))
      if (key && value) entries.set(key, value)
      continue
    }
    plainLines.push(line)
  }

  if (preferredRef !== null) {
    const preferred = entries.get(preferredRef)
    if (preferred) return preferred
  }
  for (const key of COMMON_CREDENTIAL_KEYS) {
    const found = entries.get(key)
    if (found) return found
  }
  if (entries.size === 0 && plainLines.length === 1) {
    const candidate = plainLines[0]!
    if (!/\s/.test(candidate) && candidate.length > 0) return candidate
  }
  return null
}

/**
 * Read and extract an API key or access token from an owner-specified local file
 * without following symlinks and without exceeding 64 KiB.
 */
export function readCredentialFromFile(filePath: string, preferredRef: string | null): string {
  const trimmedPath = filePath.trim()
  if (!trimmedPath || trimmedPath.includes('\0') || !isAbsolute(trimmedPath)) {
    throw invalid('credential filePath must be an absolute path')
  }

  let content: string
  try {
    content = withScopedFile(trimmedPath, path => readCredentialText(path))
  } catch (error) {
    if (error instanceof HostError && error.code === 'invalid') throw error
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ELOOP' || code === 'denied') throw invalid('credential file must not traverse a symbolic link')
    throw invalid('credential file is not readable')
  }

  if (!content) throw invalid('credential file is empty')

  let extracted: string | null = null
  if (content.startsWith('{')) {
    try {
      const parsed = JSON.parse(content) as unknown
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        extracted = extractFromJsonObject(parsed as Record<string, unknown>, preferredRef)
      }
    } catch {
      throw invalid('credential file contains invalid JSON')
    }
  } else {
    extracted = extractFromKeyValueLines(content, preferredRef)
  }

  if (extracted === null || extracted.length === 0) {
    throw invalid('no supported credential key or token found in file')
  }
  return extracted
}

function readCredentialText(path: string): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) throw invalid('credential file must be a regular file')
    if (stat.size > MAX_CREDENTIAL_FILE_BYTES) throw invalid('credential file exceeds 65536 bytes')
    const buffer = Buffer.allocUnsafe(MAX_CREDENTIAL_FILE_BYTES + 1)
    let offset = 0
    while (offset < buffer.byteLength) {
      const bytes = readSync(fd, buffer, offset, buffer.byteLength - offset, null)
      if (bytes <= 0) break
      offset += bytes
    }
    if (offset > MAX_CREDENTIAL_FILE_BYTES) throw invalid('credential file exceeds 65536 bytes')
    const slice = buffer.subarray(0, offset)
    if (slice.includes(0)) throw invalid('credential file must be UTF-8 text')
    try { return new TextDecoder('utf-8', { fatal: true }).decode(slice).trim() }
    catch { throw invalid('credential file must be UTF-8 text') }
  } finally {
    closeSync(fd)
  }
}
