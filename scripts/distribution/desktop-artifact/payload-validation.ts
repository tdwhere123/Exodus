// @effect-diagnostics nodeBuiltinImport:off - Hash the streamed WSL archive with Node SHA-256.
import * as NodeCrypto from "node:crypto";
import { extractFile, getRawHeader, statFile, type DirectoryRecord } from "@electron/asar";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess } from "effect/process";
import {
  WINDOWS_SERVER_ASAR_RESOURCE,
  WSL_RUNTIME_ARCHIVE_NAME,
  WSL_RUNTIME_ARCHIVE_HASH_NAME,
  WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT,
} from "./builder-config.ts";
import { BuildArch, resourceMonitorExecutableName } from "./build-options.ts";
import { spawnAndCollectOutput } from "./build-process.ts";
import { verifyPackagedBundleIsSelfContained } from "./bundle-validation.ts";
import { parseWslRuntimeArchiveMembers, wslRuntimeArchiveStem } from "./windows-sidecar.ts";

const WindowsPackagedPayloadValidationReason = Schema.Literals([
  "packaged-app-missing",
  "primary-executable-missing",
  "sidecar-missing",
  "sidecar-invalid",
  "unpacked-native-missing",
  "resource-monitor-missing",
  "wsl-runtime-missing",
  "wsl-runtime-invalid",
  "windows-edition-invalid",
  "file-limit-exceeded",
]);

export class WindowsPackagedPayloadValidationError extends Schema.TaggedError<WindowsPackagedPayloadValidationError>()(
  "WindowsPackagedPayloadValidationError",
  {
    reason: WindowsPackagedPayloadValidationReason,
    packagedAppDir: Schema.String,
    missingFiles: Schema.optionalKey(Schema.Array(Schema.String)),
    fileCount: Schema.optionalKey(Schema.Int),
    fileLimit: Schema.optionalKey(Schema.Int),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    if (this.reason === "file-limit-exceeded") {
      return `Windows packaged payload contains ${String(this.fileCount)} files; expected at most ${String(this.fileLimit)}.`;
    }
    if (this.reason === "primary-executable-missing") {
      return "Windows packaged payload is missing its expected primary executable.";
    }
    if (this.reason === "unpacked-native-missing") {
      return `Windows server sidecar is missing ${String(this.missingFiles?.length ?? 0)} unpacked native files.`;
    }
    if (this.reason === "resource-monitor-missing") {
      return "Windows packaged payload is missing the resource monitor executable.";
    }
    if (this.reason === "wsl-runtime-missing") {
      return "Windows packaged payload is missing the WSL runtime archive or SHA-256 sidecar.";
    }
    if (this.reason === "wsl-runtime-invalid") {
      return "Windows packaged payload contains an invalid WSL runtime archive.";
    }
    if (this.reason === "windows-edition-invalid") {
      return "Windows packaged edition or runtime metadata does not match the requested artifact.";
    }
    if (this.reason === "sidecar-invalid") {
      return "Windows packaged payload contains an invalid server.asar sidecar.";
    }
    if (this.reason === "sidecar-missing") {
      return "Windows packaged payload is missing resources/server.asar.";
    }
    return `Windows packaged application directory was not found at ${this.packagedAppDir}.`;
  }
}

function collectUnpackedAsarFiles(
  directory: DirectoryRecord,
  parentPath = "",
  output: string[] = [],
): readonly string[] {
  for (const [name, entry] of Object.entries(directory.files)) {
    const entryPath = parentPath.length === 0 ? name : `${parentPath}/${name}`;
    if ("files" in entry) {
      collectUnpackedAsarFiles(entry, entryPath, output);
    } else if (entry.unpacked) {
      output.push(entryPath);
    }
  }
  return output;
}

const countPayloadFiles = Effect.fn("desktopArtifact.countPayloadFiles")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const pendingDirectories = [root];
  let count = 0;

  while (pendingDirectories.length > 0) {
    const directory = pendingDirectories.pop();
    if (directory === undefined) break;
    const entries = yield* fs.readDirectory(directory);
    for (const entry of entries) {
      const entryPath = path.join(directory, entry);
      const stat = yield* fs.stat(entryPath);
      if (stat.type === "Directory") {
        pendingDirectories.push(entryPath);
      } else if (stat.type === "File") {
        count += 1;
      }
    }
  }

  return count;
});

/**
 * The bundle self-check needs a Windows host; a cross build defers it to
 * scripts/distribution/verify-windows-desktop-artifact.ts.
 */
export const verifyWindowsPackagedRuntime = Effect.fn(
  "desktopArtifact.verifyWindowsPackagedRuntime",
)(function* (input: {
  readonly packagedAppDir: string;
  readonly appExecutableName: string;
  readonly targetArch: typeof BuildArch.Type;
  readonly verbose: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const executablePath = path.join(input.packagedAppDir, input.appExecutableName);
  const executableStat = yield* fs.stat(executablePath).pipe(Effect.orElseSucceed(() => null));
  if (executableStat?.type !== "File") {
    return yield* new WindowsPackagedPayloadValidationError({
      reason: "primary-executable-missing",
      packagedAppDir: input.packagedAppDir,
      missingFiles: [input.appExecutableName],
    });
  }
  const asarPath = path.join(input.packagedAppDir, "resources", WINDOWS_SERVER_ASAR_RESOURCE);
  const hostPlatform = yield* HostProcess.Platform;
  if (hostPlatform !== "win32") {
    yield* Effect.log(
      `[desktop-artifact] Skipped the bundle self-check on a ${hostPlatform} host.`,
    );
    return;
  }
  yield* verifyPackagedBundleIsSelfContained({ asarPath, verbose: input.verbose });
});

interface WindowsPayloadInput {
  readonly stageDistDir: string;
  readonly appExecutableName: string;
  readonly targetArch: typeof BuildArch.Type;
  readonly appVersion: string;
  readonly expectWslRuntime?: boolean;
  readonly expectedWslArchiveSha256?: string;
  readonly fileLimit?: number;
  readonly verbose?: boolean;
}

const validateWslArchive = Effect.fn("desktopArtifact.validateWslArchive")(function* (
  input: Pick<
    WindowsPayloadInput,
    "targetArch" | "appVersion" | "expectWslRuntime" | "expectedWslArchiveSha256"
  >,
  packagedAppDir: string,
  resourcesDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const isFile = (filePath: string) =>
    fs.stat(filePath).pipe(
      Effect.map((stat) => stat.type === "File"),
      Effect.orElseSucceed(() => false),
    );
  const wslArchivePath = path.join(resourcesDir, WSL_RUNTIME_ARCHIVE_NAME);
  const wslArchiveHashPath = path.join(resourcesDir, WSL_RUNTIME_ARCHIVE_HASH_NAME);
  const [hasWslArchive, hasWslArchiveHash] = yield* Effect.all([
    isFile(wslArchivePath),
    isFile(wslArchiveHashPath),
  ]);
  if (
    input.expectWslRuntime === false &&
    ((yield* fs.exists(wslArchivePath)) || (yield* fs.exists(wslArchiveHashPath)))
  ) {
    return yield* new WindowsPackagedPayloadValidationError({
      reason: "windows-edition-invalid",
      packagedAppDir,
      cause: new Error("The native Windows edition must not embed any WSL runtime files."),
    });
  }
  if (input.expectWslRuntime === true && (!hasWslArchive || !hasWslArchiveHash)) {
    return yield* new WindowsPackagedPayloadValidationError({
      reason: "wsl-runtime-missing",
      packagedAppDir,
      missingFiles: [
        ...(hasWslArchive ? [] : [WSL_RUNTIME_ARCHIVE_NAME]),
        ...(hasWslArchiveHash ? [] : [WSL_RUNTIME_ARCHIVE_HASH_NAME]),
      ],
    });
  }
  if (hasWslArchive !== hasWslArchiveHash) {
    return yield* new WindowsPackagedPayloadValidationError({
      reason: "wsl-runtime-missing",
      packagedAppDir,
      missingFiles: [hasWslArchive ? WSL_RUNTIME_ARCHIVE_HASH_NAME : WSL_RUNTIME_ARCHIVE_NAME],
    });
  }
  if (hasWslArchive && hasWslArchiveHash) {
    const invalidWslRuntime = (cause: unknown) =>
      new WindowsPackagedPayloadValidationError({
        reason: "wsl-runtime-invalid",
        packagedAppDir,
        cause,
      });
    const recordedHash = yield* fs
      .readFileString(wslArchiveHashPath)
      .pipe(Effect.mapError(invalidWslRuntime));
    const expectedHash = recordedHash.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(expectedHash)) {
      return yield* invalidWslRuntime(new Error("invalid WSL runtime SHA-256 sidecar"));
    }
    const archiveHash = NodeCrypto.createHash("sha256");
    yield* fs.stream(wslArchivePath).pipe(
      Stream.runForEach((chunk) => Effect.sync(() => archiveHash.update(chunk))),
      Effect.mapError(invalidWslRuntime),
    );
    const actualHash = archiveHash.digest("hex");
    if (
      input.expectedWslArchiveSha256 !== undefined &&
      actualHash !== input.expectedWslArchiveSha256
    ) {
      return yield* invalidWslRuntime(
        new Error("Bundled WSL archive differs from the exact release Linux CLI archive."),
      );
    }
    if (actualHash !== expectedHash) {
      return yield* invalidWslRuntime(
        new Error(`WSL runtime SHA-256 mismatch: expected ${expectedHash}, got ${actualHash}`),
      );
    }

    const listing = yield* spawnAndCollectOutput(
      ChildProcess.make("tar", ["-tzf", WSL_RUNTIME_ARCHIVE_NAME], {
        cwd: resourcesDir,
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      }),
    ).pipe(Effect.mapError(invalidWslRuntime));
    if (listing.exitCode !== 0) {
      return yield* invalidWslRuntime(
        new Error(`tar could not list WSL runtime archive: ${listing.stderr.trim()}`),
      );
    }
    const members = parseWslRuntimeArchiveMembers(listing.stdout);
    // The WSL installer finds t3 under the archive's single stem-named directory.
    const stem = wslRuntimeArchiveStem(input.appVersion, input.targetArch);
    const topLevel = new Set(members.map((member) => member.split("/")[0]));
    if (topLevel.size !== 1 || !topLevel.has(stem)) {
      return yield* invalidWslRuntime(
        new Error(
          `WSL runtime archive must contain a single top-level directory ${stem}, found ${[...topLevel].join(", ") || "nothing"}`,
        ),
      );
    }
    const requiredMembers = [
      "exodus",
      "client",
      "node_modules",
      "runtime/node",
      "runtime/node.LICENSE",
    ].map((member) => `${stem}/${member}`);
    const missingMembers = requiredMembers.filter((member) => !members.includes(member));
    const ptyCandidates = [
      `${stem}/node_modules/node-pty/build/Release/pty.node`,
      `${stem}/node_modules/node-pty/prebuilds/linux-${input.targetArch}/pty.node`,
    ];
    if (!ptyCandidates.some((member) => members.includes(member))) {
      missingMembers.push(...ptyCandidates);
    }
    if (missingMembers.length > 0) {
      return yield* new WindowsPackagedPayloadValidationError({
        reason: "wsl-runtime-invalid",
        packagedAppDir,
        missingFiles: missingMembers,
        cause: new Error("WSL runtime archive is not a Linux CLI release archive"),
      });
    }
    const bundleEntry = members.find(
      (member) => member.endsWith("/bin.mjs") && !member.startsWith(`${stem}/node_modules/`),
    );
    if (bundleEntry !== undefined) {
      return yield* invalidWslRuntime(
        new Error(`WSL runtime archive contains a server bundle entry ${bundleEntry}`),
      );
    }
  }
});

// Both the cross-build and the native verifier check the edition before a release can publish.
export const validateWindowsPackagedVariant = Effect.fn(
  "desktopArtifact.validateWindowsPackagedVariant",
)(function* (
  input: Pick<
    WindowsPayloadInput,
    "targetArch" | "appVersion" | "expectWslRuntime" | "expectedWslArchiveSha256"
  > & {
    readonly packagedAppDir: string;
  },
) {
  const path = yield* Path.Path;
  const resourcesDir = path.join(input.packagedAppDir, "resources");
  yield* validateWslArchive(input, input.packagedAppDir, resourcesDir);
  if (input.expectWslRuntime === undefined) return;
  const invalid = (cause: unknown) =>
    new WindowsPackagedPayloadValidationError({
      reason: "windows-edition-invalid",
      packagedAppDir: input.packagedAppDir,
      cause,
    });
  const metadata = yield* Effect.try({
    try: () => extractFile(path.join(resourcesDir, "app.asar"), "package.json").toString("utf8"),
    catch: invalid,
  }).pipe(
    Effect.flatMap(
      Schema.decodeUnknownEffect(
        Schema.fromJsonString(
          Schema.Struct({ exodusWindowsWslBundled: Schema.Boolean, version: Schema.String }),
        ),
      ),
    ),
    Effect.mapError(invalid),
  );
  if (
    metadata.exodusWindowsWslBundled !== input.expectWslRuntime ||
    metadata.version !== input.appVersion
  ) {
    return yield* invalid(
      new Error(
        "Windows packaged edition or version metadata does not match the requested artifact.",
      ),
    );
  }
});

export const validateWindowsPackagedPayload = Effect.fn(
  "desktopArtifact.validateWindowsPackagedPayload",
)(function* (input: WindowsPayloadInput) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const fileLimit = input.fileLimit ?? WINDOWS_PACKAGED_PAYLOAD_FILE_LIMIT;
  const isFile = (filePath: string) =>
    fs.stat(filePath).pipe(
      Effect.map((stat) => stat.type === "File"),
      Effect.orElseSucceed(() => false),
    );
  const stageEntries = yield* fs.readDirectory(input.stageDistDir);
  let packagedAppDir: string | undefined;

  for (const entry of stageEntries) {
    if (!entry.endsWith("-unpacked")) continue;
    const candidate = path.join(input.stageDistDir, entry);
    const stat = yield* fs.stat(candidate).pipe(Effect.orElseSucceed(() => null));
    if (stat?.type === "Directory") {
      packagedAppDir = candidate;
      break;
    }
  }

  if (packagedAppDir === undefined) {
    return yield* new WindowsPackagedPayloadValidationError({
      reason: "packaged-app-missing",
      packagedAppDir: path.join(input.stageDistDir, "win-unpacked"),
    });
  }

  const resourcesDir = path.join(packagedAppDir, "resources");
  const asarPath = path.join(resourcesDir, WINDOWS_SERVER_ASAR_RESOURCE);
  if (!(yield* fs.exists(asarPath).pipe(Effect.orElseSucceed(() => false)))) {
    return yield* new WindowsPackagedPayloadValidationError({
      reason: "sidecar-missing",
      packagedAppDir,
      missingFiles: [WINDOWS_SERVER_ASAR_RESOURCE],
    });
  }

  const unpackedFiles = yield* Effect.try({
    try: () => {
      // @electron/asar requires host separators even for archive entry names.
      statFile(asarPath, path.join("apps", "server", "dist", "bin.mjs"));
      return [...collectUnpackedAsarFiles(getRawHeader(asarPath).header)].sort();
    },
    catch: (cause) =>
      new WindowsPackagedPayloadValidationError({
        reason: "sidecar-invalid",
        packagedAppDir,
        cause,
      }),
  });
  if (unpackedFiles.length === 0) {
    return yield* new WindowsPackagedPayloadValidationError({
      reason: "sidecar-invalid",
      packagedAppDir,
      cause: new Error("server.asar does not declare any unpacked native files"),
    });
  }

  const missingFiles: string[] = [];
  for (const unpackedFile of unpackedFiles) {
    const unpackedPath = path.join(
      resourcesDir,
      `${WINDOWS_SERVER_ASAR_RESOURCE}.unpacked`,
      ...unpackedFile.split("/"),
    );
    if (!(yield* isFile(unpackedPath))) {
      missingFiles.push(`${WINDOWS_SERVER_ASAR_RESOURCE}.unpacked/${unpackedFile}`);
    }
  }
  if (missingFiles.length > 0) {
    return yield* new WindowsPackagedPayloadValidationError({
      reason: "unpacked-native-missing",
      packagedAppDir,
      missingFiles,
    });
  }

  const resourceMonitorPath = path.join(
    resourcesDir,
    "resource-monitor",
    resourceMonitorExecutableName("win"),
  );
  if (!(yield* isFile(resourceMonitorPath))) {
    return yield* new WindowsPackagedPayloadValidationError({
      reason: "resource-monitor-missing",
      packagedAppDir,
      missingFiles: ["resource-monitor/t3-resource-monitor.exe"],
    });
  }

  yield* validateWindowsPackagedVariant({ ...input, packagedAppDir });

  const fileCount = yield* countPayloadFiles(packagedAppDir);
  if (fileCount > fileLimit) {
    return yield* new WindowsPackagedPayloadValidationError({
      reason: "file-limit-exceeded",
      packagedAppDir,
      fileCount,
      fileLimit,
    });
  }

  yield* verifyWindowsPackagedRuntime({
    packagedAppDir,
    appExecutableName: input.appExecutableName,
    targetArch: input.targetArch,
    verbose: input.verbose ?? false,
  });

  yield* Effect.log(
    `[desktop-artifact] Validated Windows payload (${String(fileCount)} files, ${String(unpackedFiles.length)} sidecar natives).`,
  );
  return { packagedAppDir, fileCount, unpackedFiles } as const;
});

export class MacPackagedAppMissingError extends Schema.TaggedError<MacPackagedAppMissingError>()(
  "MacPackagedAppMissingError",
  { stageDistDir: Schema.String },
) {
  override get message(): string {
    return `Expected electron-builder to leave a packaged .app with Contents/Resources/app.asar under ${this.stageDistDir}/mac*.`;
  }
}

export const validateMacPackagedPayload = Effect.fn("desktopArtifact.validateMacPackagedPayload")(
  function* (input: { readonly stageDistDir: string; readonly verbose?: boolean }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const asarPaths: string[] = [];
    for (const entry of yield* fs.readDirectory(input.stageDistDir)) {
      if (!entry.startsWith("mac")) continue;
      const outputDir = path.join(input.stageDistDir, entry);
      const apps = yield* fs.readDirectory(outputDir).pipe(Effect.orElseSucceed(() => []));
      for (const app of apps) {
        if (app.endsWith(".app")) {
          asarPaths.push(path.join(outputDir, app, "Contents/Resources/app.asar"));
        }
      }
    }
    if (asarPaths.length === 0) {
      return yield* new MacPackagedAppMissingError({ stageDistDir: input.stageDistDir });
    }
    for (const asarPath of asarPaths) {
      yield* verifyPackagedBundleIsSelfContained({ asarPath, verbose: input.verbose ?? false });
    }
    yield* Effect.log(
      `[desktop-artifact] Validated macOS payload (${String(asarPaths.length)} app bundle(s)).`,
    );
  },
);

export class LinuxPackagedAppMissingError extends Schema.TaggedError<LinuxPackagedAppMissingError>()(
  "LinuxPackagedAppMissingError",
  { stageDistDir: Schema.String },
) {
  override get message(): string {
    return `Expected electron-builder to leave resources/app.asar under ${this.stageDistDir}/linux*-unpacked.`;
  }
}

export const validateLinuxPackagedPayload = Effect.fn(
  "desktopArtifact.validateLinuxPackagedPayload",
)(function* (input: { readonly stageDistDir: string; readonly verbose?: boolean }) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const asarPaths = (yield* fs.readDirectory(input.stageDistDir))
    .filter((entry) => entry.startsWith("linux") && entry.endsWith("-unpacked"))
    .map((entry) => path.join(input.stageDistDir, entry, "resources/app.asar"));
  if (asarPaths.length === 0) {
    return yield* new LinuxPackagedAppMissingError({ stageDistDir: input.stageDistDir });
  }
  for (const asarPath of asarPaths) {
    yield* verifyPackagedBundleIsSelfContained({ asarPath, verbose: input.verbose ?? false });
  }
  yield* Effect.log(
    `[desktop-artifact] Validated Linux payload (${String(asarPaths.length)} app bundle(s)).`,
  );
});
