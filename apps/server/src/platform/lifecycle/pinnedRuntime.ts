import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";

import {
  CLI_RELEASE_CHECKSUMS_FILE,
  cliArchiveFileName,
  cliArchivePlatformKey,
  cliArchiveTarCommand,
  cliReleaseAssetUrl,
  type CliArchivePlatformKey,
  parseChecksums,
} from "@exodus/shared/cliRelease";

import * as ProcessRunner from "../process/processRunner.ts";
import {
  PINNED_RUNTIME_STAGING_PREFIX,
  pinnedRuntimeInstallLock,
} from "./pinnedRuntimeLaunchers.ts";
import { pinnedRuntimePaths, type PinnedRuntimePaths } from "./pinnedRuntimePaths.ts";

export {
  findPosixLauncher,
  generatedWindowsShimTarget,
  isVersionExecutable,
  launcherOwnsVersionsDir,
  posixLauncherScript,
  prunePinnedRuntimes,
  readPosixLauncherTarget,
  recordPinnedRuntimeLauncher,
  resolveLauncherPath,
  writePosixLauncher,
} from "./pinnedRuntimeLaunchers.ts";
export {
  pinnedRuntimeCommand,
  pinnedRuntimePaths,
  pinnedRuntimeVersionsDir,
  type PinnedRuntimePaths,
} from "./pinnedRuntimePaths.ts";

const PINNED_RUNTIME_INSTALL_TIMEOUT = Duration.minutes(10);
const PINNED_RUNTIME_DOWNLOAD_STALL_TIMEOUT = Duration.minutes(1);
const PINNED_RUNTIME_ARCHIVE_FILE = "exodus-runtime-archive";

export class PinnedRuntimeInstallError extends Schema.TaggedError<PinnedRuntimeInstallError>()(
  "PinnedRuntimeInstallError",
  {
    step: Schema.String,
    exitCode: Schema.optional(Schema.Number),
    stdoutLength: Schema.optional(Schema.Number),
    stderrLength: Schema.optional(Schema.Number),
    httpStatus: Schema.optional(Schema.Number),
    downloadHost: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.exitCode === undefined
      ? `Pinned runtime install failed while ${this.step}.`
      : `Pinned runtime install failed while ${this.step} (exit code ${this.exitCode}).`;
  }
}

export class PinnedRuntimePreflightBlockedError extends Schema.TaggedError<PinnedRuntimePreflightBlockedError>()(
  "PinnedRuntimePreflightBlockedError",
  {
    version: Schema.String,
    reason: Schema.String,
  },
) {
  override get message(): string {
    return this.reason;
  }
}

export type PinnedRuntimeProgress =
  | { readonly stage: "download"; readonly received: number; readonly total: number | undefined }
  | { readonly stage: "verify" | "extract" | "validate" | "cached" };

/** Tar writes the executable before native packages; only a validated install gets a sentinel. */

interface PinnedRuntimeInstallInput {
  readonly baseDir: string;
  readonly version: string;
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly runner: ProcessRunner.ProcessRunner["Service"];
  readonly validate: (
    paths: PinnedRuntimePaths,
  ) => Effect.Effect<void, PinnedRuntimeInstallError | PinnedRuntimePreflightBlockedError>;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly httpClient: HttpClient.HttpClient;
  readonly releaseBaseUrl?: string | undefined;
  /** Reuse a cached runtime only while the release source still lists it, as a policy mirror does. */
  readonly requirePublishedRelease?: boolean;
  readonly onProgress?: (progress: PinnedRuntimeProgress) => void;
}

// GitHub release downloads intermittently answer 5xx during incidents; a retry usually lands.
const DOWNLOAD_RETRY = { times: 3, schedule: Schedule.exponential("2 seconds") } as const;

const isTransientDownloadFailure = (
  error: HttpClientError.HttpClientError | Cause.TimeoutError,
): boolean => {
  // A slow link stalls past the bound and then recovers; the retry resumes from the bytes held.
  if (error._tag === "TimeoutError") return true;
  // Body bytes are read raw, so a DecodeError is a body that failed after the host answered.
  if (error.reason._tag === "DecodeError") return true;
  const status = error.response?.status;
  return status !== undefined && (status >= 500 || status === 429 || status === 408);
};

const CONTENT_RANGE = /^bytes (\d+)-\d+\/(\d+|\*)$/;

const concatChunks = (chunks: ReadonlyArray<Uint8Array>, length: number): Uint8Array => {
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
};

interface DownloadState {
  chunks: Array<Uint8Array>;
  received: number;
}

// Reads one HTTP response body into the shared resumable buffer inside fetchReleaseAsset.
const readAssetResponse = Effect.fnUntraced(function* (
  response: HttpClientResponse.HttpClientResponse,
  state: DownloadState,
  resume: boolean,
  onProgress?: (progress: PinnedRuntimeProgress) => void,
) {
  if (response.status === 416) return concatChunks(state.chunks, state.received);
  const contentRange =
    response.status === 206 ? CONTENT_RANGE.exec(response.headers["content-range"] ?? "") : null;
  if (response.status === 206 && Number(contentRange?.[1]) !== state.received) {
    state.chunks = [];
    state.received = 0;
    return yield* new HttpClientError.HttpClientError({
      reason: new HttpClientError.DecodeError({
        request: response.request,
        response,
        description: "partial content does not resume the bytes already received",
      }),
    });
  }
  if (contentRange === null) {
    state.chunks = [];
    state.received = 0;
  }
  const length = Number(
    contentRange === null ? response.headers["content-length"] : contentRange[2],
  );
  const total = Number.isFinite(length) && length > 0 ? length : undefined;
  onProgress?.({ stage: "download", received: state.received, total });
  const attemptStart = state.received;
  yield* response.stream.pipe(
    Stream.timeoutOrElse({
      duration: PINNED_RUNTIME_DOWNLOAD_STALL_TIMEOUT,
      orElse: () => Stream.fail(new Cause.TimeoutError()),
    }),
    Stream.runForEach((chunk) =>
      Effect.sync(() => {
        state.chunks.push(chunk);
        state.received += chunk.byteLength;
        onProgress?.({ stage: "download", received: state.received, total });
      }),
    ),
  );
  // A server may end a 206 before the declared total; a retry asks for the rest.
  if (
    resume &&
    contentRange !== null &&
    total !== undefined &&
    state.received > attemptStart &&
    state.received < total
  ) {
    return yield* new HttpClientError.HttpClientError({
      reason: new HttpClientError.DecodeError({
        request: response.request,
        response,
        description: "partial content ended before the declared total",
      }),
    });
  }
  if (total === undefined && state.received > 0) {
    onProgress?.({ stage: "download", received: state.received, total: state.received });
  }
  return concatChunks(state.chunks, state.received);
});

const fetchReleaseAsset = Effect.fn("cloud.pinned_runtime.fetch_release_asset")(function* (
  httpClient: HttpClient.HttpClient,
  url: string,
  step: string,
  // Only a digest-checked asset resumes; anything else restarts at byte 0 on each retry.
  resume: boolean,
  onProgress?: (progress: PinnedRuntimeProgress) => void,
) {
  // Empty after isolation: there is no default GitHub host, so do not GET "".
  if (url.trim() === "") {
    return yield* new PinnedRuntimeInstallError({ step });
  }
  // Bytes from earlier attempts outlive the retry so a stalled download resumes with Range.
  const state: DownloadState = { chunks: [], received: 0 };
  // Bound stalls while holding the install lock, but allow transfers that keep
  // receiving bytes to finish regardless of their total duration.
  return yield* Effect.suspend(() => {
    if (!resume) {
      state.chunks = [];
      state.received = 0;
    }
    return httpClient.execute(
      state.received > 0
        ? HttpClientRequest.get(url).pipe(
            HttpClientRequest.setHeader("range", `bytes=${state.received}-`),
          )
        : HttpClientRequest.get(url),
    );
  }).pipe(
    // A resume answered 416 has nothing after the held bytes to send; the archive
    // checksum decides whether they are the whole file.
    Effect.filterOrElse(
      (response) => state.received > 0 && response.status === 416,
      HttpClientResponse.filterStatusOk,
    ),
    Effect.timeout(PINNED_RUNTIME_DOWNLOAD_STALL_TIMEOUT),
    Effect.flatMap((response) => readAssetResponse(response, state, resume, onProgress)),
    Effect.retry({ ...DOWNLOAD_RETRY, while: isTransientDownloadFailure }),
    Effect.mapError(
      (cause) =>
        new PinnedRuntimeInstallError({
          step: cause._tag === "TimeoutError" ? `${step} (timed out)` : step,
          httpStatus:
            HttpClientError.isHttpClientError(cause) && cause.reason._tag === "StatusCodeError"
              ? cause.reason.response.status
              : undefined,
          downloadHost: URL.parse(
            HttpClientError.isHttpClientError(cause) ? cause.request.url : url,
          )?.host,
          cause,
        }),
    ),
  );
});

const downloadArchive = Effect.fn("cloud.pinned_runtime.download_archive")(function* (
  input: PinnedRuntimeInstallInput,
) {
  const platformKey = cliArchivePlatformKey(input.platform, input.arch);
  if (platformKey === undefined) {
    return yield* new PinnedRuntimeInstallError({
      step: `selecting a Exodus release archive for ${input.platform}-${input.arch}`,
    });
  }
  const httpClient = input.httpClient;
  input.onProgress?.({ stage: "download", received: 0, total: undefined });
  const { fileName, expected } = yield* publishedArchive(input, platformKey);
  const archive = yield* fetchReleaseAsset(
    httpClient,
    cliReleaseAssetUrl(input.version, fileName, input.releaseBaseUrl),
    "downloading the Exodus release archive",
    true,
    input.onProgress,
  );
  input.onProgress?.({ stage: "verify" });
  const digest = yield* Effect.tryPromise({
    try: () => crypto.subtle.digest("SHA-256", archive),
    catch: (cause) =>
      new PinnedRuntimeInstallError({ step: "verifying the Exodus release archive", cause }),
  });
  if (Hex.encode(new Uint8Array(digest)) !== expected) {
    return yield* new PinnedRuntimeInstallError({
      step: "verifying the Exodus release archive checksum",
    });
  }
  return archive;
});

const installFromArchive = Effect.fn("cloud.pinned_runtime.install_archive")(function* (
  input: PinnedRuntimeInstallInput,
  stagingDir: string,
  archive: Uint8Array,
) {
  const { fs, path } = input;
  const archivePath = path.join(stagingDir, PINNED_RUNTIME_ARCHIVE_FILE);
  yield* fs
    .writeFile(archivePath, archive)
    .pipe(
      Effect.mapError(
        (cause) =>
          new PinnedRuntimeInstallError({ step: "writing the Exodus release archive", cause }),
      ),
    );
  input.onProgress?.({ stage: "extract" });
  const extractStep = "extracting the Exodus release archive";
  // Strip the archive's stem directory so the executable lands at <versionDir>/exodus.
  yield* input.runner
    .run({
      command: cliArchiveTarCommand(input.platform, process.env),
      args: ["-xf", archivePath, "-C", stagingDir, "--strip-components=1"],
      timeout: PINNED_RUNTIME_INSTALL_TIMEOUT,
    })
    .pipe(
      Effect.mapError((cause) => new PinnedRuntimeInstallError({ step: extractStep, cause })),
      Effect.filterOrFail(
        (result) => result.code === 0,
        (result) =>
          new PinnedRuntimeInstallError({
            step: extractStep,
            exitCode: Number(result.code),
            stdoutLength: result.stdout.length,
            stderrLength: result.stderr.length,
          }),
      ),
    );
  yield* fs.remove(archivePath, { force: true }).pipe(Effect.ignore);
});

/** The release's archive for this machine and its checksum; fails when the release lists none. */
const publishedArchive = Effect.fn("cloud.pinned_runtime.published_archive")(function* (
  input: PinnedRuntimeInstallInput,
  platformKey: CliArchivePlatformKey,
) {
  const fileName = cliArchiveFileName(input.version, platformKey);
  const checksums = parseChecksums(
    new TextDecoder().decode(
      yield* fetchReleaseAsset(
        input.httpClient,
        cliReleaseAssetUrl(input.version, CLI_RELEASE_CHECKSUMS_FILE, input.releaseBaseUrl),
        "downloading the Exodus release checksums",
        false,
      ),
    ),
  );
  const expected = checksums.get(fileName);
  if (expected === undefined) {
    return yield* new PinnedRuntimeInstallError({
      step: `finding ${fileName} in the Exodus release checksums`,
    });
  }
  return { fileName, expected };
});

const isPinnedRuntimeInstallError = Schema.is(PinnedRuntimeInstallError);

/** Whether an install failed because the release source does not publish the version for this machine. */
export const isUnpublishedRelease = (error: unknown): error is PinnedRuntimeInstallError =>
  isPinnedRuntimeInstallError(error) &&
  (error.step.startsWith("finding ") ||
    (error.step.startsWith("downloading the Exodus release") &&
      HttpClientError.isHttpClientError(error.cause) &&
      error.cause.response?.status === 404));

// Validates, marks complete, and atomically publishes the staged runtime inside ensure_installed.
const publishStagedRuntime = Effect.fnUntraced(function* (
  input: PinnedRuntimeInstallInput,
  stagingDir: string,
  stagingPaths: PinnedRuntimePaths,
  paths: PinnedRuntimePaths,
  archive: Uint8Array,
) {
  const { fs } = input;
  yield* installFromArchive(input, stagingDir, archive);
  input.onProgress?.({ stage: "validate" });
  yield* input.validate(stagingPaths);
  yield* fs
    .writeFileString(stagingPaths.sentinelPath, `${input.version}\n`)
    .pipe(
      Effect.mapError(
        (cause) =>
          new PinnedRuntimeInstallError({ step: "recording the completed install", cause }),
      ),
    );
  const published = yield* fs.rename(stagingDir, paths.versionDir).pipe(
    Effect.as(true),
    Effect.catch((cause) =>
      Effect.all([
        fs.exists(paths.entryPath),
        fs.readFileString(paths.sentinelPath).pipe(Effect.option),
      ]).pipe(
        Effect.mapError(
          (checkCause) =>
            new PinnedRuntimeInstallError({
              step: "checking a concurrently published pinned runtime",
              cause: checkCause,
            }),
        ),
        Effect.flatMap(([publishedEntryExists, publishedSentinel]) =>
          publishedEntryExists &&
          Option.isSome(publishedSentinel) &&
          publishedSentinel.value.trim() === input.version
            ? Effect.succeed(false)
            : Effect.fail(
                new PinnedRuntimeInstallError({
                  step: "publishing the pinned runtime",
                  cause,
                }),
              ),
        ),
      ),
    ),
  );
  if (!published) yield* input.validate(paths);
  return paths;
});

const installPinnedRuntime = Effect.fn("cloud.pinned_runtime.ensure_installed")(function* (
  input: PinnedRuntimeInstallInput,
) {
  const { fs } = input;
  const paths = pinnedRuntimePaths(input.path, input.baseDir, input.version, input.platform);
  const [versionDirExists, entryExists, sentinel] = yield* Effect.all([
    fs.exists(paths.versionDir),
    fs.exists(paths.entryPath),
    fs.readFileString(paths.sentinelPath).pipe(Effect.option),
  ]).pipe(
    Effect.mapError(
      (cause) => new PinnedRuntimeInstallError({ step: "checking the pinned runtime", cause }),
    ),
  );
  const alreadyPinned =
    entryExists && Option.isSome(sentinel) && sentinel.value.trim() === input.version;
  if (alreadyPinned) {
    if (input.requirePublishedRelease === true) {
      const platformKey = cliArchivePlatformKey(input.platform, input.arch);
      if (platformKey === undefined) {
        return yield* new PinnedRuntimeInstallError({
          step: `selecting a Exodus release archive for ${input.platform}-${input.arch}`,
        });
      }
      yield* publishedArchive(input, platformKey);
    }
    input.onProgress?.({ stage: "cached" });
    yield* input.validate(paths);
    return paths;
  }
  if (versionDirExists) {
    yield* fs.remove(paths.versionDir, { recursive: true, force: true }).pipe(
      Effect.mapError(
        (cause) =>
          new PinnedRuntimeInstallError({
            step: "removing an incomplete pinned runtime",
            cause,
          }),
      ),
    );
  }

  const versionsDir = input.path.dirname(paths.versionDir);
  yield* fs.makeDirectory(versionsDir, { recursive: true }).pipe(
    Effect.mapError(
      (cause) =>
        new PinnedRuntimeInstallError({
          step: "preparing the pinned runtime directory",
          cause,
        }),
    ),
  );
  // Downloads are buffered in memory and can take hours; staging only once they finish keeps a
  // staging directory's age a sign of abandonment for prunes in other processes.
  const archive = yield* downloadArchive(input);
  const stagingDir = yield* fs
    .makeTempDirectory({
      directory: versionsDir,
      prefix: PINNED_RUNTIME_STAGING_PREFIX,
    })
    .pipe(
      Effect.mapError(
        (cause) =>
          new PinnedRuntimeInstallError({
            step: "preparing the pinned runtime directory",
            cause,
          }),
      ),
    );
  const stagingPaths: PinnedRuntimePaths = {
    versionDir: stagingDir,
    entryPath: input.path.join(stagingDir, input.path.relative(paths.versionDir, paths.entryPath)),
    sentinelPath: input.path.join(stagingDir, ".install-complete"),
  };

  return yield* publishStagedRuntime(input, stagingDir, stagingPaths, paths, archive).pipe(
    Effect.ensuring(fs.remove(stagingDir, { recursive: true, force: true }).pipe(Effect.ignore)),
  );
});

export const ensurePinnedRuntimeInstalled = (input: PinnedRuntimeInstallInput) =>
  pinnedRuntimeInstallLock.withPermit(installPinnedRuntime(input));
