import { PREVIEW_PAGE_ROWS } from "~/domains/files/preview-core/source/largeTextProtocol";
import { PreviewError, previewFailure } from "~/domains/files/preview-core/state/previewFailure";
import { boundedArchive } from "./officeArchive";
import type { OfficeWorkerRequest, OfficeWorkerResult } from "./officePreviewProtocol";

let workbook: string[][][] = [];

function reply(result: OfficeWorkerResult) {
  self.postMessage(result, { transfer: [] });
}

async function handle(input: OfficeWorkerRequest) {
  if (input.type === "sheet-page") {
    const rows = workbook[input.sheet];
    if (!rows) throw new PreviewError({ code: "sheet-unavailable" });
    reply({
      type: "sheet-page",
      sheet: input.sheet,
      index: input.index,
      rows: rows.slice(input.index * PREVIEW_PAGE_ROWS, (input.index + 1) * PREVIEW_PAGE_ROWS),
    });
    return;
  }

  if (input.kind === "ipynb" || input.kind === "rtf") {
    const { openNotebook, openRtf } = await import("./extendedDocumentPreview");
    reply(input.kind === "ipynb" ? openNotebook(input.bytes) : openRtf(input.bytes));
    return;
  }

  const { archive, truncated } = await boundedArchive(input);

  if (input.kind === "docx") {
    const { openDocxPreview } = await import("./openxml/docxPreview");
    reply(await openDocxPreview(archive, truncated));
    return;
  }

  if (input.kind === "xlsx") {
    const { openXlsxPreview } = await import("./openxml/xlsxPreview");
    const sheets = await openXlsxPreview(archive);
    workbook = sheets.map((sheet) => sheet.rows);
    reply({
      type: "xlsx",
      sheets: sheets.map((sheet) => ({
        name: sheet.name,
        rows: sheet.rows.slice(0, PREVIEW_PAGE_ROWS),
        truncated: sheet.truncated,
        rowCount: sheet.rowCount,
        columns: sheet.columns,
      })),
    });
    return;
  }

  if (input.kind === "pptx") {
    const { openPptxPreview } = await import("./openxml/pptxPreview");
    reply(await openPptxPreview(archive));
    return;
  }

  const { openDocument, openEpub } = await import("./extendedDocumentPreview");
  const result =
    input.kind === "epub" ? await openEpub(archive) : await openDocument(archive, input.kind);
  if (result.type === "ods") {
    workbook = result.sheets.map((sheet) => sheet.rows);
    reply({
      ...result,
      sheets: result.sheets.map((sheet) => ({
        ...sheet,
        rows: sheet.rows.slice(0, PREVIEW_PAGE_ROWS),
      })),
    });
  } else {
    reply(result);
  }
}

self.addEventListener("message", (event: MessageEvent<OfficeWorkerRequest>) => {
  void handle(event.data).catch((cause: unknown) =>
    reply({ type: "error", ...previewFailure(cause, "parse-failed") }),
  );
});
