import type { ReactNode } from 'react'

/*
 * Canvas-style read-only Markdown rendering for the Right Preview pane.
 * Produces React text nodes only (never HTML injection) for the bounded
 * subset that conversation artifacts emit: headings, paragraphs, ordered and
 * unordered lists, blockquotes, fenced code, pipe tables, rules, and inline
 * `code` / **strong**.
 */

const NUMERIC_CELL = /^[-+]?[\d.,]+%?$|^[—–-]$/

function parsePipeRow(line: string): readonly string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim())
}

function isTableRule(line: string): boolean {
  const cells = parsePipeRow(line)
  return cells.length > 0 && cells.every(cell => /^:?-{2,}:?$/.test(cell))
}

function renderInline(text: string, keyBase: string): ReactNode[] {
  const parts: ReactNode[] = []
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*)/g
  let last = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) parts.push(text.slice(last, match.index))
    const token = match[0]
    const key = `${keyBase}-${match.index}`
    parts.push(token.startsWith('`')
      ? <code key={key} className="ex-md__code">{token.slice(1, -1)}</code>
      : <strong key={key} className="ex-md__strong">{token.slice(2, -2)}</strong>)
    last = match.index + token.length
  }
  if (last < text.length) parts.push(text.slice(last))
  return parts
}

function renderTable(headerLine: string, bodyLines: readonly string[], key: string): ReactNode {
  const headers = parsePipeRow(headerLine)
  const rows = bodyLines.map(parsePipeRow)
  const numericColumns = headers.map((_, ci) => rows.length > 0 && rows.every(row => NUMERIC_CELL.test(row[ci] ?? '')))
  return (
    <div key={key} className="ex-md__table-wrap">
      <table className="ex-md__table">
        <thead>
          <tr>{headers.map((h, ci) => <th key={ci} data-numeric={numericColumns[ci] ? 'true' : 'false'}>{renderInline(h, `${key}-h${ci}`)}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row, ri) => (
            <tr key={ri}>
              {headers.map((_, ci) => (
                <td key={ci} data-numeric={numericColumns[ci] ? 'true' : 'false'} className={numericColumns[ci] ? 'ex-tabular' : undefined}>
                  {renderInline(row[ci] ?? '', `${key}-${ri}-${ci}`)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

type Block =
  | { readonly kind: 'list'; readonly ordered: boolean; readonly items: string[] }
  | { readonly kind: 'quote'; readonly lines: string[] }
  | { readonly kind: 'paragraph'; readonly lines: string[] }

function flushBlock(block: Block | null, key: string): ReactNode | null {
  if (!block) return null
  if (block.kind === 'list') {
    const Tag = block.ordered ? 'ol' : 'ul'
    return (
      <Tag key={key} className={block.ordered ? 'ex-md__ol' : 'ex-md__ul'}>
        {block.items.map((item, i) => <li key={i}>{renderInline(item, `${key}-${i}`)}</li>)}
      </Tag>
    )
  }
  if (block.kind === 'quote') {
    return (
      <blockquote key={key} className="ex-md__quote">
        {block.lines.map((line, i) => <p key={i}>{renderInline(line, `${key}-${i}`)}</p>)}
      </blockquote>
    )
  }
  // Soft line breaks are preserved (pre-line) instead of joined with spaces,
  // which would wedge stray gaps between CJK characters.
  return <p key={key} className="ex-md__p">{renderInline(block.lines.join('\n'), key)}</p>
}

export function PreviewMarkdown({ content }: { readonly content: string }) {
  const lines = content.split(/\r\n?|\n/)
  const nodes: ReactNode[] = []
  let block: Block | null = null
  const flush = (key: string) => {
    const node = flushBlock(block, key)
    if (node) nodes.push(node)
    block = null
  }

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i] ?? ''
    const line = raw.trimEnd()
    const trimmed = line.trim()
    const key = `md-${i}`

    if (trimmed.startsWith('```')) {
      flush(`${key}-f`)
      const code: string[] = []
      let j = i + 1
      while (j < lines.length && !(lines[j] ?? '').trim().startsWith('```')) { code.push(lines[j] ?? ''); j += 1 }
      nodes.push(<pre key={key} className="ex-md__pre"><code>{code.join('\n')}</code></pre>)
      i = j
      continue
    }
    if (trimmed.includes('|') && isTableRule(lines[i + 1] ?? '')) {
      flush(`${key}-f`)
      const body: string[] = []
      let j = i + 2
      while (j < lines.length && (lines[j] ?? '').includes('|') && (lines[j] ?? '').trim()) { body.push(lines[j] ?? ''); j += 1 }
      nodes.push(renderTable(line, body, key))
      i = j - 1
      continue
    }
    if (!trimmed) { flush(key); continue }
    const heading = /^(#{1,4})\s+(.*)$/.exec(trimmed)
    if (heading) {
      flush(`${key}-f`)
      const level = Math.min(heading[1]!.length + 1, 5)
      const Tag = `h${level}` as 'h2' | 'h3' | 'h4' | 'h5'
      nodes.push(<Tag key={key} className={`ex-md__h ex-md__h${heading[1]!.length}`}>{renderInline(heading[2] ?? '', key)}</Tag>)
      continue
    }
    if (/^(-{3,}|\*{3,})$/.test(trimmed)) { flush(`${key}-f`); nodes.push(<hr key={key} className="ex-md__rule" />); continue }

    const bullet = /^[-*]\s+(.*)$/.exec(trimmed)
    const ordered = /^\d+[.)]\s+(.*)$/.exec(trimmed)
    if (bullet || ordered) {
      const isOrdered = Boolean(ordered)
      const current = block as Block | null
      if (current?.kind !== 'list' || current.ordered !== isOrdered) {
        flush(`${key}-f`)
        block = { kind: 'list', ordered: isOrdered, items: [] }
      }
      ;(block as Extract<Block, { kind: 'list' }>).items.push((bullet ?? ordered)![1] ?? '')
      continue
    }
    if (trimmed.startsWith('>')) {
      if ((block as Block | null)?.kind !== 'quote') { flush(`${key}-f`); block = { kind: 'quote', lines: [] } }
      ;(block as Extract<Block, { kind: 'quote' }>).lines.push(trimmed.replace(/^>\s?/, ''))
      continue
    }
    if ((block as Block | null)?.kind !== 'paragraph') { flush(`${key}-f`); block = { kind: 'paragraph', lines: [] } }
    ;(block as Extract<Block, { kind: 'paragraph' }>).lines.push(trimmed)
  }
  flush('md-end')
  return <div className="ex-md">{nodes}</div>
}
