import * as HostProcess from "@exodus/shared/HostProcess";
import rootPackageJson from "../../../package.json" with { type: "json" };
import desktopPackageJson from "../../../apps/desktop/package.json" with { type: "json" };
import gnomeCaptureBundle from "../../../apps/desktop/gnome-extension/bundle.json" with { type: "json" };
import serverPackageJson from "../../../apps/server/package.json" with { type: "json" };
import { resolveTaggedSourceVersion } from "../../lib/tagged-source-version.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import {
  resolveDesktopBuildIconAssets,
  stageDesktopDmgBackground,
  assertPlatformBuildResources,
} from "./branding.ts";
import {
  bundlesWslRuntime,
  WINDOWS_SERVER_RESOURCE_SOURCE_DIR,
  WINDOWS_SERVER_ASAR_RESOURCE,
  createBuildConfig,
  WSL_RUNTIME_ARCHIVE_EXTRA_RESOURCE,
  WSL_RUNTIME_ARCHIVE_HASH_EXTRA_RESOURCE,
} from "./builder-config.ts";
import { stageMacPasskeys } from "./mac-passkeys.ts";
import {
  type ResolvedBuildOptions,
  RepoRoot,
  PLATFORM_CONFIG,
  UnsupportedDesktopBuildPlatformError,
} from "./build-options.ts";
import {
  readWorkspaceConfig,
  type StagePackageJson,
  encodeJsonString,
  stageKeyringNativeBinaries,
} from "./stage-workspace.ts";
import { deployFrozenRuntime } from "../runtime/frozen.ts";
import { resolveGitCommitHash } from "./build-process.ts";
import {
  preflightLinuxDesktopBuild,
  preflightMacDesktopBuild,
  preflightWindowsDesktopBuild,
} from "./prerequisites.ts";
import {
  stageResourceMonitor,
  stageLinuxCaptureHelper,
  stageBrowserSecret,
  stageAppleSpeech,
} from "./native-resources.ts";
import { stageWindowsServerSidecar, stageWslRuntimeArchive } from "./windows-sidecar.ts";
import { stagePiNativeSearch } from "../native-search/pi-native-search.ts";

export const prepareDesktopStage = Effect.fn("desktopArtifact.prepareDesktopStage")(function* (
  options: ResolvedBuildOptions,
) {
  const repoRoot = yield* RepoRoot;
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const hostPlatform = yield* HostProcess.Platform;
  if (hostPlatform === "linux" && options.platform === "linux") {
    yield* preflightLinuxDesktopBuild(options.arch);
  }
  if (hostPlatform === "darwin" && options.platform === "mac") {
    yield* preflightMacDesktopBuild(options.arch);
  }
  if (hostPlatform === "win32" && options.platform === "win") {
    yield* preflightWindowsDesktopBuild({
      arch: options.arch,
      bundlesWslRuntime: bundlesWslRuntime({
        platform: options.platform,
        runtimeArchivePath: options.wslRuntime,
      }),
    });
  }
  // Validate the source policy used by the frozen native deploy.
  yield* readWorkspaceConfig();

  const platformConfig = PLATFORM_CONFIG[options.platform];
  if (!platformConfig) {
    return yield* new UnsupportedDesktopBuildPlatformError({
      platform: options.platform,
    });
  }

  const electronVersion = desktopPackageJson.dependencies.electron;

  const appVersion =
    options.version ?? resolveTaggedSourceVersion(repoRoot, serverPackageJson.version);
  const iconAssets = resolveDesktopBuildIconAssets(appVersion);
  const commitHash = yield* resolveGitCommitHash(repoRoot);
  const mkdir = options.keepStage ? fs.makeTempDirectory : fs.makeTempDirectoryScoped;
  const stageRoot = yield* mkdir({
    prefix: `exodus-desktop-${options.platform}-stage-`,
  });

  const stageAppDir = path.join(stageRoot, "app");
  const stageResourcesDir = path.join(stageAppDir, "apps/desktop/resources");
  const distDirs = {
    desktopDist: path.join(repoRoot, "apps/desktop/dist-electron"),
    desktopResources: path.join(repoRoot, "apps/desktop/resources"),
    serverDist: path.join(repoRoot, "apps/server/dist"),
  };
  return {
    options,
    repoRoot,
    path,
    fs,
    hostPlatform,
    platformConfig,
    electronVersion,
    appVersion,
    iconAssets,
    commitHash,
    stageRoot,
    stageAppDir,
    stageResourcesDir,
    distDirs,
  };
});

export type DesktopStage = Effect.Success<ReturnType<typeof prepareDesktopStage>>;

export const deployDesktopRuntime = Effect.fn("desktopArtifact.deployRuntime")(function* (
  stage: DesktopStage,
) {
  return yield* deployFrozenRuntime({
    repoRoot: stage.repoRoot,
    destination: stage.stageAppDir,
    kind: stage.options.platform === "win" ? "desktop" : "merged",
    platform: stage.options.platform,
    arch: stage.options.arch,
    verbose: stage.options.verbose,
  });
});

export const stageAppResources = Effect.fn("desktopArtifact.stageAppResources")(function* (
  stage: DesktopStage,
) {
  const { fs, path, options, repoRoot, distDirs, stageAppDir, stageResourcesDir, iconAssets } =
    stage;
  yield* fs.makeDirectory(path.join(stageAppDir, "apps/desktop"), { recursive: true });
  if (options.platform !== "win") {
    yield* fs.makeDirectory(path.join(stageAppDir, "apps/server"), { recursive: true });
  }

  yield* Effect.log("[desktop-artifact] Staging release app...");
  yield* fs.copy(distDirs.desktopDist, path.join(stageAppDir, "apps/desktop/dist-electron"));
  yield* fs.copy(distDirs.desktopResources, stageResourcesDir);
  if (options.platform === "linux") {
    const extensionDir = path.join(stageAppDir, "apps/desktop/gnome-extension");
    yield* fs.makeDirectory(extensionDir, { recursive: true });
    for (const file of gnomeCaptureBundle.files) {
      yield* fs.copyFile(
        path.join(repoRoot, "apps/desktop/gnome-extension", file),
        path.join(extensionDir, file),
      );
    }
  }
  if (options.platform === "mac" && options.target === "dmg") {
    yield* stageDesktopDmgBackground(stageResourcesDir, options.verbose);
  }
  if (options.platform !== "win") {
    const serverDist = path.join(stageAppDir, "apps/server/dist");
    yield* fs.copy(distDirs.serverDist, serverDist);
    yield* stagePiNativeSearch(serverDist, options.platform, options.arch);
  }
  yield* stageResourceMonitor({
    repoRoot,
    stageResourcesDir,
    platform: options.platform,
    arch: options.arch,
    verbose: options.verbose,
  });
  if (options.platform === "linux") {
    for (const backend of ["kde", "hyprland"] as const)
      yield* stageLinuxCaptureHelper({
        backend,
        repoRoot,
        stageResourcesDir,
        arch: options.arch,
        verbose: options.verbose,
      });
  }
  yield* stageBrowserSecret({
    repoRoot,
    stageResourcesDir,
    platform: options.platform,
    arch: options.arch,
    verbose: options.verbose,
  });
  yield* stageAppleSpeech({
    repoRoot,
    stageResourcesDir,
    platform: options.platform,
    arch: options.arch,
    verbose: options.verbose,
  });

  yield* assertPlatformBuildResources(
    options.platform,
    stageResourcesDir,
    {
      macIconPng: path.join(repoRoot, iconAssets.macIconPng),
      linuxIconPng: path.join(repoRoot, iconAssets.linuxIconPng),
      windowsIconIco: path.join(repoRoot, iconAssets.windowsIconIco),
    },
    options.verbose,
  );

  // electron-builder is filtering out stageResourcesDir directory in the AppImage for production
  const stageProdResourcesDir = path.join(stageAppDir, "apps/desktop/prod-resources");
  yield* fs.copy(stageResourcesDir, stageProdResourcesDir);
});

export const writeStageManifests = Effect.fn("desktopArtifact.writeStageManifests")(function* (
  stage: DesktopStage,
  stageDependencies: Record<string, string>,
) {
  const { options, repoRoot, stageAppDir, fs, path, appVersion, commitHash, electronVersion } =
    stage;
  const { macPasskeySigning, macEntitlementsPath, macWebAuthn } = yield* stageMacPasskeys(
    options,
    repoRoot,
    stageAppDir,
  );
  const windowsServerAsarPath =
    options.platform === "win"
      ? path.join(stageAppDir, WINDOWS_SERVER_RESOURCE_SOURCE_DIR, WINDOWS_SERVER_ASAR_RESOURCE)
      : undefined;
  const stagePackageJson: StagePackageJson = {
    name: "exodus",
    version: appVersion,
    buildVersion: appVersion,
    exodusCommitHash: commitHash,
    ...(options.platform === "win"
      ? {
          exodusWindowsWslBundled: bundlesWslRuntime({
            platform: options.platform,
            runtimeArchivePath: options.wslRuntime,
          }),
        }
      : {}),
    // Read by apps/desktop/src/preview/Passkeys.ts; must match the signed entitlements.
    ...(macWebAuthn ? { exodusWebAuthn: macWebAuthn } : {}),
    private: true,
    packageManager: rootPackageJson.packageManager,
    description:
      "Exodus is a single-user, local-first personal agent and collaborative desktop environment.",
    license: "MIT",
    homepage: "https://github.com/tdwhere123/Exodus",
    author: "Exodus",
    main: "apps/desktop/dist-electron/boot.cjs",
    build: {
      ...(yield* createBuildConfig(
        options.platform,
        options.target,
        appVersion,
        options.signed,
        options.mockUpdates,
        options.mockUpdateServerPort,
        macPasskeySigning && macEntitlementsPath
          ? {
              entitlementsPath: macEntitlementsPath,
              provisioningProfilePath: macPasskeySigning.provisioningProfilePath,
            }
          : undefined,
        bundlesWslRuntime({ platform: options.platform, runtimeArchivePath: options.wslRuntime }),
        options.arch,
      )),
      electronVersion,
    },
    dependencies: stageDependencies,
  };

  const stagePackageJsonString = yield* encodeJsonString(stagePackageJson);
  yield* fs.writeFileString(path.join(stageAppDir, "package.json"), `${stagePackageJsonString}\n`);
  return windowsServerAsarPath;
});

export const finalizeStageRuntime = Effect.fn("desktopArtifact.finalizeStageRuntime")(function* (
  stage: DesktopStage,
  windowsServerAsarPath: string | undefined,
) {
  const { options, repoRoot, stageAppDir, stageRoot, distDirs, path, appVersion } = stage;
  yield* stageKeyringNativeBinaries(stageAppDir, options.platform, options.arch);

  if (options.platform === "win" && windowsServerAsarPath) {
    yield* stageWindowsServerSidecar({
      stageRoot,
      repoRoot,
      serverDistDir: distDirs.serverDist,
      appVersion,
      arch: options.arch,
      asarPath: windowsServerAsarPath,
      verbose: options.verbose,
    });
  }
  if (
    options.wslRuntime !== undefined &&
    bundlesWslRuntime({ platform: options.platform, runtimeArchivePath: options.wslRuntime })
  ) {
    yield* stageWslRuntimeArchive({
      sourceArchivePath: options.wslRuntime,
      archivePath: path.join(stageAppDir, WSL_RUNTIME_ARCHIVE_EXTRA_RESOURCE.from),
      hashPath: path.join(stageAppDir, WSL_RUNTIME_ARCHIVE_HASH_EXTRA_RESOURCE.from),
    });
  }
});
