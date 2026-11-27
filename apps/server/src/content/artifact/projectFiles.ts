import type { ProjectId, ThreadId } from "@exodus/contracts/protocol/identity";
import { isNetworkPath } from "@exodus/shared/path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { openMediaFile, streamMediaFile, type OpenMediaFile } from "../media/MediaFile.ts";
import { canReadThreadAsset } from "../attachment/threadAssetAuthorization.ts";
import * as ServerConfig from "../../platform/config/ServerConfig.ts";
import * as SourceAuthorization from "../../access/disclosure/SourceAuthorization.ts";
import { isWithinRoot } from "../../platform/filesystem/rootPath.ts";

export class HtmlRenderPathDeniedError extends Schema.TaggedError<HtmlRenderPathDeniedError>()(
  "HtmlRenderPathDeniedError",
  { reason: Schema.Literals(["access_mode", "project_scope"]) },
) {
  override get message(): string {
    return this.reason === "access_mode"
      ? "Pass self-contained html: only full-access threads may read local files for HTML rendering."
      : "The path is not a readable HTML document or image within the binding's authorized project.";
  }
}

export interface HtmlFileCaller {
  readonly threadId: ThreadId;
  readonly fullAccess: boolean;
  readonly executionCredential?: Parameters<
    SourceAuthorization.SourceAuthorization["Service"]["authorizeExecution"]
  >[0];
}

const PROTECTED_COMPONENT =
  /^(?:\.exodus|\.t3|\.pi|\.codex|\.claude|\.ssh|\.gnupg|\.git|\.env(?:\..*)?)$/i;
const POSIX_INTERNAL_ROOTS = [
  "/etc",
  "/proc",
  "/sys",
  "/dev",
  "/run",
  "/root",
  "/private/etc",
  "/private/var/db",
];

export class HtmlProjectFiles extends Context.Service<
  HtmlProjectFiles,
  {
    readonly scratchRoot: string;
    readonly isScratchProject: (projectId: ProjectId) => Effect.Effect<boolean>;
    readonly getProject: (projectId: ProjectId) => Effect.Effect<
      Option.Option<{ readonly workspaceRoot: string }>,
      Error
    >;
  }
>()("@exodus/server/content/artifact/projectFiles/HtmlProjectFiles") {}

export const makeOpenProjectFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  // Inline-only runtimes can omit these services. Disk access then fails closed.
  const sourceAuthorization = Option.getOrUndefined(
    yield* Effect.serviceOption(SourceAuthorization.SourceAuthorization),
  );
  const projectFiles = Option.getOrUndefined(yield* Effect.serviceOption(HtmlProjectFiles));
  const sql = Option.getOrUndefined(yield* Effect.serviceOption(SqlClient.SqlClient));

  const configuredInternalRoots = [
    config.stateDir,
    config.secretsDir,
    config.attachmentsDir,
    config.logsDir,
    config.browserArtifactsDir,
    config.worktreeCheckoutCacheDir,
    config.providerStatusCacheDir,
    ...(projectFiles === undefined ? [] : [projectFiles.scratchRoot]),
  ].map((root) => path.resolve(root));
  const protectedPath = (candidate: string, roots: ReadonlyArray<string>) =>
    candidate.split(/[\\/]/).some((component) => PROTECTED_COMPONENT.test(component)) ||
    (path.sep === "/" &&
      POSIX_INTERNAL_ROOTS.some((root) => isWithinRoot(path, candidate, root))) ||
    (path.sep === "\\" && /^[a-z]:\\(?:Windows|ProgramData)(?:\\|$)/i.test(candidate)) ||
    roots.some((root) => isWithinRoot(path, candidate, root));

  return Effect.fn("HtmlRender.openProjectFile")(function* (
    caller: HtmlFileCaller | undefined,
    requestedPath: string,
  ) {
    const denied = new HtmlRenderPathDeniedError({ reason: "project_scope" });
    if (caller?.fullAccess === false)
      return yield* new HtmlRenderPathDeniedError({ reason: "access_mode" });
    if (!caller || !sourceAuthorization || !projectFiles) return yield* denied;
    const live = yield* sourceAuthorization
      .readLiveCallerByThread(caller.threadId)
      .pipe(Effect.mapError(() => denied));
    if (!live?.projectId) return yield* denied;
    const projectId = live.projectId;
    if (caller.executionCredential !== undefined) {
      const execution = yield* sourceAuthorization
        .authorizeExecution(caller.executionCredential)
        .pipe(Effect.mapError(() => denied));
      if (execution.decision !== "allow" || execution.subject !== "exodus") return yield* denied;
    }
    const decision = yield* sourceAuthorization
      .authorizeProjectAccess(live, projectId)
      .pipe(Effect.mapError(() => denied));
    if (decision.decision !== "allow" || (yield* projectFiles.isScratchProject(projectId)))
      return yield* denied;
    if (
      live.kind === "room_member" &&
      (!sql ||
        !(yield* canReadThreadAsset({ threadId: caller.threadId }).pipe(
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.mapError(() => denied),
        )))
    )
      return yield* denied;

    const project = yield* projectFiles.getProject(projectId).pipe(Effect.mapError(() => denied));
    if (Option.isNone(project) || !path.isAbsolute(requestedPath) || isNetworkPath(requestedPath))
      return yield* denied;
    const root = path.resolve(project.value.workspaceRoot);
    const requested = path.resolve(requestedPath);
    if (
      isNetworkPath(root) ||
      protectedPath(root, configuredInternalRoots) ||
      protectedPath(requested, configuredInternalRoots)
    )
      return yield* denied;
    const canonicalRoot = yield* fs.realPath(root).pipe(Effect.mapError(() => denied));
    if (
      canonicalRoot === path.parse(canonicalRoot).root ||
      (!isWithinRoot(path, requested, root) && !isWithinRoot(path, requested, canonicalRoot))
    )
      return yield* denied;

    const canonicalInternalRoots = yield* Effect.forEach(configuredInternalRoots, (internalRoot) =>
      fs.realPath(internalRoot).pipe(Effect.orElseSucceed(() => internalRoot)),
    );
    if (protectedPath(canonicalRoot, canonicalInternalRoots)) return yield* denied;
    const canonical = yield* fs.realPath(requested).pipe(
      Effect.catchTags({
        PlatformError: (error) =>
          error.reason._tag === "NotFound" ? Effect.succeed(null) : Effect.fail(denied),
      }),
    );
    if (canonical === null) return null;
    if (
      !isWithinRoot(path, canonical, canonicalRoot) ||
      protectedPath(canonical, canonicalInternalRoots)
    )
      return yield* denied;

    const file = yield* openMediaFile(canonical).pipe(Effect.mapError(() => denied));
    if (file === null) return null;
    if (file.info.nlink !== 1n) return yield* denied;
    return { file, canonical };
  });
});

export type OpenHtmlProjectFile = Effect.Success<typeof makeOpenProjectFile>;

export const readOpenedProjectFile = (file: OpenMediaFile, maxBytes: number) => {
  const stream = streamMediaFile(file, 0n, BigInt(maxBytes));
  return stream === null ? Effect.succeed(new Uint8Array()) : Stream.mkUint8Array(stream);
};
