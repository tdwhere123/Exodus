import { msg } from "gt-react";

import { m } from "~/i18n/messages";

export interface ParsedTable {
  readonly rows: readonly (readonly string[])[];
  readonly error: string | null;
}

export function parseDelimited(
  text: string,
  delimiter: "," | "\t",
  onCell?: (row: number, column: number, start: number, end: number) => void,
): ParsedTable {
  if (text.length === 0) return { rows: [], error: null };
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let pending = false;
  let cellStart = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (let index = cellStart; index < text.length; index += 1) {
    const char = text[index] ?? "";
    if (char === '"') {
      if (quoted && text[index + 1] === '"') {
        cell += '"';
        index += 1;
        pending = true;
        continue;
      }
      if (quoted || cell === "") {
        quoted = !quoted;
        pending = true;
        continue;
      }
    }
    if (!quoted && (char === delimiter || char === "\n" || char === "\r")) {
      onCell?.(rows.length, row.length, cellStart, index);
      row.push(cell);
      cell = "";
      pending = false;
      if (char !== delimiter) {
        rows.push(row);
        row = [];
        if (char === "\r" && text[index + 1] === "\n") index += 1;
      }
      cellStart = index + 1;
      continue;
    }
    cell += char;
    pending = true;
  }
  if (quoted) return { rows, error: m(msg("This table has an unclosed quote.")) };
  if (pending || row.length > 0) {
    onCell?.(rows.length, row.length, cellStart, text.length);
    row.push(cell);
    rows.push(row);
  }
  return { rows, error: null };
}

function formatCell(cell: string, delimiter: "," | "\t") {
  if (cell.includes('"') || cell.includes("\n") || cell.includes("\r") || cell.includes(delimiter)) {
    return `"${cell.replaceAll('"', '""')}"`;
  }
  return cell;
}

/** Edit one cell without re-encoding any other field, separator, or BOM. */
export function replaceDelimitedCellText(
  text: string,
  delimiter: "," | "\t",
  row: number,
  column: number,
  value: string,
): string | null {
  let range: { start: number; end: number } | undefined;
  const table = parseDelimited(text, delimiter, (line, cell, start, end) => {
    if (line === row && cell === column) range = { start, end };
  });
  if (!range || table.error !== null) return null;
  if (table.rows[row]?.[column] === value) return text;
  return text.slice(0, range.start) + formatCell(value, delimiter) + text.slice(range.end);
}

export function formatDelimited(
  rows: readonly (readonly string[])[],
  delimiter: "," | "\t",
  trailingNewline = false,
): string {
  const body = rows.map((row) => row.map((cell) => formatCell(cell, delimiter)).join(delimiter)).join("\n");
  if (body.length === 0) return "";
  return trailingNewline ? `${body}\n` : body;
}

export function tableColumnWarning(rows: readonly (readonly string[])[]): string | null {
  if (rows.length === 0) return null;
  const width = Math.max(...rows.map((row) => row.length));
  return rows.some((row) => row.length !== width)
    ? m(msg("Rows do not share a column count."))
    : null;
}

export function replaceTableCell(
  rows: readonly (readonly string[])[],
  rowIndex: number,
  columnIndex: number,
  value: string,
): string[][] {
  return rows.map((row, index) => {
    if (index !== rowIndex) return [...row];
    const next = [...row];
    while (next.length <= columnIndex) next.push("");
    next[columnIndex] = value;
    return next;
  });
}

export function addTableRow(rows: readonly (readonly string[])[]): string[][] {
  const width = rows.reduce((max, row) => Math.max(max, row.length), 1);
  return [...rows.map((row) => [...row]), Array.from({ length: width }, () => "")];
}

export function removeTableRow(rows: readonly (readonly string[])[], rowIndex: number): string[][] {
  return rows.filter((_, index) => index !== rowIndex).map((row) => [...row]);
}

export function addTableColumn(rows: readonly (readonly string[])[]): string[][] {
  if (rows.length === 0) return [[""]];
  return rows.map((row) => [...row, ""]);
}

export function removeTableColumn(
  rows: readonly (readonly string[])[],
  columnIndex: number,
): string[][] {
  return rows.map((row) => row.filter((_, index) => index !== columnIndex));
}

export function jsonError(text: string): string | null {
  try {
    JSON.parse(text);
    return null;
  } catch {
    return m(msg("JSON is not valid."));
  }
}

function jsonIndent(text: string) {
  const match = /\n( +)/u.exec(text);
  const width = match?.[1]?.length ?? 2;
  return width > 0 && width <= 8 ? width : 2;
}

export type JsonView =
  | { readonly type: "null" }
  | { readonly type: "boolean"; readonly value: boolean }
  | { readonly type: "string"; readonly value: string }
  | { readonly type: "number"; readonly raw: string }
  | { readonly type: "array"; readonly items: readonly JsonView[] }
  | { readonly type: "object"; readonly entries: readonly { readonly key: string; readonly value: JsonView }[] };

interface JsonToken {
  readonly type: JsonView["type"];
  readonly start: number;
  readonly end: number;
  readonly raw: string;
  readonly value?: string | boolean;
  readonly items?: readonly JsonToken[];
  readonly entries?: readonly { readonly key: string; readonly keyRaw: string; readonly value: JsonToken }[];
}

function skipWhitespace(text: string, index: number) {
  let cursor = index;
  while (cursor < text.length && /\s/u.test(text[cursor] ?? "")) cursor += 1;
  return cursor;
}

function readJsonString(text: string, start: number): { readonly raw: string; readonly value: string; readonly end: number } | null {
  if (text[start] !== '"') return null;
  let cursor = start + 1;
  while (cursor < text.length) {
    const char = text[cursor];
    if (char === "\\") {
      cursor += 2;
      continue;
    }
    if (char === '"') {
      const raw = text.slice(start, cursor + 1);
      try {
        const value: unknown = JSON.parse(raw);
        return typeof value === "string" ? { raw, value, end: cursor + 1 } : null;
      } catch {
        return null;
      }
    }
    if (char === "\n" || char === "\r") return null;
    cursor += 1;
  }
  return null;
}

function readJsonNumber(text: string, start: number): { readonly raw: string; readonly end: number } | null {
  const matched = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/u.exec(text.slice(start));
  if (!matched?.[0]) return null;
  const next = text[start + matched[0].length];
  if (next !== undefined && /[0-9.A-Za-z]/u.test(next)) return null;
  return { raw: matched[0], end: start + matched[0].length };
}

function readJsonLiteral(text: string, start: number, literal: "true" | "false" | "null") {
  if (!text.startsWith(literal, start)) return null;
  const next = text[start + literal.length];
  if (next !== undefined && /[0-9A-Za-z_]/u.test(next)) return null;
  return { raw: literal, end: start + literal.length };
}

function readJsonToken(text: string, start: number): JsonToken | null {
  const index = skipWhitespace(text, start);
  const char = text[index];
  if (char === "{") return readJsonObject(text, index);
  if (char === "[") return readJsonArray(text, index);
  if (char === '"') {
    const parsed = readJsonString(text, index);
    if (!parsed) return null;
    return { type: "string", start: index, end: parsed.end, raw: parsed.raw, value: parsed.value };
  }
  const literal =
    readJsonLiteral(text, index, "true") ??
    readJsonLiteral(text, index, "false") ??
    readJsonLiteral(text, index, "null");
  if (literal) {
    return {
      type: literal.raw === "null" ? "null" : "boolean",
      start: index,
      end: literal.end,
      raw: literal.raw,
      ...(literal.raw === "true" || literal.raw === "false" ? { value: literal.raw === "true" } : {}),
    };
  }
  const number = readJsonNumber(text, index);
  if (!number) return null;
  return { type: "number", start: index, end: number.end, raw: number.raw };
}

function readJsonArray(text: string, start: number): JsonToken | null {
  const items: JsonToken[] = [];
  let cursor = start + 1;
  while (cursor < text.length) {
    cursor = skipWhitespace(text, cursor);
    if (text[cursor] === "]") {
      return { type: "array", start, end: cursor + 1, raw: text.slice(start, cursor + 1), items };
    }
    if (items.length > 0) {
      if (text[cursor] !== ",") return null;
      cursor = skipWhitespace(text, cursor + 1);
    }
    const item = readJsonToken(text, cursor);
    if (!item) return null;
    items.push(item);
    cursor = item.end;
  }
  return null;
}

function readJsonObject(text: string, start: number): JsonToken | null {
  const entries: { key: string; keyRaw: string; value: JsonToken }[] = [];
  let cursor = start + 1;
  while (cursor < text.length) {
    cursor = skipWhitespace(text, cursor);
    if (text[cursor] === "}") {
      return { type: "object", start, end: cursor + 1, raw: text.slice(start, cursor + 1), entries };
    }
    if (entries.length > 0) {
      if (text[cursor] !== ",") return null;
      cursor = skipWhitespace(text, cursor + 1);
    }
    const key = readJsonString(text, cursor);
    if (!key) return null;
    cursor = skipWhitespace(text, key.end);
    if (text[cursor] !== ":") return null;
    const value = readJsonToken(text, cursor + 1);
    if (!value) return null;
    entries.push({ key: key.value, keyRaw: key.raw, value });
    cursor = value.end;
  }
  return null;
}

function readJsonDocument(text: string): JsonToken | null {
  const token = readJsonToken(text, 0);
  if (!token || skipWhitespace(text, token.end) !== text.length) return null;
  return token;
}

function viewOf(token: JsonToken): JsonView {
  if (token.type === "array") return { type: "array", items: (token.items ?? []).map(viewOf) };
  if (token.type === "object") {
    return {
      type: "object",
      entries: (token.entries ?? []).map((entry) => ({ key: entry.key, value: viewOf(entry.value) })),
    };
  }
  if (token.type === "string") return { type: "string", value: typeof token.value === "string" ? token.value : "" };
  if (token.type === "boolean") return { type: "boolean", value: token.value === true };
  if (token.type === "number") return { type: "number", raw: token.raw };
  return { type: "null" };
}

export function readJsonView(text: string): JsonView | null {
  const token = readJsonDocument(text);
  return token ? viewOf(token) : null;
}

/** Key-based field paths cannot safely address two properties with the same decoded key. */
export function hasDuplicateJsonKeys(view: JsonView): boolean {
  if (view.type === "array") return view.items.some(hasDuplicateJsonKeys);
  if (view.type !== "object") return false;
  const keys = new Set<string>();
  for (const entry of view.entries) {
    if (keys.has(entry.key) || hasDuplicateJsonKeys(entry.value)) return true;
    keys.add(entry.key);
  }
  return false;
}

function findJsonToken(token: JsonToken, path: readonly (string | number)[]): JsonToken | null {
  if (path.length === 0) return token;
  const [head, ...rest] = path;
  if (token.type === "array" && typeof head === "number") {
    const item = token.items?.[head];
    return item ? findJsonToken(item, rest) : null;
  }
  if (token.type === "object" && typeof head === "string") {
    const entries = token.entries?.filter((item) => item.key === head);
    const entry = entries?.length === 1 ? entries[0] : undefined;
    return entry ? findJsonToken(entry.value, rest) : null;
  }
  return null;
}

function printJson(token: JsonToken, indent: number, width: number): string {
  const pad = " ".repeat(indent);
  const inner = " ".repeat(indent + width);
  if (token.type === "object") {
    const entries = token.entries ?? [];
    if (entries.length === 0) return "{}";
    const rows = entries.map(
      (entry) => `${inner}${entry.keyRaw}: ${printJson(entry.value, indent + width, width)}`,
    );
    return `{\n${rows.join(",\n")}\n${pad}}`;
  }
  if (token.type === "array") {
    const items = token.items ?? [];
    if (items.length === 0) return "[]";
    const rows = items.map((item) => `${inner}${printJson(item, indent + width, width)}`);
    return `[\n${rows.join(",\n")}\n${pad}]`;
  }
  return token.raw;
}

export function formatJsonText(text: string): { readonly ok: true; readonly text: string } | { readonly ok: false; readonly message: string } {
  const token = readJsonDocument(text);
  if (!token) return { ok: false, message: m(msg("JSON is not valid.")) };
  const printed = printJson(token, 0, jsonIndent(text));
  return { ok: true, text: `${printed}${text.endsWith("\n") ? "\n" : ""}` };
}

const JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/u;

/** A JSON number token, including integers and magnitudes JavaScript cannot round-trip. */
export function jsonNumberToken(raw: string): string | null {
  const trimmed = raw.trim();
  return JSON_NUMBER.test(trimmed) ? trimmed : null;
}

/** Replace one number leaf with a validated token. Other tokens stay the original text. */
export function replaceJsonNumber(
  text: string,
  path: readonly (string | number)[],
  token: string,
): string | null {
  const number = jsonNumberToken(token);
  const document = readJsonDocument(text);
  const leaf = document ? findJsonToken(document, path) : null;
  if (!number || !leaf || leaf.type !== "number") return null;
  return `${text.slice(0, leaf.start)}${number}${text.slice(leaf.end)}`;
}

/** Replace one leaf. Every other token, including unsafe integers, stays the original text. */
export function replaceJsonValue(
  text: string,
  path: readonly (string | number)[],
  next: unknown,
): string | null {
  const token = readJsonDocument(text);
  const leaf = token ? findJsonToken(token, path) : null;
  if (!leaf || leaf.type === "object" || leaf.type === "array") return null;
  const replacement = JSON.stringify(next);
  if (replacement === undefined) return null;
  return `${text.slice(0, leaf.start)}${replacement}${text.slice(leaf.end)}`;
}

export function structuredSaveBlock(
  kind: "markdown" | "json" | "table" | "code",
  contents: string,
  delimiter: "," | "\t" | null,
): string | null {
  if (kind === "json") return jsonError(contents);
  if (kind === "table" && delimiter) return parseDelimited(contents, delimiter).error;
  return null;
}
