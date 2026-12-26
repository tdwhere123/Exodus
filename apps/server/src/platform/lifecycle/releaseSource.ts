import * as HostProcess from "@exodus/shared/HostProcess";
import type { CliReleaseChannel } from "@exodus/shared/cliRelease";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

class InvalidReleaseSource extends Schema.TaggedError<InvalidReleaseSource>()(
  "InvalidReleaseSource",
  {},
) {
  override get message() {
    return "The saved Exodus release source is invalid. Reinstall from a trusted source to replace it.";
  }
}

// Installers write three UTF-8 lines, never shell code: channel, download URL, repository.
export const resolveReleaseSource = Effect.fn("releaseSource.resolve")(function* (baseDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const environment = yield* HostProcess.Environment;
  const overrideBaseUrl = environment.EXODUS_RELEASE_BASE_URL?.trim();
  const saved = overrideBaseUrl
    ? ""
    : yield* fs.readFileString(path.join(baseDir, "cli-runtime", "release-source")).pipe(
        Effect.catchIf(
          (error) => error.reason._tag === "NotFound",
          () => Effect.succeed(""),
        ),
      );
  const [savedChannel, savedBaseUrl, savedRepository] = saved.split(/\r?\n/);
  if (
    saved !== "" &&
    ((savedChannel !== "stable" && savedChannel !== "preview") ||
      !savedBaseUrl ||
      !["https:", "http:"].includes(URL.parse(savedBaseUrl)?.protocol ?? ""))
  ) {
    return yield* new InvalidReleaseSource();
  }
  const baseUrl = overrideBaseUrl || savedBaseUrl?.trim() || undefined;
  // A mirror override must not silently discover versions in the previous source's repository.
  const inferredRepository = baseUrl?.match(
    /^https:\/\/github\.com\/([^/]+\/[^/]+)\/releases\/download\/?$/,
  )?.[1];
  const repository =
    environment.EXODUS_RELEASE_REPOSITORY?.trim() || savedRepository?.trim() || inferredRepository;
  const channel: CliReleaseChannel | undefined =
    savedChannel === "stable" || savedChannel === "preview" ? savedChannel : undefined;
  return { baseUrl, repository, channel };
});

export const recordReleaseSource = Effect.fn("releaseSource.record")(function* (
  baseDir: string,
  source: {
    readonly channel: CliReleaseChannel;
    readonly baseUrl: string;
    readonly repository: string | undefined;
  },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(baseDir, "cli-runtime");
  yield* fs.makeDirectory(directory, { recursive: true });
  const temporary = yield* fs.makeTempFile({ directory, prefix: ".release-source-" });
  yield* fs
    .writeFileString(
      temporary,
      `${source.channel}\n${source.baseUrl}\n${source.repository ?? ""}\n`,
    )
    .pipe(
      Effect.andThen(fs.chmod(temporary, 0o600)),
      Effect.andThen(fs.rename(temporary, path.join(directory, "release-source"))),
      Effect.ensuring(fs.remove(temporary, { force: true }).pipe(Effect.ignore)),
    );
});
