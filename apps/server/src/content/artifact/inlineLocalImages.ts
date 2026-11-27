import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { MAX_HTML_RENDER_BYTES } from "./documentPolicy.ts";

import {
  type HtmlFileCaller,
  type OpenHtmlProjectFile,
  readOpenedProjectFile,
} from "./projectFiles.ts";

const MIB = 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * MIB;
const formatMib = (bytes: number) => `${(bytes / MIB).toFixed(1)} MiB`;

export class HtmlRenderImagesNotFoundError extends Schema.TaggedError<HtmlRenderImagesNotFoundError>()(
  "HtmlRenderImagesNotFoundError",
  { paths: Schema.Array(Schema.String) },
) {
  override get message(): string {
    return `These local images could not be read: ${this.paths.join(", ")}. Use absolute paths to existing image files, or remove them.`;
  }
}

export class HtmlRenderImageTooLargeError extends Schema.TaggedError<HtmlRenderImageTooLargeError>()(
  "HtmlRenderImageTooLargeError",
  { path: Schema.String, sizeBytes: Schema.Number },
) {
  override get message(): string {
    return `${this.path} is ${formatMib(this.sizeBytes)}; each local image must be at most ${formatMib(MAX_IMAGE_BYTES)}.`;
  }
}

export class HtmlRenderPageTooLargeError extends Schema.TaggedError<HtmlRenderPageTooLargeError>()(
  "HtmlRenderPageTooLargeError",
  { sizeBytes: Schema.Number },
) {
  override get message(): string {
    return `With its images inlined the page is ${formatMib(this.sizeBytes)}; the limit is ${formatMib(MAX_HTML_RENDER_BYTES)}. Use smaller images.`;
  }
}

const IMAGE_MIME_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
};
const IMAGE_EXTENSIONS = Object.keys(IMAGE_MIME_TYPES).join("|");
const ABSOLUTE_PATH = String.raw`(?:/(?!/)|[a-z]:[\\/])`;
const LOCAL_IMAGE_PATTERN = new RegExp(
  String.raw`(["'\x60])(${ABSOLUTE_PATH}(?:(?!\1)[^\r\n]){0,2048}?\.(?:${IMAGE_EXTENSIONS}))\1` +
    String.raw`|url\(\s*(${ABSOLUTE_PATH}[^\s"'\x60()]{0,2048}?\.(?:${IMAGE_EXTENSIONS}))\s*\)`,
  "gid",
);

const findLocalImages = (html: string) =>
  Array.from(html.matchAll(LOCAL_IMAGE_PATTERN)).flatMap((match) => {
    const span = match.indices?.[2] ?? match.indices?.[3];
    return span ? [{ start: span[0], end: span[1], path: html.slice(span[0], span[1]) }] : [];
  });

// Inside a JS string literal a Windows path's backslashes are escaped.
const filePathFor = (reference: string) =>
  /^[a-z]:/i.test(reference) ? reference.replaceAll("\\\\", "\\") : reference;

const dataUriPrefix = (path: string) =>
  `data:${IMAGE_MIME_TYPES[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream"};base64,`;

const latin1 = (bytes: Uint8Array, start: number, end: number) =>
  String.fromCharCode(...bytes.subarray(start, end));

// Validate bytes, not filenames, so renamed files or symlinks cannot inline secrets.
const isImageBytes = (bytes: Uint8Array) => {
  const head = latin1(bytes, 0, 12);
  if (
    head.startsWith("\x89PNG") ||
    head.startsWith("\xff\xd8\xff") ||
    head.startsWith("GIF8") ||
    head.startsWith("\0\0\x01\0") ||
    (head.startsWith("BM") && head.slice(6, 10) === "\0\0\0\0") ||
    (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") ||
    /^ftyp(?:avif|avis|mif1)$/.test(head.slice(4, 12))
  ) {
    return true;
  }
  return hasSvgRoot(new TextDecoder().decode(bytes.subarray(0, 4096)));
};

const after = (text: string, token: string, from: number) => {
  const at = text.indexOf(token, from);
  return at === -1 ? -1 : at + token.length;
};

const hasSvgRoot = (text: string) => {
  let at = 0;
  while (at !== -1) {
    while (/\s/.test(text.charAt(at))) at += 1;
    if (text.startsWith("<?", at)) at = after(text, "?>", at + 2);
    else if (text.startsWith("<!--", at)) at = after(text, "-->", at + 4);
    else if (text.slice(at, at + 9).toLowerCase() === "<!doctype") at = afterDoctype(text, at + 9);
    // XML names are case-sensitive, and only these characters can end one here.
    else return /^<svg[ \t\r\n/>]/.test(text.slice(at, at + 5));
  }
  return false;
};

const afterDoctype = (text: string, from: number) => {
  let inSubset = false;
  let at = from;
  while (at !== -1 && at < text.length) {
    const char = text[at];
    if (char === '"' || char === "'") at = after(text, char, at + 1);
    else if (inSubset && text.startsWith("<!--", at)) at = after(text, "-->", at + 4);
    else if (inSubset && text.startsWith("<?", at)) at = after(text, "?>", at + 2);
    else if (char === ">" && !inSubset) return at + 1;
    else {
      if (char === "[") inSubset = true;
      else if (char === "]") inSubset = false;
      at += 1;
    }
  }
  return -1;
};

export const inlineLocalImages = Effect.fn("HtmlRender.inlineLocalImages")(function* (
  html: string,
  caller: HtmlFileCaller | undefined,
  openProjectFile: OpenHtmlProjectFile,
) {
  let pageBytes = Buffer.byteLength(html);
  if (pageBytes > MAX_HTML_RENDER_BYTES)
    return yield* new HtmlRenderPageTooLargeError({ sizeBytes: pageBytes });
  const references = findLocalImages(html);
  const counts = new Map<string, number>();
  for (const { path } of references) counts.set(path, (counts.get(path) ?? 0) + 1);

  const missing: string[] = [];
  const dataUris = new Map<string, string>();
  for (const [path, occurrences] of counts) {
    const prefix = dataUriPrefix(path);
    const projectedSize = (size: number) =>
      pageBytes + occurrences * (prefix.length + Math.ceil(size / 3) * 4 - Buffer.byteLength(path));
    const bytes = yield* Effect.scoped(
      Effect.gen(function* () {
        const opened = yield* openProjectFile(caller, filePathFor(path));
        if (opened === null) return null;
        const size = Number(opened.file.info.size);
        if (size > MAX_IMAGE_BYTES)
          return yield* new HtmlRenderImageTooLargeError({ path, sizeBytes: size });
        if (projectedSize(size) > MAX_HTML_RENDER_BYTES) {
          return yield* new HtmlRenderPageTooLargeError({ sizeBytes: projectedSize(size) });
        }
        return yield* readOpenedProjectFile(opened.file, MAX_IMAGE_BYTES + 1).pipe(
          Effect.orElseSucceed(() => null),
        );
      }),
    );
    if (bytes === null || !isImageBytes(bytes)) {
      missing.push(path);
      continue;
    }
    if (bytes.byteLength > MAX_IMAGE_BYTES) {
      return yield* new HtmlRenderImageTooLargeError({ path, sizeBytes: bytes.byteLength });
    }
    pageBytes = projectedSize(bytes.byteLength);
    if (pageBytes > MAX_HTML_RENDER_BYTES)
      return yield* new HtmlRenderPageTooLargeError({ sizeBytes: pageBytes });
    dataUris.set(path, prefix + Buffer.from(bytes).toString("base64"));
  }

  const parts: string[] = [];
  let cursor = 0;
  for (const reference of references) {
    const dataUri = dataUris.get(reference.path);
    if (dataUri === undefined) continue;
    parts.push(html.slice(cursor, reference.start), dataUri);
    cursor = reference.end;
  }
  parts.push(html.slice(cursor));
  return { html: parts.join(""), missing };
});
