#!/usr/bin/env node

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";

export interface PreviewReleaseMetadata {
  readonly baseVersion: string;
  readonly version: string;
  readonly tag: string;
  readonly name: string;
  readonly shortSha: string;
}

const DateSchema = Schema.String.check(Schema.isPattern(/^\d{8}$/));
const RunNumberSchema = Schema.FiniteFromString.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
);
const ShaSchema = Schema.String.check(Schema.isPattern(/^[0-9a-f]{7,40}$/i));
const DesktopPackageJsonSchema = Schema.Struct({
  version: Schema.NonEmptyString,
});

export class InvalidDesktopPackageVersionError extends Schema.TaggedError<InvalidDesktopPackageVersionError>()(
  "InvalidDesktopPackageVersionError",
  {
    version: Schema.String,
  },
) {
  override get message(): string {
    return `Invalid desktop package version '${this.version}'.`;
  }
}

export class PreviewReleaseDesktopPackageError extends Schema.TaggedError<PreviewReleaseDesktopPackageError>()(
  "PreviewReleaseDesktopPackageError",
  {
    operation: Schema.Literals(["read", "decode"]),
    packageJsonPath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to ${this.operation} desktop package metadata at ${this.packageJsonPath}.`;
  }
}

export class PreviewReleaseGitHubOutputConfigError extends Schema.TaggedError<PreviewReleaseGitHubOutputConfigError>()(
  "PreviewReleaseGitHubOutputConfigError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to resolve the GITHUB_OUTPUT path for preview release metadata.";
  }
}

export class PreviewReleaseGitHubOutputAppendError extends Schema.TaggedError<PreviewReleaseGitHubOutputAppendError>()(
  "PreviewReleaseGitHubOutputAppendError",
  {
    outputPath: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to append preview release metadata to ${this.outputPath}.`;
  }
}

const RepoRoot = Effect.service(Path.Path).pipe(
  Effect.flatMap((path) => path.fromFileUrl(new URL("../../..", import.meta.url))),
);
const decodeDesktopPackageJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(DesktopPackageJsonSchema),
);

const resolvePreviewBaseVersion = (version: string) => version.replace(/[-+].*$/, "");

const resolvePreviewTargetVersion = (version: string) => {
  const stableCore = resolvePreviewBaseVersion(version);
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(stableCore);
  if (!match) {
    return Effect.fail(new InvalidDesktopPackageVersionError({ version }));
  }

  const [, major, minor, patch] = match;
  return Effect.succeed(`${major}.${minor}.${Number(patch) + 1}`);
};

const resolvePreviewReleaseMetadata = (
  baseVersion: string,
  date: string,
  runNumber: number,
  sha: string,
): PreviewReleaseMetadata => {
  const shortSha = sha.slice(0, 12);
  const version = `${baseVersion}-preview.${date}.${runNumber}`;
  return {
    baseVersion,
    version,
    tag: `v${version}`,
    name: `Exodus Preview ${version} (${shortSha})`,
    shortSha,
  };
};

const readDesktopBaseVersion = Effect.fn("readDesktopBaseVersion")(function* (
  rootDir: string | undefined,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const workspaceRoot = rootDir ? path.resolve(rootDir) : yield* RepoRoot;
  const packageJsonPath = path.join(workspaceRoot, "apps/desktop/package.json");
  const packageJsonSource = yield* fs.readFileString(packageJsonPath).pipe(
    Effect.mapError(
      (cause) =>
        new PreviewReleaseDesktopPackageError({
          operation: "read",
          packageJsonPath,
          cause,
        }),
    ),
  );
  const packageJson = yield* decodeDesktopPackageJson(packageJsonSource).pipe(
    Effect.mapError(
      (cause) =>
        new PreviewReleaseDesktopPackageError({
          operation: "decode",
          packageJsonPath,
          cause,
        }),
    ),
  );

  return yield* resolvePreviewTargetVersion(packageJson.version);
});

const writePreviewReleaseOutput = Effect.fn("writePreviewReleaseOutput")(function* (
  metadata: PreviewReleaseMetadata,
  githubOutput: boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  const outputLines = [
    `base_version=${metadata.baseVersion}`,
    `version=${metadata.version}`,
    `tag=${metadata.tag}`,
    `name=${metadata.name}`,
    `short_sha=${metadata.shortSha}`,
  ].join("\n");

  if (!githubOutput) {
    yield* Console.log(outputLines);
    return;
  }

  const outputPath = yield* Config.option(Config.NonEmptyString("GITHUB_OUTPUT")).pipe(
    Effect.mapError((cause) => new PreviewReleaseGitHubOutputConfigError({ cause })),
  );
  if (Option.isSome(outputPath)) {
    yield* fs.writeFileString(outputPath.value, `${outputLines}\n`, { flag: "a" }).pipe(
      Effect.mapError(
        (cause) =>
          new PreviewReleaseGitHubOutputAppendError({
            outputPath: outputPath.value,
            cause,
          }),
      ),
    );
    return;
  }

  yield* Console.log(outputLines);
});

const resolvePreviewReleaseCommand = Command.make(
  "resolve-preview-release",
  {
    date: Flag.String("date").pipe(
      Flag.withSchema(DateSchema),
      Flag.withDescription("Preview build date in YYYYMMDD."),
    ),
    runNumber: Flag.String("run-number").pipe(
      Flag.withSchema(RunNumberSchema),
      Flag.withDescription("GitHub Actions run number."),
    ),
    sha: Flag.String("sha").pipe(
      Flag.withSchema(ShaSchema),
      Flag.withDescription("Commit sha for the preview build."),
    ),
    root: Flag.String("root").pipe(
      Flag.withDescription("Optional workspace root directory."),
      Flag.optional,
    ),
    githubOutput: Flag.Boolean("github-output").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Append outputs to GITHUB_OUTPUT when set."),
    ),
  },
  ({ date, runNumber, sha, root, githubOutput }) =>
    readDesktopBaseVersion(Option.getOrUndefined(root)).pipe(
      Effect.map((baseVersion) => resolvePreviewReleaseMetadata(baseVersion, date, runNumber, sha)),
      Effect.flatMap((metadata) => writePreviewReleaseOutput(metadata, githubOutput)),
    ),
).pipe(Command.withDescription("Resolve preview release version metadata."));

if (import.meta.main) {
  Command.run(resolvePreviewReleaseCommand, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
