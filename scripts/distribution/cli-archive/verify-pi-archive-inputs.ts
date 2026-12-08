import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Digest from "effect/crypto/Digest";

import pins from "../../../pins.json" with { type: "json" };

type PiPin = (typeof pins.pi.artifacts)["linux-x64"];
const decodeMetadata = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String,
      version: Schema.String,
      bin: Schema.Struct({ pi: Schema.String }),
    }),
  ),
);

class PiArchiveInputError extends Schema.TaggedError<
  PiArchiveInputError,
  {
    readonly brand: unique symbol;
  }
>()("PiArchiveInputError", { detail: Schema.String }) {
  override get message() {
    return this.detail;
  }
}

/** Build-time content verification only; a byte match does not enable an OS transport. */
export const verifyPiArchiveInputs = Effect.fn("cliArchive.verifyPiInputs")(function* (
  stage: string,
  archiveTarget: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const candidate = Object.entries<PiPin>(pins.pi.artifacts).find(
    ([target]) => target === archiveTarget,
  );
  // All current targets distribute the same npm JS. An unpinned target can still ship the
  // shell and other services, but must not imply it has been admitted by the guarded runner.
  const [referenceTarget, pin] = candidate ?? ["linux-x64", pins.pi.artifacts["linux-x64"]];
  const root = path.join(yield* fs.realPath(stage), "node_modules", pin.package);

  const stagedBytes = Effect.fn("cliArchive.readStagedPiFile")(function* (file: string) {
    if (
      path.relative(file, yield* fs.realPath(file)) !== "" ||
      (yield* fs.stat(file)).type !== "File"
    ) {
      return yield* new PiArchiveInputError({
        detail: `Pi archive input is not a staged regular file: ${file}`,
      });
    }
    return yield* fs.readFile(file);
  });

  const identityError = new PiArchiveInputError({
    detail: `Unexpected staged Pi package identity, version, or CLI entry: ${archiveTarget}`,
  });
  const metadata = yield* decodeMetadata(
    new TextDecoder().decode(yield* stagedBytes(path.join(root, "package.json"))),
  ).pipe(Effect.mapError(() => identityError));
  if (
    metadata.name !== pin.package ||
    metadata.version !== pins.pi.version ||
    metadata.bin.pi !== pin.executableSubpath
  ) {
    return yield* identityError;
  }

  const entry = path.join(root, pin.executableSubpath);
  const inputs = [
    [entry, pin.sha256],
    ...Object.entries(pin.executionGuardInputs).map(
      ([name, hash]) => [path.join(path.dirname(entry), name), hash] as const,
    ),
  ] as const;
  for (const [file, expected] of inputs) {
    const actual = yield* digest.digestHex(Digest.sha256, yield* stagedBytes(file));
    if (actual !== expected) {
      return yield* new PiArchiveInputError({
        detail: `Staged Pi input differs from the source pin: ${file}`,
      });
    }
  }
  return {
    archiveTarget,
    referenceTarget,
    inputsVerified: inputs.length,
    version: pins.pi.version,
  };
});
