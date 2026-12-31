// @effect-diagnostics nodeBuiltinImport:off -- xlsx is a stored zip of XML, written without a new dependency.
import * as Yauzl from "yauzl";
import { SaxesParser } from "saxes";
import * as NodePath from "node:path";
import { tableNumber, type TableCell } from "./textFormats.ts";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let crc = index;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) === 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    table[index] = crc;
  }
  return table;
})();

const crc32 = (buffer: Buffer) => {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

const dosTime = (date: Date) => {
  const time = (date.getSeconds() >> 1) | (date.getMinutes() << 5) | (date.getHours() << 11);
  const day =
    date.getDate() |
    ((date.getMonth() + 1) << 5) |
    ((Math.max(date.getFullYear() - 1980, 0) & 0x7f) << 9);
  return { time, day };
};

export const writeStoredZip = (
  entries: ReadonlyArray<{ readonly name: string; readonly data: Buffer }>,
) => {
  // @effect-diagnostics-next-line globalDate:off -- ZIP DOS timestamps are calendar fields, not an Effect clock.
  const now = dosTime(new Date());
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const checksum = crc32(entry.data);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(now.time, 10);
    local.writeUInt16LE(now.day, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    name.copy(local, 30);
    locals.push(local, entry.data);
    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(now.time, 12);
    central.writeUInt16LE(now.day, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centrals.push(central);
    offset += local.length + entry.data.length;
  }
  const centralOffset = offset;
  const centralSize = centrals.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(centralOffset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, ...centrals, end]);
};

const readZip = (buffer: Buffer) =>
  new Promise<Map<string, Buffer>>((resolve, reject) => {
    Yauzl.fromBuffer(buffer, { lazyEntries: true }, (error, zip) => {
      if (error || zip === undefined) {
        reject(error ?? new Error("Could not read the xlsx package."));
        return;
      }
      if (zip.entryCount > 4096) {
        zip.close();
        reject(new Error("The workbook has too many archive entries."));
        return;
      }
      const files = new Map<string, Buffer>();
      let expandedBytes = 0;
      zip.on("entry", (entry: Yauzl.Entry) => {
        expandedBytes += entry.uncompressedSize;
        if (expandedBytes > 64 * 1024 * 1024) {
          reject(new Error("The workbook has too many expanded bytes."));
          zip.close();
          return;
        }
        if (/\/$/.test(entry.fileName)) {
          zip.readEntry();
          return;
        }
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || stream === undefined) {
            reject(streamError ?? new Error("Could not read an xlsx part."));
            zip.close();
            return;
          }
          const parts: Buffer[] = [];
          stream.on("data", (chunk: Buffer) => parts.push(chunk));
          stream.on("end", () => {
            files.set(entry.fileName, Buffer.concat(parts));
            zip.readEntry();
          });
          stream.on("error", reject);
        });
      });
      zip.on("end", () => resolve(files));
      zip.on("error", reject);
      zip.readEntry();
    });
  });

const xmlEscape = (value: string) =>
  value
    .replaceAll(/_(x[\dA-Fa-f]{4}_)/g, "_x005F_$1")
    .replaceAll(
      /[\u0000-\u0008\u000b-\u001f]/g,
      (char) => `_x${char.charCodeAt(0).toString(16).padStart(4, "0")}_`,
    )
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const columnName = (index: number) => {
  let current = index + 1;
  let name = "";
  while (current > 0) {
    const remainder = (current - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    current = Math.floor((current - 1) / 26);
  }
  return name;
};

export const rowsToXlsx = (rows: ReadonlyArray<ReadonlyArray<TableCell>>) => {
  const strings: string[] = [];
  const indexOf = new Map<string, number>();
  const shared = (value: string) => {
    const existing = indexOf.get(value);
    if (existing !== undefined) return existing;
    const index = strings.length;
    strings.push(value);
    indexOf.set(value, index);
    return index;
  };
  const sheetRows = rows
    .map((row, rowIndex) => {
      const cells = row
        .map((value, column) => {
          const reference = `${columnName(column)}${rowIndex + 1}`;
          if (value === null) return `<c r="${reference}"/>`;
          if (typeof value === "number") return `<c r="${reference}"><v>${value}</v></c>`;
          if (typeof value === "boolean")
            return `<c r="${reference}" t="b"><v>${value ? 1 : 0}</v></c>`;
          return `<c r="${reference}" t="s"><v>${shared(value)}</v></c>`;
        })
        .join("");
      return `<row r="${rowIndex + 1}">${cells}</row>`;
    })
    .join("");
  const sharedXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${strings
    .map((value) => `<si><t xml:space="preserve">${xmlEscape(value)}</t></si>`)
    .join("")}</sst>`;
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`;
  return writeStoredZip([
    {
      name: "[Content_Types].xml",
      data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
</Types>`),
    },
    {
      name: "_rels/.rels",
      data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`),
    },
    {
      name: "xl/workbook.xml",
      data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`),
    },
    { name: "xl/worksheets/sheet1.xml", data: Buffer.from(sheetXml) },
    { name: "xl/sharedStrings.xml", data: Buffer.from(sharedXml) },
  ]);
};

type XmlNode = {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
};

const xmlTree = (bytes: Buffer | undefined) => {
  if (!bytes) throw new Error("A workbook part is missing.");
  const root: XmlNode = { name: "root", attrs: {}, children: [], text: "" };
  const stack = [root];
  let nodes = 0;
  const parser = new SaxesParser({ xmlns: true });
  parser.on("doctype", () => {
    throw new Error("Workbook XML declarations are not supported.");
  });
  parser.on("opentag", (tag) => {
    if (++nodes > 1_000_000 || stack.length > 100)
      throw new Error("Workbook XML has too many nodes.");
    const node: XmlNode = {
      name: tag.local,
      attrs: Object.fromEntries(
        Object.values(tag.attributes).flatMap((attr) => [
          [attr.name, attr.value],
          [attr.local, attr.value],
        ]),
      ),
      children: [],
      text: "",
    };
    stack.at(-1)!.children.push(node);
    stack.push(node);
  });
  const append = (text: string) => {
    stack.at(-1)!.text += text;
  };
  parser.on("text", append);
  parser.on("cdata", append);
  parser.on("closetag", () => {
    stack.pop();
  });
  parser.write(bytes.toString("utf8")).close();
  return root;
};

const descendants = (node: XmlNode, name: string): XmlNode[] =>
  node.children.flatMap((child) => (child.name === name ? [child] : descendants(child, name)));

const decodeXstring = (text: string) =>
  text.replaceAll(
    /_x005[Ff]_(x[\dA-Fa-f]{4}_)|_x([\dA-Fa-f]{4})_/g,
    (_, literal: string | undefined, hex: string | undefined) =>
      literal ? `_${literal}` : String.fromCharCode(Number.parseInt(hex!, 16)),
  );

const richText = (node: XmlNode): string => {
  if (node.name === "rPh") return "";
  if (node.name === "t") return decodeXstring(node.text);
  return node.children.map(richText).join("");
};

export const readXlsxWorkbook = async (
  buffer: Buffer,
  limits: { readonly maxRows: number; readonly maxColumns: number; readonly maxSheets?: number },
) => {
  const files = await readZip(buffer);
  const workbook = xmlTree(files.get("xl/workbook.xml"));
  const relations = descendants(xmlTree(files.get("xl/_rels/workbook.xml.rels")), "Relationship");
  const sharedRelation = relations.find((item) => item.attrs.Type?.endsWith("/sharedStrings"));
  const sharedPath = sharedRelation?.attrs.Target;
  const sharedPart = sharedPath
    ? files.get(NodePath.posix.resolve("/xl", sharedPath).slice(1))
    : undefined;
  const shared = sharedPart ? descendants(xmlTree(sharedPart), "si") : [];
  const strings = shared.map(richText);
  const entries = descendants(workbook, "sheet");
  if (entries.length > (limits.maxSheets ?? Infinity))
    throw new Error("The workbook has too many sheets.");
  const sheets = entries.map((sheet) => {
    const name = sheet.attrs.name;
    const relation = relations.find((item) => item.attrs.Id === sheet.attrs.id);
    if (
      !name ||
      !relation ||
      relation.attrs.TargetMode === "External" ||
      !relation.attrs.Type?.endsWith("/worksheet")
    ) {
      throw new Error("The workbook sheet relationship is invalid.");
    }
    const path = NodePath.posix.resolve("/xl", relation.attrs.Target ?? "").slice(1);
    const tree = xmlTree(files.get(path));
    const losses = new Set<string>();
    const rows: TableCell[][] = [];
    for (const row of descendants(tree, "row")) {
      const firstReference = row.children.find((item) => item.name === "c")?.attrs.r;
      const impliedRow = firstReference
        ? /^[A-Z]+([1-9]\d*)$/.exec(firstReference)?.[1]
        : undefined;
      const rowIndex =
        row.attrs.r === undefined
          ? impliedRow === undefined
            ? rows.length
            : Number(impliedRow) - 1
          : Number(row.attrs.r) - 1;
      if (!Number.isInteger(rowIndex) || rowIndex < rows.length)
        throw new Error("Workbook row coordinates are invalid.");
      if (rowIndex >= limits.maxRows) throw new Error("The table has too many rows.");
      while (rows.length <= rowIndex) rows.push([]);
      const cells = rows[rowIndex]!;
      for (const cell of row.children.filter((item) => item.name === "c")) {
        const ref = cell.attrs.r;
        const coordinate = ref === undefined ? null : /^([A-Z]+)([1-9]\d*)$/.exec(ref);
        if (ref !== undefined && (!coordinate || Number(coordinate[2]) !== rowIndex + 1))
          throw new Error("Workbook cell coordinates are invalid.");
        const column = coordinate
          ? [...coordinate[1]!].reduce((index, char) => index * 26 + char.charCodeAt(0) - 64, 0) - 1
          : cells.length;
        if (column >= limits.maxColumns) throw new Error("The table has too many columns.");
        if (column < cells.length)
          throw new Error("Workbook cell coordinates overlap or are out of order.");
        while (cells.length < column) cells.push("");
        const raw = cell.children.find((item) => item.name === "v")?.text;
        const type = cell.attrs.t ?? "n";
        let value: TableCell = null;
        if (type === "s") {
          const index = Number(raw);
          if (raw === undefined || !Number.isInteger(index) || strings[index] === undefined)
            throw new Error("A workbook shared string is missing.");
          value = strings[index]!;
          if (descendants(shared[index]!, "r").length)
            losses.add("Rich text formatting is removed; text is retained.");
        } else if (type === "inlineStr") {
          value = richText(cell);
          if (descendants(cell, "r").length)
            losses.add("Rich text formatting is removed; text is retained.");
        } else if (type === "b") {
          if (raw !== "0" && raw !== "1") throw new Error("A workbook boolean is invalid.");
          value = raw === "1";
        } else if (type === "n" && raw !== undefined) {
          const number = tableNumber(raw);
          value = number;
          if (number === null) {
            value = raw;
            losses.add("Numbers outside the safe numeric range become text.");
          }
        } else if (raw !== undefined) {
          value = decodeXstring(raw);
          if (type !== "str") losses.add("Date or error cell types become text.");
        }
        if (cell.children.some((item) => item.name === "f"))
          losses.add(
            "Formulas are replaced by their cached values, or empty cells when no cache exists.",
          );
        if (cell.attrs.s !== undefined)
          losses.add(
            "Cell styles and number/date display formats are removed; stored values are retained.",
          );
        cells.push(value);
      }
    }
    if (descendants(tree, "mergeCell").length) losses.add("Merged cell layout is removed.");
    return { name, rows, losses: [...losses] };
  });
  if (sheets.length === 0 || new Set(sheets.map((sheet) => sheet.name)).size !== sheets.length)
    throw new Error("The workbook has no sheets or duplicate sheet names.");
  return sheets;
};

export const assertTableBounds = (
  rows: ReadonlyArray<ReadonlyArray<TableCell>>,
  limits: {
    readonly maxRows: number;
    readonly maxColumns: number;
  },
) => {
  if (rows.length > limits.maxRows) throw new Error("The table has too many rows.");
  if (rows.some((row) => row.length > limits.maxColumns))
    throw new Error("The table has too many columns.");
};
