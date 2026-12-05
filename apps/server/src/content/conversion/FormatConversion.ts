import {
  FORMAT_CONVERSION_TOOL_NAME,
  FormatConversionError,
  type ConversionFormat,
  type ConverterProbeResult,
  type FormatConversionRequest,
  type FormatConversionResult,
} from "@exodus/contracts/content";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { PhysicalResourceAdmission } from "../../host/admission/resourceAdmission.ts";
import { extractPdfText, extractWithDocumentWorker } from "./documents.ts";
import {
  printHtmlToPdf,
  probeExternalTools,
  runFfmpeg,
  runLibreOffice,
  runPandoc,
  unsupportedTool,
} from "./externalTools.ts";
import { resolveGrantedPath } from "./pathAccess.ts";
import { rowsToXlsx, xlsxToRows, assertTableBounds } from "./spreadsheet.ts";
import {
  csvToJson,
  formatCsv,
  jsonToRows,
  markdownToHtml,
  parseCsv,
  textBetween,
} from "./textFormats.ts";

const TEXT_LIMIT = 4 * 1024 * 1024;
const DOCUMENT_LIMIT = 16 * 1024 * 1024;
const MEDIA_LIMIT = 32 * 1024 * 1024;
const INLINE_LIMIT = 1024 * 1024;
const MAX_ROWS = 20_000;
const MAX_COLUMNS = 128;

const TEXT_FORMATS = new Set<ConversionFormat>(["markdown", "html", "text"]);
const SHEET_FORMATS = new Set<ConversionFormat>(["csv", "json", "xlsx"]);
const WORKER_FORMATS = new Set<ConversionFormat>(["docx", "odt", "epub"]);
const MEDIA_FORMATS = new Set<ConversionFormat>(["mp3", "wav", "ogg", "flac", "m4a", "mp4", "webm"]);
const OFFICE_FORMATS = new Set<ConversionFormat>(["doc", "xls", "ppt", "ods", "odp"]);
const PANDOC_FORMATS = new Set<ConversionFormat>([
  "markdown",
  "html",
  "text",
  "docx",
  "odt",
  "epub",
  "rst",
  "latex",
  "pdf",
]);

type Engine = FormatConversionResult["engine"];

let heavy: Semaphore.Semaphore | undefined;

const isFormatConversionError = Schema.is(FormatConversionError);

const heavySlot = Effect.fn("FormatConversion.heavySlot")(function* <A, E, R>(
  effect: Effect.Effect<A, E, R>,
) {
    const admission = yield* Effect.serviceOption(PhysicalResourceAdmission);
    if (Option.isSome(admission)) {
      const snapshot = yield* SubscriptionRef.get(admission.value.snapshot);
      if (snapshot.availableBytes === 0) {
        return yield* new FormatConversionError({
          code: "ADMISSION_DENIED",
          detail: "Host resource admission has no room for a heavy conversion.",
        });
      }
    }
    if (heavy === undefined) heavy = yield* Semaphore.make(1);
    return yield* heavy.withPermits(1)(effect);
  });

const readBounded = (filePath: string, limit: number) =>
  Effect.tryPromise({
    try: async () => {
      const { readFile, stat } = await import("node:fs/promises");
      const info = await stat(filePath);
      if (info.size > limit) {
        throw new FormatConversionError({
          code: "TOO_LARGE",
          detail: `The source is larger than ${limit} bytes.`,
        });
      }
      return readFile(filePath);
    },
    catch: (cause) =>
      isFormatConversionError(cause)
        ? cause
        : new FormatConversionError({
            code: "CONVERSION_FAILED",
            detail: "The source file could not be read.",
          }),
  });

const route = (from: ConversionFormat, to: ConversionFormat): Engine | undefined => {
  if (from === to) return "builtin";
  if (TEXT_FORMATS.has(from) && TEXT_FORMATS.has(to)) return "builtin";
  if ((from === "markdown" || from === "html") && to === "pdf") return "chrome";
  if (SHEET_FORMATS.has(from) && SHEET_FORMATS.has(to)) return "builtin";
  if (WORKER_FORMATS.has(from) && (to === "markdown" || to === "text")) return "document-worker";
  if (from === "pdf" && (to === "markdown" || to === "text")) return "pdf-text";
  if (MEDIA_FORMATS.has(from) && MEDIA_FORMATS.has(to)) return "ffmpeg";
  if (OFFICE_FORMATS.has(from)) return "libreoffice";
  if (
    PANDOC_FORMATS.has(from) &&
    PANDOC_FORMATS.has(to) &&
    (from === "rst" ||
      from === "latex" ||
      to === "rst" ||
      to === "latex" ||
      to === "docx" ||
      to === "odt" ||
      to === "epub" ||
      (WORKER_FORMATS.has(from) && (to === "pdf" || to === "html")))
  ) {
    return "pandoc";
  }
  return undefined;
};

const pandocName = (format: ConversionFormat) => {
  if (format === "text") return "plain";
  if (format === "markdown") return "markdown";
  return format;
};

const sheetRows = (from: ConversionFormat, bytes: Buffer) => {
  if (from === "csv") return parseCsv(bytes.toString("utf8"));
  if (from === "json") return jsonToRows(bytes.toString("utf8"));
  return xlsxToRows(bytes);
};

const encodeSheet = async (to: ConversionFormat, rows: ReadonlyArray<ReadonlyArray<string>>) => {
  assertTableBounds(rows, { maxRows: MAX_ROWS, maxColumns: MAX_COLUMNS });
  if (to === "csv") return Buffer.from(formatCsv(rows));
  if (to === "json") return Buffer.from(csvToJson(formatCsv(rows)));
  return rowsToXlsx(rows);
};

const convertBytes = Effect.fn("FormatConversion.convertBytes")(function* (input: {
  readonly from: ConversionFormat;
  readonly to: ConversionFormat;
  readonly sourcePath: string;
  readonly bytes: Buffer;
}) {
  const engine = route(input.from, input.to);
  if (engine === undefined) {
    return yield* new FormatConversionError({
      code: "UNSUPPORTED_FORMAT",
      detail: `Conversion from ${input.from} to ${input.to} is not available.`,
    });
  }
  if (input.from === input.to) return { engine: "builtin" as const, body: input.bytes };
  if (engine === "builtin" && TEXT_FORMATS.has(input.from) && TEXT_FORMATS.has(input.to)) {
    const text = textBetween(
      input.from as "markdown" | "html" | "text",
      input.to as "markdown" | "html" | "text",
      input.bytes.toString("utf8"),
    );
    return { engine, body: Buffer.from(text) };
  }
  if (engine === "builtin" && SHEET_FORMATS.has(input.from)) {
    const rows = yield* Effect.tryPromise({
      try: () => Promise.resolve(sheetRows(input.from, input.bytes)),
      catch: () =>
        new FormatConversionError({
          code: "CONVERSION_FAILED",
          detail: "The table could not be read.",
        }),
    });
    const body = yield* Effect.tryPromise({
      try: () => encodeSheet(input.to, rows),
      catch: (cause) =>
        new FormatConversionError({
          code: cause instanceof Error && /too many/.test(cause.message) ? "TOO_LARGE" : "CONVERSION_FAILED",
          detail: cause instanceof Error ? cause.message : "The table could not be written.",
        }),
    });
    return { engine, body };
  }
  if (engine === "chrome") {
    return yield* heavySlot(
      Effect.gen(function* () {
        const tools = yield* probeExternalTools();
        if (tools.chrome === undefined) return yield* unsupportedTool("chrome");
        const html =
          input.from === "html" ? input.bytes.toString("utf8") : markdownToHtml(input.bytes.toString("utf8"));
        const body = yield* printHtmlToPdf(tools.chrome, `<!doctype html><meta charset="utf-8"><body>${html}</body>`);
        return { engine, body };
      }),
    );
  }
  if (engine === "document-worker") {
    return yield* heavySlot(
      Effect.gen(function* () {
        const text = yield* extractWithDocumentWorker(
          input.sourcePath,
          input.from as "docx" | "odt" | "epub",
        );
        const body =
          input.to === "markdown" ? text : text.replaceAll(/[#*`]/g, "");
        return { engine, body: Buffer.from(body) };
      }),
    );
  }
  if (engine === "pdf-text") {
    const text = extractPdfText(input.bytes);
    if (text.length === 0) {
      const tools = yield* probeExternalTools();
      if (tools.libreoffice === undefined) return yield* unsupportedTool("pdf-text");
      const converted = yield* heavySlot(runLibreOffice(tools.libreoffice, input.sourcePath, "txt"));
      const extracted = converted.toString("utf8").trim();
      if (extracted.length === 0) return yield* unsupportedTool("pdf-text");
      return {
        engine: "libreoffice" as const,
        body: Buffer.from(input.to === "markdown" ? extracted : extracted),
      };
    }
    return { engine, body: Buffer.from(input.to === "markdown" ? text : text) };
  }
  if (engine === "ffmpeg") {
    return yield* heavySlot(
      Effect.gen(function* () {
        const tools = yield* probeExternalTools();
        if (tools.ffmpeg === undefined) return yield* unsupportedTool("ffmpeg");
        const body = yield* runFfmpeg(tools.ffmpeg, input.sourcePath, input.to);
        return { engine, body };
      }),
    );
  }
  if (engine === "libreoffice") {
    return yield* heavySlot(
      Effect.gen(function* () {
        const tools = yield* probeExternalTools();
        if (tools.libreoffice === undefined) return yield* unsupportedTool("libreoffice");
        const extension = input.to === "text" || input.to === "markdown" ? "txt" : input.to;
        const body = yield* runLibreOffice(tools.libreoffice, input.sourcePath, extension);
        return { engine, body };
      }),
    );
  }
  if (engine === "pandoc") {
    return yield* heavySlot(
      Effect.gen(function* () {
        const tools = yield* probeExternalTools();
        if (tools.pandoc === undefined) return yield* unsupportedTool("pandoc");
        const body = yield* runPandoc(
          tools.pandoc,
          input.sourcePath,
          pandocName(input.from),
          pandocName(input.to),
        );
        return { engine, body };
      }),
    );
  }
  return yield* new FormatConversionError({
    code: "UNSUPPORTED_FORMAT",
    detail: `Conversion from ${input.from} to ${input.to} is not available.`,
  });
});

const limitFor = (format: ConversionFormat) => {
  if (MEDIA_FORMATS.has(format)) return MEDIA_LIMIT;
  if (WORKER_FORMATS.has(format) || OFFICE_FORMATS.has(format) || format === "pdf") return DOCUMENT_LIMIT;
  return TEXT_LIMIT;
};

export const probeConverters = Effect.fn("FormatConversion.probeConverters")(function* (): Effect.fn.Return<
  ConverterProbeResult,
  FormatConversionError
> {
  const tools = yield* probeExternalTools();
  return {
    tools: [
      { tool: "pandoc" as const, available: tools.pandoc !== undefined },
      { tool: "ffmpeg" as const, available: tools.ffmpeg !== undefined },
      { tool: "libreoffice" as const, available: tools.libreoffice !== undefined },
      { tool: "chrome" as const, available: tools.chrome !== undefined },
    ],
  };
});

export const convertFormat = Effect.fn("FormatConversion.convert")(function* (
  input: FormatConversionRequest & { readonly homeDir: string },
) {
  const sourcePath = yield* Effect.tryPromise({
    try: () =>
      resolveGrantedPath({
        workspaceRoot: input.workspaceRoot,
        relativePath: input.sourceRelativePath,
        homeDir: input.homeDir,
        mustExist: true,
      }),
    catch: (cause) =>
      isFormatConversionError(cause)
        ? cause
        : new FormatConversionError({ code: "PATH_DENIED", detail: "The source path is not granted." }),
  });
  const bytes = yield* readBounded(sourcePath, limitFor(input.from));
  const converted = yield* convertBytes({
    from: input.from,
    to: input.to,
    sourcePath,
    bytes,
  });
  const inlineText =
    input.inline !== false &&
    (TEXT_FORMATS.has(input.to) || input.to === "csv" || input.to === "json") &&
    converted.body.length <= INLINE_LIMIT
      ? converted.body.toString("utf8")
      : undefined;
  let outputRelativePath = input.outputRelativePath;
  if (outputRelativePath !== undefined) {
    const outputPath = yield* Effect.tryPromise({
      try: () =>
        resolveGrantedPath({
          workspaceRoot: input.workspaceRoot,
          relativePath: outputRelativePath!,
          homeDir: input.homeDir,
          mustExist: false,
        }),
      catch: (cause) =>
        isFormatConversionError(cause)
          ? cause
          : new FormatConversionError({ code: "PATH_DENIED", detail: "The output path is not granted." }),
    });
    yield* Effect.tryPromise({
      try: async () => {
        const { writeFile } = await import("node:fs/promises");
        await writeFile(outputPath, converted.body);
      },
      catch: () =>
        new FormatConversionError({
          code: "CONVERSION_FAILED",
          detail: "The converted file could not be written.",
        }),
    });
  } else if (inlineText === undefined) {
    return yield* new FormatConversionError({
      code: "CONVERSION_FAILED",
      detail: "This conversion needs an output path inside the granted workspace.",
    });
  }
  const result: FormatConversionResult = {
    from: input.from,
    to: input.to,
    engine: converted.engine,
    bytes: converted.body.length,
    ...(outputRelativePath === undefined ? {} : { outputRelativePath }),
    ...(inlineText === undefined ? {} : { inlineText }),
  };
  return result;
});

export { FORMAT_CONVERSION_TOOL_NAME };

/**
 * NOT_VERIFIED: the full LibreOffice and ffmpeg format matrix, and multi-gigabyte media.
 * Missing pandoc, ffmpeg, LibreOffice, or Chrome returns UNSUPPORTED_IN_ENV.
 */
export const CONVERSION_TARGET_ENVIRONMENT_NOT_VERIFIED = [
  "libreoffice full format matrix",
  "ffmpeg full format matrix",
  "multi-gigabyte media conversion",
] as const;
