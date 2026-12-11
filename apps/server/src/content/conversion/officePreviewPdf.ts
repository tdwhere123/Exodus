// @effect-diagnostics nodeBuiltinImport:off -- sha256 cache keys, file stat/utimes, and OS temp cache path fallback.
import * as NodeCrypto from "node:crypto";
import type * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { FormatConversionError } from "@exodus/contracts/content";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../platform/config/ServerConfig.ts";
import { statMediaFile, streamMediaFile, type OpenMediaFile } from "../media/MediaFile.ts";
import { heavySlot } from "./FormatConversion.ts";
import { probeExternalTools, runLibreOffice, unsupportedTool } from "./externalTools.ts";

const OFFICE_PREVIEW_PDF_MAX_BYTES = 50 * 1024 * 1024;
const OFFICE_PREVIEW_CACHE_MAX_BYTES = 128 * 1024 * 1024;
const OFFICE_PREVIEW_CACHE_MAX_FILES = 32;

const SUPPORTED_EXTENSIONS = new Set([".pptx", ".docx"]);

const isFormatConversionError = Schema.is(FormatConversionError);

type OfficePreviewPdfExtension = ".pptx" | ".docx";

interface OfficePreviewPdfResult {
  readonly pdfPath: string;
  readonly sizeBytes: number;
  readonly cacheHit: boolean;
}

type FlightOutcome =
  | { readonly _tag: "success"; readonly pdfPath: string; readonly sizeBytes: number }
  | { readonly _tag: "error"; readonly error: FormatConversionError }
  | { readonly _tag: "retry" };

const inFlightConversions = new Map<string, Deferred.Deferred<FlightOutcome>>();

export function officePreviewPdfExtension(
  fileNameOrPath: string,
): OfficePreviewPdfExtension | null {
  const extension = NodePath.extname(fileNameOrPath).toLowerCase();
  return SUPPORTED_EXTENSIONS.has(extension) ? (extension as OfficePreviewPdfExtension) : null;
}

const resolveCacheDirectory = Effect.fn("OfficePreviewPdf.resolveCacheDirectory")(function* (
  explicitCacheDir?: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let targetDir = explicitCacheDir;
  if (targetDir === undefined) {
    const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
    targetDir = Option.isSome(config)
      ? path.join(config.value.providerStatusCacheDir, "office-preview-pdf")
      : path.join(NodeOS.tmpdir(), "exodus-office-preview-cache");
  }
  yield* fs.makeDirectory(targetDir, { recursive: true });
  return yield* fs.realPath(targetDir);
});

const statSourceFile = Effect.fn("OfficePreviewPdf.statSourceFile")(function* (
  realPath: string,
  file?: OpenMediaFile,
) {
  const info: NodeFS.BigIntStats = file
    ? yield* statMediaFile(realPath, file).pipe(
        Effect.mapError(
          () =>
            new FormatConversionError({
              code: "PATH_DENIED",
              detail: "The Office document could not be inspected.",
            }),
        ),
      )
    : yield* Effect.tryPromise({
        try: () => NodeFSP.stat(realPath, { bigint: true }),
        catch: () =>
          new FormatConversionError({
            code: "PATH_DENIED",
            detail: "The Office document could not be inspected.",
          }),
      });
  if (!info.isFile()) {
    return yield* new FormatConversionError({
      code: "UNSUPPORTED_FORMAT",
      detail: "Only regular .pptx and .docx files can be rendered as PDF.",
    });
  }
  if (info.size > BigInt(OFFICE_PREVIEW_PDF_MAX_BYTES)) {
    return yield* new FormatConversionError({
      code: "TOO_LARGE",
      detail: "Office preview rendering is limited to files under 50 MB.",
    });
  }
  return info;
});

const computeCacheKey = (
  realPath: string,
  info: NodeFS.BigIntStats,
  extension: OfficePreviewPdfExtension,
) =>
  NodeCrypto.createHash("sha256")
    .update(JSON.stringify([realPath, info.size.toString(), info.mtimeNs.toString(), extension]))
    .digest("hex");

const touchCacheEntry = Effect.fn("OfficePreviewPdf.touchCacheEntry")(function* (filePath: string) {
  const timestampSeconds = (yield* Clock.currentTimeMillis) / 1000;
  yield* Effect.promise(() =>
    NodeFSP.utimes(filePath, timestampSeconds, timestampSeconds).catch(() => undefined),
  );
});

const tryCacheHit = Effect.fn("OfficePreviewPdf.tryCacheHit")(function* (targetPdfPath: string) {
  const stat = yield* Effect.promise(() =>
    NodeFSP.stat(targetPdfPath).catch((): NodeFS.Stats | null => null),
  );
  if (!stat || !stat.isFile() || stat.size <= 0) {
    return null;
  }
  yield* touchCacheEntry(targetPdfPath);
  return {
    pdfPath: targetPdfPath,
    sizeBytes: stat.size,
    cacheHit: true,
  } satisfies OfficePreviewPdfResult;
});

const evictCacheLru = Effect.fn("OfficePreviewPdf.evictCacheLru")(function* (
  cacheDir: string,
  keepFileName: string,
  maxBytes: number,
  maxFiles: number,
) {
  const names = yield* Effect.promise(() => NodeFSP.readdir(cacheDir).catch(() => [] as string[]));
  const pdfNames = names.filter((name) => name.endsWith(".pdf"));
  const entries: Array<{
    readonly name: string;
    readonly path: string;
    readonly size: number;
    readonly mtimeMs: number;
  }> = [];
  let totalBytes = 0;

  for (const name of pdfNames) {
    const entryPath = NodePath.join(cacheDir, name);
    const stat = yield* Effect.promise(() =>
      NodeFSP.stat(entryPath).catch((): NodeFS.Stats | null => null),
    );
    if (!stat || !stat.isFile()) continue;
    totalBytes += stat.size;
    entries.push({ name, path: entryPath, size: stat.size, mtimeMs: stat.mtimeMs });
  }

  let remainingCount = entries.length;
  if (remainingCount <= maxFiles && totalBytes <= maxBytes) {
    return;
  }

  entries.sort((left, right) => left.mtimeMs - right.mtimeMs);
  for (const entry of entries) {
    if (remainingCount <= maxFiles && totalBytes <= maxBytes) break;
    if (entry.name === keepFileName) continue;
    const removed = yield* Effect.promise(() =>
      NodeFSP.unlink(entry.path).then(
        () => true,
        () => false,
      ),
    );
    if (removed) {
      totalBytes -= entry.size;
      remainingCount -= 1;
    }
  }
});

const writeCacheAtomically = Effect.fn("OfficePreviewPdf.writeCacheAtomically")(function* (input: {
  readonly cacheDir: string;
  readonly cacheKey: string;
  readonly pdfBytes: Uint8Array;
  readonly maxCacheBytes: number;
  readonly maxCacheFiles: number;
}) {
  if (input.pdfBytes.byteLength === 0) {
    return yield* new FormatConversionError({
      code: "CONVERSION_FAILED",
      tool: "libreoffice",
      detail: "LibreOffice produced an empty PDF.",
    });
  }
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const targetFileName = `${input.cacheKey}.pdf`;
  const targetPdfPath = path.join(input.cacheDir, targetFileName);
  const tmpPath = path.join(input.cacheDir, `${input.cacheKey}.${NodeCrypto.randomUUID()}.tmp`);

  yield* fs.writeFile(tmpPath, input.pdfBytes).pipe(
    Effect.andThen(fs.rename(tmpPath, targetPdfPath)),
    Effect.ensuring(fs.remove(tmpPath, { force: true }).pipe(Effect.ignore)),
    Effect.mapError(
      () =>
        new FormatConversionError({
          code: "CONVERSION_FAILED",
          tool: "libreoffice",
          detail: "The rendered PDF preview could not be cached.",
        }),
    ),
  );

  yield* touchCacheEntry(targetPdfPath);
  yield* evictCacheLru(input.cacheDir, targetFileName, input.maxCacheBytes, input.maxCacheFiles);
  return {
    pdfPath: targetPdfPath,
    sizeBytes: input.pdfBytes.byteLength,
    cacheHit: false,
  } satisfies OfficePreviewPdfResult;
});

const stageOfficeSource = Effect.fn("OfficePreviewPdf.stageOfficeSource")(function* (
  realPath: string,
  file: OpenMediaFile | undefined,
  extension: OfficePreviewPdfExtension,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-office-src-" });
  const stagedPath = path.join(dir, `source${extension}`);
  if (file) {
    const info = yield* statMediaFile(realPath, file);
    if (info.size === 0n) {
      yield* fs.writeFile(stagedPath, new Uint8Array(0));
    } else {
      const stream = streamMediaFile(file, 0n, info.size);
      if (!stream) {
        return yield* new FormatConversionError({
          code: "TOO_LARGE",
          detail: "Office preview rendering is limited to files under 50 MB.",
        });
      }
      yield* Stream.run(stream, fs.sink(stagedPath));
    }
  } else {
    yield* fs.copyFile(realPath, stagedPath);
  }
  return stagedPath;
});

const convertAndCachePdf = Effect.fn("OfficePreviewPdf.convertAndCache")(function* (input: {
  readonly realPath: string;
  readonly extension: OfficePreviewPdfExtension;
  readonly file?: OpenMediaFile | undefined;
  readonly cacheDir: string;
  readonly cacheKey: string;
  readonly maxCacheBytes: number;
  readonly maxCacheFiles: number;
}) {
  // Probe on demand when cache misses so installing LibreOffice takes effect without restart.
  const tools = yield* probeExternalTools();
  const libreOffice = tools.libreoffice;
  if (libreOffice === undefined) {
    return yield* unsupportedTool("libreoffice");
  }
  return yield* heavySlot(
    Effect.scoped(
      Effect.gen(function* () {
        const stagedPath = yield* stageOfficeSource(
          input.realPath,
          input.file,
          input.extension,
        ).pipe(
          Effect.mapError((cause) =>
            isFormatConversionError(cause)
              ? cause
              : new FormatConversionError({
                  code: "CONVERSION_FAILED",
                  tool: "libreoffice",
                  detail: "The Office document could not be staged for preview.",
                }),
          ),
        );
        const pdfBytes = yield* runLibreOffice(libreOffice, stagedPath, "pdf");
        return yield* writeCacheAtomically({
          cacheDir: input.cacheDir,
          cacheKey: input.cacheKey,
          pdfBytes,
          maxCacheBytes: input.maxCacheBytes,
          maxCacheFiles: input.maxCacheFiles,
        });
      }),
    ),
  );
});

/** Render a bounded `.pptx` or `.docx` document to an on-disk cached PDF via LibreOffice. */
export const renderOfficePreviewPdf = Effect.fn("OfficePreviewPdf.render")(function* (input: {
  readonly filePath: string;
  readonly fileName?: string | undefined;
  readonly file?: OpenMediaFile | undefined;
  readonly cacheDir?: string | undefined;
  readonly maxCacheBytes?: number | undefined;
  readonly maxCacheFiles?: number | undefined;
}) {
  const extension = officePreviewPdfExtension(input.fileName ?? input.filePath);
  if (extension === null) {
    return yield* new FormatConversionError({
      code: "UNSUPPORTED_FORMAT",
      detail: "PDF preview rendering only supports .pptx and .docx files.",
    });
  }

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const realPath = yield* fs.realPath(input.filePath).pipe(
    Effect.mapError(
      () =>
        new FormatConversionError({
          code: "PATH_DENIED",
          detail: "The Office document could not be opened.",
        }),
    ),
  );
  const info = yield* statSourceFile(realPath, input.file);
  const cacheDir = yield* resolveCacheDirectory(input.cacheDir).pipe(
    Effect.mapError(
      () =>
        new FormatConversionError({
          code: "CONVERSION_FAILED",
          tool: "libreoffice",
          detail: "The PDF preview cache directory could not be prepared.",
        }),
    ),
  );
  const cacheKey = computeCacheKey(realPath, info, extension);
  const targetPdfPath = path.join(cacheDir, `${cacheKey}.pdf`);
  const flightKey = `${cacheDir}\0${cacheKey}`;
  const maxCacheBytes = input.maxCacheBytes ?? OFFICE_PREVIEW_CACHE_MAX_BYTES;
  const maxCacheFiles = input.maxCacheFiles ?? OFFICE_PREVIEW_CACHE_MAX_FILES;

  while (true) {
    const hit = yield* tryCacheHit(targetPdfPath);
    if (hit !== null) return hit;

    const existing = inFlightConversions.get(flightKey);
    if (existing !== undefined) {
      const outcome = yield* Deferred.await(existing);
      if (outcome._tag === "retry") continue;
      if (outcome._tag === "error") return yield* outcome.error;
      const verified = yield* tryCacheHit(outcome.pdfPath);
      if (verified !== null) return verified;
      continue;
    }

    const deferred = Deferred.makeUnsafe<FlightOutcome>();
    inFlightConversions.set(flightKey, deferred);
    let settled: FlightOutcome = { _tag: "retry" };

    return yield* convertAndCachePdf({
      realPath,
      extension,
      file: input.file,
      cacheDir,
      cacheKey,
      maxCacheBytes,
      maxCacheFiles,
    }).pipe(
      Effect.tap((result) =>
        Effect.sync(() => {
          settled = {
            _tag: "success",
            pdfPath: result.pdfPath,
            sizeBytes: result.sizeBytes,
          };
        }),
      ),
      Effect.tapError((error) =>
        Effect.sync(() => {
          settled = { _tag: "error", error };
        }),
      ),
      Effect.onExit(() =>
        Effect.gen(function* () {
          if (inFlightConversions.get(flightKey) === deferred) {
            inFlightConversions.delete(flightKey);
          }
          yield* Deferred.succeed(deferred, settled).pipe(Effect.ignore);
        }),
      ),
    );
  }
});
