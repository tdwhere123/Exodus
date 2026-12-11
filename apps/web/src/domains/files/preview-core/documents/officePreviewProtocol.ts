import type { OfficePreviewKind } from "@exodus/shared/filePreview";
import type { PreviewFailure } from "~/domains/files/preview-core/state/previewFailure";

export const OFFICE_PREVIEW_MAX_BYTES = 50 * 1024 * 1024;
export const OFFICE_PREVIEW_MAX_ROWS = 250_000;
export const OFFICE_PREVIEW_MAX_COLUMNS = 1024;

export type WorkbookSheetSummary = {
  readonly name: string | undefined;
  readonly rows: readonly (readonly string[])[];
  readonly truncated: boolean;
  readonly rowCount: number;
  readonly columns: number;
};

export type PptxSlideBlock =
  | {
      readonly kind: "title" | "subtitle" | "paragraph";
      readonly text: string;
    }
  | {
      readonly kind: "list";
      readonly items: readonly string[];
    }
  | {
      readonly kind: "table";
      readonly rows: readonly (readonly string[])[];
      readonly truncated: boolean;
    }
  | {
      readonly kind: "image";
      readonly src: string;
      readonly alt: string;
    };

export type PptxSlide = {
  readonly index: number;
  readonly hidden: boolean;
  readonly blocks: readonly PptxSlideBlock[];
  readonly notes: string | undefined;
};

export type OfficeWorkerRequest =
  | { readonly type: "open"; readonly kind: OfficePreviewKind; readonly bytes: ArrayBuffer }
  | { readonly type: "sheet-page"; readonly sheet: number; readonly index: number };

export type NotebookCell = {
  readonly kind: "markdown" | "code" | "raw";
  readonly source: string;
  readonly outputs: { readonly kind: "text" | "image" | "html"; readonly text: string }[];
};

export type OfficeWorkerResult =
  | {
      readonly type: "document";
      readonly navigation: "page" | "slide" | "chapter";
      readonly pages: { title: string | undefined; html: string }[];
    }
  | { readonly type: "notebook"; readonly language: string; readonly cells: NotebookCell[] }
  | ({ readonly type: "error" } & PreviewFailure)
  | {
      readonly type: "docx";
      readonly html: string;
      readonly truncated: boolean;
    }
  | {
      readonly type: "xlsx";
      readonly sheets: readonly WorkbookSheetSummary[];
    }
  | {
      readonly type: "pptx";
      readonly width: number;
      readonly height: number;
      readonly slides: readonly PptxSlide[];
      readonly truncated: boolean;
    }
  | {
      readonly type: "ods";
      readonly sheets: {
        name: string | undefined;
        rows: string[][];
        truncated: boolean;
        rowCount: number;
        columns: number;
      }[];
    }
  | {
      readonly type: "sheet-page";
      readonly sheet: number;
      readonly index: number;
      readonly rows: string[][];
    };
