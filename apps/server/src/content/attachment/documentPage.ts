// @effect-diagnostics nodeBuiltinImport:off -- the isolated worker fingerprints the exact paged bytes.
// A bounded projection of original document bytes for the native Pi read tool.
// No sidecars, disk writes, formula execution or external relationships.
import * as NodeCrypto from "node:crypto";
import { readXlsxWorkbook } from "../conversion/spreadsheet.ts";
import { DOCUMENT_TEXT_TRUNCATION_NOTICE, extractDocumentText } from "./documentTextWorker.ts";

const MAX_INPUT_BYTES = 16 * 1024 * 1024;
const MAX_PAGE_BYTES = 32 * 1024;
const pageNumber = (value: unknown, fallback: number, maximum: number) => {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > maximum)
    throw new Error(`Expected an integer from 1 to ${maximum}.`);
  return value;
};

export interface DocumentPageQuery {
  readonly offset?: number;
  readonly limit?: number;
  readonly sheet?: string;
  readonly column?: number;
}

export async function readDocumentPage(bytes: Buffer, extension: string, query: DocumentPageQuery) {
  if (bytes.length > MAX_INPUT_BYTES) throw new Error("Document exceeds 16 MiB.");
  if (!query || typeof query !== "object" || Array.isArray(query)) throw new Error("Invalid page.");
  const revision = NodeCrypto.createHash("sha256").update(bytes).digest("hex");
  const offset = pageNumber(query.offset, 1, 1_000_001);
  const limit = Math.min(pageNumber(query.limit, 20, Number.MAX_SAFE_INTEGER), 100);
  if (extension === ".xlsx") {
    const workbook = await readXlsxWorkbook(bytes, {
      maxRows: 10_000,
      maxColumns: 512,
      maxSheets: 64,
    });
    // Bound both declared dimensions and the response metadata; do not silently truncate names.
    if (workbook.some((item) => !item.name || item.name.length > 128))
      throw new Error("Invalid sheet name.");
    const sheets = workbook.map(({ name, rows }) => ({
      name,
      rows: rows.length,
      columns: rows.reduce((max, row) => Math.max(row.length, max), 0),
    }));
    const selected =
      query.sheet === undefined ? 0 : sheets.findIndex((sheet) => sheet.name === query.sheet);
    if (selected < 0) throw new Error("Unknown worksheet. Read without sheet to list sheet names.");
    const sheet = workbook[selected]!;
    const column = pageNumber(query.column, 1, 512);
    const endColumn = Math.min(column + 15, sheets[selected]!.columns);
    const result = {
      revision,
      sheets,
      sheet: sheet.name,
      offset,
      column,
      ...(endColumn < sheets[selected]!.columns ? { nextColumn: endColumn + 1 } : {}),
      ...(sheet.losses.length ? { notes: sheet.losses } : {}),
      rows: [] as Array<{ row: number; cells: unknown[] }>,
      clippedCells: false,
    };
    // Reserve space for pagination metadata. Charge escaped UTF-8, not string length.
    let remaining = MAX_PAGE_BYTES - Buffer.byteLength(JSON.stringify(result)) - 64;
    if (remaining < 0) throw new Error("Document page metadata is too large.");
    for (let index = offset - 1; index < sheet.rows.length && result.rows.length < limit; index++) {
      let clipped = false;
      const cells = sheet.rows[index]!.slice(column - 1, endColumn).map((cell) => {
        if (typeof cell !== "string" || cell.length <= 200) return cell;
        clipped = true;
        return cell.slice(0, 200).replace(/[\uD800-\uDBFF]$/, "") + "…";
      });
      const row = { row: index + 1, cells };
      const size = Buffer.byteLength(JSON.stringify(row)) + 1;
      if (size > remaining && result.rows.length) break;
      if (size > remaining) throw new Error("Document page metadata is too large.");
      remaining -= size;
      result.rows.push(row);
      if (clipped) result.clippedCells = true;
    }
    const next = offset + result.rows.length;
    return JSON.stringify({
      ...result,
      ...(next <= sheet.rows.length ? { nextOffset: next } : {}),
    });
  }
  if (query.sheet !== undefined || query.column !== undefined)
    throw new Error("sheet and column apply only to XLSX.");
  if (!/^\.(docx|pptx|odt|ods|odp|rtf|epub|ipynb)$/.test(extension))
    throw new Error("Unsupported document type.");
  const extracted = await extractDocumentText(bytes, extension);
  const lines = extracted.split("\n");
  const items: string[] = [];
  let remaining = MAX_PAGE_BYTES - 256;
  let clippedLines = false;
  for (const line of lines.slice(offset - 1, offset - 1 + limit)) {
    let value = line;
    if (value.length > 4096) value = value.slice(0, 4096).replace(/[\uD800-\uDBFF]$/, "") + "…";
    const size = Buffer.byteLength(JSON.stringify(value)) + 1;
    if (size > remaining) break;
    remaining -= size;
    items.push(value);
    if (value !== line) clippedLines = true;
  }
  const next = offset + items.length;
  return JSON.stringify({
    revision,
    offset,
    extractedLines: lines.length,
    ...(extracted.endsWith(DOCUMENT_TEXT_TRUNCATION_NOTICE) ? { extractionTruncated: true } : {}),
    lines: items,
    clippedLines,
    ...(next <= lines.length ? { nextOffset: next } : {}),
  });
}

export async function readDocumentPageFromStdin(extension: string, options: string) {
  const parts: Buffer[] = [];
  let count = 0;
  for await (const chunk of process.stdin) {
    const part = Buffer.from(chunk);
    count += part.length;
    if (count > MAX_INPUT_BYTES) throw new Error("Document exceeds 16 MiB.");
    parts.push(part);
  }
  return readDocumentPage(Buffer.concat(parts, count), extension, JSON.parse(options));
}
