import {
  AssetPreviewTypeValidationError,
  AssetWorkspaceAssetInspectionError,
  AssetWorkspaceAssetNotFoundError,
  AssetWorkspacePathValidationError,
  AssetWorkspaceResolutionError,
  NativeAppIconReference,
  SOURCE_CONTROL_MEDIA_ASSET,
  type AssetResource,
} from "@exodus/contracts/content";
import { EnvironmentThemeId } from "@exodus/contracts/host";
import { BindingId, BotId, ThreadId, TurnItemId } from "@exodus/contracts/protocol/identity";
import {
  hostPreviewMimeTypeFromExtension,
  isWorkspaceAudioPreviewPath,
  isWorkspacePreviewEntryPath,
  isWorkspaceVideoPreviewPath,
  WORKSPACE_BROWSER_PREVIEW_EXTENSIONS,
} from "@exodus/shared/filePreview";
import {
  IMAGE_DIMENSIONS_HEADER_BYTES,
  readImageDimensions,
  type ImageDimensions,
} from "@exodus/shared/imageDimensions";
import { isNetworkPath } from "@exodus/shared/path";
import { MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH, toolOutputImages } from "@exodus/shared/toolOutput";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { base64UrlDecodeUtf8 } from "../../access/session/sessionCookie.ts";
import { makeIsServerInternalPath } from "../../access/session/serverInternalPaths.ts";
import { isWithinRoot } from "../../platform/filesystem/rootPath.ts";
import { optionOnNotFound } from "../../platform/filesystem/optionOnNotFound.ts";
import { AssetTurnItems, AssetWorkspace } from "./assetWorkspace.ts";
import { extractIcnsPng } from "./icns.ts";
import {
  mediaFileRevision,
  openMediaFile,
  readMediaFileHeader,
  type OpenMediaFile,
} from "./MediaFile.ts";
import * as WorkspacePreviewRevisions from "./WorkspacePreviewRevisions.ts";

const PROJECT_FAVICON_ICNS_MIN_SIZE = 96;
const PREVIEW_ASSET_EXTENSIONS = new Set([
  ...WORKSPACE_BROWSER_PREVIEW_EXTENSIONS,
  // Keep HTML dependency grants independent of newly supported file viewers.
  ".avif",
  ".gif",
  ".ico",
  ".jpeg",
  ".jpg",
  ".png",
  ".svg",
  ".webp",
  ".m4v",
  ".mp4",
  ".ogv",
  ".webm",
  ".aac",
  ".flac",
  ".m4a",
  ".mp3",
  ".oga",
  ".ogg",
  ".opus",
  ".wav",
  ".css",
  ".js",
  ".mjs",
  ".otf",
  ".ttf",
  ".woff",
  ".woff2",
]);
const HEADER_IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);

export const isPreviewDependencyPath = (filePath: string, path: Path.Path) =>
  filePath.length > 0 &&
  !filePath.includes("\0") &&
  !filePath.split(/[\\/]/).some((segment) => segment.startsWith(".")) &&
  PREVIEW_ASSET_EXTENSIONS.has(path.extname(filePath).toLowerCase());

const viewerClaimFields = {
  viewerBindingId: Schema.optionalKey(BindingId),
  viewerBotId: Schema.optionalKey(BotId),
} as const;

const AssetClaimsSchema = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(2),
    kind: Schema.Literal("workspace-file"),
    workspaceRoot: Schema.String,
    baseRelativePath: Schema.String,
    /** The opened page, which the files it requests are tracked under; absent on older URLs. */
    entryFileName: Schema.optionalKey(Schema.String),
    threadId: Schema.optionalKey(ThreadId),
    ...viewerClaimFields,
    expiresAt: Schema.Number,
  }),
  Schema.Struct({
    version: Schema.Literal(2),
    kind: Schema.Literal("workspace-file-exact"),
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    threadId: Schema.optionalKey(ThreadId),
    ...viewerClaimFields,
    expiresAt: Schema.Number,
  }),
  Schema.Struct({
    version: Schema.Literal(2),
    kind: Schema.Literal("media-file-exact"),
    filePath: Schema.String,
    download: Schema.optionalKey(Schema.Boolean),
    device: Schema.String,
    inode: Schema.String,
    threadId: Schema.optionalKey(ThreadId),
    ...viewerClaimFields,
    expiresAt: Schema.Number,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    kind: Schema.Literal("attachment"),
    attachmentId: Schema.String,
    download: Schema.optionalKey(Schema.Boolean),
    fileName: Schema.optionalKey(Schema.String),
    mimeType: Schema.optionalKey(Schema.String),
    ...viewerClaimFields,
    expiresAt: Schema.Number,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    kind: Schema.Literal("project-favicon"),
    workspaceRoot: Schema.String,
    relativePath: Schema.NullOr(Schema.String),
    expiresAt: Schema.Number,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    kind: Schema.Literal("project-favicon-external"),
    filePath: Schema.String,
    expiresAt: Schema.Number,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    kind: Schema.Literal("native-app-icon"),
    app: NativeAppIconReference,
    expiresAt: Schema.Number,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    kind: Schema.Literal("environment-theme-background"),
    themeId: EnvironmentThemeId,
    expiresAt: Schema.Number,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    kind: Schema.Literal("tool-output-image"),
    threadId: ThreadId,
    itemId: TurnItemId,
    index: Schema.Number,
    ...viewerClaimFields,
    expiresAt: Schema.Number,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    kind: Schema.Literal(SOURCE_CONTROL_MEDIA_ASSET),
    /** A host's `fetchUrl`, narrowed at mint time; the signature is what keeps it there. */
    url: Schema.String,
    cwd: Schema.String,
    repository: Schema.optionalKey(Schema.String),
    expiresAt: Schema.Number,
  }),
]);
export type AssetClaims = typeof AssetClaimsSchema.Type;

const AssetClaimsJson = Schema.fromJsonString(AssetClaimsSchema);
const decodeAssetClaims = Schema.decodeUnknownOption(AssetClaimsJson);
export const encodeAssetClaims = Schema.encodeSync(AssetClaimsJson);

export type ResolvedAsset =
  | {
      readonly kind: "file";
      readonly path: string;
      readonly download?: boolean;
      readonly fileName?: string;
      readonly mimeType?: string;
      readonly file?: OpenMediaFile;
      readonly renderIntent?: "file-preview";
      readonly protected?: boolean;
      readonly attachment?: boolean;
    }
  | {
      readonly kind: "bytes";
      readonly bytes: Uint8Array;
      readonly mimeType: string;
      readonly protected?: boolean;
    }
  | {
      readonly kind: "source-control-media";
      readonly url: string;
      readonly cwd: string;
      readonly repository?: string;
      readonly expiresAt: number;
    };

export function decodeClaims(encodedPayload: string): AssetClaims | null {
  try {
    return Option.getOrNull(decodeAssetClaims(base64UrlDecodeUtf8(encodedPayload)));
  } catch {
    return null;
  }
}

export function decodeRelativePath(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

export const readToolOutputImage = Effect.fn("AssetAccess.readToolOutputImage")(function* (input: {
  readonly threadId: ThreadId;
  readonly itemId: TurnItemId;
  readonly index: number;
}) {
  const turnItems = yield* AssetTurnItems;
  const item = yield* turnItems.getTurnItem(input);
  const image =
    item?.type === "dynamic_tool" ? toolOutputImages(item.output)[input.index] : undefined;
  return image?.data === undefined || image.data.length > MAX_TOOL_OUTPUT_IMAGE_BASE64_LENGTH
    ? null
    : { mimeType: image.mimeType, bytes: Buffer.from(image.data, "base64") };
});

export const openAssetFile = (filePath: string) =>
  openMediaFile(filePath).pipe(
    Effect.map((file) => file && { kind: "file" as const, path: filePath, file }),
    Effect.tapError((cause) =>
      Effect.logError("Failed to open canonical asset file.", { filePath, cause }),
    ),
    Effect.orElseSucceed(() => null),
  );

// Browsers cannot draw .icns; serve its embedded PNG.
export const projectFaviconAsset = Effect.fn("AssetAccess.projectFaviconAsset")(function* (
  filePath: string,
) {
  const asset = yield* openAssetFile(filePath);
  if (asset === null || !filePath.toLowerCase().endsWith(".icns")) return asset;
  const bytes = yield* Effect.tryPromise({
    try: () => asset.file.handle.readFile(),
    catch: (cause) => ({ _tag: "ProjectFaviconReadError" as const, filePath, cause }),
  }).pipe(
    Effect.tapError((cause) =>
      Effect.logError("Failed to read project icon image.", { filePath, cause }),
    ),
    Effect.orElseSucceed(() => null),
  );
  const png = bytes ? extractIcnsPng(bytes, PROJECT_FAVICON_ICNS_MIN_SIZE) : null;
  return png
    ? ({ kind: "bytes", bytes: png, mimeType: "image/png" } satisfies ResolvedAsset)
    : null;
});

export const resolveCanonicalFile = Effect.fn("AssetAccess.resolveCanonicalFile")(function* (
  filePath: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const canonicalFile = yield* optionOnNotFound(fileSystem.realPath(filePath));
  if (Option.isNone(canonicalFile)) return null;

  const info = yield* optionOnNotFound(fileSystem.stat(canonicalFile.value));
  if (Option.isNone(info) || info.value.type !== "File") return null;
  const isServerInternalPath = yield* makeIsServerInternalPath;
  return (yield* isServerInternalPath(canonicalFile.value)) ? null : canonicalFile.value;
});

export const resolveCanonicalWorkspaceFile = Effect.fn("AssetAccess.resolveCanonicalWorkspaceFile")(
  function* (input: {
    readonly workspaceRoot: string;
    readonly relativePath: string;
    /** The HTML entry's folder, relative to the root, when serving one of its dependencies. */
    readonly previewBaseRelativePath?: string;
  }) {
    const fileSystem = yield* FileSystem.FileSystem;
    const workspacePaths = yield* AssetWorkspace;
    const resolved = yield* workspacePaths.resolveRelativePathWithinRoot(input).pipe(
      Effect.asSome,
      Effect.catchTags({
        WorkspacePathOutsideRootError: () => Effect.succeedNone,
      }),
    );
    if (Option.isNone(resolved)) return null;

    const [canonicalRoot, canonicalFile] = yield* Effect.all([
      optionOnNotFound(fileSystem.realPath(input.workspaceRoot)),
      optionOnNotFound(fileSystem.realPath(resolved.value.absolutePath)),
    ]);
    if (Option.isNone(canonicalRoot) || Option.isNone(canonicalFile)) return null;

    const path = yield* Path.Path;
    const relative = path.relative(canonicalRoot.value, canonicalFile.value);
    if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) return null;

    if (input.previewBaseRelativePath !== undefined) {
      // The opened entry's own folder may be hidden; nothing below it, or reached outside it, may.
      const canonicalBase = yield* optionOnNotFound(
        fileSystem.realPath(path.join(canonicalRoot.value, input.previewBaseRelativePath)),
      );
      const belowBase = Option.isSome(canonicalBase)
        ? path.relative(canonicalBase.value, canonicalFile.value)
        : "..";
      const dependency =
        belowBase.startsWith("..") || path.isAbsolute(belowBase) ? relative : belowBase;
      if (!isPreviewDependencyPath(dependency, path)) return null;
    }

    const info = yield* optionOnNotFound(fileSystem.stat(canonicalFile.value));
    if (Option.isNone(info) || info.value.type !== "File") return null;
    const isServerInternalPath = yield* makeIsServerInternalPath;
    return (yield* isServerInternalPath(canonicalFile.value)) ? null : canonicalFile.value;
  },
);

export const resolveCanonicalWorkspaceFileForRequest = (input: {
  readonly workspaceRoot: string;
  readonly relativePath: string;
  readonly previewBaseRelativePath?: string;
}) =>
  resolveCanonicalWorkspaceFile(input).pipe(
    Effect.tapError((cause) =>
      Effect.logError("Failed to resolve canonical asset path.", {
        workspaceRoot: input.workspaceRoot,
        relativePath: input.relativePath,
        cause,
      }),
    ),
    Effect.orElseSucceed(() => null),
  );

const readImageDimensionsFromOpenFile = (filePath: string, file: OpenMediaFile) =>
  readMediaFileHeader(filePath, file, IMAGE_DIMENSIONS_HEADER_BYTES).pipe(
    Effect.map(readImageDimensions),
    Effect.orElseSucceed((): ImageDimensions | null => null),
  );

// Non-blocking open prevents swapped-in FIFOs from hanging the request.
const readImageDimensionsFromHeader = (filePath: string) =>
  openMediaFile(filePath).pipe(
    Effect.flatMap((file) =>
      file === null ? Effect.succeed(null) : readImageDimensionsFromOpenFile(filePath, file),
    ),
    Effect.scoped,
    Effect.orElseSucceed((): ImageDimensions | null => null),
  );

export const finalizeAbsoluteMediaFileAsset = Effect.fn(
  "AssetAccess.finalizeAbsoluteMediaFileAsset",
)(function* (input: {
  readonly requestedPath: string;
  readonly expectedCanonicalPath?: string;
  readonly workspaceRoot: string | undefined;
  readonly resource: AssetResource;
  readonly expiresAt: number;
}) {
  const path = yield* Path.Path;
  // Resolving a network path makes Windows sign in to its host with the
  // user's NTLM credentials, so only the thread's own project may be on a share.
  // Windows reads a `\\?\` path as written, `..` included, so the lookup gets
  // the resolved path this check approved.
  const requestedPath = path.resolve(input.requestedPath);
  if (
    isNetworkPath(input.requestedPath) &&
    (input.workspaceRoot === undefined ||
      !isWithinRoot(path, requestedPath, path.resolve(input.workspaceRoot)))
  ) {
    return yield* new AssetWorkspaceAssetNotFoundError({
      resource: input.resource,
      checkedPath: input.requestedPath,
    });
  }
  const canonicalFile = yield* resolveCanonicalFile(requestedPath).pipe(
    Effect.mapError(
      (cause) => new AssetWorkspaceAssetInspectionError({ resource: input.resource, cause }),
    ),
  );
  // The workspace caller pins its containment-checked path; never follow a
  // replacement symlink to a different file during this second resolution.
  if (
    !canonicalFile ||
    (input.expectedCanonicalPath !== undefined && canonicalFile !== input.expectedCanonicalPath)
  ) {
    return yield* new AssetWorkspaceAssetNotFoundError({
      resource: input.resource,
      checkedPath: input.requestedPath,
    });
  }
  const download =
    (input.resource._tag === "media-file" || input.resource._tag === "draft-workspace-file") &&
    input.resource.disposition === "attachment";
  if (!download && hostPreviewMimeTypeFromExtension(path.extname(canonicalFile)) === null) {
    return yield* new AssetPreviewTypeValidationError({ resource: input.resource });
  }
  const wantsDimensions = HEADER_IMAGE_EXTENSIONS.has(path.extname(canonicalFile).toLowerCase());
  const opened = yield* openMediaFile(canonicalFile).pipe(
    Effect.flatMap((file) =>
      file === null
        ? Effect.succeed(null)
        : Effect.map(
            wantsDimensions
              ? readImageDimensionsFromOpenFile(canonicalFile, file)
              : Effect.succeed(null),
            (dimensions) => ({
              identity: { device: file.info.dev.toString(), inode: file.info.ino.toString() },
              fileRevision: mediaFileRevision(file.info),
              dimensions,
            }),
          ),
    ),
    Effect.scoped,
    Effect.mapError(
      (cause) => new AssetWorkspaceAssetInspectionError({ resource: input.resource, cause }),
    ),
  );
  if (!opened) {
    return yield* new AssetWorkspaceAssetNotFoundError({
      resource: input.resource,
      checkedPath: input.requestedPath,
    });
  }
  return {
    claims: {
      version: 2 as const,
      kind: "media-file-exact" as const,
      filePath: canonicalFile,
      ...(download ? { download: true } : {}),
      ...opened.identity,
      expiresAt: input.expiresAt,
    },
    fileName: path.basename(canonicalFile),
    fileRevision: opened.fileRevision,
    imageDimensions: opened.dimensions,
  };
});

export const finalizeWorkspaceFileAsset = Effect.fn("AssetAccess.finalizeWorkspaceFileAsset")(
  function* (input: {
    readonly workspaceRoot: string;
    readonly requestedPath: string;
    readonly resource: AssetResource;
    readonly expiresAt: number;
  }) {
    const path = yield* Path.Path;
    const fileSystem = yield* FileSystem.FileSystem;
    const workspacePaths = yield* AssetWorkspace;
    const relativePath = path.isAbsolute(input.requestedPath)
      ? path.relative(input.workspaceRoot, input.requestedPath)
      : input.requestedPath;
    const resolved = yield* workspacePaths
      .resolveRelativePathWithinRoot({ workspaceRoot: input.workspaceRoot, relativePath })
      .pipe(
        Effect.mapError(
          (cause) =>
            new AssetWorkspacePathValidationError({
              resource: input.resource,
              cause,
            }),
        ),
      );
    const isDraftMedia =
      input.resource._tag === "draft-workspace-file" &&
      (input.resource.disposition === "attachment" ||
        isWorkspaceAudioPreviewPath(resolved.relativePath) ||
        isWorkspaceVideoPreviewPath(resolved.relativePath));
    if (!isDraftMedia && !isWorkspacePreviewEntryPath(resolved.relativePath)) {
      return yield* new AssetPreviewTypeValidationError({
        resource: input.resource,
      });
    }
    const canonicalFile = yield* resolveCanonicalWorkspaceFile({
      workspaceRoot: input.workspaceRoot,
      relativePath: resolved.relativePath,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new AssetWorkspaceAssetInspectionError({
            resource: input.resource,
            cause,
          }),
      ),
    );
    if (!canonicalFile) {
      return yield* new AssetWorkspaceAssetNotFoundError({
        resource: input.resource,
      });
    }
    if (isDraftMedia) {
      return yield* finalizeAbsoluteMediaFileAsset({
        ...input,
        requestedPath: canonicalFile,
        expectedCanonicalPath: canonicalFile,
      });
    }
    // The response type follows the file a link points at, so that file must be previewable too.
    if (!isWorkspacePreviewEntryPath(canonicalFile)) {
      return yield* new AssetPreviewTypeValidationError({
        resource: input.resource,
      });
    }
    const canonicalWorkspaceRoot = yield* fileSystem.realPath(input.workspaceRoot).pipe(
      Effect.mapError(
        (cause) =>
          new AssetWorkspaceResolutionError({
            resource: input.resource,
            cause,
          }),
      ),
    );
    const imageDimensions = HEADER_IMAGE_EXTENSIONS.has(
      path.extname(resolved.relativePath).toLowerCase(),
    )
      ? yield* readImageDimensionsFromHeader(canonicalFile)
      : null;
    if (!/\.html?$/i.test(resolved.relativePath)) {
      return {
        claims: {
          version: 2 as const,
          kind: "workspace-file-exact" as const,
          workspaceRoot: canonicalWorkspaceRoot,
          relativePath: resolved.relativePath,
          expiresAt: input.expiresAt,
        },
        fileName: path.basename(resolved.relativePath),
        imageDimensions,
        fileRevision: undefined,
      };
    }
    const revisions = yield* WorkspacePreviewRevisions.WorkspacePreviewRevisions;
    return {
      claims: {
        version: 2 as const,
        kind: "workspace-file" as const,
        workspaceRoot: canonicalWorkspaceRoot,
        baseRelativePath: path.dirname(resolved.relativePath),
        entryFileName: path.basename(resolved.relativePath),
        expiresAt: input.expiresAt,
      },
      fileName: path.basename(resolved.relativePath),
      imageDimensions,
      fileRevision: yield* revisions.revision({
        workspaceRoot: canonicalWorkspaceRoot,
        entryRelativePath: resolved.relativePath,
      }),
    };
  },
);
