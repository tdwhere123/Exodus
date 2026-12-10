import { checkZipDirectory } from "@exodus/client-runtime/workspace/files/zip";
import JSZip from "jszip";
import { PreviewError } from "../state/previewFailure";
import { OFFICE_PREVIEW_MAX_BYTES, type OfficeWorkerRequest } from "./officePreviewProtocol";
import { isSafeBitmapImageBytes } from "./openxml/officeImage";
import { officeXml, resolveOpenXmlTarget, validateOpenXml } from "./openxml/officeXml";

const MAX_ARCHIVE_ENTRIES = 2048;
const MAX_XLSX_EXPANDED_BYTES = 128 * 1024 * 1024;
const MAX_XLSX_ENTRY_BYTES = 64 * 1024 * 1024;
const MAX_XML_PART_BYTES = 8 * 1024 * 1024;
const MAX_MEDIA_ENTRY_BYTES = 16 * 1024 * 1024;
const MAX_DOCX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_EXPANDED_RATIO = 200;
const RATIO_GRACE_BYTES = 8 * 1024 * 1024;

const SKIPPED_DOCX_BINARY_PATTERN =
  /(?:^|\/)(?:fonts?|embeddings|activeX|customXml)\/|vbaProject\.bin$|\.(?:ttf|otf|odttf|woff2?|bin|ole)$/i;
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp"]);

function isOpenXmlKind(
  kind: Extract<OfficeWorkerRequest, { type: "open" }>["kind"],
): kind is "docx" | "xlsx" | "pptx" {
  return kind === "docx" || kind === "xlsx" || kind === "pptx";
}

function readBoundedEntry(
  entry: JSZip.JSZipObject,
  state: { total: number },
  limits: {
    readonly maxTotal: number;
    readonly maxRatioBytes: number;
    readonly maxEntry: number;
  },
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  return new Promise<Uint8Array>((resolve, reject) => {
    // JSZip exposes this streaming API at runtime but omits it from its types.
    const stream = (
      entry as JSZip.JSZipObject & {
        internalStream(type: "uint8array"): JSZip.JSZipStreamHelper<Uint8Array>;
      }
    ).internalStream("uint8array");
    stream
      .on("data", (chunk: Uint8Array) => {
        state.total += chunk.length;
        length += chunk.length;
        if (
          state.total > limits.maxTotal ||
          state.total > limits.maxRatioBytes ||
          length > limits.maxEntry
        ) {
          stream.pause();
          reject(new PreviewError({ code: "office-too-large-expanded" }));
          return;
        }
        chunks.push(chunk);
      })
      .on("error", reject)
      .on("end", () => {
        const content = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) {
          content.set(chunk, offset);
          offset += chunk.length;
        }
        resolve(content);
      })
      .resume();
  });
}

function findDocxRootPart(relsXml: string | undefined): string {
  if (!relsXml) return "word/document.xml";
  const match =
    /<(?:\w+:)?Relationship\b[^>]*\bType=["'][^"']*\/officeDocument["'][^>]*\bTarget=["']([^"']+)["']|<(?:\w+:)?Relationship\b[^>]*\bTarget=["']([^"']+)["'][^>]*\bType=["'][^"']*\/officeDocument["']/i.exec(
      relsXml,
    );
  const target = match?.[1] ?? match?.[2];
  if (!target) return "word/document.xml";
  // Package relationships in `_rels/.rels` resolve against the archive root, not `_rels/`.
  return resolveOpenXmlTarget("", target) ?? "word/document.xml";
}

// Stream and validate every archive entry before passing it to an OpenXML or ODF/EPUB reader.
// A tiny compressed archive must not expand into an unbounded allocation or trigger XXE.
export async function boundedArchive(input: Extract<OfficeWorkerRequest, { type: "open" }>) {
  const { bytes, kind } = input;
  const spreadsheet = kind === "xlsx";
  const openXml = isOpenXmlKind(kind);
  if (bytes.byteLength > OFFICE_PREVIEW_MAX_BYTES) {
    throw new PreviewError({ code: "file-too-large" });
  }
  checkZipDirectory(bytes, MAX_ARCHIVE_ENTRIES);
  const source = await JSZip.loadAsync(bytes).catch(() => {
    throw new PreviewError({ code: "office-invalid" });
  });
  const allEntries = Object.values(source.files);
  if (allEntries.length > MAX_ARCHIVE_ENTRIES) {
    throw new PreviewError({ code: "office-too-many-entries" });
  }
  const entries = allEntries.filter((entry) => !entry.dir);
  if (
    openXml &&
    entries.some(
      (entry) =>
        entry.name.includes("\\") ||
        entry.name.startsWith("/") ||
        entry.name.split("/").includes(".."),
    )
  ) {
    throw new PreviewError({
      code: kind === "docx" ? "word-limited-archive-paths" : "office-invalid",
    });
  }

  const archive = new JSZip();
  const state = { total: 0 };
  const maxTotal = spreadsheet ? MAX_XLSX_EXPANDED_BYTES : OFFICE_PREVIEW_MAX_BYTES;
  const maxRatioBytes = Math.max(bytes.byteLength * MAX_EXPANDED_RATIO, RATIO_GRACE_BYTES);
  let truncated = false;

  for (const entry of entries) {
    const isXmlPart = /\.(?:xml|rels)$/i.test(entry.name);
    const maxEntry = spreadsheet
      ? MAX_XLSX_ENTRY_BYTES
      : isXmlPart
        ? MAX_XML_PART_BYTES
        : MAX_MEDIA_ENTRY_BYTES;
    const content = await readBoundedEntry(entry, state, { maxTotal, maxRatioBytes, maxEntry });

    if (kind === "docx" && !isXmlPart && SKIPPED_DOCX_BINARY_PATTERN.test(entry.name)) {
      continue;
    }

    if (isXmlPart) {
      const xml = officeXml(content);
      if (openXml) {
        // Large spreadsheets can have up to 2M cells (~8M tags); sheet-level cell/row caps enforce bounds.
        const maxNodes =
          kind === "xlsx" && entry.name.startsWith("xl/worksheets/") ? 10_000_000 : undefined;
        validateOpenXml(xml, undefined, maxNodes);
      }
      archive.file(entry.name, xml);
      continue;
    }

    if (kind === "docx") {
      const ext = entry.name.split(".").at(-1)?.toLowerCase() ?? "";
      if (
        IMAGE_EXTENSIONS.has(ext) &&
        (content.byteLength > MAX_DOCX_IMAGE_BYTES || !isSafeBitmapImageBytes(content))
      ) {
        truncated = true;
        continue;
      }
    }

    archive.file(entry.name, content);
  }

  if (openXml) {
    const root =
      kind === "docx"
        ? findDocxRootPart(await archive.file("_rels/.rels")?.async("string"))
        : kind === "xlsx"
          ? "xl/workbook.xml"
          : "ppt/presentation.xml";
    if (!archive.file(root)) throw new PreviewError({ code: "office-not-open-xml" });
  }

  return { archive, truncated };
}
