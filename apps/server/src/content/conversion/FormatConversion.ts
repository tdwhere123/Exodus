// @effect-diagnostics nodeBuiltinImport:off -- protection checks join the authorized root and do not open it.
import * as NodePath from "node:path";

import {
  FormatConversionError,
  type ConversionFormat,
  type ConverterProbeResult,
  type FormatConversionRequest,
  type FormatConversionResult,
} from "@exodus/contracts/content";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { PhysicalResourceAdmission } from "../../host/admission/resourceAdmission.ts";
import {
  reserveHeavyOperation,
  ResourceReservationError,
} from "../../host/admission/resourceReservation.ts";
import { extractPdfText, extractWithDocumentWorker } from "./documents.ts";
import {
  printHtmlToPdf,
  probeExternalTools,
  runFfmpeg,
  runLibreOffice,
  runPandoc,
  unsupportedTool,
} from "./externalTools.ts";
import { makeProtectedPathPolicy } from "../../platform/filesystem/protectedPath.ts";
import { matchAuthorizedRoot } from "./pathAccess.ts";
import { rowsToXlsx, readXlsxWorkbook, assertTableBounds } from "./spreadsheet.ts";
import {
  formatCsv,
  jsonToRows,
  markdownToHtml,
  parseCsv,
  rowsToJson,
  textBetween,
  type TableCell,
} from "./textFormats.ts";

const { protectionReason } = makeProtectedPathPolicy(NodePath);

const TEXT_LIMIT = 4 * 1024 * 1024;
const DOCUMENT_LIMIT = 16 * 1024 * 1024;
const MEDIA_LIMIT = 32 * 1024 * 1024;
const INLINE_LIMIT = 1024 * 1024;
const MAX_ROWS = 20_000;
const MAX_COLUMNS = 128;

const TEXT_FORMATS = new Set<ConversionFormat>(["markdown", "html", "text"]);
const SHEET_FORMATS = new Set<ConversionFormat>(["csv", "json", "xlsx"]);
const WORKER_FORMATS = new Set<ConversionFormat>(["docx", "odt", "epub"]);
const MEDIA_FORMATS = new Set<ConversionFormat>([
  "mp3",
  "wav",
  "ogg",
  "flac",
  "m4a",
  "mp4",
  "webm",
]);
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

const heavy = Semaphore.makeUnsafe(1);

const isFormatConversionError = Schema.is(FormatConversionError);
const isReservationError = Schema.is(ResourceReservationError);

export const heavySlot = Effect.fn("FormatConversion.heavySlot")(function* <A, E, R>(
  effect: Effect.Effect<A, E, R>,
) {
  return yield* heavy.withPermits(1)(
    Effect.scoped(
      Effect.gen(function* () {
        const admission = yield* Effect.serviceOption(PhysicalResourceAdmission);
        if (Option.isNone(admission))
          return yield* new FormatConversionError({
            code: "ADMISSION_DENIED",
            detail: "Host resource admission is unavailable for heavy conversion.",
          });
        const reservation = yield* reserveHeavyOperation(admission.value, {
          cwd: "",
          runId: "native:format-conversion",
        });
        return yield* reservation.supervise(effect);
      }),
    ).pipe(
      Effect.mapError((cause) =>
        isReservationError(cause)
          ? new FormatConversionError({
              code: "ADMISSION_DENIED",
              detail: `Host resource admission refused heavy conversion (${cause.reason}).`,
            })
          : cause,
      ),
    ),
  );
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

const sheetRows = async (from: ConversionFormat, bytes: Buffer, sheetName?: string | undefined) => {
  const losses: string[] = [];
  if (from === "csv") {
    return {
      rows: parseCsv(bytes.toString("utf8"), { maxRows: MAX_ROWS, maxColumns: MAX_COLUMNS }),
      losses,
      sheets: [] as string[],
    };
  }
  if (from === "json")
    return {
      rows: jsonToRows(bytes.toString("utf8"), losses, {
        maxRows: MAX_ROWS,
        maxColumns: MAX_COLUMNS,
      }),
      losses,
      sheets: [] as string[],
    };
  const workbook = await readXlsxWorkbook(bytes, { maxRows: MAX_ROWS, maxColumns: MAX_COLUMNS });
  const selected =
    sheetName === undefined && workbook.length === 1
      ? workbook[0]
      : workbook.find((sheet) => sheet.name === sheetName);
  const sheets = workbook.map((sheet) => sheet.name);
  if (!selected) {
    throw new FormatConversionError({
      code: "LOSS_CONFIRMATION_REQUIRED",
      detail: "Choose a worksheet. Other worksheets will not be exported.",
      sheets,
      losses: [],
    });
  }
  if (workbook.length > 1)
    losses.push(
      `Worksheets not exported: ${sheets.filter((name) => name !== selected.name).join(", ")}.`,
    );
  return { rows: selected.rows, losses: [...losses, ...selected.losses], sheets };
};

const encodeSheet = async (to: ConversionFormat, rows: ReadonlyArray<ReadonlyArray<TableCell>>) => {
  assertTableBounds(rows, { maxRows: MAX_ROWS, maxColumns: MAX_COLUMNS });
  if (to === "csv")
    return Buffer.from(
      formatCsv(rows.map((row) => row.map((cell) => (cell === null ? "" : String(cell))))),
    );
  if (to === "json") return Buffer.from(rowsToJson(rows));
  return rowsToXlsx(rows);
};

const withStagedSource = <A, E, R>(
  bytes: Buffer,
  extension: string,
  use: (filePath: string) => Effect.Effect<A, E, R>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const failure = () =>
        new FormatConversionError({
          code: "CONVERSION_FAILED",
          detail: "The source could not be staged.",
        });
      const directory = yield* fs
        .makeTempDirectoryScoped({ prefix: "exodus-convert-src-" })
        .pipe(Effect.mapError(failure));
      const filePath = NodePath.join(directory, `source.${extension}`);
      yield* fs.writeFile(filePath, bytes).pipe(Effect.mapError(failure));
      return yield* use(filePath);
    }),
  );

const convertPdfText = Effect.fn("FormatConversion.convertPdfText")(function* (bytes: Buffer) {
  const text = extractPdfText(bytes);
  if (text.length > 0) return { engine: "pdf-text" as const, body: Buffer.from(text) };

  const tools = yield* probeExternalTools();
  const libreOffice = tools.libreoffice;
  if (libreOffice === undefined) return yield* unsupportedTool("pdf-text");
  const converted = yield* heavySlot(
    withStagedSource(bytes, "pdf", (filePath) => runLibreOffice(libreOffice, filePath, "txt")),
  );
  const extracted = converted.toString("utf8").trim();
  if (extracted.length === 0) return yield* unsupportedTool("pdf-text");
  return { engine: "libreoffice" as const, body: Buffer.from(extracted) };
});

interface ConversionInput {
  readonly from: ConversionFormat;
  readonly to: ConversionFormat;
  readonly bytes: Buffer;
  readonly sheetName?: string | undefined;
  readonly acceptedLosses?: readonly string[] | undefined;
}
const convertSheet = Effect.fn("FormatConversion.convertSheet")(function* (input: ConversionInput) {
  const table = yield* Effect.tryPromise({
    try: () => sheetRows(input.from, input.bytes, input.sheetName),
    catch: (cause) =>
      isFormatConversionError(cause)
        ? cause
        : new FormatConversionError({
            code:
              cause instanceof Error && /too many/.test(cause.message)
                ? "TOO_LARGE"
                : "CONVERSION_FAILED",
            detail: cause instanceof Error ? cause.message : "The table could not be read.",
          }),
  });
  const { rows } = table;
  if (input.to === "json" && rows.length === 1 && rows[0]!.length > 0)
    table.losses.push("Column headers are lost when a table without records becomes a JSON array.");
  if (input.to === "csv" && rows.some((row) => row.some((cell) => typeof cell !== "string"))) {
    table.losses.push(
      "CSV cannot retain number, boolean, or null types; cells become text and null becomes empty text.",
    );
  }
  const losses = [...new Set(table.losses)];
  if (losses.some((loss) => !input.acceptedLosses?.includes(loss))) {
    return yield* new FormatConversionError({
      code: "LOSS_CONFIRMATION_REQUIRED",
      detail: "Review the conversion losses before exporting a copy. The original is kept.",
      losses,
      sheets: table.sheets,
    });
  }
  const body = yield* Effect.tryPromise({
    try: () => encodeSheet(input.to, rows),
    catch: (cause) =>
      new FormatConversionError({
        code:
          cause instanceof Error && /too many/.test(cause.message)
            ? "TOO_LARGE"
            : "CONVERSION_FAILED",
        detail: cause instanceof Error ? cause.message : "The table could not be written.",
      }),
  });
  return body;
});

export const convertBytes = Effect.fn("FormatConversion.convertBytes")(function* (
  input: ConversionInput,
) {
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
    return { engine, body: yield* convertSheet(input) };
  }
  if (engine === "chrome") {
    return yield* heavySlot(
      Effect.gen(function* () {
        const tools = yield* probeExternalTools();
        if (tools.chrome === undefined) return yield* unsupportedTool("chrome");
        const html =
          input.from === "html"
            ? input.bytes.toString("utf8")
            : markdownToHtml(input.bytes.toString("utf8"));
        const body = yield* printHtmlToPdf(
          tools.chrome,
          `<!doctype html><meta charset="utf-8"><body>${html}</body>`,
        );
        return { engine, body };
      }),
    );
  }
  if (engine === "document-worker") {
    return yield* heavySlot(
      Effect.gen(function* () {
        const text = yield* withStagedSource(input.bytes, input.from, (filePath) =>
          extractWithDocumentWorker(filePath, input.from as "docx" | "odt" | "epub"),
        );
        const body = input.to === "markdown" ? text : text.replaceAll(/[#*`]/g, "");
        return { engine, body: Buffer.from(body) };
      }),
    );
  }
  if (engine === "pdf-text") return yield* convertPdfText(input.bytes);
  if (engine === "ffmpeg") {
    return yield* heavySlot(
      Effect.gen(function* () {
        const tools = yield* probeExternalTools();
        const ffmpeg = tools.ffmpeg;
        if (ffmpeg === undefined) return yield* unsupportedTool("ffmpeg");
        const body = yield* withStagedSource(input.bytes, input.from, (filePath) =>
          runFfmpeg(ffmpeg, filePath, input.to),
        );
        return { engine, body };
      }),
    );
  }
  if (engine === "libreoffice") {
    return yield* heavySlot(
      Effect.gen(function* () {
        const tools = yield* probeExternalTools();
        const libreOffice = tools.libreoffice;
        if (libreOffice === undefined) return yield* unsupportedTool("libreoffice");
        const extension = input.to === "text" || input.to === "markdown" ? "txt" : input.to;
        const body = yield* withStagedSource(input.bytes, input.from, (filePath) =>
          runLibreOffice(libreOffice, filePath, extension),
        );
        return { engine, body };
      }),
    );
  }
  if (engine === "pandoc") {
    return yield* heavySlot(
      Effect.gen(function* () {
        const tools = yield* probeExternalTools();
        const pandoc = tools.pandoc;
        if (pandoc === undefined) return yield* unsupportedTool("pandoc");
        const body = yield* withStagedSource(input.bytes, input.from, (filePath) =>
          runPandoc(pandoc, filePath, pandocName(input.from), pandocName(input.to)),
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
  if (WORKER_FORMATS.has(format) || OFFICE_FORMATS.has(format) || format === "pdf")
    return DOCUMENT_LIMIT;
  return TEXT_LIMIT;
};

export const probeConverters = Effect.fn("FormatConversion.probeConverters")(function* () {
  const tools = yield* probeExternalTools();
  return {
    tools: [
      { tool: "pandoc" as const, available: tools.pandoc !== undefined },
      { tool: "ffmpeg" as const, available: tools.ffmpeg !== undefined },
      { tool: "libreoffice" as const, available: tools.libreoffice !== undefined },
      { tool: "chrome" as const, available: tools.chrome !== undefined },
    ],
  } satisfies ConverterProbeResult;
});

/** Read and write bytes. The handle does not expose a path conversion can open. */
export interface BoundedWorkspaceBytes {
  readonly read: (maxBytes: number) => Effect.Effect<Uint8Array, FormatConversionError>;
  readonly create: (body: Uint8Array) => Effect.Effect<void, FormatConversionError>;
}

const convertFormat = Effect.fn("FormatConversion.convert")(function* (input: {
  readonly sourceRelativePath: string;
  readonly outputRelativePath?: string | undefined;
  readonly from: FormatConversionRequest["from"];
  readonly to: FormatConversionRequest["to"];
  readonly inline?: boolean | undefined;
  readonly sheetName?: string | undefined;
  readonly acceptedLosses?: readonly string[] | undefined;
  readonly open: (
    relativePath: string,
  ) => Effect.Effect<BoundedWorkspaceBytes, FormatConversionError>;
}) {
  const source = yield* input.open(input.sourceRelativePath);
  const read = yield* source.read(limitFor(input.from));
  const bytes = Buffer.isBuffer(read) ? read : Buffer.from(read);
  const converted = yield* convertBytes({
    from: input.from,
    to: input.to,
    bytes,
    sheetName: input.sheetName,
    acceptedLosses: input.acceptedLosses,
  });
  const inlineText =
    input.inline !== false &&
    (TEXT_FORMATS.has(input.to) || input.to === "csv" || input.to === "json") &&
    converted.body.length <= INLINE_LIMIT
      ? converted.body.toString("utf8")
      : undefined;
  const outputRelativePath = input.outputRelativePath;
  if (outputRelativePath !== undefined) {
    const output = yield* input.open(outputRelativePath);
    yield* output.create(converted.body);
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

/** Match the claim to a recorded project, then read and write only through `open`. */
export const convertAuthorized = Effect.fn("FormatConversion.convertAuthorized")(function* (input: {
  readonly claimedRoot: string;
  readonly authorizedRoots: ReadonlyArray<string>;
  readonly homeDir: string;
  readonly sourceRelativePath: string;
  readonly outputRelativePath?: string | undefined;
  readonly from: FormatConversionRequest["from"];
  readonly to: FormatConversionRequest["to"];
  readonly inline?: boolean | undefined;
  readonly sheetName?: string | undefined;
  readonly acceptedLosses?: readonly string[] | undefined;
  readonly open: (
    workspaceRoot: string,
    relativePath: string,
  ) => Effect.Effect<BoundedWorkspaceBytes, FormatConversionError>;
}) {
  const workspaceRoot = yield* Effect.tryPromise({
    try: () =>
      matchAuthorizedRoot({
        claimedRoot: input.claimedRoot,
        authorizedRoots: input.authorizedRoots,
        homeDir: input.homeDir,
      }),
    catch: (cause) =>
      isFormatConversionError(cause)
        ? cause
        : new FormatConversionError({
            code: "PATH_DENIED",
            detail: "The workspace is not an authorized project.",
          }),
  });
  return yield* convertFormat({
    sourceRelativePath: input.sourceRelativePath,
    outputRelativePath: input.outputRelativePath,
    from: input.from,
    to: input.to,
    inline: input.inline,
    sheetName: input.sheetName,
    acceptedLosses: input.acceptedLosses,
    open: (relativePath) => {
      const reason = protectionReason(NodePath.resolve(workspaceRoot, relativePath), input.homeDir);
      if (reason !== undefined) {
        return Effect.fail(new FormatConversionError({ code: "PATH_DENIED", detail: reason }));
      }
      return input.open(workspaceRoot, relativePath);
    },
  });
});

/**
 * NOT_VERIFIED: the full LibreOffice and ffmpeg format matrix, and multi-gigabyte media.
 * Missing pandoc, ffmpeg, LibreOffice, or Chrome returns UNSUPPORTED_IN_ENV.
 */
