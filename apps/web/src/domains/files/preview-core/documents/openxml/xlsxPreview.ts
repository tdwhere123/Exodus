import type JSZip from "jszip";
import { PreviewError } from "~/domains/files/preview-core/state/previewFailure";
import { OFFICE_PREVIEW_MAX_COLUMNS, OFFICE_PREVIEW_MAX_ROWS } from "../officePreviewProtocol";
import {
  createSafeSaxesParser,
  decodeXstring,
  OPEN_XML_MAX_DEPTH,
  parseOpenXmlTree,
  resolveOpenXmlTarget,
  type OpenXmlNode,
} from "./officeXml";

const MAX_WORKBOOK_SHEETS = 100;
const MAX_SHARED_STRINGS = 2_000_000;
const MAX_SHARED_STRING_CHARS = 32 * 1024 * 1024;
const MAX_WORKBOOK_CELLS = 2_000_000;
const MAX_WORKBOOK_TEXT_CHARS = 8 * 1024 * 1024;
const MAX_CELL_CHARS = 4096;

export type ParsedXlsxSheet = {
  readonly name: string | undefined;
  readonly rows: string[][];
  readonly rowCount: number;
  readonly columns: number;
  readonly truncated: boolean;
};

type StyleTable = {
  readonly date1904: boolean;
  readonly dateStyleIndices: ReadonlySet<number>;
};

function collectNodes(node: OpenXmlNode, local: string): OpenXmlNode[] {
  const found: OpenXmlNode[] = [];
  for (const child of node.children) {
    if (child.local === local) found.push(child);
    else found.push(...collectNodes(child, local));
  }
  return found;
}

function isDateFormatCode(formatId: number, customCode: string | undefined): boolean {
  if ((formatId >= 14 && formatId <= 22) || (formatId >= 45 && formatId <= 47)) return true;
  if (!customCode) return false;
  const cleaned = customCode
    .replaceAll(/"[^"]*"/g, "")
    .replaceAll(/\\./g, "")
    .replaceAll(/\[[^\]]*\]/g, "");
  if (/[0#?]/.test(cleaned)) return false;
  return /(?:yy|dd|mm[:/-]|[:/-]mm)/i.test(cleaned);
}

function formatExcelSerialDate(serial: number, date1904: boolean): string | null {
  if (!Number.isFinite(serial) || serial < 0 || serial > 2_958_465) return null;
  const wholeDays = Math.floor(serial);
  const fraction = serial - wholeDays;
  // Excel's 1900 date system treats 1900 as a leap year (serial 60 = 1900-02-29).
  const epochMs = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, wholeDays >= 61 ? 30 : 31);
  const totalSeconds = Math.round(fraction * 86_400);
  const date = new Date(epochMs + wholeDays * 86_400_000 + totalSeconds * 1000);
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  if (totalSeconds === 0) return `${year}-${month}-${day}`;
  const hours = String(date.getUTCHours()).padStart(2, "0");
  const minutes = String(date.getUTCMinutes()).padStart(2, "0");
  const seconds = String(date.getUTCSeconds()).padStart(2, "0");
  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}

function parseCellCoordinate(ref: string): { readonly col: number; readonly line: number } {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(ref);
  if (!match) throw new PreviewError({ code: "workbook-cell-coordinates" });
  let col = 0;
  for (const letter of match[1]!) col = col * 26 + letter.charCodeAt(0) - 64;
  const line = Number(match[2]);
  if (col > 16_384 || line > 1_048_576) {
    throw new PreviewError({ code: "workbook-dimensions" });
  }
  return { col, line };
}

function parseStyles(stylesXml: string | undefined, date1904: boolean): StyleTable {
  const dateStyleIndices = new Set<number>();
  if (!stylesXml) return { date1904, dateStyleIndices };
  const root = parseOpenXmlTree(stylesXml);
  const customFormats = new Map<number, string>();
  for (const numFmt of collectNodes(root, "numFmt")) {
    const id = Number(numFmt.attrs.numFmtId);
    const code = numFmt.attrs.formatCode;
    if (Number.isInteger(id) && code !== undefined) customFormats.set(id, code);
  }
  const cellXfs = collectNodes(root, "cellXfs")[0];
  if (cellXfs) {
    let index = 0;
    for (const xf of cellXfs.children) {
      if (xf.local !== "xf") continue;
      const numFmtId = Number(xf.attrs.numFmtId ?? 0);
      if (isDateFormatCode(numFmtId, customFormats.get(numFmtId))) {
        dateStyleIndices.add(index);
      }
      index++;
    }
  }
  return { date1904, dateStyleIndices };
}

function parseSharedStrings(sharedXml: string | undefined): string[] {
  if (!sharedXml) return [];
  const strings: string[] = [];
  const parser = createSafeSaxesParser(OPEN_XML_MAX_DEPTH, 4_000_000);
  let totalChars = 0;
  let inSi = false;
  let inText = false;
  let phoneticDepth = 0;
  let current = "";
  parser.on("opentag", (tag) => {
    const local = tag.name.split(":").at(-1)!;
    if (local === "si") {
      inSi = true;
      current = "";
    } else if (inSi && local === "rPh") {
      phoneticDepth++;
    } else if (inSi && phoneticDepth === 0 && local === "t") {
      inText = true;
    }
  });
  const appendText = (chunk: string) => {
    if (!inSi || !inText || phoneticDepth > 0) return;
    current += chunk;
  };
  parser.on("text", appendText);
  parser.on("cdata", appendText);
  parser.on("closetag", (tag) => {
    const local = tag.name.split(":").at(-1)!;
    if (local === "t") inText = false;
    else if (inSi && local === "rPh" && phoneticDepth > 0) phoneticDepth--;
    else if (local === "si") {
      inSi = false;
      const decoded = decodeXstring(current);
      totalChars += decoded.length;
      if (strings.length >= MAX_SHARED_STRINGS || totalChars > MAX_SHARED_STRING_CHARS) {
        throw new PreviewError({ code: "xml-too-much-content" });
      }
      strings.push(decoded);
      current = "";
    }
  });
  for (let offset = 0; offset < sharedXml.length; offset += 64 * 1024) {
    parser.write(sharedXml.slice(offset, offset + 64 * 1024));
  }
  parser.close();
  return strings;
}

function parseWorksheet(
  xml: string,
  name: string | undefined,
  strings: readonly string[],
  styles: StyleTable,
  budget: { cells: number; textChars: number },
): ParsedXlsxSheet {
  const parser = createSafeSaxesParser(OPEN_XML_MAX_DEPTH, 10_000_000);
  const rows: string[][] = [];
  let hasSheetData = false;
  let depth = 0;
  let row = 0;
  let explicitRow = false;
  let column = 0;
  let maxColumn = 1;
  let pendingEmptyRows = 0;
  let truncated = false;
  let currentRowCells: string[] = [];
  let currentRowHasValue = false;
  let cell: {
    col: number;
    type: string;
    style: number;
    reading: "" | "t" | "v" | "f";
    phoneticDepth: number;
    text: string;
    value: string;
    formula: string;
  } | null = null;

  parser.on("opentag", (tag) => {
    const local = tag.name.split(":").at(-1)!;
    depth++;
    if (
      (local === "row" && depth !== 3) ||
      (local === "c" && depth !== 4) ||
      ((local === "dimension" || local === "sheetData") && depth !== 2)
    ) {
      throw new PreviewError({ code: "workbook-structure" });
    }
    if (depth === 2 && local === "sheetData") {
      hasSheetData = true;
    } else if (depth === 2 && local === "dimension") {
      const ref = tag.attributes.ref;
      if (ref) {
        for (const corner of ref.split(":")) parseCellCoordinate(corner);
      }
    } else if (depth === 3 && local === "row") {
      explicitRow = tag.attributes.r !== undefined;
      row = explicitRow ? Number(tag.attributes.r) : row + 1;
      if (!Number.isInteger(row) || row < 1 || row > 1_048_576) {
        throw new PreviewError({ code: "workbook-row-coordinates" });
      }
      column = 0;
      currentRowCells = [];
      currentRowHasValue = false;
    } else if (depth === 4 && local === "c") {
      const ref = tag.attributes.r;
      const position = ref ? parseCellCoordinate(ref) : { col: column + 1, line: row };
      if (!explicitRow && column === 0) row = position.line;
      column = position.col;
      if (row < 1 || position.line !== row) {
        throw new PreviewError({ code: "workbook-inconsistent-rows" });
      }
      const styleAttr = tag.attributes.s;
      const typeAttr = tag.attributes.t ?? "";
      if (
        (styleAttr && !/^\d{1,6}$/.test(styleAttr)) ||
        (typeAttr && !/^[a-zA-Z]+$/.test(typeAttr))
      ) {
        throw new PreviewError({ code: "workbook-cell-metadata" });
      }
      if (row > OFFICE_PREVIEW_MAX_ROWS || column > OFFICE_PREVIEW_MAX_COLUMNS) {
        truncated = true;
        return;
      }
      if (++budget.cells > MAX_WORKBOOK_CELLS) {
        throw new PreviewError({ code: "workbook-too-many-cells" });
      }
      cell = {
        col: column,
        type: typeAttr,
        style: styleAttr ? Number(styleAttr) : -1,
        reading: "",
        phoneticDepth: 0,
        text: "",
        value: "",
        formula: "",
      };
    } else if (cell) {
      if (local === "rPh") cell.phoneticDepth++;
      else if (cell.phoneticDepth === 0 && (local === "t" || local === "v" || local === "f")) {
        cell.reading = local;
      }
    }
  });

  const readText = (chunk: string) => {
    if (!cell || cell.phoneticDepth > 0 || !cell.reading) return;
    if (cell.reading === "t") cell.text += chunk;
    else if (cell.reading === "v") cell.value += chunk;
    else cell.formula += chunk;
  };
  parser.on("text", readText);
  parser.on("cdata", readText);

  parser.on("closetag", (tag) => {
    const local = tag.name.split(":").at(-1)!;
    if (cell) {
      if (local === "rPh" && cell.phoneticDepth > 0) cell.phoneticDepth--;
      else if (cell.reading === local) cell.reading = "";
    }
    if (depth === 4 && local === "c" && cell) {
      let resolved = "";
      if (cell.type === "s") {
        const index = Number(cell.value.trim());
        resolved = Number.isInteger(index) ? (strings[index] ?? "") : "";
      } else if (cell.type === "inlineStr") {
        resolved = decodeXstring(cell.text);
      } else if (cell.type === "b") {
        const trimmed = cell.value.trim();
        resolved = trimmed === "1" ? "TRUE" : trimmed === "0" ? "FALSE" : trimmed;
      } else if (cell.type === "str" || cell.type === "e") {
        resolved = decodeXstring(cell.value);
      } else if (cell.value !== "") {
        const numeric = Number(cell.value);
        if (
          (cell.type === "" || cell.type === "n") &&
          styles.dateStyleIndices.has(cell.style) &&
          Number.isFinite(numeric)
        ) {
          resolved = formatExcelSerialDate(numeric, styles.date1904) ?? cell.value;
        } else {
          resolved = decodeXstring(cell.value);
        }
      } else if (cell.formula !== "") {
        resolved = `=${cell.formula}`;
      }

      if (resolved !== "") {
        const remainingBudget = Math.max(0, MAX_WORKBOOK_TEXT_CHARS - budget.textChars);
        const cap = Math.min(MAX_CELL_CHARS, remainingBudget);
        const kept = resolved.slice(0, cap);
        if (kept.length < resolved.length) truncated = true;
        budget.textChars += kept.length;
        if (kept !== "") {
          while (currentRowCells.length < cell.col - 1) currentRowCells.push("");
          currentRowCells[cell.col - 1] = kept;
          currentRowHasValue = true;
          maxColumn = Math.max(maxColumn, cell.col);
        }
      }
      cell = null;
    } else if (depth === 3 && local === "row") {
      if (row > OFFICE_PREVIEW_MAX_ROWS) {
        if (currentRowHasValue) truncated = true;
      } else {
        while (rows.length + pendingEmptyRows < row - 1) {
          pendingEmptyRows++;
        }
        if (!currentRowHasValue) {
          pendingEmptyRows++;
        } else {
          while (pendingEmptyRows > 0 && rows.length < OFFICE_PREVIEW_MAX_ROWS) {
            rows.push([]);
            pendingEmptyRows--;
          }
          rows.push(currentRowCells);
        }
      }
    }
    depth--;
  });

  for (let offset = 0; offset < xml.length; offset += 64 * 1024) {
    parser.write(xml.slice(offset, offset + 64 * 1024));
  }
  parser.close();
  if (!hasSheetData) throw new PreviewError({ code: "workbook-no-data" });

  return {
    name,
    rows,
    rowCount: rows.length,
    columns: maxColumn,
    truncated,
  };
}

/**
 * Extracts multi-sheet cell grids from a pre-validated XLSX archive into plain string tables
 * suitable for virtualized paginated rendering.
 */
export async function openXlsxPreview(archive: JSZip): Promise<ParsedXlsxSheet[]> {
  const relsXml = await archive.file("xl/_rels/workbook.xml.rels")?.async("string");
  const sheetPaths = new Map<string, string>();
  const nonGridSheets = new Set<string>();
  let sharedStringsPath = "xl/sharedStrings.xml";
  let stylesPath = "xl/styles.xml";

  if (relsXml) {
    const relsTree = parseOpenXmlTree(relsXml);
    for (const rel of collectNodes(relsTree, "Relationship")) {
      if (rel.attrs.TargetMode?.toLowerCase() === "external") continue;
      const id = rel.attrs.Id ?? "";
      const type = rel.attrs.Type ?? "";
      const resolved = resolveOpenXmlTarget("xl/workbook.xml", rel.attrs.Target ?? "");
      if (!resolved) continue;
      if (type.endsWith("/worksheet")) sheetPaths.set(id, resolved);
      else if (/\/(?:chartsheet|dialogsheet|xlMacrosheet|xlIntlMacrosheet)$/.test(type)) {
        nonGridSheets.add(id);
      } else if (type.endsWith("/sharedStrings")) sharedStringsPath = resolved;
      else if (type.endsWith("/styles")) stylesPath = resolved;
    }
  }

  const workbookXml = await archive.file("xl/workbook.xml")?.async("string");
  if (!workbookXml) throw new PreviewError({ code: "office-not-open-xml" });
  const workbookTree = parseOpenXmlTree(workbookXml);
  const workbookPr = collectNodes(workbookTree, "workbookPr")[0];
  const date1904 = workbookPr?.attrs.date1904 === "1" || workbookPr?.attrs.date1904 === "true";

  const sheets: { readonly name: string | undefined; readonly path: string }[] = [];
  for (const sheetNode of collectNodes(workbookTree, "sheet")) {
    const rId = sheetNode.attrs["r:id"] ?? sheetNode.attrs.id ?? "";
    if (nonGridSheets.has(rId)) continue;
    const path = sheetPaths.get(rId);
    if (!path || sheets.length >= MAX_WORKBOOK_SHEETS) {
      throw new PreviewError({ code: "workbook-sheet-count" });
    }
    sheets.push({ name: sheetNode.attrs.name || undefined, path });
  }
  if (sheets.length === 0) throw new PreviewError({ code: "workbook-sheet-count" });

  const styles = parseStyles(await archive.file(stylesPath)?.async("string"), date1904);
  const strings = parseSharedStrings(await archive.file(sharedStringsPath)?.async("string"));
  const budget = { cells: 0, textChars: 0 };

  const parsedSheets: ParsedXlsxSheet[] = [];
  for (const sheet of sheets) {
    const xml = await archive.file(sheet.path)?.async("string");
    if (!xml) throw new PreviewError({ code: "workbook-missing-sheet" });
    parsedSheets.push(parseWorksheet(xml, sheet.name, strings, styles, budget));
  }
  return parsedSheets;
}
