import { msg } from "gt-react";

import { m } from "~/i18n/messages";

export interface ParsedTable {
  readonly rows: readonly (readonly string[])[];
  readonly error: string | null;
}

export function parseDelimited(text: string, delimiter: "," | "\t"): ParsedTable {
  if (text.length === 0) return { rows: [], error: null };
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let pending = false;
  for (let index = text.charCodeAt(0) === 0xfeff ? 1 : 0; index < text.length; index += 1) {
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
      row.push(cell);
      cell = "";
      pending = false;
      if (char !== delimiter) {
        rows.push(row);
        row = [];
        if (char === "\r" && text[index + 1] === "\n") index += 1;
      }
      continue;
    }
    cell += char;
    pending = true;
  }
  if (quoted) return { rows, error: m(msg("This table has an unclosed quote.")) };
  if (pending || row.length > 0) {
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

export function formatJsonText(text: string): { readonly ok: true; readonly text: string } | { readonly ok: false; readonly message: string } {
  try {
    const value: unknown = JSON.parse(text);
    const formatted = `${JSON.stringify(value, null, jsonIndent(text))}${text.endsWith("\n") ? "\n" : ""}`;
    return { ok: true, text: formatted };
  } catch {
    return { ok: false, message: m(msg("JSON is not valid.")) };
  }
}

export function writeJsonValue(text: string, next: unknown): string {
  const trailingNewline = text.endsWith("\n");
  return `${JSON.stringify(next, null, jsonIndent(text))}${trailingNewline ? "\n" : ""}`;
}

export function updateJsonAt(value: unknown, path: readonly (string | number)[], next: unknown): unknown {
  if (path.length === 0) return next;
  const [head, ...rest] = path;
  if (Array.isArray(value) && typeof head === "number") {
    return value.map((item, index) => (index === head ? updateJsonAt(item, rest, next) : item));
  }
  if (value !== null && typeof value === "object" && typeof head === "string") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        key === head ? updateJsonAt(item, rest, next) : item,
      ]),
    );
  }
  return value;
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
