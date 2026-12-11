import type JSZip from "jszip";
import { PreviewError } from "~/domains/files/preview-core/state/previewFailure";
import type { PptxSlide, PptxSlideBlock } from "../officePreviewProtocol";
import { encodeBytesBase64, isSafeBitmapImageBytes } from "./officeImage";
import { parseOpenXmlTree, resolveOpenXmlTarget, type OpenXmlNode } from "./officeXml";

const EMU_PER_PIXEL = 9525;
const DEFAULT_SLIDE_WIDTH = 960;
const DEFAULT_SLIDE_HEIGHT = 540;
const MAX_SLIDES = 500;
const MAX_TABLE_ROWS = 200;
const MAX_TABLE_COLUMNS = 50;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_DECK_MEDIA_CHARS = 24 * 1024 * 1024;

const IMAGE_MIME_BY_EXTENSION: Record<string, string> = {
  png: "png",
  jpg: "jpeg",
  jpeg: "jpeg",
  gif: "gif",
  webp: "webp",
};

const NOTES_PLACEHOLDER_TYPES = new Set(["sldImg", "sldNum", "dt", "hdr", "ftr"]);

function findFirst(node: OpenXmlNode, local: string): OpenXmlNode | undefined {
  for (const child of node.children) {
    if (child.local === local) return child;
    const nested = findFirst(child, local);
    if (nested) return nested;
  }
  return undefined;
}

function findAll(node: OpenXmlNode, local: string): OpenXmlNode[] {
  const result: OpenXmlNode[] = [];
  for (const child of node.children) {
    if (child.local === local) result.push(child);
    else result.push(...findAll(child, local));
  }
  return result;
}

function paragraphText(paragraph: OpenXmlNode): string {
  let text = "";
  for (const child of paragraph.children) {
    if (child.local === "#text") text += child.text;
    else if (child.local === "br") text += "\n";
    else if (child.local === "tab") text += "\t";
    else if (child.local === "r" || child.local === "fld") text += paragraphText(child);
    else if (child.local === "t") text += paragraphText(child);
  }
  return text;
}

function isBulletedParagraph(paragraph: OpenXmlNode): boolean {
  const pPr = paragraph.children.find((child) => child.local === "pPr");
  if (!pPr) return false;
  if (pPr.children.some((child) => child.local === "buNone")) return false;
  return (
    pPr.children.some((child) => child.local === "buChar" || child.local === "buAutoNum") ||
    Number(pPr.attrs.lvl ?? 0) > 0
  );
}

function extractShapeBlocks(shape: OpenXmlNode): PptxSlideBlock[] {
  const placeholderType = findFirst(shape, "ph")?.attrs.type ?? "";
  const txBody = shape.children.find((child) => child.local === "txBody");
  if (!txBody) return [];

  const blocks: PptxSlideBlock[] = [];
  let pendingList: string[] = [];
  const flushList = () => {
    if (pendingList.length > 0) {
      blocks.push({ kind: "list", items: pendingList });
      pendingList = [];
    }
  };

  for (const child of txBody.children) {
    if (child.local !== "p") continue;
    const text = paragraphText(child).replaceAll(/\r\n?/g, "\n").trim();
    if (!text) continue;

    if (placeholderType === "title" || placeholderType === "ctrTitle") {
      flushList();
      blocks.push({ kind: "title", text });
    } else if (placeholderType === "subTitle") {
      flushList();
      blocks.push({ kind: "subtitle", text });
    } else if (isBulletedParagraph(child)) {
      pendingList.push(text);
    } else {
      flushList();
      blocks.push({ kind: "paragraph", text });
    }
  }
  flushList();
  return blocks;
}

function extractTableBlock(
  tableNode: OpenXmlNode,
): Extract<PptxSlideBlock, { kind: "table" }> | null {
  const rawRows = tableNode.children.filter((child) => child.local === "tr");
  if (rawRows.length === 0) return null;
  let truncated = rawRows.length > MAX_TABLE_ROWS;
  const rows: string[][] = [];
  for (const rowNode of rawRows.slice(0, MAX_TABLE_ROWS)) {
    const rawCells = rowNode.children.filter((child) => child.local === "tc");
    if (rawCells.length > MAX_TABLE_COLUMNS) truncated = true;
    const cells = rawCells.slice(0, MAX_TABLE_COLUMNS).map((cellNode) => {
      const txBody = cellNode.children.find((child) => child.local === "txBody");
      if (!txBody) return "";
      return txBody.children
        .filter((child) => child.local === "p")
        .map((p) => paragraphText(p).trim())
        .filter((line) => line.length > 0)
        .join("\n");
    });
    rows.push(cells);
  }
  return { kind: "table", rows, truncated };
}

async function resolveSlideRelationships(
  archive: JSZip,
  slidePath: string,
): Promise<{
  readonly targets: ReadonlyMap<string, string>;
  readonly notesPath: string | undefined;
}> {
  const slash = slidePath.lastIndexOf("/");
  const dir = slash >= 0 ? slidePath.slice(0, slash + 1) : "";
  const file = slash >= 0 ? slidePath.slice(slash + 1) : slidePath;
  const relsXml = await archive.file(`${dir}_rels/${file}.rels`)?.async("string");
  const targets = new Map<string, string>();
  let notesPath: string | undefined;
  if (!relsXml) return { targets, notesPath };

  const tree = parseOpenXmlTree(relsXml);
  for (const rel of findAll(tree, "Relationship")) {
    if (rel.attrs.TargetMode?.toLowerCase() === "external") continue;
    const id = rel.attrs.Id ?? "";
    const type = rel.attrs.Type ?? "";
    const resolved = resolveOpenXmlTarget(slidePath, rel.attrs.Target ?? "");
    if (!resolved) continue;
    if (id) targets.set(id, resolved);
    if (type.endsWith("/notesSlide")) notesPath = resolved;
  }
  return { targets, notesPath };
}

async function readSlideImage(
  archive: JSZip,
  path: string,
  budget: { mediaChars: number; truncated: boolean },
): Promise<string | null> {
  const ext = path.split(".").at(-1)?.toLowerCase() ?? "";
  const mime = IMAGE_MIME_BY_EXTENSION[ext];
  const entry = archive.file(path);
  if (!mime || !entry) return null;
  const bytes = await entry.async("uint8array");
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) {
    budget.truncated = true;
    return null;
  }
  if (!isSafeBitmapImageBytes(bytes)) {
    budget.truncated = true;
    return null;
  }
  const estimatedChars = Math.ceil((bytes.byteLength * 4) / 3) + 100;
  if (budget.mediaChars + estimatedChars > MAX_DECK_MEDIA_CHARS) {
    budget.truncated = true;
    return null;
  }
  budget.mediaChars += estimatedChars;
  return `data:image/${mime};base64,${encodeBytesBase64(bytes)}`;
}

async function extractTreeBlocks(
  container: OpenXmlNode,
  archive: JSZip,
  targets: ReadonlyMap<string, string>,
  budget: { mediaChars: number; truncated: boolean },
  blocks: PptxSlideBlock[],
): Promise<void> {
  for (const child of container.children) {
    if (child.local === "sp") {
      blocks.push(...extractShapeBlocks(child));
    } else if (child.local === "grpSp") {
      await extractTreeBlocks(child, archive, targets, budget, blocks);
    } else if (child.local === "graphicFrame") {
      for (const tbl of findAll(child, "tbl")) {
        const block = extractTableBlock(tbl);
        if (block) {
          if (block.truncated) budget.truncated = true;
          blocks.push(block);
        }
      }
    } else if (child.local === "pic") {
      const blip = findFirst(child, "blip");
      const embedId = blip?.attrs.embed ?? blip?.attrs["r:embed"] ?? "";
      const path = targets.get(embedId);
      if (path) {
        const src = await readSlideImage(archive, path, budget);
        if (src) {
          const cNvPr = findFirst(child, "cNvPr");
          const alt = cNvPr?.attrs.descr || cNvPr?.attrs.name || "";
          blocks.push({ kind: "image", src, alt });
        }
      }
    }
  }
}

async function extractNotesText(
  archive: JSZip,
  notesPath: string | undefined,
): Promise<string | undefined> {
  if (!notesPath) return undefined;
  const notesXml = await archive.file(notesPath)?.async("string");
  if (!notesXml) return undefined;
  const tree = parseOpenXmlTree(notesXml);
  const lines: string[] = [];
  for (const shape of findAll(tree, "sp")) {
    const phType = findFirst(shape, "ph")?.attrs.type ?? "";
    if (NOTES_PLACEHOLDER_TYPES.has(phType)) continue;
    const txBody = shape.children.find((child) => child.local === "txBody");
    if (!txBody) continue;
    for (const p of txBody.children) {
      if (p.local !== "p") continue;
      const text = paragraphText(p).trim();
      if (text) lines.push(text);
    }
  }
  const joined = lines.join("\n").trim();
  return joined || undefined;
}

/**
 * Extracts slide cards, tables, embedded images, and speaker notes from a pre-validated PPTX
 * archive for offline rendering without requiring LibreOffice.
 */
export async function openPptxPreview(archive: JSZip): Promise<{
  readonly type: "pptx";
  readonly width: number;
  readonly height: number;
  readonly slides: PptxSlide[];
  readonly truncated: boolean;
}> {
  const presentationXml = await archive.file("ppt/presentation.xml")?.async("string");
  if (!presentationXml) throw new PreviewError({ code: "office-not-open-xml" });
  const presentationTree = parseOpenXmlTree(presentationXml);

  const sldSz = findFirst(presentationTree, "sldSz");
  const rawWidth = Number(sldSz?.attrs.cx ?? 0);
  const rawHeight = Number(sldSz?.attrs.cy ?? 0);
  const width =
    rawWidth > 0
      ? Math.max(320, Math.min(1920, Math.round(rawWidth / EMU_PER_PIXEL)))
      : DEFAULT_SLIDE_WIDTH;
  const height =
    rawHeight > 0
      ? Math.max(240, Math.min(1440, Math.round(rawHeight / EMU_PER_PIXEL)))
      : DEFAULT_SLIDE_HEIGHT;

  const relsXml = await archive.file("ppt/_rels/presentation.xml.rels")?.async("string");
  const slideTargets = new Map<string, string>();
  if (relsXml) {
    const relsTree = parseOpenXmlTree(relsXml);
    for (const rel of findAll(relsTree, "Relationship")) {
      if (rel.attrs.TargetMode?.toLowerCase() === "external") continue;
      const resolved = resolveOpenXmlTarget("ppt/presentation.xml", rel.attrs.Target ?? "");
      if (rel.attrs.Id && resolved) slideTargets.set(rel.attrs.Id, resolved);
    }
  }

  const sldIds = findAll(presentationTree, "sldId");
  const budget = { mediaChars: 0, truncated: sldIds.length > MAX_SLIDES };
  const slides: PptxSlide[] = [];

  for (const sldId of sldIds.slice(0, MAX_SLIDES)) {
    const rId = sldId.attrs["r:id"] ?? sldId.attrs.id ?? "";
    const slidePath = slideTargets.get(rId);
    if (!slidePath) continue;
    const slideXml = await archive.file(slidePath)?.async("string");
    if (!slideXml) continue;

    const slideTree = parseOpenXmlTree(slideXml);
    const sldNode = findFirst(slideTree, "sld");
    const showAttr = sldNode?.attrs.show;
    const hidden = showAttr === "0" || showAttr === "false";

    const { targets, notesPath } = await resolveSlideRelationships(archive, slidePath);
    const blocks: PptxSlideBlock[] = [];
    const spTree = findFirst(slideTree, "spTree");
    if (spTree) {
      await extractTreeBlocks(spTree, archive, targets, budget, blocks);
    }
    const notes = await extractNotesText(archive, notesPath);

    slides.push({
      index: slides.length,
      hidden,
      blocks,
      notes,
    });
  }

  if (slides.length === 0) throw new PreviewError({ code: "office-not-open-xml" });

  return {
    type: "pptx",
    width,
    height,
    slides,
    truncated: budget.truncated,
  };
}
