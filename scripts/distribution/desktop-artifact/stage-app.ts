import * as HostProcess from "@exodus/shared/HostProcess";
import { resolveSpawnCommand } from "@exodus/shared/shell";
import rootPackageJson from "../../../package.json" with { type: "json" };
import desktopPackageJson from "../../../apps/desktop/package.json" with { type: "json" };
import gnomeCaptureBundle from "../../../apps/desktop/gnome-extension/bundle.json" with { type: "json" };
import serverPackageJson from "../../../apps/server/package.json" with { type: "json" };
import { selectCliRuntimeExternalDependencies } from "../../lib/cli-external-packages.ts";
import { resolveCatalogDependencies } from "../../lib/packaging/resolve-catalog.ts";
import { resolveTaggedSourceVersion } from "../../lib/tagged-source-version.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ChildProcess } from "effect/process";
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
  MissingServerProductionDependenciesError,
  DesktopBuildDependencyResolutionError,
  resolveDesktopRuntimeDependencies,
  resolveMergedStageDependencies,
  createStagePatchedDependencies,
  type StagePackageJson,
  encodeJsonString,
  createStageWorkspaceConfig,
  encodeStageWorkspaceConfig,
  STAGE_INSTALL_ARGS,
  stageKeyringNativeBinaries,
} from "./stage-workspace.ts";
import { resolveGitCommitHash, runCommand } from "./build-process.ts";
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
  const workspaceConfig = yield* readWorkspaceConfig();
  const workspaceCatalog = workspaceConfig.catalog ?? {};
  const workspaceOverrides = workspaceConfig.overrides ?? {};
  const workspacePatchedDependencies = workspaceConfig.patchedDependencies ?? {};
  const workspaceAllowBuilds = workspaceConfig.allowBuilds ?? {};

  const platformConfig = PLATFORM_CONFIG[options.platform];
  if (!platformConfig) {
    return yield* new UnsupportedDesktopBuildPlatformError({
      platform: options.platform,
    });
  }

  const electronVersion = desktopPackageJson.dependencies.electron;

  const serverDependencies = serverPackageJson.dependencies;
  if (!serverDependencies || Object.keys(serverDependencies).length === 0) {
    return yield* new MissingServerProductionDependenciesError({
      manifestPath: "apps/server/package.json",
    });
  }

  const resolvedOverrides = yield* Effect.try({
    try: () => resolveCatalogDependencies(workspaceOverrides, workspaceCatalog, "apps/desktop"),
    catch: (cause) =>
      new DesktopBuildDependencyResolutionError({
        kind: "workspace-overrides",
        manifestPath: "pnpm-workspace.yaml",
        cause,
      }),
  });

  const resolvedServerDependencies = yield* Effect.try({
    try: () => resolveCatalogDependencies(serverDependencies, workspaceCatalog, "apps/server"),
    catch: (cause) =>
      new DesktopBuildDependencyResolutionError({
        kind: "server-production",
        manifestPath: "apps/server/package.json",
        cause,
      }),
  });
  const resolvedServerRuntimeExternalDependencies = selectCliRuntimeExternalDependencies(
    resolvedServerDependencies,
  );
  const resolvedDesktopRuntimeDependencies = yield* Effect.try({
    try: () => resolveDesktopRuntimeDependencies(desktopPackageJson.dependencies, workspaceCatalog),
    catch: (cause) =>
      new DesktopBuildDependencyResolutionError({
        kind: "desktop-runtime",
        manifestPath: "apps/desktop/package.json",
        cause,
      }),
  });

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
    workspacePatchedDependencies,
    workspaceAllowBuilds,
    platformConfig,
    electronVersion,
    resolvedOverrides,
    resolvedServerDependencies,
    resolvedServerRuntimeExternalDependencies,
    resolvedDesktopRuntimeDependencies,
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
) {
  const {
    options,
    repoRoot,
    stageAppDir,
    fs,
    path,
    resolvedDesktopRuntimeDependencies,
    resolvedServerDependencies,
    workspacePatchedDependencies,
    appVersion,
    commitHash,
    electronVersion,
    workspaceAllowBuilds,
    resolvedOverrides,
  } = stage;
  const { macPasskeySigning, macEntitlementsPath, macWebAuthn } = yield* stageMacPasskeys(
    options,
    repoRoot,
    stageAppDir,
  );
  const stageDependencies =
    options.platform === "win"
      ? { ...resolvedDesktopRuntimeDependencies }
      : resolveMergedStageDependencies({
          serverDependencies: resolvedServerDependencies,
          desktopDependencies: resolvedDesktopRuntimeDependencies,
        });
  const stagePatchedDependencies = createStagePatchedDependencies(
    workspacePatchedDependencies,
    stageDependencies,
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
    build: yield* createBuildConfig(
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
    ),
    dependencies: stageDependencies,
    devDependencies: {
      electron: electronVersion,
    },
  };

  const stagePackageJsonString = yield* encodeJsonString(stagePackageJson);
  yield* fs.writeFileString(path.join(stageAppDir, "package.json"), `${stagePackageJsonString}\n`);
  const stageWorkspaceConfig = createStageWorkspaceConfig({
    platform: options.platform,
    arch: options.arch,
    allowBuilds: workspaceAllowBuilds,
    patchedDependencies: stagePatchedDependencies,
    overrides: resolvedOverrides,
  });
  const stageWorkspaceConfigString = yield* encodeStageWorkspaceConfig(stageWorkspaceConfig);
  yield* fs.writeFileString(
    path.join(stageAppDir, "pnpm-workspace.yaml"),
    stageWorkspaceConfigString,
  );

  if (Object.keys(stagePatchedDependencies).length > 0) {
    yield* fs.copy(path.join(repoRoot, "patches"), path.join(stageAppDir, "patches"));
  }
  return windowsServerAsarPath;
});

export const installStageDependencies = Effect.fn("desktopArtifact.installStageDependencies")(
  function* (stage: DesktopStage, windowsServerAsarPath: string | undefined) {
    const {
      options,
      repoRoot,
      stageAppDir,
      stageRoot,
      distDirs,
      appVersion,
      path,
      resolvedServerRuntimeExternalDependencies,
      workspaceAllowBuilds,
      workspacePatchedDependencies,
      resolvedOverrides,
    } = stage;
    yield* Effect.log("[desktop-artifact] Installing staged production dependencies...");
    const installCommand = yield* resolveSpawnCommand("vp", [...STAGE_INSTALL_ARGS]);
    yield* runCommand(
      ChildProcess.make(installCommand.command, installCommand.args, {
        cwd: stageAppDir,
        shell: installCommand.shell,
      }),
      { label: "vp install --prod", verbose: options.verbose },
    );
    yield* stageKeyringNativeBinaries(stageAppDir, options.platform, options.arch);

    if (options.platform === "win" && windowsServerAsarPath) {
      yield* stageWindowsServerSidecar({
        stageRoot,
        repoRoot,
        serverDistDir: distDirs.serverDist,
        arch: options.arch,
        appVersion,
        runtimeExternalDependencies: resolvedServerRuntimeExternalDependencies,
        allowBuilds: workspaceAllowBuilds,
        patchedDependencies: workspacePatchedDependencies,
        overrides: resolvedOverrides,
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
  },
);
