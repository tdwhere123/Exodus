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
import { isWithin, matchAuthorizedRoot, protectionReason } from "./pathAccess.ts";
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

const withStagedSource = <A, E, R>(
  bytes: Buffer,
  extension: string,
  use: (filePath: string) => Effect.Effect<A, E, R>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const staged = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: async () => {
            const { mkdtemp, writeFile } = await import("node:fs/promises");
            const { tmpdir } = await import("node:os");
            const { join } = await import("node:path");
            const directory = await mkdtemp(join(tmpdir(), "exodus-convert-src-"));
            const filePath = join(directory, `source.${extension}`);
            await writeFile(filePath, bytes);
            return { directory, filePath };
          },
          catch: () =>
            new FormatConversionError({
              code: "CONVERSION_FAILED",
              detail: "The source could not be staged.",
            }),
        }),
        (held) =>
          Effect.promise(async () => {
            const { rm } = await import("node:fs/promises");
            await rm(held.directory, { recursive: true, force: true });
          }),
      );
      return yield* use(staged.filePath);
    }),
  );

const convertBytes = Effect.fn("FormatConversion.convertBytes")(function* (input: {
  readonly from: ConversionFormat;
  readonly to: ConversionFormat;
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
        const text = yield* withStagedSource(input.bytes, input.from, (filePath) =>
          extractWithDocumentWorker(filePath, input.from as "docx" | "odt" | "epub"),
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
      const libreOffice = tools.libreoffice;
      if (libreOffice === undefined) return yield* unsupportedTool("pdf-text");
      const converted = yield* heavySlot(
        withStagedSource(input.bytes, "pdf", (filePath) =>
          runLibreOffice(libreOffice, filePath, "txt"),
        ),
      );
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

export interface ContainedWorkspaceFile {
  readonly realTargetPath: string;
  readonly realWorkspaceRoot: string;
}

const readContained = async (
  contained: ContainedWorkspaceFile,
  homeDir: string,
  limit: number,
) => {
  if (!isWithin(contained.realWorkspaceRoot, contained.realTargetPath)) {
    throw new FormatConversionError({
      code: "PATH_DENIED",
      detail: "The path escapes the granted workspace.",
    });
  }
  const reason = protectionReason(contained.realTargetPath, homeDir);
  if (reason !== undefined) throw new FormatConversionError({ code: "PATH_DENIED", detail: reason });
  const { lstat, readFile } = await import("node:fs/promises");
  const info = await lstat(contained.realTargetPath);
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new FormatConversionError({
      code: "PATH_DENIED",
      detail: "The source path is not a file in the authorized project.",
    });
  }
  if (info.size > limit) {
    throw new FormatConversionError({
      code: "TOO_LARGE",
      detail: `The source is larger than ${limit} bytes.`,
    });
  }
  return readFile(contained.realTargetPath);
};

const writeContained = async (contained: ContainedWorkspaceFile, homeDir: string, body: Buffer) => {
  if (!isWithin(contained.realWorkspaceRoot, contained.realTargetPath)) {
    throw new FormatConversionError({
      code: "PATH_DENIED",
      detail: "The path escapes the granted workspace.",
    });
  }
  const reason = protectionReason(contained.realTargetPath, homeDir);
  if (reason !== undefined) throw new FormatConversionError({ code: "PATH_DENIED", detail: reason });
  const { lstat, mkdir, writeFile } = await import("node:fs/promises");
  const { dirname } = await import("node:path");
  const existing = await lstat(contained.realTargetPath).catch((cause: NodeJS.ErrnoException) => {
    if (cause.code === "ENOENT") return undefined;
    throw cause;
  });
  if (existing?.isSymbolicLink() || (existing !== undefined && !existing.isFile())) {
    throw new FormatConversionError({
      code: "PATH_DENIED",
      detail: "The output path is not a file in the authorized project.",
    });
  }
  await mkdir(dirname(contained.realTargetPath), { recursive: true });
  await writeFile(contained.realTargetPath, body);
};

export const convertFormat = Effect.fn("FormatConversion.convert")(function* (input: {
  readonly sourceRelativePath: string;
  readonly outputRelativePath?: string | undefined;
  readonly from: FormatConversionRequest["from"];
  readonly to: FormatConversionRequest["to"];
  readonly inline?: boolean | undefined;
  readonly homeDir: string;
  readonly contain: (
    relativePath: string,
  ) => Effect.Effect<ContainedWorkspaceFile, FormatConversionError>;
}) {
  const containedSource = yield* input.contain(input.sourceRelativePath);
  const bytes = yield* Effect.tryPromise({
    try: () => readContained(containedSource, input.homeDir, limitFor(input.from)),
    catch: (cause) =>
      isFormatConversionError(cause)
        ? cause
        : new FormatConversionError({ code: "PATH_DENIED", detail: "The source path is not granted." }),
  });
  const converted = yield* convertBytes({
    from: input.from,
    to: input.to,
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
    const containedOutput = yield* input.contain(outputRelativePath);
    yield* Effect.tryPromise({
      try: () => writeContained(containedOutput, input.homeDir, converted.body),
      catch: (cause) =>
        isFormatConversionError(cause)
          ? cause
          : new FormatConversionError({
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

/** Match the claim to a recorded project, then read and write only through `contain`. */
export const convertAuthorized = Effect.fn("FormatConversion.convertAuthorized")(function* (input: {
  readonly claimedRoot: string;
  readonly authorizedRoots: ReadonlyArray<string>;
  readonly homeDir: string;
  readonly sourceRelativePath: string;
  readonly outputRelativePath?: string | undefined;
  readonly from: FormatConversionRequest["from"];
  readonly to: FormatConversionRequest["to"];
  readonly inline?: boolean | undefined;
  readonly contain: (
    workspaceRoot: string,
    relativePath: string,
  ) => Effect.Effect<ContainedWorkspaceFile, FormatConversionError>;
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
    homeDir: input.homeDir,
    contain: (relativePath) => input.contain(workspaceRoot, relativePath),
  });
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
