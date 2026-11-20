import { RICH_UI_COMPONENT_VERSION, type RichUiComponentType } from '@exodus/protocol'

const V1 = new Set<number>([RICH_UI_COMPONENT_VERSION])

export const RICH_UI_SUPPORTED_VERSIONS: Readonly<Record<RichUiComponentType, ReadonlySet<number>>> = {
  table: V1, chart: V1, metric: V1, compare: V1, excerpt: V1, choice: V1,
  form: V1, range: V1, checklist: V1, tabs: V1, document_preview: V1,
}

export function isRichUiComponentSupported(type: string, componentVersion: number): boolean {
  const versions = (RICH_UI_SUPPORTED_VERSIONS as Readonly<Record<string, ReadonlySet<number> | undefined>>)[type]
  return versions !== undefined && versions.has(componentVersion)
}

export type AnchorItemRef = {
  readonly key: string
  readonly viewId: string
  readonly itemId: string
  readonly createdAt: number
  readonly ord: number
}

export type AnchorSegment =
  | { readonly kind: 'markdown', readonly text: string }
  | { readonly kind: 'ui', readonly key: string, readonly ref: AnchorItemRef }
  | { readonly kind: 'duplicate_anchor', readonly key: string }

export type ParseRichUiAnchorsInput = {
  readonly role: 'user' | 'assistant'
  readonly text: string
  readonly final: boolean
  readonly items: readonly AnchorItemRef[]
}

export type ParseRichUiAnchorsResult = {
  readonly segments: readonly AnchorSegment[]
  readonly unreferenced: readonly AnchorItemRef[]
  readonly duplicateKeys: readonly string[]
}

const KEY_RE = /^[a-z][a-z0-9_-]{0,31}$/

export function parseRichUiAnchors(input: ParseRichUiAnchorsInput): ParseRichUiAnchorsResult {
  if (input.role !== 'assistant') {
    return {
      segments: [{ kind: 'markdown', text: input.text }],
      unreferenced: [],
      duplicateKeys: [],
    }
  }

  const orderedItems = [...input.items].sort((a, b) => (a.createdAt - b.createdAt) || (a.ord - b.ord))
  const canonicalByKey = new Map<string, AnchorItemRef>()
  const laterDuplicates: AnchorItemRef[] = []
  const duplicateKeySet = new Set<string>()

  for (const item of orderedItems) {
    if (!canonicalByKey.has(item.key)) {
      canonicalByKey.set(item.key, item)
    } else {
      laterDuplicates.push(item)
      duplicateKeySet.add(item.key)
    }
  }

  const referencedKeys = new Set<string>()
  const segments: AnchorSegment[] = []
  const text = input.text
  const len = text.length

  let mdBuffer = ''
  let i = 0
  let atLineStart = true
  let fenceChar: '`' | '~' | null = null
  let fenceLen = 0

  const flushMarkdown = (): void => {
    if (mdBuffer.length > 0) {
      segments.push({ kind: 'markdown', text: mdBuffer })
      mdBuffer = ''
    }
  }

  while (i < len) {
    if (atLineStart) {
      const lineEnd = findLineEnd(text, i)
      const fenceInfo = matchFenceLine(text, i, lineEnd, fenceChar, fenceLen)
      if (fenceChar === null && fenceInfo.opens) {
        fenceChar = fenceInfo.char
        fenceLen = fenceInfo.length
        const nextIdx = lineEnd < len ? skipNewline(text, lineEnd) : len
        mdBuffer += text.slice(i, nextIdx)
        i = nextIdx
        atLineStart = true
        continue
      }
      if (fenceChar !== null) {
        const nextIdx = lineEnd < len ? skipNewline(text, lineEnd) : len
        mdBuffer += text.slice(i, nextIdx)
        if (fenceInfo.closes) {
          fenceChar = null
          fenceLen = 0
        }
        i = nextIdx
        atLineStart = true
        continue
      }
    }

    const ch = text[i]!
    if (ch === '\n' || ch === '\r') {
      const nextIdx = skipNewline(text, i)
      mdBuffer += text.slice(i, nextIdx)
      i = nextIdx
      atLineStart = true
      continue
    }

    atLineStart = false

    // Escaped \{\{ prevents anchor interpretation.
    if (ch === '\\' && text.startsWith('\\{\\{', i)) {
      mdBuffer += text.slice(i, i + 4)
      i += 4
      continue
    }

    // Inline code span: matching run of N backticks masks everything inside.
    if (ch === '`') {
      let ticks = 1
      while (i + ticks < len && text[i + ticks] === '`') ticks += 1
      const closeIdx = findClosingBackticks(text, i + ticks, ticks)
      if (closeIdx !== -1) {
        const spanEnd = closeIdx + ticks
        const span = text.slice(i, spanEnd)
        mdBuffer += span
        i = spanEnd
        atLineStart = span.endsWith('\n') || span.endsWith('\r')
        continue
      }
      mdBuffer += text.slice(i, i + ticks)
      i += ticks
      continue
    }

    // Candidate {{ui:key}} anchor.
    if (ch === '{' && text.startsWith('{{ui:', i)) {
      const closePos = text.indexOf('}}', i + 5)
      if (closePos === -1) {
        // Streaming trailing incomplete {{ui:... stays literal.
        mdBuffer += text.slice(i)
        i = len
        break
      }
      const candidateKey = text.slice(i + 5, closePos)
      const fullToken = text.slice(i, closePos + 2)
      const hasNewline = candidateKey.includes('\n') || candidateKey.includes('\r')
      if (!hasNewline && KEY_RE.test(candidateKey) && canonicalByKey.has(candidateKey)) {
        flushMarkdown()
        if (!referencedKeys.has(candidateKey)) {
          referencedKeys.add(candidateKey)
          segments.push({ kind: 'ui', key: candidateKey, ref: canonicalByKey.get(candidateKey)! })
        } else {
          duplicateKeySet.add(candidateKey)
          segments.push({ kind: 'duplicate_anchor', key: candidateKey })
        }
        i = closePos + 2
        continue
      }
      // Unknown key or invalid syntax stays literal prose.
      mdBuffer += fullToken
      i = closePos + 2
      continue
    }

    mdBuffer += ch
    i += 1
  }

  flushMarkdown()
  if (segments.length === 0) {
    segments.push({ kind: 'markdown', text: '' })
  }

  const unreferenced: AnchorItemRef[] = []
  for (const item of canonicalByKey.values()) {
    if (!referencedKeys.has(item.key)) unreferenced.push(item)
  }
  for (const dup of laterDuplicates) unreferenced.push(dup)

  return {
    segments,
    unreferenced,
    duplicateKeys: [...duplicateKeySet],
  }
}

function findLineEnd(text: string, start: number): number {
  let i = start
  while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i += 1
  return i
}

function skipNewline(text: string, pos: number): number {
  if (text[pos] === '\r' && text[pos + 1] === '\n') return pos + 2
  return pos + 1
}

function matchFenceLine(
  text: string,
  lineStart: number,
  lineEnd: number,
  activeChar: '`' | '~' | null,
  activeLen: number,
): { opens: boolean, closes: boolean, char: '`' | '~' | null, length: number } {
  let idx = lineStart
  let spaces = 0
  while (idx < lineEnd && text[idx] === ' ' && spaces < 3) { idx += 1; spaces += 1 }
  const ch = text[idx]
  if (ch !== '`' && ch !== '~') return { opens: false, closes: false, char: null, length: 0 }
  let count = 0
  while (idx + count < lineEnd && text[idx + count] === ch) count += 1
  if (count < 3) return { opens: false, closes: false, char: null, length: 0 }
  const rest = text.slice(idx + count, lineEnd)
  if (activeChar === null) {
    if (ch === '`' && rest.includes('`')) return { opens: false, closes: false, char: null, length: 0 }
    return { opens: true, closes: false, char: ch, length: count }
  }
  if (ch === activeChar && count >= activeLen && /^[ \t]*$/.test(rest)) {
    return { opens: false, closes: true, char: ch, length: count }
  }
  return { opens: false, closes: false, char: null, length: 0 }
}

function findClosingBackticks(text: string, start: number, needed: number): number {
  let i = start
  while (i < text.length) {
    if (text[i] === '`') {
      let run = 1
      while (i + run < text.length && text[i + run] === '`') run += 1
      if (run === needed) return i
      i += run
    } else {
      i += 1
    }
  }
  return -1
}
