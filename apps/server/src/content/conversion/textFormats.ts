import { parseDelimitedPreview } from "@exodus/shared/delimitedPreview";

const HTML_ESCAPE: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};

const escapeHtml = (value: string) =>
  value.replaceAll(/[&<>"]/g, (char) => HTML_ESCAPE[char] ?? char);

const unescapeHtml = (value: string) =>
  value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");

const inlineMarkdown = (value: string) => {
  const escaped = escapeHtml(value);
  return escaped
    .replaceAll(/`([^`]+)`/g, "<code>$1</code>")
    .replaceAll(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replaceAll(/(^|[^*])\*([^*]+)\*(?!\*)/g, "$1<em>$2</em>")
    .replaceAll(/\[([^\]]+)\]\((https?:\/\/[^)\s]+|[^)\s:]+)\)/g, '<a href="$2">$1</a>');
};

export const markdownToHtml = (markdown: string) => {
  const lines = markdown.replaceAll("\r\n", "\n").split("\n");
  const html: string[] = [];
  let index = 0;
  const paragraph: string[] = [];
  const flushParagraph = () => {
    if (paragraph.length === 0) return;
    html.push(`<p>${inlineMarkdown(paragraph.join(" "))}</p>`);
    paragraph.length = 0;
  };
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.startsWith("```")) {
      flushParagraph();
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !(lines[index] ?? "").startsWith("```")) {
        body.push(lines[index] ?? "");
        index += 1;
      }
      html.push(`<pre><code>${escapeHtml(body.join("\n"))}</code></pre>`);
      index += 1;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph();
      const level = heading[1]!.length;
      html.push(`<h${level}>${inlineMarkdown(heading[2] ?? "")}</h${level}>`);
      index += 1;
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      flushParagraph();
      const items: string[] = [];
      while (index < lines.length && /^\s*[-*]\s+/.test(lines[index] ?? "")) {
        items.push(`<li>${inlineMarkdown((lines[index] ?? "").replace(/^\s*[-*]\s+/, ""))}</li>`);
        index += 1;
      }
      html.push(`<ul>${items.join("")}</ul>`);
      continue;
    }
    if (line.trim() === "") {
      flushParagraph();
      index += 1;
      continue;
    }
    paragraph.push(line.trim());
    index += 1;
  }
  flushParagraph();
  return html.join("\n");
};

const htmlToMarkdown = (html: string) => {
  const normalized = html.replaceAll("\r\n", "\n");
  const withoutScripts = normalized.replaceAll(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  const markdown = withoutScripts
    .replaceAll(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level: string, body: string) => {
      return `\n${"#".repeat(Number(level))} ${stripTags(body).trim()}\n`;
    })
    .replaceAll(/<pre[^>]*>\s*<code[^>]*>([\s\S]*?)<\/code>\s*<\/pre>/gi, (_, body: string) => {
      return `\n\`\`\`\n${unescapeHtml(body).replaceAll(/<[^>]+>/g, "")}\n\`\`\`\n`;
    })
    .replaceAll(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, body: string) => `\n- ${stripTags(body).trim()}`)
    .replaceAll(
      /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi,
      (_, href: string, body: string) => {
        const safe =
          /^(https?:|[^:]+)$/.test(href) && !href.trim().toLowerCase().startsWith("javascript:")
            ? href
            : "";
        const label = stripTags(body).trim();
        return safe ? `[${label}](${safe})` : label;
      },
    )
    .replaceAll(/<(strong|b)[^>]*>([\s\S]*?)<\/\1>/gi, (_, _tag: string, body: string) => {
      return `**${stripTags(body).trim()}**`;
    })
    .replaceAll(/<(em|i)[^>]*>([\s\S]*?)<\/\1>/gi, (_, _tag: string, body: string) => {
      return `*${stripTags(body).trim()}*`;
    })
    .replaceAll(/<br\s*\/?>/gi, "\n")
    .replaceAll(/<\/p>/gi, "\n\n")
    .replaceAll(/<[^>]+>/g, "");
  return unescapeHtml(markdown)
    .replaceAll(/[ \t]+\n/g, "\n")
    .replaceAll(/\n{3,}/g, "\n\n")
    .trim();
};

const stripTags = (value: string) => unescapeHtml(value.replaceAll(/<[^>]+>/g, ""));

const htmlToText = (html: string) =>
  htmlToMarkdown(html)
    .replaceAll(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replaceAll(/[*_`#]+/g, "")
    .replaceAll(/[ \t]+\n/g, "\n")
    .trim();

const textToHtml = (text: string) => `<p>${escapeHtml(text).replaceAll("\n", "<br>")}</p>`;

export const parseCsv = (
  text: string,
  limits?: { readonly maxRows: number; readonly maxColumns: number },
): string[][] => {
  if (text.trim() === "") return [];
  // Use the same quote/record scanner as the file preview, without heuristic delimiter
  // detection or preview truncation. Reserve one extra slot to identify limit violations.
  const { rows, truncated } = parseDelimitedPreview(text, ",", {
    maxRows: limits ? limits.maxRows + 1 : Infinity,
    maxColumns: limits ? limits.maxColumns + 1 : Infinity,
    maxCellLength: text.length,
    detectCsv: false,
  });
  if (limits && rows.length > limits.maxRows) throw new Error("The table has too many rows.");
  if (limits && rows.some((row) => row.length > limits.maxColumns)) {
    throw new Error("The table has too many columns.");
  }
  if (truncated) throw new Error("The CSV has an unterminated quoted field.");
  return rows;
};

const csvCell = (value: string) =>
  /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;

export const formatCsv = (rows: ReadonlyArray<ReadonlyArray<string>>) =>
  rows
    .map((row) =>
      row.length === 0 || (row.length === 1 && row[0] === "")
        ? '""'
        : row.map((cell) => csvCell(cell)).join(","),
    )
    .join("\n");

export type TableCell = string | number | boolean | null;

export const rowsToJson = (rows: ReadonlyArray<ReadonlyArray<TableCell>>) => {
  const [header, ...body] = rows;
  if (header === undefined) return "[]";
  if (header.some((key) => typeof key !== "string") || new Set(header).size !== header.length) {
    throw new Error("Use unique column names before converting the table to JSON.");
  }
  return JSON.stringify(
    body.map((row) => {
      if (row.length > header.length) {
        throw new Error("A table row has more fields than the header.");
      }
      return Object.fromEntries(
        header.map((key, index) => [key, index < row.length ? row[index] : ""]),
      );
    }),
  );
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const decimalValue = (token: string) => {
  const [mantissa = "", exponent = "0"] = token.toLowerCase().split("e");
  const [integer = "", fraction = ""] = mantissa.split(".");
  const digits = `${integer}${fraction}`.replace(/^-?0+/, "");
  if (digits === "") return "0";
  const significant = digits.replace(/0+$/, "");
  return `${mantissa.startsWith("-") ? "-" : ""}${significant.replace(/^-/, "")}:${Number(exponent) - fraction.length + digits.length - significant.length}`;
};

export const tableNumber = (token: string): number | null => {
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(token)) return null;
  const value = Number(token);
  if (
    !Number.isFinite(value) ||
    Object.is(value, -0) ||
    (Number.isInteger(value) && !Number.isSafeInteger(value))
  )
    return null;
  return decimalValue(token) === decimalValue(String(value)) ? value : null;
};

export const jsonToRows = (
  text: string,
  losses: string[],
  limits: { readonly maxRows: number; readonly maxColumns: number },
): TableCell[][] => {
  const reportLoss = (message: string) => {
    if (!losses.includes(message)) losses.push(message);
  };
  const cell = (value: unknown): TableCell => {
    if (value === undefined) {
      reportLoss("Missing JSON fields become empty strings.");
      return "";
    }
    if (typeof value === "object" && value !== null) {
      reportLoss("Nested JSON objects and arrays become JSON text in cells.");
      return JSON.stringify(value);
    }
    return value as TableCell;
  };
  // JSON.parse supplies the original token for primitive values on the pinned Node runtime.
  const parsed: unknown = JSON.parse(
    text,
    (_key, value: unknown, context?: { source?: string }) => {
      if (typeof value === "number" && tableNumber(context!.source!) === null) {
        reportLoss("Numbers outside the safe numeric range become text.");
        return context!.source!;
      }
      return value;
    },
  );
  if (Array.isArray(parsed)) {
    if (parsed.every((row) => Array.isArray(row))) {
      if (parsed.length > limits.maxRows) throw new Error("The table has too many rows.");
      if (parsed.some((row) => row.length > limits.maxColumns))
        throw new Error("The table has too many columns.");
      reportLoss("JSON row arrays become a table whose first row is the column header.");
      return parsed.map((row) => (row as unknown[]).map(cell));
    }
    if (parsed.every(isRecord)) {
      if (parsed.length + 1 > limits.maxRows) throw new Error("The table has too many rows.");
      const keys: string[] = [];
      for (const row of parsed) {
        for (const key of Object.keys(row as Record<string, unknown>)) {
          if (!keys.includes(key)) {
            keys.push(key);
            if (keys.length > limits.maxColumns) throw new Error("The table has too many columns.");
          }
        }
      }
      return [
        keys,
        ...parsed.map((row) =>
          keys.map((key) => {
            const value = Object.hasOwn(row, key)
              ? (row as Record<string, unknown>)[key]
              : undefined;
            return cell(value);
          }),
        ),
      ];
    }
  }
  if (isRecord(parsed)) {
    const keys = Object.keys(parsed);
    if (limits.maxRows < 2) throw new Error("The table has too many rows.");
    if (keys.length > limits.maxColumns) throw new Error("The table has too many columns.");
    reportLoss("The single JSON object becomes a one-row table.");
    return [keys, keys.map((key) => cell(parsed[key]))];
  }
  throw new Error("JSON is not a table of rows or objects.");
};

export const textBetween = (
  from: "markdown" | "html" | "text",
  to: "markdown" | "html" | "text",
  source: string,
) => {
  if (from === to) return source;
  if (from === "markdown" && to === "html") return markdownToHtml(source);
  if (from === "html" && to === "markdown") return htmlToMarkdown(source);
  if (from === "markdown" && to === "text") return htmlToText(markdownToHtml(source));
  if (from === "html" && to === "text") return htmlToText(source);
  if (from === "text" && to === "html") return textToHtml(source);
  if (from === "text" && to === "markdown") return source;
  throw new Error(`Cannot convert ${from} to ${to} as text.`);
};
