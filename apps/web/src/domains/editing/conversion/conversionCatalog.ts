import {
  CONVERSION_ERROR_CODES,
  CONVERSION_FORMATS,
  type ConversionFormat,
  type ConversionTool,
  type FormatConversionResult,
} from "@exodus/contracts/content";

/**
 * Cross-platform LibreOffice and ffmpeg conversion is NOT_VERIFIED.
 * A probe only reports that the executable was found.
 */
export const CONVERSION_NOT_VERIFIED = ["libreoffice", "ffmpeg"] as const;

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
const INLINE_FORMATS = new Set<ConversionFormat>(["markdown", "html", "text", "csv", "json"]);

const EXTENSIONS: Record<ConversionFormat, string> = {
  markdown: "md",
  html: "html",
  text: "txt",
  pdf: "pdf",
  csv: "csv",
  json: "json",
  xlsx: "xlsx",
  docx: "docx",
  odt: "odt",
  epub: "epub",
  rst: "rst",
  latex: "tex",
  doc: "doc",
  xls: "xls",
  ppt: "ppt",
  ods: "ods",
  odp: "odp",
  mp3: "mp3",
  wav: "wav",
  ogg: "ogg",
  flac: "flac",
  m4a: "m4a",
  mp4: "mp4",
  webm: "webm",
};

const FORMAT_BY_EXTENSION: Record<string, ConversionFormat> = {
  md: "markdown",
  mdx: "markdown",
  markdown: "markdown",
  html: "html",
  htm: "html",
  txt: "text",
  pdf: "pdf",
  csv: "csv",
  json: "json",
  xlsx: "xlsx",
  docx: "docx",
  odt: "odt",
  epub: "epub",
  rst: "rst",
  tex: "latex",
  latex: "latex",
  doc: "doc",
  xls: "xls",
  ppt: "ppt",
  ods: "ods",
  odp: "odp",
  mp3: "mp3",
  wav: "wav",
  ogg: "ogg",
  flac: "flac",
  m4a: "m4a",
  mp4: "mp4",
  webm: "webm",
};

export type ConversionEngine = FormatConversionResult["engine"];

export interface ConversionTarget {
  readonly format: ConversionFormat;
  readonly engine: ConversionEngine;
  readonly tool: Extract<ConversionTool, "pandoc" | "ffmpeg" | "libreoffice" | "chrome"> | null;
  readonly inline: boolean;
  readonly extension: string;
  readonly notVerified: boolean;
}

/** Mirrors the server route in FormatConversion. Office and media stay inside their own engines. */
export function conversionEngine(
  from: ConversionFormat,
  to: ConversionFormat,
): ConversionEngine | undefined {
  if (from === to) return "builtin";
  if (TEXT_FORMATS.has(from) && TEXT_FORMATS.has(to)) return "builtin";
  if ((from === "markdown" || from === "html") && to === "pdf") return "chrome";
  if (SHEET_FORMATS.has(from) && SHEET_FORMATS.has(to)) return "builtin";
  if (WORKER_FORMATS.has(from) && (to === "markdown" || to === "text")) return "document-worker";
  if (from === "pdf" && (to === "markdown" || to === "text")) return "pdf-text";
  if (MEDIA_FORMATS.has(from) && MEDIA_FORMATS.has(to)) return "ffmpeg";
  if (OFFICE_FORMATS.has(from) && !MEDIA_FORMATS.has(to)) return "libreoffice";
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
}

function toolFor(engine: ConversionEngine): ConversionTarget["tool"] {
  if (
    engine === "chrome" ||
    engine === "pandoc" ||
    engine === "ffmpeg" ||
    engine === "libreoffice"
  ) {
    return engine;
  }
  return null;
}

export function conversionFormatForPath(relativePath: string): ConversionFormat | null {
  const filename = (relativePath.split("/").at(-1) ?? "").toLowerCase();
  const extension = filename.includes(".") ? (filename.split(".").at(-1) ?? "") : "";
  return FORMAT_BY_EXTENSION[extension] ?? null;
}

export function conversionTargets(from: ConversionFormat): readonly ConversionTarget[] {
  return CONVERSION_FORMATS.flatMap((format) => {
    if (format === from) return [];
    const engine = conversionEngine(from, format);
    const extension = EXTENSIONS[format];
    if (engine === undefined || extension === undefined) return [];
    return [
      {
        format,
        engine,
        tool: toolFor(engine),
        inline: INLINE_FORMATS.has(format),
        extension,
        notVerified: engine === "libreoffice" || engine === "ffmpeg",
      },
    ];
  });
}

export function defaultOutputPath(relativePath: string, extension: string): string {
  const slash = relativePath.lastIndexOf("/");
  const directory = slash === -1 ? "" : relativePath.slice(0, slash + 1);
  const name = slash === -1 ? relativePath : relativePath.slice(slash + 1);
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const candidate = `${directory}${stem}.${extension}`;
  if (candidate !== relativePath) return candidate;
  return `${directory}${stem}-converted.${extension}`;
}

export function outputPathDenied(path: string): boolean {
  if (path === "" || path !== path.trim() || path.startsWith("/") || /^[A-Za-z]:/u.test(path)) {
    return true;
  }
  return path.split("/").some((part) => part === "" || part === "." || part === "..");
}

export interface OutputFileRevision {
  readonly exists: boolean;
  readonly digest: string | null;
  readonly mtimeNs: string | null;
}

export function outputRevision(file: {
  readonly exists?: boolean | undefined;
  readonly digest?: string | null | undefined;
  readonly mtimeNs?: string | null | undefined;
}): OutputFileRevision {
  if (file.exists === false) return { exists: false, digest: null, mtimeNs: null };
  const digest =
    typeof file.digest === "string" && /^[a-f0-9]{64}$/u.test(file.digest) ? file.digest : null;
  const mtimeNs =
    typeof file.mtimeNs === "string" && /^[0-9]+$/u.test(file.mtimeNs) ? file.mtimeNs : null;
  return { exists: true, digest, mtimeNs };
}

/** Create when the path is absent. An existing path stays unchanged until its version is confirmed. */
export function projectOutputWrite(
  current: OutputFileRevision,
  confirmed: { readonly digest: string; readonly mtimeNs: string } | null,
): "create" | "needs-confirm" | "overwrite" | "unchanged" {
  if (!current.exists) return confirmed ? "unchanged" : "create";
  if (!current.digest || !current.mtimeNs) return "unchanged";
  if (!confirmed) return "needs-confirm";
  return confirmed.digest === current.digest && confirmed.mtimeNs === current.mtimeNs
    ? "overwrite"
    : "unchanged";
}

export interface FormatConversionFailure {
  readonly code: (typeof CONVERSION_ERROR_CODES)[number];
  readonly detail: string;
  readonly hint?: string;
  readonly tool?: ConversionTool;
  readonly losses?: readonly string[];
  readonly sheets?: readonly string[];
}

export function readFormatConversionFailure(error: unknown): FormatConversionFailure | null {
  const seen = new Set<unknown>();
  const visit = (value: unknown): FormatConversionFailure | null => {
    if (typeof value !== "object" || value === null || seen.has(value)) return null;
    seen.add(value);
    const record = value as {
      readonly code?: unknown;
      readonly detail?: unknown;
      readonly hint?: unknown;
      readonly tool?: unknown;
      readonly cause?: unknown;
      readonly error?: unknown;
      readonly losses?: unknown;
      readonly sheets?: unknown;
    };
    if (
      typeof record.code === "string" &&
      typeof record.detail === "string" &&
      CONVERSION_ERROR_CODES.some((code) => code === record.code)
    ) {
      return {
        code: record.code as FormatConversionFailure["code"],
        detail: record.detail,
        ...(typeof record.hint === "string" ? { hint: record.hint } : {}),
        ...(typeof record.tool === "string" ? { tool: record.tool as ConversionTool } : {}),
        ...(Array.isArray(record.losses) && record.losses.every((loss) => typeof loss === "string")
          ? { losses: record.losses as string[] }
          : {}),
        ...(Array.isArray(record.sheets) &&
        record.sheets.every((sheet) => typeof sheet === "string")
          ? { sheets: record.sheets as string[] }
          : {}),
      };
    }
    return visit(record.cause) ?? visit(record.error);
  };
  return visit(error);
}

export const CONVERTER_INSTALL_HINTS = {
  pandoc: "pandoc is not installed. Exodus does not bundle pandoc.",
  ffmpeg: "ffmpeg is not installed. Exodus does not bundle ffmpeg.",
  libreoffice: "LibreOffice (soffice) is not installed. Exodus does not bundle LibreOffice.",
  chrome: "Chrome or Chromium is not installed. Exodus does not bundle a browser.",
} as const;
