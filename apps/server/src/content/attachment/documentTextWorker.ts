// @effect-diagnostics nodeBuiltinImport:off -- isolated CLI worker; no server runtime is loaded here.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { characterEntities } from "character-entities";
import { SaxesParser } from "saxes";
import * as Yauzl from "yauzl";
import { notebook, rtf, Truncation } from "./documentTextFormats.ts";

const MAX_INPUT = 16 * 1024 * 1024;
const MAX_EXPANDED = 32 * 1024 * 1024;
const MAX_OUTPUT = 1_000_000;
const CELL_START = Symbol("cell-start");
const CELL_END = Symbol("cell-end");
type TextPart = string | typeof CELL_START | typeof CELL_END | { fallback: string };

export const DOCUMENT_TEXT_TRUNCATION_NOTICE =
  "\n\n[Extracted text truncated at document extraction limits.]";
// Parts the document never displays: the XHTML head, tracked deletions and moves, field codes,
// phonetic guides, paragraph properties such as tab-stop definitions, drawing anchor layout
// values and encoded field data.
const HIDDEN = new Set([
  "head",
  "script",
  "style",
  "binary-data",
  "rPh",
  "delText",
  "moveFrom",
  "instrText",
  "delInstrText",
  "tracked-changes",
  "pPr",
  "positionH",
  "positionV",
  "sizeRelH",
  "sizeRelV",
  "fldData",
  // An OpenDocument index keeps its templates beside the generated index; only the latter is content.
  "table-of-content-source",
  "illustration-index-source",
  "table-index-source",
  "object-index-source",
  "user-index-source",
  "alphabetical-index-source",
  "bibliography-source",
]);

interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: Array<XmlNode | string>;
  spaceCount?: number;
  hasText?: boolean;
  hasTextChoice?: boolean;
}

// ODF 1.3 Part 3 §6.1.2: paragraph character data turns TAB, CR and LF into spaces, collapses
// space runs and trims the ends; only <text:s>, <text:tab> and <text:line-break> keep literal ones.
function collapseOdfWhitespace(paragraph: XmlNode) {
  let afterSpace = true;
  let tail: { node: XmlNode; index: number; value: string } | undefined;
  const visit = (node: XmlNode) => {
    for (const [index, child] of node.children.entries()) {
      if (typeof child !== "string") {
        if (HIDDEN.has(child.name)) continue;
        if (child.spaceCount === undefined && !["tab", "line-break", "p", "h"].includes(child.name))
          visit(child);
        else {
          afterSpace = false;
          tail = undefined;
        }
        continue;
      }
      let value = child.replaceAll(/[ \t\r\n]+/g, " ");
      if (afterSpace && value.startsWith(" ")) value = value.slice(1);
      if (value) {
        afterSpace = value.endsWith(" ");
        tail = { node, index, value };
      }
      node.children[index] = value;
    }
  };
  visit(paragraph);
  if (tail && afterSpace) tail.node.children[tail.index] = tail.value.slice(0, -1);
}

function xml(source: string, extension: string): XmlNode {
  const odf = [".odt", ".ods", ".odp"].includes(extension);
  const root: XmlNode = { name: "root", attrs: {}, children: [] };
  const stack = [root];
  let nodes = 0;
  const parser = new SaxesParser();
  if (extension === ".epub") Object.assign(parser.ENTITIES, characterEntities);
  parser.on("opentag", (tag) => {
    if (++nodes > 200_000 || stack.length > 128) throw new Truncation("XML structure limit");
    const node: XmlNode = {
      name: tag.name.split(":").at(-1)!,
      attrs: Object.fromEntries(
        Object.entries(tag.attributes).flatMap(([key, value]) => [
          [key, String(value)],
          [key.split(":").at(-1)!, String(value)],
        ]),
      ),
      children: [],
    };
    if (odf && node.name === "s") node.spaceCount = repeatCount(node.attrs.c);
    stack.at(-1)!.children.push(node);
    stack.push(node);
  });
  parser.on("closetag", () => {
    const node = stack.pop()!;
    const parent = stack.at(-1)!;
    if (odf && (node.name === "p" || node.name === "h")) collapseOdfWhitespace(node);
    if (
      (extension === ".docx" && node.name === "del") ||
      (odf && node.name === "annotation" && parent.name !== "semantics") ||
      (extension === ".odp" &&
        node.name === "page-thumbnail" &&
        stack.some((ancestor) => ancestor.name === "notes"))
    ) {
      parent.children.pop();
      return;
    }
    if (node.name === "Fallback" && !retainCompatibilityFallback(parent, node)) return;
    if (HIDDEN.has(node.name) || (!node.hasText && node.name !== "noBreakHyphen")) return;
    parent.hasText = true;
    if (node.name === "Choice") parent.hasTextChoice = true;
  });
  const text = (value: string) => {
    const node = stack.at(-1)!;
    node.children.push(value);
    if (value.trim() !== "") node.hasText = true;
  };
  parser.on("text", text);
  parser.on("cdata", text);
  parser.write(source).close();
  return root;
}

const children = (node: XmlNode | undefined) =>
  node?.children.filter((child): child is XmlNode => typeof child !== "string") ?? [];

function retainCompatibilityFallback(parent: XmlNode, fallback: XmlNode): boolean {
  // Markup-compatibility fallbacks repeat their mc:Choice content, e.g. Word text boxes.
  // Keep one when no Choice carries text, such as a chart with a VML caption.
  if (parent.hasTextChoice) {
    parent.children.pop();
    return false;
  }
  if (fallback.hasText || hasInlineTab(fallback, ["tab", "ptab"])) {
    parent.children = parent.children.filter(
      (child) =>
        typeof child === "string" || child.name !== "Choice" || !hasInlineTab(child, ["ptab"]),
    );
  }
  return true;
}

function hasInlineTab(node: XmlNode, names: readonly string[]): boolean {
  return (
    !HIDDEN.has(node.name) &&
    (names.includes(node.name) || children(node).some((child) => hasInlineTab(child, names)))
  );
}
function* all(node: XmlNode, name: string | readonly string[]): Generator<XmlNode, void> {
  for (const child of children(node)) {
    if (typeof name === "string" ? child.name === name : name.includes(child.name)) yield child;
    else yield* all(child, name);
  }
}
function* text(node: XmlNode): Generator<TextPart, void> {
  if (HIDDEN.has(node.name)) return;
  // Word text boxes hold their own paragraphs inside the anchoring paragraph.
  if (node.name === "txbxContent") yield* paragraphs(node);
  else if (["tab", "ptab", "cell"].includes(node.name)) yield "\t";
  else if (["br", "line-break", "cr"].includes(node.name)) yield "\n";
  else if (node.name === "noBreakHyphen") yield "\u2011";
  else if (node.spaceCount !== undefined) {
    yield " ".repeat(Math.min(MAX_OUTPUT, node.spaceCount));
    if (node.spaceCount > MAX_OUTPUT) throw new Truncation("Space repeat limit");
  } else
    for (const child of node.children) {
      if (typeof child === "string") yield child;
      else yield* text(child);
    }
}
// SpreadsheetML `t` and `v` values are ST_Xstring: `_xHHHH_` is one UTF-16 code unit, and an
// escaped lead underscore (`_x005F_xHHHH_`) keeps the literal `_xHHHH_`. Decoded in one pass.
function* xstringText(node: XmlNode): Generator<string, void> {
  if (HIDDEN.has(node.name)) return;
  if (node.name !== "t" && node.name !== "v") {
    for (const child of children(node)) yield* xstringText(child);
    return;
  }
  yield node.children
    .filter((child) => typeof child === "string")
    .join("")
    .replaceAll(
      /_x005[Ff]_(x[\dA-Fa-f]{4}_)|_x([\dA-Fa-f]{4})_/g,
      (_, literal?: string, hex?: string) =>
        literal ? `_${literal}` : String.fromCharCode(Number.parseInt(hex!, 16)),
    );
}
function* paragraphs(node: XmlNode): Generator<TextPart, void> {
  if (HIDDEN.has(node.name)) return;
  for (const child of node.children) {
    if (typeof child === "string") yield child;
    else if (["br", "line-break", "cr"].includes(child.name)) yield "\n";
    else if (["tbl", "table"].includes(child.name)) yield* table(child);
    else if (["p", "h"].includes(child.name) || /^h[1-6]$/.test(child.name)) {
      const style = all(child, "pStyle").next().value?.attrs.val ?? "";
      const level =
        child.name === "h"
          ? Number(child.attrs["outline-level"]) || 1
          : /^h[1-6]$/.test(child.name)
            ? Number(child.name[1])
            : Number(style.match(/^Heading([1-6])$/i)?.[1]) || 0;
      if (level) yield `${"#".repeat(Math.min(6, level))} `;
      yield* text(child);
      yield "\n";
    } else {
      yield* paragraphs(child);
      if (["li", "div", "section"].includes(child.name)) yield "\n";
    }
  }
}
// A notes page also holds the slide image, slide number, date, header and footer placeholders.
const NOTES_PAGE_PLACEHOLDERS = new Set(["sldImg", "sldNum", "dt", "hdr", "ftr"]);
const isNotesPagePlaceholder = (node: XmlNode) =>
  node.name === "sp" && NOTES_PAGE_PLACEHOLDERS.has(all(node, "ph").next().value?.attrs.type ?? "");
function withoutNotesPagePlaceholders(node: XmlNode): XmlNode {
  return {
    ...node,
    children: node.children
      .filter((child) => typeof child === "string" || !isNotesPagePlaceholder(child))
      .map((child) => (typeof child === "string" ? child : withoutNotesPagePlaceholders(child))),
  };
}
function* inCell(parts: Iterable<TextPart>): Generator<TextPart, void> {
  yield CELL_START;
  yield* parts;
  yield CELL_END;
}
function repeatCount(value: string | undefined): number {
  if (value === undefined) return 1;
  if (!/^[0-9]+$/.test(value) || Number(value) < 1) throw new Error("Invalid repeat count");
  return Number(value);
}
function odfValue(cell: XmlNode): string {
  const type = cell.attrs["office:value-type"] ?? cell.attrs["value-type"];
  const attr = (name: string) => cell.attrs[`office:${name}`] ?? cell.attrs[name] ?? "";
  switch (type) {
    case "void":
      return "";
    case "string":
      return attr("string-value");
    case "boolean":
      return attr("boolean-value");
    case "date":
      return attr("date-value");
    case "time":
      return attr("time-value");
    case "currency":
      return attr("value").trim() ? `${attr("value")} ${attr("currency")}`.trim() : "";
    case "percentage":
      return attr("value").trim() ? `${attr("value")} [ODF value-type=percentage]` : "";
    default:
      return attr("value");
  }
}
function hasCellText(cell: XmlNode): boolean {
  if (odfValue(cell).trim() || cell.name === "noBreakHyphen") return true;
  // Space markers can have enormous repeat counts; emptiness never requires expanding them.
  if (HIDDEN.has(cell.name) || cell.spaceCount !== undefined) return false;
  return cell.children.some((child) =>
    typeof child === "string" ? !!child.trim() : hasCellText(child),
  );
}
function* table(node: XmlNode): Generator<TextPart, void> {
  let rowCount = 0;
  for (const row of all(node, ["tr", "table-row"])) {
    // Word nests a cell inside w:sdt when a content control wraps the whole cell.
    const cells = [...all(row, ["tc", "table-cell", "covered-table-cell", "td", "th"])];
    // ODS writers pad sheets with repeated empty rows and trailing cells.
    while (cells.length && !hasCellText(cells.at(-1)!)) cells.pop();
    if (!cells.length) continue;
    const repeat = repeatCount(row.attrs["number-rows-repeated"]);
    for (let index = 0; index < repeat; index++) {
      if (++rowCount > 10_000) throw new Truncation("Row limit");
      let column = 0;
      for (const cell of cells) {
        const count = repeatCount(cell.attrs["number-columns-repeated"]);
        for (let i = 0; i < count; i++) {
          if (column >= 512) throw new Truncation("Column limit");
          if (column++) yield "\t";
          yield CELL_START;
          yield* paragraphs(cell);
          yield { fallback: odfValue(cell) };
          yield CELL_END;
        }
      }
      yield "\n";
    }
  }
}

async function archive(path: string | Buffer): Promise<Map<string, string>> {
  const zip = await new Promise<Yauzl.ZipFile>((resolve, reject) => {
    const options = { lazyEntries: true, validateEntrySizes: true, strictFileNames: true };
    const opened = (error: Error | null, result?: Yauzl.ZipFile) =>
      error || !result ? reject(error) : resolve(result);
    if (typeof path === "string") Yauzl.open(path, options, opened);
    else Yauzl.fromBuffer(path, options, opened);
  });
  const files = new Map<string, string>();
  let expanded = 0;
  let count = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      zip.on("error", reject);
      zip.on("end", resolve);
      zip.on("entry", (entry: Yauzl.Entry) => {
        if (++count > 2048 || zip.entryCount > 2048) {
          reject(new Truncation("Archive limit"));
          return;
        }
        if (entry.generalPurposeBitFlag & 1) {
          reject(new Error("Encrypted archive"));
          return;
        }
        if (!/\.(xml|rels|xhtml|html|htm|opf|svg)$/i.test(entry.fileName)) {
          zip.readEntry();
          return;
        }
        if (
          entry.uncompressedSize > MAX_EXPANDED ||
          entry.uncompressedSize > Math.max(1024, entry.compressedSize * 200)
        ) {
          reject(new Truncation("Archive limit"));
          return;
        }
        expanded += entry.uncompressedSize;
        if (expanded > MAX_EXPANDED) {
          reject(new Truncation("Expanded byte limit"));
          return;
        }
        zip.openReadStream(entry, (error, stream) => {
          if (error || !stream) {
            reject(error);
            return;
          }
          const buffers: Buffer[] = [];
          let size = 0;
          stream.on("error", reject);
          stream.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > entry.uncompressedSize || size > MAX_EXPANDED) {
              stream.destroy(new Truncation("Entry byte limit"));
              return;
            }
            buffers.push(chunk);
          });
          stream.on("end", () => {
            const data = Buffer.concat(buffers);
            // XML's BOM and initial '<' bytes distinguish both UTF-16 byte orders.
            const encoding =
              (data[0] === 0xff && data[1] === 0xfe) || (data[0] === 0x3c && data[1] === 0)
                ? "utf-16le"
                : (data[0] === 0xfe && data[1] === 0xff) || (data[0] === 0 && data[1] === 0x3c)
                  ? "utf-16be"
                  : "utf-8";
            files.set(entry.fileName, new TextDecoder(encoding).decode(data));
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  } finally {
    zip.close();
  }
  return files;
}

interface ArchiveReader {
  readonly files: Map<string, string>;
  readonly notes: string[];
  readonly skip: (name: string) => void;
  readonly read: (name: string) => XmlNode;
  readonly relations: (name: string) => Map<string, string>;
}

function createArchiveReader(files: Map<string, string>, extension: string): ArchiveReader {
  const notes: string[] = [];
  const skip = (name: string) => {
    notes.push(`\n[Skipped document part: ${name} (missing or invalid XML).]\n`);
  };
  const read = (name: string): XmlNode => {
    try {
      const data = files.get(name);
      if (!data) throw new Error("Missing document part");
      return xml(data, extension);
    } catch (error) {
      if (error instanceof Truncation) throw error;
      skip(name);
      return { name: "root", attrs: {}, children: [] };
    }
  };
  const relations = (name: string) =>
    new Map<string, string>(
      [...all(read(name), "Relationship")].flatMap((rel) =>
        rel.attrs.TargetMode !== "External" &&
        rel.attrs.Id !== undefined &&
        rel.attrs.Target !== undefined
          ? [[rel.attrs.Id, rel.attrs.Target] as const]
          : [],
      ),
    );
  return { files, notes, skip, read, relations };
}

function* readDocx(reader: ArchiveReader): Generator<TextPart, void> {
  // The package relationship names the main part; Word for the web saves word/document2.xml.
  const target = reader.files.has("_rels/.rels")
    ? [...all(reader.read("_rels/.rels"), "Relationship")].find(
        (rel) => rel.attrs.Type?.endsWith("/officeDocument") && rel.attrs.TargetMode !== "External",
      )?.attrs.Target
    : undefined;
  const main = target && NodePath.posix.normalize(target).replace(/^\//, "");
  yield* paragraphs(reader.read(main && reader.files.has(main) ? main : "word/document.xml"));
}

function* readOdf(reader: ArchiveReader, extension: string): Generator<TextPart, void> {
  const content = reader.read("content.xml");
  if (extension === ".odt") {
    yield* paragraphs(content);
    return;
  }
  let index = 0;
  for (const part of all(content, extension === ".ods" ? "table" : "page")) {
    yield extension === ".ods"
      ? `\n\n## Sheet: ${part.attrs.name ?? "Untitled"}\n`
      : `\n\n## Slide ${++index}\n`;
    if (extension === ".ods") {
      yield* table(part);
      continue;
    }
    const notes = children(part).find((child) => child.name === "notes");
    yield* paragraphs({ ...part, children: part.children.filter((child) => child !== notes) });
    if (notes && hasCellText(notes)) {
      yield "\nNotes:\n";
      yield* paragraphs(notes);
    }
  }
}

function isXlsxCellPopulated(cell: XmlNode, populatedStrings: readonly boolean[]): boolean {
  const value = all(cell, "v").next().value;
  if (cell.attrs.t === "s") {
    const raw = value?.children.find((child) => typeof child === "string")?.trim();
    return !!raw && !!populatedStrings[Number(raw)];
  }
  if (cell.attrs.t === "inlineStr") return hasCellText(cell);
  if (value && hasCellText(value)) return true;
  for (const formula of all(cell, "f")) if (hasCellText(formula)) return true;
  return false;
}

function* readXlsxCell(
  cell: XmlNode,
  strings: readonly XmlNode[],
  formats: readonly XmlNode[],
  customFormats: ReadonlyMap<string, string>,
  dateSystem: string,
): Generator<TextPart, void> {
  const value = all(cell, "v").next().value;
  const raw = value?.children.find((child) => typeof child === "string") ?? "";
  if (cell.attrs.t === "s") {
    const shared = strings[Number(raw)];
    if (shared) yield* inCell(xstringText(shared));
  } else if (cell.attrs.t === "inlineStr") yield* inCell(xstringText(cell));
  else if (cell.attrs.t === "b" && (raw.trim() === "0" || raw.trim() === "1"))
    yield* inCell([raw.trim() === "1" ? "true" : "false"]);
  else {
    if (value && hasCellText(value)) yield* inCell(xstringText(value));
    else for (const formula of all(cell, "f")) yield* inCell(text(formula));
    const formatId = formats[Number(cell.attrs.s ?? 0)]?.attrs.numFmtId;
    const format = formatId ? customFormats.get(formatId) : undefined;
    if (
      (cell.attrs.t === undefined || cell.attrs.t === "n") &&
      raw.trim() &&
      formatId &&
      formatId !== "0"
    )
      yield ` [Excel numFmtId=${formatId}${format ? `; format=${format}` : ""}; date system ${dateSystem}]`;
  }
}

function* readXlsx(reader: ArchiveReader): Generator<TextPart, void> {
  const workbook = reader.read("xl/workbook.xml");
  const dateSystem = ["1", "true"].includes(
    all(workbook, "workbookPr").next().value?.attrs.date1904 ?? "",
  )
    ? "1904"
    : "1900";
  const styles = reader.files.has("xl/styles.xml") ? reader.read("xl/styles.xml") : undefined;
  const customFormats = new Map<string, string>(
    styles
      ? [...all(styles, "numFmt")].flatMap((node) =>
          node.attrs.numFmtId !== undefined && node.attrs.formatCode !== undefined
            ? [[node.attrs.numFmtId, node.attrs.formatCode] as const]
            : [],
        )
      : [],
  );
  const cellFormats = styles ? all(styles, "cellXfs").next().value : undefined;
  const formats = cellFormats ? children(cellFormats) : [];
  const strings = reader.files.has("xl/sharedStrings.xml")
    ? [...all(reader.read("xl/sharedStrings.xml"), "si")]
    : [];
  const populatedStrings = strings.map(hasCellText);
  const rels = reader.relations("xl/_rels/workbook.xml.rels");
  for (const sheet of all(workbook, "sheet")) {
    yield `\n## Sheet: ${sheet.attrs.name}\n`;
    const relId = sheet.attrs["r:id"] ?? sheet.attrs.id;
    const target = relId === undefined ? undefined : rels.get(relId);
    if (!target) {
      reader.skip(`sheet relationship ${sheet.attrs.name}`);
      continue;
    }
    const name = target.startsWith("/")
      ? target.slice(1)
      : NodePath.posix.normalize(`xl/${target}`);
    let rowCount = 0;
    for (const row of all(reader.read(name), "row")) {
      const cells: Array<XmlNode | undefined> = [];
      let nextColumn = 0;
      let columnsTruncated = false;
      for (const cell of children(row).filter((node) => node.name === "c")) {
        const letters = cell.attrs.r?.match(/^[A-Z]+/)?.[0];
        const column = letters
          ? [...letters].reduce((n, char) => n * 26 + char.charCodeAt(0) - 64, 0) - 1
          : nextColumn;
        nextColumn = column + 1;
        if (!isXlsxCellPopulated(cell, populatedStrings)) continue;
        if (column >= 512) {
          columnsTruncated = true;
          continue;
        }
        cells[column] = cell;
      }
      if (!cells.length && !columnsTruncated) continue;
      if (++rowCount > 10_000) throw new Truncation("Row limit");
      for (const [column, cell] of cells.entries()) {
        if (column) yield "\t";
        if (cell) yield* readXlsxCell(cell, strings, formats, customFormats, dateSystem);
      }
      yield "\n";
      if (columnsTruncated) throw new Truncation("Column limit");
    }
  }
}

function* readPptx(reader: ArchiveReader): Generator<TextPart, void> {
  const rels = reader.relations("ppt/_rels/presentation.xml.rels");
  const [presentation] = children(reader.read("ppt/presentation.xml"));
  const slideList = children(presentation).find((node) => node.name === "sldIdLst");
  let index = 0;
  for (const slide of children(slideList).filter((node) => node.name === "sldId")) {
    yield `\n\n## Slide ${++index}\n`;
    const relId = slide.attrs["r:id"] ?? slide.attrs.id;
    const target = relId === undefined ? undefined : rels.get(relId);
    if (!target) {
      reader.skip(`slide relationship ${index}`);
      continue;
    }
    const name = target.startsWith("/")
      ? target.slice(1)
      : NodePath.posix.normalize(`ppt/${target}`);
    yield* paragraphs(reader.read(name));
    const slideRels = NodePath.posix.join(
      NodePath.posix.dirname(name),
      "_rels",
      `${NodePath.posix.basename(name)}.rels`,
    );
    if (!reader.files.has(slideRels)) continue;
    for (const rel of all(reader.read(slideRels), "Relationship")) {
      const noteTarget = rel.attrs.Target;
      if (
        !rel.attrs.Type?.endsWith("/notesSlide") ||
        rel.attrs.TargetMode === "External" ||
        !noteTarget
      )
        continue;
      const notesPage = withoutNotesPagePlaceholders(
        reader.read(
          noteTarget.startsWith("/")
            ? noteTarget.slice(1)
            : NodePath.posix.join(NodePath.posix.dirname(name), noteTarget),
        ),
      );
      if (!hasCellText(notesPage)) continue;
      yield "Notes:\n";
      yield* paragraphs(notesPage);
    }
  }
}

function* readEpub(reader: ArchiveReader): Generator<TextPart, void> {
  const rootfile = all(reader.read("META-INF/container.xml"), "rootfile").next().value?.attrs[
    "full-path"
  ];
  if (!rootfile) {
    if (!reader.notes.length) reader.skip("EPUB package");
    return;
  }
  const packageXml = reader.read(rootfile);
  const items = new Map(
    [...all(packageXml, "item")].map((item) => [item.attrs.id, item.attrs.href]),
  );
  let index = 0;
  for (const item of all(packageXml, "itemref")) {
    yield `\n\n## Chapter ${++index}\n`;
    const href = items.get(item.attrs.idref);
    if (!href) {
      reader.skip(`chapter ${index}`);
      continue;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(href.split("#")[0]!);
    } catch {
      reader.skip(`chapter ${index}`);
      continue;
    }
    const name = NodePath.posix.normalize(
      NodePath.posix.join(NodePath.posix.dirname(rootfile), decoded),
    );
    yield* paragraphs(reader.read(name));
  }
}

async function* document(path: string | Buffer, extension: string): AsyncGenerator<TextPart, void> {
  if ((typeof path === "string" ? (await NodeFSP.stat(path)).size : path.length) > MAX_INPUT)
    throw new Truncation("Input byte limit");
  if (extension === ".ipynb") {
    yield* notebook(
      typeof path === "string" ? await NodeFSP.readFile(path, "utf8") : path.toString("utf8"),
    );
    return;
  }
  if (extension === ".rtf") {
    yield* rtf((typeof path === "string" ? await NodeFSP.readFile(path) : path).toString("latin1"));
    return;
  }
  const reader = createArchiveReader(await archive(path), extension);
  if (extension === ".docx") yield* readDocx(reader);
  else if ([".odt", ".ods", ".odp"].includes(extension)) yield* readOdf(reader, extension);
  else if (extension === ".xlsx") yield* readXlsx(reader);
  else if (extension === ".pptx") yield* readPptx(reader);
  else if (extension === ".epub") yield* readEpub(reader);
  else throw new Error("Unsupported document");
  yield* reader.notes;
}

export async function extractDocumentText(
  path: string | Buffer,
  extension: string,
): Promise<string> {
  let result = "";
  let remaining = MAX_OUTPUT;
  let cellDepth = 0;
  let started = false;
  let space = false;
  let truncated = false;
  try {
    // Charge raw text before normalization so repeated whitespace also exhausts the budget.
    for await (const part of document(path, extension)) {
      if (part === CELL_START) {
        if (cellDepth++ === 0) {
          started = false;
          space = false;
        } else if (started) space = true;
        continue;
      }
      if (part === CELL_END) {
        cellDepth--;
        if (cellDepth > 0 && started) space = true;
        continue;
      }
      if (typeof part !== "string" && started) continue;
      const raw = typeof part === "string" ? part : part.fallback;
      let value = raw.slice(0, remaining).replaceAll("\0", "");
      remaining -= Math.min(raw.length, remaining);
      if (cellDepth) {
        value = value.replaceAll(/\s+/g, " ");
        const trimmed = value.trim();
        if (trimmed) {
          result += (started && (space || value.startsWith(" ")) ? " " : "") + trimmed;
          started = true;
        }
        space = value.endsWith(" ") || (!value && space);
      } else result += value;
      if (remaining === 0) throw new Truncation("Output budget");
    }
  } catch (error) {
    if (!(error instanceof Truncation)) throw error;
    truncated = true;
  }
  result = result.replaceAll(/\n(?:[ \t]*\n){2,}/g, "\n\n").trim();
  if (!result && !truncated) throw new Error("No text extracted");
  return truncated
    ? result.replace(/[\uD800-\uDBFF]$/, "").trimEnd() + DOCUMENT_TEXT_TRUNCATION_NOTICE
    : result;
}
