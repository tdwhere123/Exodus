// @effect-diagnostics nodeBuiltinImport:off - GPU caches must be cleared synchronously before Chromium opens them on the first event-loop turn.
import * as NodeFS from "node:fs";
import { RELEASE_HOME_NAME } from "@exodus/shared/devHome";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

export class DesktopUserDataInitializationError extends Schema.TaggedError<DesktopUserDataInitializationError>()(
  "DesktopUserDataInitializationError",
  {
    operation: Schema.Literals(["inspect", "read", "create-directory", "write"]),
    resourcePath: Schema.String,
    category: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message() {
    return `Could not initialize Electron user data during ${this.operation} at ${this.resourcePath} (${this.category}).`;
  }

  static fromFileSystem(
    cause: PlatformError.PlatformError,
    operation: DesktopUserDataInitializationError["operation"],
    resourcePath: string,
  ) {
    return new DesktopUserDataInitializationError({
      operation,
      resourcePath,
      category: cause.reason._tag,
      cause,
    });
  }
}

export const resolveUserDataPath = Effect.fn("desktop.userData.resolveUserDataPath")(
  function* (input: {
    readonly appDataDirectory: string;
    readonly isDevelopment: boolean;
    readonly platform: NodeJS.Platform;
    readonly homeDirectory?: string;
    readonly baseDir?: string;
  }) {
    const path = yield* Path.Path;
    if (input.baseDir !== undefined && input.homeDirectory !== undefined) {
      const defaultReleaseBaseDir = path.resolve(path.join(input.homeDirectory, RELEASE_HOME_NAME));
      if (path.resolve(input.baseDir) !== defaultReleaseBaseDir) {
        return path.join(input.baseDir, "electron-userdata");
      }
    }
    return path.join(
      input.appDataDirectory,
      input.isDevelopment ? "exodus-dev" : RELEASE_HOME_NAME.slice(1),
    );
  },
);

const GPU_CACHE_DIRECTORIES = [
  "GPUCache",
  "GrShaderCache",
  "ShaderCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "GPUPersistentCache",
];

// Keyed on Electron, not Chromium: Electron patches ship Chromium backports under the same Chrome version.
export const clearStaleGpuCaches = Effect.fn("desktop.userData.clearStaleGpuCaches")(
  function* (input: { readonly userDataPath: string; readonly electronVersion: string }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const markerPath = path.join(input.userDataPath, "gpu-cache-electron-version");
    const cachedVersion = yield* fs.readFileString(markerPath).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.undefined,
      ),
    );
    if (cachedVersion !== undefined && cachedVersion.trim() === input.electronVersion) return;
    for (const name of GPU_CACHE_DIRECTORIES) {
      yield* fs.remove(path.join(input.userDataPath, name), { recursive: true, force: true });
    }
    yield* fs.makeDirectory(input.userDataPath, { recursive: true });
    yield* fs.writeFileString(markerPath, input.electronVersion);
  },
  (effect, input) =>
    effect.pipe(
      Effect.catch((error) =>
        Effect.logWarning("could not clear stale GPU caches", {
          userDataPath: input.userDataPath,
          electronVersion: input.electronVersion,
          error: error.message,
        }),
      ),
    ),
);

export const clearStaleGpuCachesSync = (input: {
  readonly userDataPath: string;
  readonly electronVersion: string;
}) => clearStaleGpuCaches(input).pipe(Effect.provideService(FileSystem.FileSystem, syncFileSystem));

function syncErrorTag(cause: unknown): PlatformError.SystemErrorTag {
  switch ((cause as NodeJS.ErrnoException | undefined)?.code) {
    case "EEXIST":
      return "AlreadyExists";
    case "ENOENT":
      return "NotFound";
    case "EACCES":
    case "EPERM":
      return "PermissionDenied";
    default:
      return "Unknown";
  }
}

function runSyncFs<A>(method: string, pathOrDescriptor: string, run: () => A) {
  return Effect.try({
    try: run,
    catch: (cause) =>
      PlatformError.systemError({
        _tag: syncErrorTag(cause),
        module: "FileSystem",
        method,
        pathOrDescriptor,
        cause,
      }),
  });
}

const syncFileSystem = FileSystem.makeNoop({
  readFileString: (filePath) =>
    runSyncFs("readFileString", filePath, () => NodeFS.readFileSync(filePath, "utf8")),
  makeDirectory: (dirPath, options) =>
    runSyncFs(
      "makeDirectory",
      dirPath,
      () => void NodeFS.mkdirSync(dirPath, { recursive: options?.recursive ?? false }),
    ),
  remove: (filePath, options) =>
    runSyncFs("remove", filePath, () =>
      NodeFS.rmSync(filePath, {
        recursive: options?.recursive ?? false,
        force: options?.force ?? false,
      }),
    ),
  writeFileString: (filePath, data, options) =>
    runSyncFs("writeFileString", filePath, () =>
      NodeFS.writeFileSync(filePath, data, { flag: options?.flag ?? "w" }),
    ),
});
