import * as Mime from "effect/http/Mime";
import type { FormatConversionError } from "@exodus/contracts/content";
import { FILE_PREVIEW_SCROLL_SCRIPT } from "@exodus/shared/htmlRender";
import * as Effect from "effect/Effect";
import { PhysicalResourceAdmission } from "../../../host/admission/resourceAdmission.ts";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import { HttpServerResponse } from "effect/http";

import { repairUnclosedRenderDoctype } from "../../../content/artifact/documentPolicy.ts";
import {
  officePreviewPdfExtension,
  renderOfficePreviewPdf,
} from "../../../content/conversion/officePreviewPdf.ts";
import type { ResolvedAsset } from "../../../content/media/AssetAccess.ts";
import {
  openMediaFile,
  readMediaFileHeader,
  readPreviewHtml,
  statMediaFile,
  streamMediaFile,
  type OpenMediaFile,
} from "../../../content/media/MediaFile.ts";
import { assetResponseHeaders, RESTRICTED_ASSET_CSP } from "./assetResponseHeaders.ts";

const NO_STORE_ASSET_HEADERS = {
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
} as const;

function assetByteRange(header: string, size: bigint) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return null;
  const first = match[1] ? BigInt(match[1]) : null;
  const last = match[2] ? BigInt(match[2]) : null;
  if (first !== null && last !== null && last < first) return null;
  if (size === 0n || (first !== null && first >= size) || (first === null && last === 0n)) {
    return { _tag: "Unsatisfiable" as const };
  }
  const start = first ?? (last! >= size ? 0n : size - last!);
  const end = first === null || last === null || last >= size ? size - 1n : last;
  if (!Number.isSafeInteger(Number(start)) || !Number.isSafeInteger(Number(end))) {
    return { _tag: "Unsatisfiable" as const };
  }
  return {
    _tag: "Range" as const,
    offset: start,
    bytesToRead: end - start + 1n,
    contentRange: `bytes ${start}-${end}/${size}`,
  };
}

const UNCLOSED_RENDER_PREFIX = /^\s*<!doctype html<meta\b/i;

// Only the historical unclosed doctype is rewritten. Other HTML keeps its stream.
const repairedHtmlRenderBytes = Effect.fn("assetFileResponse.repairedHtml")(function* (
  filePath: string,
  file: OpenMediaFile | undefined,
) {
  const prefixBytes = file
    ? yield* readMediaFileHeader(filePath, file, 64)
    : yield* Stream.mkUint8Array(
        (yield* FileSystem.FileSystem).stream(filePath, { bytesToRead: 64 }),
      );
  if (!UNCLOSED_RENDER_PREFIX.test(new TextDecoder().decode(prefixBytes))) return null;
  const bytes = yield* readPreviewHtml(filePath, file);
  if (bytes === null) return null;
  const repaired = repairUnclosedRenderDoctype(new TextDecoder().decode(bytes));
  return repaired === null ? null : new TextEncoder().encode(repaired);
});

export const assetFileResponse = Effect.fn("assetFileResponse")(function* (
  asset: {
    readonly path: string;
    readonly download?: boolean;
    readonly fileName?: string;
    readonly mimeType?: string;
    readonly file?: OpenMediaFile;
    readonly renderIntent?: "file-preview";
    readonly protected?: boolean;
    readonly attachment?: boolean;
  },
  rangeHeader?: string,
  ifRangeHeader?: string,
  method: "GET" | "HEAD" = "GET",
) {
  const headers = assetResponseHeaders(asset.path, asset);
  const mediaFile = asset.file;
  if (
    !asset.download &&
    asset.renderIntent !== "file-preview" &&
    headers["Content-Type"] === "text/html; charset=utf-8"
  ) {
    const repaired = yield* repairedHtmlRenderBytes(asset.path, mediaFile).pipe(
      Effect.orElseSucceed(() => null),
    );
    if (repaired !== null) {
      headers["Cache-Control"] = "private, no-store";
      headers["Content-Length"] = String(repaired.byteLength);
      return method === "HEAD"
        ? HttpServerResponse.empty({ status: 200, headers })
        : HttpServerResponse.uint8Array(repaired, { headers });
    }
  }
  if (
    asset.renderIntent === "file-preview" &&
    !asset.download &&
    headers["Content-Type"] === "text/html; charset=utf-8"
  ) {
    const bytes = yield* readPreviewHtml(asset.path, mediaFile);
    // A page too large to buffer is served as is, without scroll restoration.
    if (bytes !== null) {
      const script = new TextEncoder().encode(FILE_PREVIEW_SCROLL_SCRIPT);
      const body = new Uint8Array(bytes.byteLength + script.byteLength);
      body.set(bytes);
      body.set(script, bytes.byteLength);
      headers["Content-Length"] = String(body.byteLength);
      return method === "HEAD"
        ? HttpServerResponse.empty({ status: 200, headers })
        : HttpServerResponse.uint8Array(body, { headers });
    }
  }
  const mediaInfo = mediaFile ? yield* statMediaFile(asset.path, mediaFile) : undefined;
  const isMedia = /^(?:audio|video)\//i.test(headers["Content-Type"] ?? "");
  if (isMedia) {
    // Without file identity, validators cannot guarantee byte equality; attachments must also expire with their URL.
    headers["Cache-Control"] = "private, no-store";
  }
  let status = 200;
  let offset = 0n;
  let bytesToRead: bigint | undefined;
  {
    headers["Accept-Ranges"] = "bytes";
    // If-Range requires a matching validator. A full response is safe when we cannot validate it.
    if (method === "GET" && rangeHeader && ifRangeHeader === undefined) {
      const fs = yield* FileSystem.FileSystem;
      const info = mediaInfo ?? (yield* fs.stat(asset.path));
      const range = assetByteRange(rangeHeader, info.size);
      if (range?._tag === "Unsatisfiable") {
        return HttpServerResponse.empty({
          status: 416,
          headers: { ...headers, "Content-Range": `bytes */${info.size}` },
        });
      }
      if (range?._tag === "Range") {
        status = 206;
        offset = range.offset;
        bytesToRead = range.bytesToRead;
        headers["Content-Range"] = range.contentRange;
      }
    }
  }
  if (mediaFile && mediaInfo) {
    const size = bytesToRead ?? mediaInfo.size;
    headers["Content-Type"] ??= Option.getOrElse(
      Mime.getType(asset.path),
      () => "application/octet-stream",
    );
    headers["Content-Length"] = String(size);
    if (!isMedia && !asset.protected && !asset.attachment) {
      headers["Last-Modified"] = mediaInfo.mtime.toUTCString();
      headers.ETag = `W/"${mediaInfo.size.toString(16)}-${mediaInfo.mtimeMs.toString(16)}"`;
    }
    if (method === "HEAD" || size === 0n) {
      return HttpServerResponse.empty({ status, headers });
    }
    const body = streamMediaFile(mediaFile, offset, size);
    if (!body) {
      return HttpServerResponse.text("File is too large to preview.", { status: 413 });
    }
    return HttpServerResponse.stream(body, {
      status,
      headers,
    });
  }
  return yield* HttpServerResponse.file(asset.path, { status, offset, bytesToRead, headers });
});

function officePreviewErrorResponse(error: FormatConversionError) {
  if (error.code === "UNSUPPORTED_IN_ENV") {
    return HttpServerResponse.jsonUnsafe(
      {
        code: "UNSUPPORTED_TOOL",
        tool: error.tool ?? "libreoffice",
        detail: error.detail,
        ...(error.hint === undefined ? {} : { hint: error.hint }),
      },
      { status: 501, headers: NO_STORE_ASSET_HEADERS },
    );
  }
  if (error.code === "ADMISSION_DENIED") {
    return HttpServerResponse.jsonUnsafe(
      { code: "ADMISSION_DENIED", detail: error.detail },
      { status: 503, headers: NO_STORE_ASSET_HEADERS },
    );
  }
  if (error.code === "TOO_LARGE") {
    return HttpServerResponse.jsonUnsafe(
      { code: "TOO_LARGE", detail: error.detail },
      { status: 413, headers: NO_STORE_ASSET_HEADERS },
    );
  }
  if (error.code === "UNSUPPORTED_FORMAT") {
    return HttpServerResponse.jsonUnsafe(
      { code: "UNSUPPORTED_FORMAT", detail: error.detail },
      { status: 415, headers: NO_STORE_ASSET_HEADERS },
    );
  }
  if (error.code === "PATH_DENIED") {
    return HttpServerResponse.jsonUnsafe(
      { code: "PATH_DENIED", detail: error.detail },
      { status: 404, headers: NO_STORE_ASSET_HEADERS },
    );
  }
  return HttpServerResponse.jsonUnsafe(
    {
      code: error.code,
      ...(error.tool === undefined ? {} : { tool: error.tool }),
      detail: error.detail,
    },
    { status: 500, headers: NO_STORE_ASSET_HEADERS },
  );
}

export const officePreviewPdfAssetResponse = Effect.fn("officePreviewPdfAssetResponse")(
  function* (input: {
    readonly asset: ResolvedAsset;
    readonly renderParam: string | null;
    readonly downloadParam: string | null;
    readonly rangeHeader?: string | undefined;
    readonly ifRangeHeader?: string | undefined;
    readonly method: "GET" | "HEAD";
  }) {
    const wantsPdfRender = input.renderParam === "pdf";
    const downloadRequested = input.downloadParam === "1";
    const effectiveDownload =
      (input.asset.kind === "file" && Boolean(input.asset.download)) || downloadRequested;

    if (wantsPdfRender && !effectiveDownload) {
      if (
        input.asset.kind !== "file" ||
        officePreviewPdfExtension(input.asset.fileName ?? input.asset.path) === null
      ) {
        return HttpServerResponse.jsonUnsafe(
          {
            code: "UNSUPPORTED_FORMAT",
            detail: "PDF preview rendering only supports .pptx and .docx files.",
          },
          { status: 415, headers: NO_STORE_ASSET_HEADERS },
        );
      }
      const admission = yield* PhysicalResourceAdmission;
      const rendered = yield* Effect.result(
        renderOfficePreviewPdf({
          filePath: input.asset.path,
          fileName: input.asset.fileName,
          file: input.asset.file,
        }).pipe(Effect.provideService(PhysicalResourceAdmission, admission)),
      );
      if (Result.isFailure(rendered)) {
        return officePreviewErrorResponse(rendered.failure);
      }
      const openedPdf = yield* openMediaFile(rendered.success.pdfPath).pipe(
        Effect.orElseSucceed(() => null),
      );
      return yield* assetFileResponse(
        {
          path: rendered.success.pdfPath,
          mimeType: "application/pdf",
          protected: true,
          ...(openedPdf ? { file: openedPdf } : {}),
        },
        input.rangeHeader,
        input.ifRangeHeader,
        input.method,
      ).pipe(
        Effect.map((response) =>
          HttpServerResponse.setHeader(response, "content-security-policy", RESTRICTED_ASSET_CSP),
        ),
        Effect.orElseSucceed(() =>
          HttpServerResponse.text("Internal Server Error", { status: 500 }),
        ),
      );
    }

    if (downloadRequested && input.asset.kind === "file") {
      const path = yield* Path.Path;
      return yield* assetFileResponse(
        {
          ...input.asset,
          download: true,
          ...(input.asset.fileName === undefined
            ? { fileName: path.basename(input.asset.path) }
            : {}),
        },
        input.rangeHeader,
        input.ifRangeHeader,
        input.method,
      ).pipe(
        Effect.orElseSucceed(() =>
          HttpServerResponse.text("Internal Server Error", { status: 500 }),
        ),
      );
    }

    return null;
  },
);
