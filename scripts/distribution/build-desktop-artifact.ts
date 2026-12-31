#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off - Node's typed junction API avoids Windows symlink privileges while keeping the probe isolated.
import * as NodeFSP from "node:fs/promises";
import * as HostProcess from "@exodus/shared/HostProcess";
import { resolveSpawnCommand } from "@exodus/shared/shell";
import rootPackageJson from "../../package.json" with { type: "json" };
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";
import { ChildProcess } from "effect/process";
import { verifyPiNativeSearchDesktopOutput } from "./native-search/pi-native-search.ts";
export {
  DesktopIconSourceMissingError,
  DesktopDmgBackgroundSourceMissingError,
  BundledClientAssetsMissingError,
  LinuxIconResizeError,
  stageDesktopDmgBackground,
  stageLinuxIconSize,
  resolveDesktopWebAssetBrand,
  resolveDesktopBuildIconAssets,
} from "./desktop-artifact/branding.ts";
import {
  resolvePackageManagerUserAgent,
  resolveDesktopProductName,
  bundlesWslRuntime,
} from "./desktop-artifact/builder-config.ts";
export {
  DESKTOP_ELECTRON_LANGUAGES,
  DESKTOP_FILE_EXCLUSIONS,
  MAC_FILE_EXCLUSIONS,
  LINUX_FILE_EXCLUSIONS,
  resolveMacFileExclusions,
  WINDOWS_SERVER_ASAR_RESOURCE,
  WINDOWS_SERVER_ASAR_UNPACK_GLOBS,
  WINDOWS_SERVER_ASAR_IGNORE_GLOBS,
  resolveWindowsServerAsarIgnoreGlobs,
  WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT,
  WINDOWS_SERVER_RESOURCE_SOURCE_DIR,
  WINDOWS_SERVER_EXTRA_RESOURCES,
  WSL_RUNTIME_ARCHIVE_NAME,
  WSL_RUNTIME_ARCHIVE_HASH_NAME,
  WSL_RUNTIME_ARCHIVE_EXTRA_RESOURCE,
  WSL_RUNTIME_ARCHIVE_HASH_EXTRA_RESOURCE,
  bundlesWslRuntime,
  WSL_RUNTIME_EXTRA_RESOURCES,
  DESKTOP_EXTRA_RESOURCES,
  LINUX_CAPTURE_EXTRA_RESOURCES,
  LINUX_BROWSER_SECRET_EXTRA_RESOURCES,
  MAC_APPLE_SPEECH_EXTRA_RESOURCES,
  resolveGitHubPublishConfig,
  isDesktopPreviewVersion,
  resolveMockUpdateServerUrl,
  resolvePackageManagerUserAgent,
  resolveDesktopProductName,
  createBuildConfig,
} from "./desktop-artifact/builder-config.ts";
export {
  MacPasskeySigningConfigurationResolutionError,
  MacProvisioningProfileNotFoundError,
  type MacPasskeySigningConfiguration,
  InvalidMacPasskeyRpDomainReason,
  InvalidMacPasskeyRpDomainError,
  InvalidAppleTeamIdError,
  MissingMacPasskeyProvisioningProfileError,
  MissingMacPasskeyDomainConfigurationError,
  InvalidMacPasskeyPublishableKeyError,
  MissingMacPasskeyRpDomainError,
  MacPasskeySigningConfigurationError,
  isMacPasskeySigningConfigurationError,
  resolveMacPasskeySigningConfiguration,
  type MacWebAuthnEntitlements,
  resolveMacWebAuthnEntitlements,
  renderMacPasskeyEntitlements,
} from "./desktop-artifact/mac-passkeys.ts";
import {
  BuildPlatform,
  BuildArch,
  type ResolvedBuildOptions,
  RepoRoot,
  resolveBuildOptions,
} from "./desktop-artifact/build-options.ts";
export {
  resolveResourceMonitorRustTargets,
  resourceMonitorExecutableName,
  UnsupportedHostBuildPlatformError,
  UnsupportedDesktopBuildArchitectureError,
  InvalidMockUpdateServerPortError,
  UnsupportedDesktopBuildPlatformError,
  resolveMockUpdateServerPort,
  resolveBuildOptions,
} from "./desktop-artifact/build-options.ts";
export {
  readWorkspaceConfig,
  KeyringNativePackageMissingError,
  DesktopBuildDependencyResolutionError,
  MissingServerProductionDependenciesError,
  STAGE_INSTALL_ARGS,
  resolveMergedStageDependencies,
  type NativeBinaryArtifact,
  resolveKeyringNativeArtifacts,
  createStageWorkspaceConfig,
  createStagePatchedDependencies,
  resolveDesktopRuntimeDependencies,
} from "./desktop-artifact/stage-workspace.ts";
import {
  resolvePythonForNodeGyp,
  runCommand,
  withDesktopBuildLock,
} from "./desktop-artifact/build-process.ts";
export {
  DesktopBuildManifestRestoreError,
  BuildCommandFailedError,
  DesktopBuildAlreadyRunningError,
  buildDesktopBundles,
} from "./desktop-artifact/build-process.ts";
export {
  LINUX_DESKTOP_BUILD_PREREQUISITES,
  LinuxDesktopBuildPrerequisitesMissingError,
  MacDesktopBuildPrerequisitesMissingError,
  WindowsDesktopBuildPrerequisitesMissingError,
  preflightLinuxDesktopBuild,
  preflightMacDesktopBuild,
  preflightWindowsDesktopBuild,
} from "./desktop-artifact/prerequisites.ts";
export {
  ResourceMonitorBuildOutputMissingError,
  LinuxBrowserSecretHostError,
  stageLinuxCaptureHelper,
  stageResourceMonitor,
  stageBrowserSecret,
  stageAppleSpeech,
} from "./desktop-artifact/native-resources.ts";
import { prepareBundles } from "./desktop-artifact/bundle-validation.ts";
export {
  ExternalizedBundleError,
  BundleNotSelfContainedError,
  InlinedNativePackageError,
  InlinedExternalPackageError,
  MissingDesktopBuildInputError,
  ancestorNodeModulesPaths,
  copyDirectoryPreservingSymlinks,
  verifyPackagedBundleIsSelfContained,
} from "./desktop-artifact/bundle-validation.ts";
export {
  WslRuntimeArchiveMissingError,
  WindowsServerSidecarPackError,
  stageWslRuntimeArchive,
  wslRuntimeArchiveStem,
  parseWslRuntimeArchiveMembers,
  packWindowsServerAsar,
  stageWindowsServerSidecar,
} from "./desktop-artifact/windows-sidecar.ts";
import {
  validateWindowsPackagedPayload,
  validateLinuxPackagedPayload,
  validateMacPackagedPayload,
} from "./desktop-artifact/payload-validation.ts";
export {
  WindowsPackagedPayloadValidationError,
  verifyWindowsPackagedRuntime,
  validateWindowsPackagedVariant,
  validateWindowsPackagedPayload,
  MacPackagedAppMissingError,
  validateMacPackagedPayload,
  LinuxPackagedAppMissingError,
  validateLinuxPackagedPayload,
} from "./desktop-artifact/payload-validation.ts";
import {
  type DesktopStage,
  prepareDesktopStage,
  stageAppResources,
  writeStageManifests,
  installStageDependencies,
} from "./desktop-artifact/stage-app.ts";

export class DesktopBuildDistDirectoryMissingError extends Schema.TaggedError<DesktopBuildDistDirectoryMissingError>()(
  "DesktopBuildDistDirectoryMissingError",
  {
    distPath: Schema.String,
    platform: BuildPlatform,
    arch: BuildArch,
  },
) {
  override get message(): string {
    return `Build completed but dist directory was not found at ${this.distPath}`;
  }
}

export class DesktopBuildArtifactCopyError extends Schema.TaggedError<DesktopBuildArtifactCopyError>()(
  "DesktopBuildArtifactCopyError",
  { from: Schema.String, to: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Failed to copy build artifact ${this.from} to ${this.to}.`;
  }
}

export class DesktopBuildNoArtifactsProducedError extends Schema.TaggedError<DesktopBuildNoArtifactsProducedError>()(
  "DesktopBuildNoArtifactsProducedError",
  {
    distPath: Schema.String,
    platform: BuildPlatform,
    arch: BuildArch,
  },
) {
  override get message(): string {
    return `Build completed but no files were produced in ${this.distPath}`;
  }
}

const runElectronBuilder = Effect.fn("desktopArtifact.runElectronBuilder")(function* (
  stage: DesktopStage,
) {
  const { options, repoRoot, hostPlatform, stageAppDir, platformConfig, appVersion } = stage;
  // electron-builder treats empty signing variables as enabled; scrub them before spawning.
  const buildEnv: NodeJS.ProcessEnv = {
    ...process.env,
  };
  buildEnv.npm_config_user_agent = resolvePackageManagerUserAgent(rootPackageJson.packageManager);
  for (const [key, value] of Object.entries(buildEnv)) {
    if (value === "") {
      delete buildEnv[key];
    }
  }
  if (options.platform === "linux") {
    // fpm uses system xz through tar; threading cuts compression time on many-core runners.
    buildEnv.XZ_DEFAULTS = "-T0";
  }
  if (options.platform === "win") {
    // Windows signs only through Azure Trusted Signing. Off Windows,
    // electron-builder's signtool manager would read CSC_LINK (the macOS
    // certificate) as a Windows certificate.
    delete buildEnv.CSC_LINK;
    delete buildEnv.CSC_KEY_PASSWORD;
  }
  if (!options.signed) {
    buildEnv.CSC_IDENTITY_AUTO_DISCOVERY = "false";
    delete buildEnv.CSC_LINK;
    delete buildEnv.CSC_KEY_PASSWORD;
    delete buildEnv.APPLE_API_KEY;
    delete buildEnv.APPLE_API_KEY_ID;
    delete buildEnv.APPLE_API_ISSUER;
  }

  if (hostPlatform === "win32") {
    const python = yield* resolvePythonForNodeGyp();
    if (python) {
      buildEnv.PYTHON = python;
      buildEnv.npm_config_python = python;
    }
    buildEnv.npm_config_msvs_version = buildEnv.npm_config_msvs_version ?? "2022";
    buildEnv.GYP_MSVS_VERSION = buildEnv.GYP_MSVS_VERSION ?? "2022";
  }
  if (options.verbose) {
    const debugNamespaces = [
      "electron-builder",
      "electron-builder:*",
      ...(options.platform === "mac" ? ["electron-osx-sign*", "electron-notarize*"] : []),
    ];
    buildEnv.DEBUG = [buildEnv.DEBUG, ...debugNamespaces].filter(Boolean).join(",");
  }

  yield* Effect.log(
    `[desktop-artifact] Building ${options.platform}/${options.target} (arch=${options.arch}, version=${appVersion})...`,
  );
  const builderArgs = [
    "exec",
    "--filter",
    "@exodus/desktop",
    "--",
    "electron-builder",
    "--projectDir",
    stageAppDir,
    platformConfig.cliFlag,
    `--${options.arch}`,
    "--publish",
    "never",
  ];
  const builderCommand = yield* resolveSpawnCommand("vp", builderArgs, { env: buildEnv });
  yield* runCommand(
    ChildProcess.make(builderCommand.command, builderCommand.args, {
      cwd: repoRoot,
      env: buildEnv,
      shell: builderCommand.shell,
    }),
    {
      label: `vp exec --filter @exodus/desktop -- electron-builder --projectDir ${stageAppDir} ${platformConfig.cliFlag} --${options.arch} --publish never`,
      verbose: options.verbose,
    },
  );
});

const buildDesktopArtifactUnlocked = Effect.fn("buildDesktopArtifactUnlocked")(function* (
  options: ResolvedBuildOptions,
) {
  const stage = yield* prepareDesktopStage(options);
  yield* prepareBundles(stage);
  yield* stageAppResources(stage);
  const windowsServerAsarPath = yield* writeStageManifests(stage);
  yield* installStageDependencies(stage, windowsServerAsarPath);
  yield* runElectronBuilder(stage);
  const { path, fs, stageAppDir, hostPlatform, appVersion } = stage;
  const stageDistDir = path.join(stageAppDir, "dist");
  if (!(yield* fs.exists(stageDistDir))) {
    return yield* new DesktopBuildDistDirectoryMissingError({
      distPath: stageDistDir,
      platform: options.platform,
      arch: options.arch,
    });
  }

  if (options.platform === "win") {
    yield* validateWindowsPackagedPayload({
      stageDistDir,
      appExecutableName: `${resolveDesktopProductName()}.exe`,
      targetArch: options.arch,
      appVersion,
      expectWslRuntime: bundlesWslRuntime({
        platform: options.platform,
        runtimeArchivePath: options.wslRuntime,
      }),
      verbose: options.verbose,
    });
  }
  // The probe runs on the host Node, so a cross-arch build skips it.
  if (
    options.platform === "linux" &&
    hostPlatform === "linux" &&
    options.arch === (yield* HostProcess.Architecture)
  ) {
    yield* validateLinuxPackagedPayload({ stageDistDir, verbose: options.verbose });
  }
  // x64 builds on arm64 runners; the arm64 check covers the shared JS bundle.
  if (options.platform === "mac" && options.arch === "arm64" && hostPlatform === "darwin") {
    yield* validateMacPackagedPayload({ stageDistDir, verbose: options.verbose });
  }

  // Pure byte verification covers cross-built installer resources too, independent of native probes.
  yield* verifyPiNativeSearchDesktopOutput(stageDistDir, options.platform, options.arch);
  const copiedArtifacts = yield* copyDesktopBuildArtifacts(
    stageDistDir,
    options.outputDir,
    options.target === "dir",
  );

  if (copiedArtifacts.length === 0) {
    return yield* new DesktopBuildNoArtifactsProducedError({
      distPath: stageDistDir,
      platform: options.platform,
      arch: options.arch,
    });
  }

  yield* Effect.log("[desktop-artifact] Done. Artifacts:").pipe(
    Effect.annotateLogs({ artifacts: copiedArtifacts }),
  );
});

const buildDesktopArtifact = Effect.fn("buildDesktopArtifact")(function* (
  options: ResolvedBuildOptions,
) {
  const repoRoot = yield* RepoRoot;
  return yield* withDesktopBuildLock(repoRoot, buildDesktopArtifactUnlocked(options));
});

export const copyDesktopBuildArtifacts = Effect.fn("copyDesktopBuildArtifacts")(function* (
  stageDistDir: string,
  outputDir: string,
  includeDirectories = false,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const stageEntries = yield* fs.readDirectory(stageDistDir);
  yield* fs.makeDirectory(outputDir, { recursive: true });

  const copiedArtifacts: string[] = [];
  for (const entry of stageEntries) {
    const from = path.join(stageDistDir, entry);
    const stat = yield* fs.stat(from).pipe(Effect.orElseSucceed(() => null));
    if (!stat || (stat.type !== "File" && !(includeDirectories && stat.type === "Directory")))
      continue;

    const to = path.join(outputDir, entry);
    // Replace whatever a reused output dir already holds at this path. fs.cp refuses to
    // overwrite a directory with a file or a file with a directory, and only merges into
    // an existing directory, so a stale entry of either type must go first.
    yield* fs.remove(to, { recursive: true, force: true });
    yield* Effect.tryPromise({
      try: () =>
        NodeFSP.cp(from, to, {
          recursive: true,
          force: true,
          verbatimSymlinks: true,
        }),
      catch: (cause) => new DesktopBuildArtifactCopyError({ from, to, cause }),
    });
    copiedArtifacts.push(to);
  }

  return copiedArtifacts;
});

const buildDesktopArtifactCli = Command.make("build-desktop-artifact", {
  platform: Flag.Literals("platform", BuildPlatform.literals).pipe(
    Flag.withDescription("Build platform (env: EXODUS_DESKTOP_PLATFORM)."),
    Flag.optional,
  ),
  target: Flag.String("target").pipe(
    Flag.withDescription(
      "Artifact target, for example dmg/AppImage/nsis (env: EXODUS_DESKTOP_TARGET).",
    ),
    Flag.optional,
  ),
  arch: Flag.Literals("arch", BuildArch.literals).pipe(
    Flag.withDescription("Build arch, for example arm64/x64/universal (env: EXODUS_DESKTOP_ARCH)."),
    Flag.optional,
  ),
  buildVersion: Flag.String("build-version").pipe(
    Flag.withDescription(
      "Compiled bundle and desktop package version (env: EXODUS_DESKTOP_VERSION).",
    ),
    Flag.optional,
  ),
  outputDir: Flag.String("output-dir").pipe(
    Flag.withDescription("Output directory for artifacts (env: EXODUS_DESKTOP_OUTPUT_DIR)."),
    Flag.optional,
  ),
  skipBuild: Flag.Boolean("skip-build").pipe(
    Flag.withDescription(
      "Skip `vp run build:desktop` and use existing dist artifacts (env: EXODUS_DESKTOP_SKIP_BUILD).",
    ),
    Flag.optional,
  ),
  keepStage: Flag.Boolean("keep-stage").pipe(
    Flag.withDescription("Keep temporary staging files (env: EXODUS_DESKTOP_KEEP_STAGE)."),
    Flag.optional,
  ),
  signed: Flag.Boolean("signed").pipe(
    Flag.withDescription(
      "Enable signing/notarization discovery; Windows uses Azure Trusted Signing (env: EXODUS_DESKTOP_SIGNED).",
    ),
    Flag.optional,
  ),
  verbose: Flag.Boolean("verbose").pipe(
    Flag.withDescription("Stream subprocess stdout (env: EXODUS_DESKTOP_VERBOSE)."),
    Flag.optional,
  ),
  mockUpdates: Flag.Boolean("mock-updates").pipe(
    Flag.withDescription("Enable mock updates (env: EXODUS_DESKTOP_MOCK_UPDATES)."),
    Flag.optional,
  ),
  mockUpdateServerPort: Flag.Int("mock-update-server-port").pipe(
    Flag.withSchema(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }))),
    Flag.withDescription("Mock update server port (env: EXODUS_DESKTOP_MOCK_UPDATE_SERVER_PORT)."),
    Flag.optional,
  ),
  wslRuntime: Flag.String("wsl-runtime").pipe(
    Flag.withDescription(
      "Path to the Linux CLI release archive (exodus-<version>-linux-x64.tar.gz) to embed as the WSL runtime of a Windows build (env: EXODUS_DESKTOP_WSL_RUNTIME).",
    ),
    Flag.optional,
  ),
}).pipe(
  Command.withDescription("Build a desktop artifact for Exodus."),
  Command.withHandler((input) => Effect.flatMap(resolveBuildOptions(input), buildDesktopArtifact)),
);

const cliRuntimeLayer = Layer.mergeAll(Logger.layer([Logger.consolePretty()]), NodeServices.layer);

if (import.meta.main) {
  Command.run(buildDesktopArtifactCli, { version: "0.0.0" }).pipe(
    Effect.scoped,
    Effect.provide(cliRuntimeLayer),
    NodeRuntime.runMain,
  );
}
