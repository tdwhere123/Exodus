export interface EditorMark {
  readonly type: string;
  readonly attrs?: { readonly href?: string };
}

export interface EditorNode {
  readonly type: string;
  readonly attrs?: {
    readonly level?: number;
    readonly language?: string | null;
    readonly checked?: boolean;
    readonly alt?: string;
    readonly src?: string;
    readonly tableSeparator?: string | null;
    readonly rows?: readonly (readonly string[])[];
    readonly start?: number;
  };
  readonly text?: string;
  readonly marks?: readonly EditorMark[];
  readonly content?: readonly EditorNode[];
}

const emptyDoc = (): EditorNode => ({ type: "doc", content: [{ type: "paragraph" }] });

function textNode(text: string, marks?: readonly EditorMark[]): EditorNode {
  return marks && marks.length > 0 ? { type: "text", text, marks } : { type: "text", text };
}

function paragraph(content: readonly EditorNode[]): EditorNode {
  return content.length > 0 ? { type: "paragraph", content } : { type: "paragraph" };
}

function parseInlines(input: string): EditorNode[] {
  const nodes: EditorNode[] = [];
  const pattern =
    /!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\(([^)\s]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|~~([^~]+)~~|(?<!\*)\*([^*]+)\*(?!\*)/gu;
  let cursor = 0;
  for (const match of input.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > cursor) nodes.push(textNode(input.slice(cursor, index)));
    if (match[1] !== undefined) {
      nodes.push({ type: "markdownImage", attrs: { alt: match[1], src: match[2] ?? "" } });
    } else if (match[3] !== undefined) {
      nodes.push(textNode(match[3], [{ type: "link", attrs: { href: match[4] ?? "" } }]));
    } else if (match[5] !== undefined) {
      nodes.push(textNode(match[5], [{ type: "code" }]));
    } else if (match[6] !== undefined) {
      nodes.push(textNode(match[6], [{ type: "bold" }]));
    } else if (match[7] !== undefined) {
      nodes.push(textNode(match[7], [{ type: "strike" }]));
    } else if (match[8] !== undefined) {
      nodes.push(textNode(match[8], [{ type: "italic" }]));
    }
    cursor = index + match[0].length;
  }
  if (cursor < input.length) nodes.push(textNode(input.slice(cursor)));
  return nodes;
}

function isRule(line: string) {
  return /^(?:---|\*\*\*|___)\s*$/u.test(line);
}

function readFence(line: string) {
  const match = /^( {0,3})(`{3,}|~{3,})(.*)$/u.exec(line);
  if (!match) return null;
  const [, indent, marker, info] = match;
  if (!marker || (marker[0] === "`" && info?.includes("`"))) return null;
  return { marker, indent: indent?.length ?? 0, language: info?.trim() || null };
}

function closingFenceRun(line: string) {
  return /^ {0,3}(`{3,}|~{3,})[ \t]*$/u.exec(line)?.[1] ?? "";
}

function closesFence(line: string, marker: string) {
  const run = closingFenceRun(line);
  return run[0] === marker[0] && run.length >= marker.length;
}

function isTableSeparator(line: string) {
  return /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/u.test(line);
}

function splitTableRow(line: string) {
  const trimmed = line.trim().replace(/^\|/u, "").replace(/\|$/u, "");
  const cells: string[] = [];
  let cell = "";
  for (let index = 0; index < trimmed.length; index += 1) {
    const char = trimmed[index];
    if (char === "\\" && trimmed[index + 1] === "|") {
      cell += "|";
      index += 1;
    } else if (char === "|") {
      cells.push(cell.trim());
      cell = "";
    } else cell += char;
  }
  cells.push(cell.trim());
  return cells;
}

function lineIndent(line: string) {
  let count = 0;
  while (line[count] === " ") count += 1;
  return count;
}

interface MarkdownMarker {
  readonly indent: number;
  readonly kind: "task" | "bullet" | "ordered";
  readonly checked: boolean;
  readonly orderedStart: number;
  readonly text: string;
}

function readMarker(line: string): MarkdownMarker | null {
  const task = /^( *)[-*+]\s+\[([ xX])\]\s*(.*)$/u.exec(line);
  if (task) {
    return {
      indent: task[1]?.length ?? 0,
      kind: "task",
      checked: (task[2] ?? "").toLowerCase() === "x",
      orderedStart: 1,
      text: task[3] ?? "",
    };
  }
  const bullet = /^( *)[-*+]\s+(.*)$/u.exec(line);
  if (bullet) {
    return {
      indent: bullet[1]?.length ?? 0,
      kind: "bullet",
      checked: false,
      orderedStart: 1,
      text: bullet[2] ?? "",
    };
  }
  const ordered = /^( *)(\d+)[.)]\s+(.*)$/u.exec(line);
  if (ordered) {
    return {
      indent: ordered[1]?.length ?? 0,
      kind: "ordered",
      checked: false,
      orderedStart: Number(ordered[2] ?? "1"),
      text: ordered[3] ?? "",
    };
  }
  return null;
}

function parseList(
  lines: readonly string[],
  start: number,
): { node: EditorNode; next: number } | null {
  const first = readMarker(lines[start] ?? "");
  if (!first) return null;
  const items: EditorNode[] = [];
  let index = start;
  while (index < lines.length) {
    if ((lines[index] ?? "").trim() === "") {
      let look = index + 1;
      while (look < lines.length && (lines[look] ?? "").trim() === "") look += 1;
      const ahead = readMarker(lines[look] ?? "");
      if (!ahead || ahead.indent !== first.indent || ahead.kind !== first.kind) break;
      index = look;
    }
    const marker = readMarker(lines[index] ?? "");
    if (!marker || marker.indent !== first.indent || marker.kind !== first.kind) break;
    const item = parseListItem(lines, index, marker);
    items.push(item.node);
    if (item.next <= index) break;
    index = item.next;
  }
  const node: EditorNode =
    first.kind === "task"
      ? { type: "taskList", content: items }
      : first.kind === "ordered"
        ? { type: "orderedList", attrs: { start: first.orderedStart }, content: items }
        : { type: "bulletList", content: items };
  return { node, next: index };
}

function parseListItem(
  lines: readonly string[],
  start: number,
  marker: MarkdownMarker,
): { node: EditorNode; next: number } {
  const content: EditorNode[] = [paragraph(parseInlines(marker.text))];
  const contentColumn = marker.indent + 2;
  let index = start + 1;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.trim() === "") {
      let look = index + 1;
      while (look < lines.length && (lines[look] ?? "").trim() === "") look += 1;
      const peeked = lines[look] ?? "";
      if (peeked.trim() === "" || lineIndent(peeked) < contentColumn) break;
      index = look;
      continue;
    }
    if (lineIndent(line) < contentColumn) break;
    const nested = readMarker(line);
    if (nested && nested.indent >= contentColumn) {
      const list = parseList(lines, index);
      if (!list || list.next <= index) break;
      content.push(list.node);
      index = list.next;
      continue;
    }
    const parts: EditorNode[] = [];
    while (index < lines.length) {
      const current = lines[index] ?? "";
      if (current.trim() === "" || lineIndent(current) < contentColumn) break;
      const currentMarker = readMarker(current);
      if (currentMarker && currentMarker.indent >= contentColumn) break;
      if (parts.length > 0) parts.push({ type: "hardBreak" });
      parts.push(...parseInlines(current.slice(contentColumn)));
      index += 1;
    }
    if (parts.length > 0) content.push(paragraph(parts));
  }
  const node: EditorNode =
    marker.kind === "task"
      ? { type: "taskItem", attrs: { checked: marker.checked }, content }
      : { type: "listItem", content };
  return { node, next: index };
}

function parseBlock(lines: readonly string[], start: number): { node: EditorNode; next: number } {
  const line = lines[start] ?? "";
  const fence = readFence(line);
  if (fence) {
    const body: string[] = [];
    let next = start + 1;
    while (next < lines.length && !closesFence(lines[next] ?? "", fence.marker)) {
      const raw = lines[next] ?? "";
      body.push(raw.slice(Math.min(lineIndent(raw), fence.indent)));
      next += 1;
    }
    if (next < lines.length) next += 1;
    const text = body.join("\n");
    return {
      node: {
        type: "codeBlock",
        attrs: { language: fence.language },
        content: text ? [textNode(text)] : [],
      },
      next,
    };
  }

  const heading = /^(#{1,6})\s+(.*)$/u.exec(line);
  if (heading?.[1] && heading[2] !== undefined) {
    return {
      node: {
        type: "heading",
        attrs: { level: heading[1].length },
        content: parseInlines(heading[2]),
      },
      next: start + 1,
    };
  }

  if (isRule(line)) return { node: { type: "horizontalRule" }, next: start + 1 };

  if (line.includes("|") && isTableSeparator(lines[start + 1] ?? "")) {
    const header = splitTableRow(line);
    const rows = [header];
    let next = start + 2;
    while (
      next < lines.length &&
      (lines[next] ?? "").includes("|") &&
      (lines[next] ?? "").trim() !== ""
    ) {
      rows.push(splitTableRow(lines[next] ?? ""));
      next += 1;
    }
    return {
      node: { type: "markdownTable", attrs: { rows, tableSeparator: lines[start + 1] ?? null } },
      next,
    };
  }

  if (line.startsWith(">")) {
    const quoted: string[] = [];
    let next = start;
    while (next < lines.length && (lines[next] ?? "").startsWith(">")) {
      quoted.push((lines[next] ?? "").replace(/^>\s?/u, ""));
      next += 1;
    }
    const inner = parseMarkdown(quoted.join("\n")).content ?? [];
    return { node: { type: "blockquote", content: inner }, next };
  }

  const list = parseList(lines, start);
  if (list) return list;

  const body = [line];
  let next = start + 1;
  while (next < lines.length) {
    const following = lines[next] ?? "";
    if (
      following.trim() === "" ||
      readFence(following) ||
      isRule(following) ||
      following.startsWith(">") ||
      /^(#{1,6})\s+/u.test(following) ||
      /^[-*+]\s+/u.test(following) ||
      /^\d+[.)]\s+/u.test(following) ||
      (following.includes("|") && isTableSeparator(lines[next + 1] ?? ""))
    ) {
      break;
    }
    body.push(following);
    next += 1;
  }
  const content: EditorNode[] = [];
  body.forEach((part, index) => {
    if (index > 0) content.push({ type: "hardBreak" });
    content.push(...parseInlines(part.replace(/[ ]{2}$/u, "")));
  });
  return { node: paragraph(content), next };
}

function readBlocks(lines: readonly string[]) {
  const blocks: { node: EditorNode; start: number; end: number }[] = [];
  let index = 0;
  while (index < lines.length) {
    if ((lines[index] ?? "").trim() === "") {
      index += 1;
      continue;
    }
    const parsed = parseBlock(lines, index);
    blocks.push({ node: parsed.node, start: index, end: parsed.next });
    if (parsed.next <= index) break;
    index = parsed.next;
  }
  return blocks;
}

export function parseMarkdown(source: string): EditorNode {
  const blocks = readBlocks(source.split(/\r\n|\r|\n/u));
  return blocks.length > 0 ? { type: "doc", content: blocks.map(({ node }) => node) } : emptyDoc();
}

function serializeInlines(nodes: readonly EditorNode[] | undefined): string {
  if (!nodes) return "";
  return nodes
    .map((node) => {
      if (node.type === "hardBreak") return "  \n";
      if (node.type === "markdownImage") {
        return `![${node.attrs?.alt ?? ""}](${node.attrs?.src ?? ""})`;
      }
      if (node.type !== "text") return serializeBlocks(node.content);
      let text = node.text ?? "";
      const marks = node.marks ?? [];
      if (marks.some((mark) => mark.type === "code")) text = `\`${text}\``;
      if (marks.some((mark) => mark.type === "strike")) text = `~~${text}~~`;
      if (marks.some((mark) => mark.type === "italic")) text = `*${text}*`;
      if (marks.some((mark) => mark.type === "bold")) text = `**${text}**`;
      const link = marks.find((mark) => mark.type === "link");
      if (link) text = `[${text}](${link.attrs?.href ?? ""})`;
      return text;
    })
    .join("");
}

function indentLines(text: string, pad: string) {
  return text
    .split("\n")
    .map((line) => (line.length === 0 ? line : `${pad}${line}`))
    .join("\n");
}

function serializeListItem(item: EditorNode, marker: string): string {
  const blocks = item.content ?? [];
  const first = blocks[0];
  const firstText =
    first?.type === "paragraph"
      ? serializeInlines(first.content)
      : first
        ? serializeBlocks([first])
        : "";
  const head = `${marker} ${firstText}`.trimEnd();
  const rest = blocks.slice(1).map((block) => indentLines(serializeBlocks([block]), "  "));
  return rest.length === 0 ? head : `${head}\n${rest.join("\n\n")}`;
}

function escapeCell(cell: string) {
  return cell.replaceAll("|", "\\|");
}

function serializeBlocks(nodes: readonly EditorNode[] | undefined): string {
  if (!nodes) return "";
  return nodes
    .map((node) => {
      switch (node.type) {
        case "heading":
          return `${"#".repeat(node.attrs?.level ?? 1)} ${serializeInlines(node.content)}`;
        case "paragraph":
          return serializeInlines(node.content);
        case "codeBlock": {
          const language = node.attrs?.language ?? "";
          const text = node.content?.map((child) => child.text ?? "").join("") ?? "";
          const char = language.includes("`") ? "~" : "`";
          let size = 3;
          for (const line of text.split("\n")) {
            const run = closingFenceRun(line);
            if (run[0] === char) size = Math.max(size, run.length + 1);
          }
          const fence = char.repeat(size);
          const info = language.startsWith(char) ? ` ${language}` : language;
          return `${fence}${info}\n${text ? `${text}\n` : ""}${fence}`;
        }
        case "blockquote":
          return serializeBlocks(node.content)
            .split("\n")
            .map((part) => `> ${part}`)
            .join("\n");
        case "bulletList":
          return (node.content ?? []).map((item) => serializeListItem(item, "-")).join("\n");
        case "orderedList": {
          const start = node.attrs?.start ?? 1;
          return (node.content ?? [])
            .map((item, index) => serializeListItem(item, `${start + index}.`))
            .join("\n");
        }
        case "taskList":
          return (node.content ?? [])
            .map((item) => serializeListItem(item, `- [${item.attrs?.checked ? "x" : " "}]`))
            .join("\n");
        case "horizontalRule":
          return "---";
        case "markdownTable": {
          const rows = node.attrs?.rows ?? [];
          if (rows.length === 0) return "";
          const width = Math.max(...rows.map((row) => row.length));
          const render = (row: readonly string[]) =>
            `| ${Array.from({ length: width }, (_, column) => escapeCell(row[column] ?? "")).join(" | ")} |`;
          const header = rows[0] ?? [];
          const stored = node.attrs?.tableSeparator;
          const separator =
            stored && isTableSeparator(stored) && splitTableRow(stored).length === width
              ? stored
              : `| ${Array.from({ length: width }, () => "---").join(" | ")} |`;
          return [render(header), separator, ...rows.slice(1).map((row) => render(row))].join("\n");
        }
        default:
          return serializeInlines(node.content);
      }
    })
    .filter((block) => block !== "")
    .join("\n\n");
}

export function editorToMarkdown(doc: EditorNode): string {
  const markdown = serializeBlocks(doc.type === "doc" ? doc.content : [doc]);
  return markdown.length === 0 ? "" : `${markdown}\n`;
}

/**
 * Preserve raw source where the rich editor has not changed a block and its position can
 * still be matched to the original, including unchanged blocks around structural edits.
 */
export function commitMarkdown(
  original: string,
  baselineJson: string,
  currentJson: string,
): string {
  if (baselineJson === currentJson) return original;
  const current = JSON.parse(currentJson) as EditorNode;
  const before = (JSON.parse(baselineJson) as EditorNode).content ?? [];
  const after = current.content ?? [];
  const lines = original.split(/(\r\n|\r|\n)/u);
  const blocks = readBlocks(lines.filter((_, i) => i % 2 === 0));
  if (
    blocks.length === before.length &&
    before.length === after.length &&
    blocks.every(({ node }, i) => node.type === before[i]?.type && node.type === after[i]?.type)
  ) {
    for (let i = blocks.length - 1; i >= 0; i -= 1) {
      const block = blocks[i];
      const next = after[i];
      if (!block || !next || JSON.stringify(before[i]) === JSON.stringify(next)) continue;
      const newline = lines[block.start * 2 + 1] || lines.find((_, n) => n % 2 === 1) || "\n";
      const replacement = serializeBlocks([next]).replaceAll("\n", newline);
      lines.splice(block.start * 2, (block.end - block.start) * 2 - 1, replacement);
    }
    return lines.join("");
  }
  if (
    !blocks.length ||
    blocks.length !== before.length ||
    blocks.some(({ node }, i) => node.type !== before[i]?.type)
  ) {
    return editorToMarkdown(current);
  }

  // A split, insertion or deletion must not reformat the surrounding source.
  // Group by the rich editor's own baseline (which may include extension defaults).
  const byContent = new Map<string, number[]>();
  for (let i = before.length - 1; i >= 0; i--) {
    const key = JSON.stringify(before[i]);
    const indices = byContent.get(key);
    if (indices) indices.push(i);
    else byContent.set(key, [i]);
  }
  const newline = lines[1] || "\n";
  let previous: number | undefined;
  let reused = false;
  let out = "";
  for (const [position, node] of after.entries()) {
    const index = byContent.get(JSON.stringify(node))?.pop();
    const block = index === undefined ? undefined : blocks[index];
    let raw = block ? lines.slice(block.start * 2, block.end * 2 - 1).join("") : undefined;
    // An unterminated fence was safe only at EOF. If more blocks are now
    // present, use a closed fence rather than swallowing the following text.
    if (block && node.type === "codeBlock" && position < after.length - 1) {
      const fence = readFence(lines[block.start * 2] ?? "");
      if (
        fence &&
        (block.end === block.start + 1 ||
          !closesFence(lines[(block.end - 1) * 2] ?? "", fence.marker))
      ) {
        raw = undefined;
      }
    }
    if (raw !== undefined) reused = true;
    const text = raw ?? serializeBlocks([node]).replaceAll("\n", newline);
    if (!text) continue;
    const prior = previous === undefined ? undefined : blocks[previous];
    if (out) {
      out +=
        block && prior && previous !== undefined && index === previous + 1
          ? lines.slice(prior.end * 2 - 1, block.start * 2).join("")
          : newline + newline;
    }
    out += text;
    previous = index;
  }
  if (!reused) return editorToMarkdown(current);
  const leading = lines.slice(0, blocks[0]!.start * 2).join("");
  const trailing = lines.slice(blocks[blocks.length - 1]!.end * 2 - 1).join("");
  return leading + out + trailing;
}
