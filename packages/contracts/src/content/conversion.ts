import * as Schema from "effect/Schema";

export const CONVERSION_FORMATS = [
  "markdown",
  "html",
  "text",
  "pdf",
  "csv",
  "json",
  "xlsx",
  "docx",
  "odt",
  "epub",
  "rst",
  "latex",
  "doc",
  "xls",
  "ppt",
  "ods",
  "odp",
  "mp3",
  "wav",
  "ogg",
  "flac",
  "m4a",
  "mp4",
  "webm",
] as const;

export const ConversionFormat = Schema.Literals(CONVERSION_FORMATS);
export type ConversionFormat = typeof ConversionFormat.Type;

export const CONVERSION_TOOLS = ["pandoc", "ffmpeg", "libreoffice", "chrome", "pdf-text"] as const;

export const ConversionTool = Schema.Literals(CONVERSION_TOOLS);
export type ConversionTool = typeof ConversionTool.Type;

export const CONVERSION_ERROR_CODES = [
  "PATH_DENIED",
  "TOO_LARGE",
  "UNSUPPORTED_IN_ENV",
  "UNSUPPORTED_FORMAT",
  "ADMISSION_DENIED",
  "CONVERSION_FAILED",
  "LOSS_CONFIRMATION_REQUIRED",
] as const;

export class FormatConversionError extends Schema.TaggedError<FormatConversionError>()(
  "FormatConversionError",
  {
    code: Schema.Literals(CONVERSION_ERROR_CODES),
    detail: Schema.String,
    tool: Schema.optionalKey(ConversionTool),
    hint: Schema.optionalKey(Schema.String),
    losses: Schema.optionalKey(Schema.Array(Schema.String)),
    sheets: Schema.optionalKey(Schema.Array(Schema.String)),
  },
) {}

export const FormatConversionRequest = Schema.Struct({
  workspaceRoot: Schema.String,
  sourceRelativePath: Schema.String,
  outputRelativePath: Schema.optionalKey(Schema.String),
  from: ConversionFormat,
  to: ConversionFormat,
  inline: Schema.optionalKey(Schema.Boolean),
  sheetName: Schema.optionalKey(Schema.String),
  acceptedLosses: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Legacy client hint; the host always creates output files without replacing existing ones. */
  createOnly: Schema.optionalKey(Schema.Boolean),
});
export type FormatConversionRequest = typeof FormatConversionRequest.Type;

export const FormatConversionResult = Schema.Struct({
  from: ConversionFormat,
  to: ConversionFormat,
  engine: Schema.Literals([
    "builtin",
    "document-worker",
    "pdf-text",
    "chrome",
    "pandoc",
    "ffmpeg",
    "libreoffice",
  ]),
  bytes: Schema.Number,
  outputRelativePath: Schema.optionalKey(Schema.String),
  inlineText: Schema.optionalKey(Schema.String),
});
export type FormatConversionResult = typeof FormatConversionResult.Type;

export const ConverterAvailability = Schema.Struct({
  tool: Schema.Literals(["pandoc", "ffmpeg", "libreoffice", "chrome"]),
  available: Schema.Boolean,
});
export type ConverterAvailability = typeof ConverterAvailability.Type;

export const ConverterProbeResult = Schema.Struct({
  tools: Schema.Array(ConverterAvailability),
});
export type ConverterProbeResult = typeof ConverterProbeResult.Type;
