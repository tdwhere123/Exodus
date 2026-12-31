import * as HostProcess from "@exodus/shared/HostProcess";
import desktopPackageJson from "../../../apps/desktop/package.json" with { type: "json" };
import gnomeCaptureBundle from "../../../apps/desktop/gnome-extension/bundle.json" with { type: "json" };
import { resolveDesktopNativeAsarConfig } from "../../lib/desktop-external-packages.ts";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { BuildArch, BuildPlatform, RepoRoot } from "./build-options.ts";

export const DESKTOP_APP_ID = "com.exodus.exodus";

export const DESKTOP_ELECTRON_LANGUAGES = ["en-US"] as const;

export const DESKTOP_FILE_EXCLUSIONS = [
  "!**/*.map",
  "!**/*.d.cts",
  "!apps/desktop/resources/browser-secret",
  "!apps/desktop/resources/browser-secret/**/*",
  "!apps/desktop/prod-resources/browser-secret",
  "!apps/desktop/prod-resources/browser-secret/**/*",
  "!apps/desktop/prod-resources/apple-speech",
  "!apps/desktop/prod-resources/apple-speech/**/*",
  "!apps/desktop/prod-resources/windows-server",
  "!apps/desktop/prod-resources/windows-server/**/*",
  "!apps/desktop/prod-resources/wsl-runtime.tar.gz",
  "!apps/desktop/prod-resources/wsl-runtime.tar.gz.sha256",
  "!apps/desktop/gnome-extension",
  "!apps/desktop/gnome-extension/**/*",
] as const;

// Windows terminal helpers cannot run on macOS and slow signing and notarization.
export const MAC_FILE_EXCLUSIONS = [
  "!**/node_modules/node-pty/prebuilds/win32-*/**/*",
  "!**/node_modules/node-pty/third_party/conpty/**/*",
] as const;

// Linux builds node-pty from source; its prebuilds target other platforms.
export const LINUX_FILE_EXCLUSIONS = [
  ...MAC_FILE_EXCLUSIONS,
  "!**/node_modules/node-pty/prebuilds/darwin-*/**/*",
] as const;

// Native packages (node-pty, objc-js) ship prebuilds for both Darwin architectures; only universal
// apps need both. macOS 27 warns that an arm64 app holding x64-only code won't open on macOS 28.
export function resolveMacFileExclusions(arch?: typeof BuildArch.Type) {
  if (arch === undefined || arch === "universal") {
    return [...MAC_FILE_EXCLUSIONS];
  }

  const unusedArch = arch === "arm64" ? "x64" : "arm64";
  return [...MAC_FILE_EXCLUSIONS, `!**/node_modules/**/prebuilds/darwin-${unusedArch}/**/*`];
}

// Large ASAR sidecars avoid NSIS extracting thousands of loose files during installs and updates.
export const WINDOWS_SERVER_ASAR_RESOURCE = "server.asar";

export const WINDOWS_SERVER_ASAR_UNPACK_GLOBS = [
  "**/*.dll",
  "**/*.exe",
  "**/*.so",
  "**/*.so.*",
  "**/*.dylib",
] as const;

// Keep sidecar exclusions aligned with the app; .bin symlinks are unused and unsupported by ASAR extraction.
export const WINDOWS_SERVER_ASAR_IGNORE_GLOBS = [
  "**/node_modules/.bin",
  "**/node_modules/.bin/**",
  "**/*.map",
] as const;

export function resolveWindowsServerAsarIgnoreGlobs(arch: typeof BuildArch.Type) {
  const unusedArch = arch === "arm64" ? "x64" : "arm64";
  const unusedPrebuild = `**/node_modules/node-pty/prebuilds/win32-${unusedArch}`;
  const unusedConpty = `**/node_modules/node-pty/third_party/conpty/*/win10-${unusedArch}`;

  return [
    ...WINDOWS_SERVER_ASAR_IGNORE_GLOBS,
    unusedPrebuild,
    `${unusedPrebuild}/**`,
    unusedConpty,
    `${unusedConpty}/**`,
  ];
}

export const WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT = 80;

export const WINDOWS_SERVER_RESOURCE_SOURCE_DIR = "apps/desktop/prod-resources/windows-server";

export const WINDOWS_SERVER_EXTRA_RESOURCES = [
  {
    from: WINDOWS_SERVER_RESOURCE_SOURCE_DIR,
    to: ".",
    filter: [WINDOWS_SERVER_ASAR_RESOURCE, `${WINDOWS_SERVER_ASAR_RESOURCE}.unpacked/**/*`],
  },
] as const;

export const WSL_RUNTIME_ARCHIVE_NAME = "wsl-runtime.tar.gz";

export const WSL_RUNTIME_ARCHIVE_HASH_NAME = `${WSL_RUNTIME_ARCHIVE_NAME}.sha256`;

export const WSL_RUNTIME_ARCHIVE_EXTRA_RESOURCE = {
  from: `apps/desktop/prod-resources/${WSL_RUNTIME_ARCHIVE_NAME}`,
  to: WSL_RUNTIME_ARCHIVE_NAME,
} as const;

export const WSL_RUNTIME_ARCHIVE_HASH_EXTRA_RESOURCE = {
  from: `apps/desktop/prod-resources/${WSL_RUNTIME_ARCHIVE_HASH_NAME}`,
  to: WSL_RUNTIME_ARCHIVE_HASH_NAME,
} as const;

export const bundlesWslRuntime = (input: {
  readonly platform: typeof BuildPlatform.Type;
  readonly runtimeArchivePath: string | undefined;
}): boolean => input.platform === "win" && input.runtimeArchivePath !== undefined;

export const WSL_RUNTIME_EXTRA_RESOURCES = [
  WSL_RUNTIME_ARCHIVE_EXTRA_RESOURCE,
  WSL_RUNTIME_ARCHIVE_HASH_EXTRA_RESOURCE,
] as const;

export const DESKTOP_EXTRA_RESOURCES = [
  {
    from: "apps/desktop/prod-resources/resource-monitor",
    to: "resource-monitor",
  },
] as const;

export const LINUX_CAPTURE_EXTRA_RESOURCES = [
  {
    from: "apps/desktop/prod-resources/hyprland-capture",
    to: "hyprland-capture",
  },
  {
    from: "apps/desktop/prod-resources/kde-capture",
    to: "kde-capture",
  },
  {
    from: "apps/desktop/gnome-extension",
    to: "gnome-extension",
    filter: gnomeCaptureBundle.files,
  },
] as const;

export const LINUX_BROWSER_SECRET_EXTRA_RESOURCES = [
  { from: "apps/desktop/prod-resources/browser-secret", to: "browser-secret" },
] as const;

export const MAC_APPLE_SPEECH_EXTRA_RESOURCES = [
  { from: "apps/desktop/prod-resources/apple-speech", to: "apple-speech" },
] as const;

const AzureTrustedSigningOptionsConfig = Config.all({
  publisherName: Config.String("AZURE_TRUSTED_SIGNING_PUBLISHER_NAME"),
  endpoint: Config.String("AZURE_TRUSTED_SIGNING_ENDPOINT"),
  certificateProfileName: Config.String("AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME"),
  codeSigningAccountName: Config.String("AZURE_TRUSTED_SIGNING_ACCOUNT_NAME"),
  fileDigest: Config.String("AZURE_TRUSTED_SIGNING_FILE_DIGEST").pipe(Config.withDefault("SHA256")),
  timestampDigest: Config.String("AZURE_TRUSTED_SIGNING_TIMESTAMP_DIGEST").pipe(
    Config.withDefault("SHA256"),
  ),
  timestampRfc3161: Config.String("AZURE_TRUSTED_SIGNING_TIMESTAMP_RFC3161").pipe(
    Config.withDefault("http://timestamp.acs.microsoft.com"),
  ),
});

export const resolveGitHubPublishConfig = Effect.fn("resolveGitHubPublishConfig")(function* () {
  const env = yield* Config.all({
    updateRepository: Config.String("EXODUS_DESKTOP_UPDATE_REPOSITORY").pipe(Config.option),
    githubRepository: Config.String("GITHUB_REPOSITORY").pipe(Config.option),
  });
  const rawRepo = (
    Option.getOrUndefined(env.updateRepository)?.trim() ||
    Option.getOrUndefined(env.githubRepository)?.trim() ||
    ""
  ).trim();
  if (!rawRepo) return undefined;

  const [owner, repo, ...rest] = rawRepo.split("/");
  if (!owner || !repo || rest.length > 0) return undefined;

  return {
    provider: "github",
    owner,
    repo,
    releaseType: "release" as const,
  };
});

export function isDesktopPreviewVersion(version: string): boolean {
  return /-pr\./.test(version) || /-preview\.\d{8}\.\d+$/.test(version);
}

export function resolveMockUpdateServerUrl(mockUpdateServerPort: number | undefined): string {
  return `http://localhost:${mockUpdateServerPort ?? 3000}`;
}

// electron-builder reads user-agent syntax (pnpm/version), not packageManager syntax (pnpm@version).
export function resolvePackageManagerUserAgent(packageManager: string): string {
  const trimmed = packageManager.trim();
  const versionSeparator = trimmed.lastIndexOf("@");
  if (versionSeparator <= 0 || versionSeparator === trimmed.length - 1) {
    return trimmed;
  }

  return `${trimmed.slice(0, versionSeparator)}/${trimmed.slice(versionSeparator + 1)}`;
}

export function resolveDesktopProductName(): string {
  return desktopPackageJson.productName ?? "Exodus";
}

const configureMac = Effect.fn("desktopArtifact.configureMac")(function* (
  buildConfig: Record<string, unknown>,
  target: string,
  version: string,
  signed: boolean,
  macPasskeySigning:
    | {
        readonly entitlementsPath: string;
        readonly provisioningProfilePath: string;
      }
    | undefined,
) {
  const path = yield* Path.Path;
  const repoRoot = yield* RepoRoot;
  buildConfig.mac = {
    target: target === "dmg" ? [target, "zip"] : [target],
    icon: "icon.icns",
    category: "public.app-category.developer-tools",
    extendInfo: {
      // macOS 26 offers Messages/Mail codes in every text field unless opted out.
      NSAutoFillRequiresTextContentTypeForOneTimeCodeOnMac: true,
      NSLocalNetworkUsageDescription:
        "Exodus connects to devices on your local network for remote environments and commands run by terminals and coding agents.",
      NSCalendarsUsageDescription: "Commands you run in Exodus may need access to your calendars.",
      NSCalendarsFullAccessUsageDescription:
        "Commands you run in Exodus may need to read and write your calendar events.",
      NSCalendarsWriteOnlyAccessUsageDescription:
        "Commands you run in Exodus may need to add events to your calendars.",
      NSScreenCaptureUsageDescription:
        "Exodus captures the active window when you use the window capture shortcut.",
      NSCameraUsageDescription:
        "Exodus lets commands run by terminals and coding agents use the camera.",
      NSMicrophoneUsageDescription:
        "Exodus lets commands run by terminals and coding agents use the microphone.",
      NSSpeechRecognitionUsageDescription:
        "Exodus transcribes your dictation on this Mac when you choose Apple Speech.",
      // macOS lists an app under Default web browser only when it opens web pages as documents as well as http and https links (see protocols).
      CFBundleDocumentTypes: [
        {
          CFBundleTypeName: "Web page",
          CFBundleTypeRole: "Viewer",
          LSHandlerRank: "Alternate",
          LSItemContentTypes: ["public.html", "public.xhtml"],
        },
      ],
    },
    protocols: [
      {
        name: "Exodus",
        schemes: ["exodus", "exodus-dev"],
      },
      {
        name: "Web site URL",
        schemes: ["http", "https"],
        role: "Viewer",
      },
    ],
    ...(signed ? { sign: path.join(repoRoot, "scripts/distribution/sign-macos.ts") } : {}),
    ...(macPasskeySigning
      ? {
          entitlements: macPasskeySigning.entitlementsPath,
          provisioningProfile: macPasskeySigning.provisioningProfilePath,
        }
      : {}),
  };
  if (target === "dmg") {
    buildConfig.dmg = {
      // Finder caches DMG backgrounds by volume name; give each installer its own.
      title: `${resolveDesktopProductName()} ${version} Installer`,
      background: "dmg/dmg-background.png",
      window: {
        width: 640,
        // DMG bounds include Finder's 32px title bar; keep that artwork strip clear.
        height: 432,
      },
      contents: [
        { x: 166, y: 214, type: "file" },
        { x: 474, y: 214, type: "link", path: "/Applications" },
      ],
      iconSize: 120,
      iconTextSize: 12,
    };
  }
});

const configureLinux = Effect.fn("desktopArtifact.configureLinux")(function* (
  buildConfig: Record<string, unknown>,
  target: string,
) {
  // Pin the static AppImage runtime so hosts with only FUSE 3 do not need libfuse2.
  buildConfig.toolsets = { appimage: "1.0.3" };
  const path = yield* Path.Path;
  const repoRoot = yield* RepoRoot;
  buildConfig.afterPack = path.join(repoRoot, "scripts/distribution/linux-after-pack.ts");
  buildConfig.linux = {
    target: target === "AppImage" ? [target, "deb"] : [target],
    executableName: "exodus",
    icon: "icons",
    category: "Development",
    synopsis: "Personal agent and collaborative desktop environment",
    maintainer: "Exodus <exodus@users.noreply.github.com>",
    protocols: [
      {
        name: "Exodus",
        schemes: ["exodus", "exodus-dev"],
      },
    ],
    desktop: {
      entry: {
        // Match Electron's WM_CLASS from setDesktopName so docks use this launcher.
        StartupWMClass: "com.exodus.Exodus",
      },
    },
  };
  // electron-updater replaces an installed AppImage in place only when its name has no x.y.z version.
  if (buildConfig.publish) {
    buildConfig.appImage = {
      artifactName: "Exodus-${arch}.${ext}",
    };
  }
  buildConfig.deb = {
    // FPM runs outside the staged app directory, so source paths must be absolute.
    fpm: [
      `${path.join(repoRoot, "apps/desktop/resources/linux/com.exodus.exodus.metainfo.xml")}=/usr/share/metainfo/com.exodus.exodus.metainfo.xml`,
      `${path.join(repoRoot, "LICENSE")}=/usr/share/doc/exodus/copyright`,
    ],
    // Debian 13 and Ubuntu 24.04 use 64-bit-time names; retain old-name fallbacks.
    depends: [
      "libasound2t64 | libasound2",
      "libatspi2.0-0t64 | libatspi2.0-0",
      "libgbm1",
      "libgtk-3-0t64 | libgtk-3-0",
      "libnotify4",
      "libnss3",
      "libsecret-1-0",
      "libuuid1",
      "libxss1",
      "libxtst6",
      "xdg-utils",
    ],
  };
});

const configureWindows = Effect.fn("desktopArtifact.configureWindows")(function* (
  buildConfig: Record<string, unknown>,
  target: string,
  signed: boolean,
) {
  buildConfig.npmRebuild = false;
  buildConfig.nsis = {
    differentialPackage: true,
    include: "apps/desktop/resources/installer.nsh",
  };
  const winConfig: Record<string, unknown> = {
    target: [target],
    icon: "icon.ico",
    // Smart App Control validates unpacked native libraries independently; sign them too.
    signExts: [".node", ".dll"],
    // Resource editing sets product icons even when code signing is disabled.
    signAndEditExecutable: true,
  };
  if (signed && (yield* HostProcess.Platform) === "win32") {
    winConfig.azureSignOptions = yield* AzureTrustedSigningOptionsConfig;
  } else if (signed) {
    const path = yield* Path.Path;
    const { publisherName } = yield* AzureTrustedSigningOptionsConfig;
    winConfig.signtoolOptions = {
      sign: yield* path.fromFileUrl(new URL("../../lib/windows-jsign.ts", import.meta.url)),
      signingHashAlgorithms: ["sha256"],
      publisherName: [publisherName],
    };
  }
  buildConfig.win = winConfig;
});

export const createBuildConfig = Effect.fn("createBuildConfig")(function* (
  platform: typeof BuildPlatform.Type,
  target: string,
  version: string,
  signed: boolean,
  mockUpdates: boolean,
  mockUpdateServerPort: number | undefined,
  macPasskeySigning:
    | {
        readonly entitlementsPath: string;
        readonly provisioningProfilePath: string;
      }
    | undefined,
  wslRuntimeBundled = false,
  arch?: typeof BuildArch.Type,
) {
  const buildConfig: Record<string, unknown> = {
    afterPack: (yield* Path.Path).join(
      yield* RepoRoot,
      "scripts/distribution/prepare-server-compile-cache.cjs",
    ),
    appId: DESKTOP_APP_ID,
    productName: resolveDesktopProductName(),
    artifactName:
      platform === "win" && wslRuntimeBundled
        ? "Exodus-${version}-wsl2-${arch}.${ext}"
        : "Exodus-${version}-${arch}.${ext}",
    electronLanguages: [...DESKTOP_ELECTRON_LANGUAGES],
    files: [
      ...DESKTOP_FILE_EXCLUSIONS,
      ...(platform === "mac"
        ? resolveMacFileExclusions(arch)
        : platform === "linux"
          ? LINUX_FILE_EXCLUSIONS
          : []),
    ],
    directories: {
      buildResources: "apps/desktop/resources",
    },
    ...resolveDesktopNativeAsarConfig(platform),
    extraResources: [
      ...DESKTOP_EXTRA_RESOURCES,
      ...(platform === "linux" ? LINUX_CAPTURE_EXTRA_RESOURCES : []),
      ...(platform === "linux" ? LINUX_BROWSER_SECRET_EXTRA_RESOURCES : []),
      ...(platform === "mac" ? MAC_APPLE_SPEECH_EXTRA_RESOURCES : []),
      ...(platform === "win" ? WINDOWS_SERVER_EXTRA_RESOURCES : []),
      ...(platform === "win" && wslRuntimeBundled ? WSL_RUNTIME_EXTRA_RESOURCES : []),
    ],
  };
  // Missing publish config infers a GitHub feed from tokens; staging has no repository, so manifest generation would crash.
  buildConfig.publish = null;
  if (!isDesktopPreviewVersion(version)) {
    const publishConfig = yield* resolveGitHubPublishConfig();
    if (publishConfig) {
      // Existing Windows + WSL packages follow latest.yml. Keep the native
      // edition on a separate feed even when both are attached to one release.
      buildConfig.publish = [
        platform === "win" && !wslRuntimeBundled
          ? { ...publishConfig, channel: "latest-native" }
          : publishConfig,
      ];
    } else if (mockUpdates) {
      buildConfig.publish = [
        {
          provider: "generic",
          url: resolveMockUpdateServerUrl(mockUpdateServerPort),
          ...(platform === "win" && !wslRuntimeBundled ? { channel: "latest-native" } : {}),
        },
      ];
    }
  }

  if (platform === "mac")
    yield* configureMac(buildConfig, target, version, signed, macPasskeySigning);
  if (platform === "linux") yield* configureLinux(buildConfig, target);
  if (platform === "win") yield* configureWindows(buildConfig, target, signed);
  return buildConfig;
});
