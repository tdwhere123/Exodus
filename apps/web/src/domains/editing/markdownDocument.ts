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

function isFence(line: string) {
  return /^(?:```|~~~)/u.test(line.trim());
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

function parseBlock(lines: readonly string[], start: number): { node: EditorNode; next: number } {
  const line = lines[start] ?? "";
  const fence = /^(```|~~~)\s*([\w-]*)\s*$/u.exec(line.trim());
  if (fence) {
    const closer = fence[1] ?? "```";
    const body: string[] = [];
    let next = start + 1;
    while (next < lines.length && lines[next]?.trim() !== closer) {
      body.push(lines[next] ?? "");
      next += 1;
    }
    if (next < lines.length) next += 1;
    return {
      node: {
        type: "codeBlock",
        attrs: { language: fence[2] ? fence[2] : null },
        content: body.length > 0 ? [textNode(body.join("\n"))] : [],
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
    while (next < lines.length && (lines[next] ?? "").includes("|") && (lines[next] ?? "").trim() !== "") {
      rows.push(splitTableRow(lines[next] ?? ""));
      next += 1;
    }
    return { node: { type: "markdownTable", attrs: { rows } }, next };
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

  const task = /^[-*+]\s+\[([ xX])\]\s*(.*)$/u.exec(line);
  if (task) {
    const items: EditorNode[] = [];
    let next = start;
    while (next < lines.length) {
      const item = /^[-*+]\s+\[([ xX])\]\s*(.*)$/u.exec(lines[next] ?? "");
      if (!item) break;
      items.push({
        type: "taskItem",
        attrs: { checked: item[1]?.toLowerCase() === "x" },
        content: [paragraph(parseInlines(item[2] ?? ""))],
      });
      next += 1;
    }
    return { node: { type: "taskList", content: items }, next };
  }

  const bullet = /^[-*+]\s+(.*)$/u.exec(line);
  if (bullet) {
    const items: EditorNode[] = [];
    let next = start;
    while (next < lines.length) {
      const item = /^[-*+]\s+(.*)$/u.exec(lines[next] ?? "");
      if (!item || /^[-*+]\s+\[[ xX]\]/u.test(lines[next] ?? "")) break;
      items.push({ type: "listItem", content: [paragraph(parseInlines(item[1] ?? ""))] });
      next += 1;
    }
    return { node: { type: "bulletList", content: items }, next };
  }

  const ordered = /^(\d+)[.)]\s+(.*)$/u.exec(line);
  if (ordered) {
    const items: EditorNode[] = [];
    let next = start;
    while (next < lines.length) {
      const item = /^\d+[.)]\s+(.*)$/u.exec(lines[next] ?? "");
      if (!item) break;
      items.push({ type: "listItem", content: [paragraph(parseInlines(item[1] ?? ""))] });
      next += 1;
    }
    return {
      node: {
        type: "orderedList",
        attrs: { start: Number(ordered[1] ?? "1") },
        content: items,
      },
      next,
    };
  }

  const body = [line];
  let next = start + 1;
  while (next < lines.length) {
    const following = lines[next] ?? "";
    if (
      following.trim() === "" ||
      isFence(following) ||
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

export function parseMarkdown(source: string): EditorNode {
  const lines = source.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
  const content: EditorNode[] = [];
  let index = 0;
  while (index < lines.length) {
    if ((lines[index] ?? "").trim() === "") {
      index += 1;
      continue;
    }
    const parsed = parseBlock(lines, index);
    content.push(parsed.node);
    if (parsed.next <= index) break;
    index = parsed.next;
  }
  return content.length > 0 ? { type: "doc", content } : emptyDoc();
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
          return `\`\`\`${language}\n${text.replace(/\n$/u, "")}\n\`\`\``;
        }
        case "blockquote":
          return serializeBlocks(node.content)
            .split("\n")
            .map((part) => `> ${part}`)
            .join("\n");
        case "bulletList":
          return (node.content ?? [])
            .map((item) => `- ${serializeInlines(item.content?.[0]?.content)}`)
            .join("\n");
        case "orderedList": {
          const start = node.attrs?.start ?? 1;
          return (node.content ?? [])
            .map((item, index) => `${start + index}. ${serializeInlines(item.content?.[0]?.content)}`)
            .join("\n");
        }
        case "taskList":
          return (node.content ?? [])
            .map((item) => {
              const mark = item.attrs?.checked ? "x" : " ";
              return `- [${mark}] ${serializeInlines(item.content?.[0]?.content)}`;
            })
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
          const separator = `| ${Array.from({ length: width }, () => "---").join(" | ")} |`;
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

/** An untouched rich-text session keeps the source bytes, including whitespace the parser does not model. */
export function commitMarkdown(original: string, baselineJson: string, currentJson: string): string {
  if (baselineJson === currentJson) return original;
  return editorToMarkdown(JSON.parse(currentJson) as EditorNode);
}
