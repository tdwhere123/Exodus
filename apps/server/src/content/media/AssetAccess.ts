import {
  AssetAttachmentNotFoundError,
  AssetPreviewTypeValidationError,
  AssetProjectFaviconInspectionError,
  AssetProjectFaviconNotFoundError,
  AssetProjectFaviconResolutionError,
  AssetSigningKeyLoadError,
  AssetSourceControlMediaUrlValidationError,
  AssetWorkspaceAssetInspectionError,
  AssetWorkspaceAssetNotFoundError,
  AssetWorkspaceContextNotFoundError,
  AssetWorkspaceResolutionError,
  AssetWorkspaceRootNormalizationError,
  SOURCE_CONTROL_MEDIA_ASSET,
  type AssetResource,
} from "@exodus/contracts/content";
import type { BindingId, BotId } from "@exodus/contracts/protocol/identity";
import { expandHomePath } from "@exodus/provider-core/server/pathExpansion";
import {
  hostPreviewMimeTypeFromExtension,
  isWorkspacePreviewEntryPath,
} from "@exodus/shared/filePreview";
import * as HostProcess from "@exodus/shared/HostProcess";
import { readImageDimensions, type ImageDimensions } from "@exodus/shared/imageDimensions";
import {
  isProjectFaviconPath,
  PROJECT_FAVICON_FALLBACK_MARKER,
} from "@exodus/shared/projectFavicon";
import { builtInSourceControlDefinitions as sourceControlDefinitions } from "@exodus/source-control-definitions/registry";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { base64UrlEncode } from "../../access/session/sessionCookie.ts";
import { findThemeBackground } from "../../host/settings/environmentTheme.ts";
import * as ServerConfig from "../../platform/config/ServerConfig.ts";
import { toHostDrivePath } from "../../platform/filesystem/hostDrivePath.ts";
import {
  inspectManagedAttachment,
  openManagedAttachment,
} from "../attachment/managedAttachment.ts";
import {
  canReadThreadAsset,
  toThreadAssetOwner,
  toThreadAssetViewer,
} from "../attachment/threadAssetAuthorization.ts";
import {
  decodeClaims,
  decodeRelativePath,
  encodeAssetClaims,
  finalizeAbsoluteMediaFileAsset,
  finalizeWorkspaceFileAsset,
  isPreviewDependencyPath,
  openAssetFile,
  projectFaviconAsset,
  readToolOutputImage,
  resolveCanonicalFile,
  resolveCanonicalWorkspaceFile,
  resolveCanonicalWorkspaceFileForRequest,
  type AssetClaims,
  type ResolvedAsset,
} from "./assetClaims.ts";
import * as AssetSigner from "./AssetSigner.ts";
import { AssetFavicon, AssetWorkspace } from "./assetWorkspace.ts";
import { openMediaFile } from "./MediaFile.ts";
import * as NativeAppIconResolver from "./NativeAppIconResolver.ts";
import * as WorkspacePreviewRevisions from "./WorkspacePreviewRevisions.ts";

export { type ResolvedAsset } from "./assetClaims.ts";

export const ASSET_ROUTE_PREFIX = "/api/assets";

const ASSET_TOKEN_TTL_MS = 60 * 60 * 1000;
const PROJECT_FAVICON_TOKEN_BUCKET_MS = 30 * 60 * 1000;
const HTML_ATTACHMENT_TOKEN_BUCKET_MS = 30 * 60 * 1000;
const PROJECT_FAVICON_VERSION_PREFIX = "v";

interface IssueAssetUrlInput {
  readonly resource: AssetResource;
  readonly workspaceRoot?: string;
  readonly projectFaviconPath?: string;
  /** Where a cloned project's checkout stands, while the clone tracker still knows it. */
  readonly projectCheckout?: "pending" | "cloned";
  readonly viewerBindingId?: BindingId;
  readonly viewerBotId?: BotId;
}

interface PreparedAssetClaims {
  readonly claims: AssetClaims;
  readonly fileName: string;
  readonly sourcePath?: string | undefined;
  readonly imageDimensions: ImageDimensions | null;
  readonly fileRevision?: string | undefined;
}

const normalizeRoot = Effect.fnUntraced(function* (workspaceRoot: string, resource: AssetResource) {
  const workspacePaths = yield* AssetWorkspace;
  return yield* workspacePaths
    .normalizeWorkspaceRoot(workspaceRoot)
    .pipe(
      Effect.mapError((cause) => new AssetWorkspaceRootNormalizationError({ resource, cause })),
    );
});

const issueMediaFileClaims = Effect.fnUntraced(function* (
  resource: Extract<AssetResource, { readonly _tag: "media-file" }>,
  workspaceRoot: string | undefined,
  expiresAt: number,
) {
  const path = yield* Path.Path;
  let requestedPath = expandHomePath(
    yield* toHostDrivePath(resource.path),
    yield* HostProcess.HomeDirectory,
  );
  if (!path.isAbsolute(requestedPath)) {
    if (!workspaceRoot) return yield* new AssetWorkspaceContextNotFoundError({ resource });
    requestedPath = path.resolve(yield* normalizeRoot(workspaceRoot, resource), requestedPath);
  }
  return yield* finalizeAbsoluteMediaFileAsset({
    requestedPath,
    workspaceRoot,
    resource,
    expiresAt,
  });
});

const issueDraftWorkspaceFileClaims = Effect.fnUntraced(function* (
  resource: Extract<AssetResource, { readonly _tag: "draft-workspace-file" }>,
  workspaceRoot: string | undefined,
  expiresAt: number,
) {
  const path = yield* Path.Path;
  const draftWorkspaceRoot = workspaceRoot ?? resource.cwd;
  const hostPath =
    resource.path.startsWith("~/") || resource.path.startsWith("~\\")
      ? expandHomePath(resource.path, yield* HostProcess.HomeDirectory)
      : yield* toHostDrivePath(resource.path);
  if (path.isAbsolute(hostPath)) {
    return yield* finalizeAbsoluteMediaFileAsset({
      requestedPath: hostPath,
      workspaceRoot: draftWorkspaceRoot,
      resource,
      expiresAt,
    });
  }
  return yield* finalizeWorkspaceFileAsset({
    workspaceRoot: yield* normalizeRoot(draftWorkspaceRoot, resource),
    requestedPath: resource.path,
    resource,
    expiresAt,
  });
});

const issueProjectFaviconClaims = Effect.fnUntraced(function* (
  resource: Extract<AssetResource, { readonly _tag: "project-favicon" }>,
  projectFaviconPath: string | undefined,
  projectCheckout: "pending" | "cloned" | undefined,
  expiresAt: number,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspaceRoot = yield* normalizeRoot(resource.cwd, resource);
  const favicons = yield* AssetFavicon;
  // A lookup in a half-cloned checkout would cache a miss that outlives the clone.
  // Once it lands, a miss cached before (by enrichment) is stale too.
  if (projectCheckout === "cloned") yield* favicons.invalidate(workspaceRoot);
  const faviconPath =
    projectCheckout === "pending"
      ? null
      : yield* favicons
          .resolvePath(workspaceRoot, projectFaviconPath ?? undefined)
          .pipe(
            Effect.mapError((cause) => new AssetProjectFaviconResolutionError({ resource, cause })),
          );
  const isExternalOverride =
    faviconPath !== null &&
    projectFaviconPath !== undefined &&
    path.isAbsolute(projectFaviconPath) &&
    path.normalize(faviconPath) === path.normalize(projectFaviconPath);
  const relativePath =
    faviconPath && !isExternalOverride ? path.relative(workspaceRoot, faviconPath) : null;
  const sourceFaviconPath = isExternalOverride ? faviconPath : relativePath;
  if (sourceFaviconPath && !isProjectFaviconPath(sourceFaviconPath)) {
    return yield* new AssetPreviewTypeValidationError({ resource });
  }
  const canonicalFaviconPath = sourceFaviconPath
    ? yield* (
        isExternalOverride
          ? resolveCanonicalFile(sourceFaviconPath)
          : resolveCanonicalWorkspaceFile({ workspaceRoot, relativePath: sourceFaviconPath })
      ).pipe(
        Effect.mapError((cause) => new AssetProjectFaviconInspectionError({ resource, cause })),
      )
    : null;
  if (sourceFaviconPath && !canonicalFaviconPath) {
    return yield* new AssetProjectFaviconNotFoundError({ resource });
  }
  const claims: AssetClaims =
    isExternalOverride && canonicalFaviconPath
      ? {
          version: 1,
          kind: "project-favicon-external",
          filePath: canonicalFaviconPath,
          expiresAt,
        }
      : {
          version: 1,
          kind: "project-favicon",
          workspaceRoot: yield* fileSystem
            .realPath(workspaceRoot)
            .pipe(
              Effect.mapError((cause) => new AssetWorkspaceResolutionError({ resource, cause })),
            ),
          relativePath,
          expiresAt,
        };
  let fileName = PROJECT_FAVICON_FALLBACK_MARKER;
  if (sourceFaviconPath && canonicalFaviconPath) {
    const digest = yield* Digest.Digest;
    const faviconBytes = yield* fileSystem
      .readFile(canonicalFaviconPath)
      .pipe(
        Effect.mapError((cause) => new AssetProjectFaviconInspectionError({ resource, cause })),
      );
    const revision = yield* digest.digest(Digest.sha256, faviconBytes).pipe(
      Effect.map(Hex.encode),
      Effect.mapError((cause) => new AssetProjectFaviconInspectionError({ resource, cause })),
    );
    fileName = `${PROJECT_FAVICON_VERSION_PREFIX}${revision}-${path.basename(sourceFaviconPath)}`;
  }
  return {
    claims,
    fileName,
    sourcePath: sourceFaviconPath ?? undefined,
    imageDimensions: null,
  } satisfies PreparedAssetClaims;
});

const issueToolOutputImageClaims = Effect.fnUntraced(function* (
  resource: Extract<AssetResource, { readonly _tag: "tool-output-image" }>,
  expiresAt: number,
) {
  const image = yield* readToolOutputImage(resource).pipe(
    Effect.mapError((cause) => new AssetWorkspaceAssetInspectionError({ resource, cause })),
  );
  if (image === null) return yield* new AssetWorkspaceAssetNotFoundError({ resource });
  return {
    claims: {
      version: 1,
      kind: "tool-output-image",
      threadId: resource.threadId,
      itemId: resource.itemId,
      index: resource.index,
      expiresAt,
    },
    fileName: `image-${resource.index + 1}.${image.mimeType.slice("image/".length)}`,
    imageDimensions: readImageDimensions(image.bytes),
  } satisfies PreparedAssetClaims;
});

const prepareAssetClaims = Effect.fnUntraced(function* (
  input: IssueAssetUrlInput,
  expiresAt: number,
) {
  switch (input.resource._tag) {
    case "media-file":
      return yield* issueMediaFileClaims(input.resource, input.workspaceRoot, expiresAt);
    case "workspace-file": {
      if (!input.workspaceRoot) {
        return yield* new AssetWorkspaceContextNotFoundError({ resource: input.resource });
      }
      return yield* finalizeWorkspaceFileAsset({
        workspaceRoot: yield* normalizeRoot(input.workspaceRoot, input.resource),
        requestedPath: input.resource.path,
        resource: input.resource,
        expiresAt,
      });
    }
    case "draft-workspace-file":
      return yield* issueDraftWorkspaceFileClaims(input.resource, input.workspaceRoot, expiresAt);
    case "attachment": {
      const attachment = yield* inspectManagedAttachment(input.resource);
      if (!attachment) return yield* new AssetAttachmentNotFoundError({ resource: input.resource });
      return {
        claims: {
          version: 1,
          kind: "attachment",
          attachmentId: input.resource.attachmentId,
          ...attachment.delivery,
          expiresAt,
        },
        fileName: attachment.suggestedName,
        imageDimensions: attachment.dimensions,
      } satisfies PreparedAssetClaims;
    }
    case "project-favicon":
      return yield* issueProjectFaviconClaims(
        input.resource,
        input.projectFaviconPath,
        input.projectCheckout,
        expiresAt,
      );
    case "tool-output-image":
      return yield* issueToolOutputImageClaims(input.resource, expiresAt);
    case "environment-theme-background":
      // Published themes go to every client, so any client may read their backgrounds.
      return {
        claims: {
          version: 1,
          kind: "environment-theme-background",
          themeId: input.resource.themeId,
          expiresAt,
        },
        fileName: `${input.resource.themeId}-background`,
        imageDimensions: null,
      } satisfies PreparedAssetClaims;
    case "native-app-icon":
      return {
        claims: { version: 1, kind: "native-app-icon", app: input.resource.app, expiresAt },
        fileName: "native-app-icon.png",
        imageDimensions: null,
      } satisfies PreparedAssetClaims;
    case SOURCE_CONTROL_MEDIA_ASSET: {
      const media = sourceControlDefinitions.mediaUrl(input.resource.url);
      if (media === null) return yield* new AssetSourceControlMediaUrlValidationError({});
      const { _tag, ...resource } = input.resource;
      return {
        claims: {
          version: 1,
          kind: SOURCE_CONTROL_MEDIA_ASSET,
          ...resource,
          url: media.fetchUrl,
          expiresAt,
        },
        fileName: media.fileName,
        imageDimensions: null,
      } satisfies PreparedAssetClaims;
    }
  }
});

const applyAssetClaimPolicy = Effect.fnUntraced(function* (
  initialClaims: AssetClaims,
  input: IssueAssetUrlInput,
  initialExpiresAt: number,
) {
  let claims = initialClaims;
  let expiresAt = initialExpiresAt;
  if (claims.kind === "project-favicon" || claims.kind === "project-favicon-external") {
    const issuedAt = yield* Clock.currentTimeMillis;
    expiresAt =
      (Math.floor(issuedAt / PROJECT_FAVICON_TOKEN_BUCKET_MS) + 2) *
      PROJECT_FAVICON_TOKEN_BUCKET_MS;
    claims = { ...claims, expiresAt };
  }
  if (claims.kind === "attachment" && claims.mimeType === "text/html") {
    // Stable URLs avoid resetting a mounted frame when the client renews its asset query.
    expiresAt =
      Math.ceil(expiresAt / HTML_ATTACHMENT_TOKEN_BUCKET_MS) * HTML_ATTACHMENT_TOKEN_BUCKET_MS;
    claims = { ...claims, expiresAt };
  }
  if (
    claims.kind === "attachment" ||
    claims.kind === "workspace-file" ||
    claims.kind === "workspace-file-exact" ||
    claims.kind === "media-file-exact" ||
    claims.kind === "tool-output-image"
  ) {
    const threadPatch =
      "threadId" in input.resource && claims.kind !== "attachment"
        ? { threadId: input.resource.threadId }
        : {};
    claims = { ...claims, ...threadPatch, ...toThreadAssetViewer(input) };
  }
  return { claims, expiresAt };
});

export const issueAssetUrl = Effect.fn("AssetAccess.issueAssetUrl")(function* (
  input: IssueAssetUrlInput,
) {
  const initialExpiresAt = (yield* Clock.currentTimeMillis) + ASSET_TOKEN_TTL_MS;
  const owner = toThreadAssetOwner(input.resource, input);
  if (owner && !(yield* canReadThreadAsset(owner).pipe(Effect.orElseSucceed(() => false)))) {
    return yield* input.resource._tag === "attachment"
      ? new AssetAttachmentNotFoundError({ resource: input.resource })
      : new AssetWorkspaceAssetNotFoundError({ resource: input.resource });
  }
  const prepared: PreparedAssetClaims = yield* prepareAssetClaims(input, initialExpiresAt);
  const { claims, expiresAt } = yield* applyAssetClaimPolicy(
    prepared.claims,
    input,
    initialExpiresAt,
  );
  const encodedPayload = base64UrlEncode(encodeAssetClaims(claims));
  const signer = yield* AssetSigner.AssetSigner;
  const signature = yield* signer
    .sign(encodedPayload)
    .pipe(
      Effect.mapError((cause) => new AssetSigningKeyLoadError({ resource: input.resource, cause })),
    );
  const token = `${encodedPayload}.${signature}`;
  return {
    relativeUrl: `${ASSET_ROUTE_PREFIX}/${token}/${encodeURIComponent(prepared.fileName)}`,
    expiresAt,
    ...(prepared.sourcePath !== undefined ? { sourcePath: prepared.sourcePath } : {}),
    ...(prepared.imageDimensions !== null ? { imageDimensions: prepared.imageDimensions } : {}),
    ...(prepared.fileRevision !== undefined ? { fileRevision: prepared.fileRevision } : {}),
  };
});

type PathBasedClaims = Extract<
  AssetClaims,
  { readonly kind: "media-file-exact" | "workspace-file-exact" | "workspace-file" }
>;

const resolveStaticAssetClaim = Effect.fnUntraced(function* (
  claims: Exclude<AssetClaims, PathBasedClaims>,
) {
  if (claims.kind === "attachment") {
    const attachment = yield* openManagedAttachment(claims.attachmentId);
    return attachment
      ? ({
          kind: "file",
          ...attachment,
          attachment: true,
          protected: true,
          ...(claims.download ? { download: true } : {}),
          ...(claims.fileName !== undefined ? { fileName: claims.fileName } : {}),
          ...(claims.mimeType !== undefined ? { mimeType: claims.mimeType } : {}),
        } satisfies ResolvedAsset)
      : null;
  }
  if (claims.kind === "project-favicon") {
    if (claims.relativePath === null) return null;
    const faviconPath = yield* resolveCanonicalWorkspaceFileForRequest({
      workspaceRoot: claims.workspaceRoot,
      relativePath: claims.relativePath,
    });
    return faviconPath ? yield* projectFaviconAsset(faviconPath) : null;
  }
  if (claims.kind === "project-favicon-external") {
    const faviconPath = yield* resolveCanonicalFile(claims.filePath).pipe(
      Effect.tapError((cause) =>
        Effect.logError("Failed to resolve canonical asset path.", {
          filePath: claims.filePath,
          cause,
        }),
      ),
      Effect.orElseSucceed(() => null),
    );
    return faviconPath === claims.filePath ? yield* projectFaviconAsset(faviconPath) : null;
  }
  if (claims.kind === SOURCE_CONTROL_MEDIA_ASSET) {
    const { version: _version, ...media } = claims;
    return { ...media, kind: "source-control-media" } satisfies ResolvedAsset;
  }
  if (claims.kind === "tool-output-image") {
    const image = yield* readToolOutputImage(claims).pipe(
      Effect.tapError((cause) =>
        Effect.logError("Failed to read tool output image.", {
          threadId: claims.threadId,
          itemId: claims.itemId,
          cause,
        }),
      ),
      Effect.orElseSucceed(() => null),
    );
    return image ? ({ kind: "bytes", ...image, protected: true } satisfies ResolvedAsset) : null;
  }
  if (claims.kind === "environment-theme-background") {
    const config = yield* ServerConfig.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    // The themes directory may be a symlink; openMediaFile refuses any path that is not canonical.
    const themesDir = yield* fileSystem
      .realPath(config.environmentThemesDir)
      .pipe(Effect.orElseSucceed(() => null));
    const background = themesDir === null ? null : findThemeBackground(themesDir, claims.themeId);
    if (background === null) return null;
    const file = yield* openMediaFile(background.path).pipe(
      Effect.tapError((cause) =>
        Effect.logError("Failed to open theme background.", { path: background.path, cause }),
      ),
      Effect.orElseSucceed(() => null),
    );
    return file ? ({ kind: "file", path: background.path, file } satisfies ResolvedAsset) : null;
  }
  const nativeAppIconResolver = yield* NativeAppIconResolver.NativeAppIconResolver;
  const iconPath = yield* nativeAppIconResolver.resolve(claims.app);
  return iconPath ? ({ kind: "file", path: iconPath } satisfies ResolvedAsset) : null;
});

const resolveMediaFileExactClaim = Effect.fnUntraced(function* (
  claims: Extract<AssetClaims, { readonly kind: "media-file-exact" }>,
  decodedPath: string,
  path: Path.Path,
  isProtected: boolean,
) {
  if (decodedPath !== path.basename(claims.filePath)) return null;
  const canonicalFile = yield* resolveCanonicalFile(claims.filePath).pipe(
    Effect.tapError((cause) =>
      Effect.logError("Failed to resolve canonical media path.", {
        filePath: claims.filePath,
        cause,
      }),
    ),
    Effect.orElseSucceed(() => null),
  );
  if (canonicalFile !== claims.filePath) return null;
  const mimeType = claims.download
    ? "application/octet-stream"
    : hostPreviewMimeTypeFromExtension(path.extname(canonicalFile));
  if (!mimeType) return null;
  const file = yield* openMediaFile(canonicalFile, claims).pipe(
    Effect.tapError((cause) =>
      Effect.logError("Failed to open canonical media file.", { filePath: canonicalFile, cause }),
    ),
    Effect.orElseSucceed(() => null),
  );
  return file
    ? ({
        kind: "file",
        path: canonicalFile,
        mimeType,
        file,
        ...(isProtected ? { protected: true } : {}),
        ...(claims.download ? { download: true, fileName: path.basename(canonicalFile) } : {}),
      } satisfies ResolvedAsset)
    : null;
});

const resolveWorkspacePreviewDependencyClaim = Effect.fnUntraced(function* (
  claims: Extract<AssetClaims, { readonly kind: "workspace-file" }>,
  decodedPath: string,
  path: Path.Path,
  isProtected: boolean,
) {
  if (!isPreviewDependencyPath(decodedPath, path)) return null;
  const joinedRelativePath =
    claims.baseRelativePath === "." ? decodedPath : path.join(claims.baseRelativePath, decodedPath);
  if (claims.entryFileName !== undefined) {
    // Before the file is resolved and read, so the recorded state is never newer than the response.
    const revisions = yield* WorkspacePreviewRevisions.WorkspacePreviewRevisions;
    yield* revisions.observe(
      {
        workspaceRoot: claims.workspaceRoot,
        entryRelativePath: path.join(claims.baseRelativePath, claims.entryFileName),
      },
      joinedRelativePath,
    );
  }
  const workspaceFile = yield* resolveCanonicalWorkspaceFileForRequest({
    workspaceRoot: claims.workspaceRoot,
    relativePath: joinedRelativePath,
    previewBaseRelativePath: claims.baseRelativePath,
  });
  if (workspaceFile === null) return null;
  const asset = yield* openAssetFile(workspaceFile);
  return (
    asset &&
    ({
      ...asset,
      renderIntent: "file-preview",
      ...(isProtected ? { protected: true } : {}),
    } satisfies ResolvedAsset)
  );
});

const asResolvedAsset = (asset: ResolvedAsset | null): ResolvedAsset | null => asset;

export const resolveAsset = Effect.fn("AssetAccess.resolveAsset")(function* (
  token: string,
  relativePath: string,
) {
  const [encodedPayload, signature] = token.split(".");
  if (!encodedPayload || !signature) return null;

  const signer = yield* AssetSigner.AssetSigner;
  const verified = yield* signer.verify(encodedPayload, signature).pipe(
    Effect.tapError((cause) => Effect.logError("Failed to load the asset signing key.", { cause })),
    Effect.orElseSucceed(() => false),
  );
  if (!verified) return null;

  const claims = decodeClaims(encodedPayload);
  if (!claims || claims.expiresAt <= (yield* Clock.currentTimeMillis)) return null;

  const owner = toThreadAssetOwner(claims);
  if (owner && !(yield* canReadThreadAsset(owner).pipe(Effect.orElseSucceed(() => false))))
    return null;

  if (
    claims.kind !== "media-file-exact" &&
    claims.kind !== "workspace-file-exact" &&
    claims.kind !== "workspace-file"
  ) {
    return asResolvedAsset(yield* resolveStaticAssetClaim(claims));
  }

  const decodedPath = decodeRelativePath(relativePath);
  if (decodedPath === null) return null;
  const path = yield* Path.Path;
  const isProtected = Boolean(owner);
  if (claims.kind === "media-file-exact") {
    return asResolvedAsset(
      yield* resolveMediaFileExactClaim(claims, decodedPath, path, isProtected),
    );
  }
  if (claims.kind === "workspace-file-exact") {
    if (decodedPath !== path.basename(claims.relativePath)) return null;
    const exactWorkspaceFile = yield* resolveCanonicalWorkspaceFileForRequest({
      workspaceRoot: claims.workspaceRoot,
      relativePath: claims.relativePath,
    });
    // Checked again here: a link can be repointed after its URL was issued.
    if (!exactWorkspaceFile || !isWorkspacePreviewEntryPath(exactWorkspaceFile)) return null;
    const asset = yield* openAssetFile(exactWorkspaceFile);
    return asResolvedAsset(asset && { ...asset, ...(isProtected ? { protected: true } : {}) });
  }
  return asResolvedAsset(
    yield* resolveWorkspacePreviewDependencyClaim(claims, decodedPath, path, isProtected),
  );
});
