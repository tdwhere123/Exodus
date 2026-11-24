import {
  PersonaIntegrityError,
  type PersonaDocumentKind,
  type Revision,
} from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as PlatformError from "effect/PlatformError";

import {
  PERSONA_TEMP_PREFIX,
  PersonaStorageError,
  isInsideRoot,
  resolveBlobPath,
  sha256Hex,
  type PersonaFileContext,
} from "./PersonaFiles.ts";

const mapReadError = (
  error: PlatformError.PlatformError,
  documentKind: PersonaDocumentKind,
  revision: Revision | null,
) =>
  error.reason._tag === "NotFound"
    ? new PersonaIntegrityError({ anomaly: "missing", documentKind, revision })
    : new PersonaStorageError({ operation: "read", cause: error });

export const readVerifiedBlob = Effect.fn("PersonaBlobs.readVerified")(function* (input: {
  readonly files: PersonaFileContext;
  readonly relativePath: string;
  readonly digest: string;
  readonly documentKind: PersonaDocumentKind;
  readonly revision: Revision;
}) {
  const { fs, path } = input.files;
  const { realRoot, candidate } = yield* resolveBlobPath(input);
  const realFile = yield* fs.realPath(candidate).pipe(
    Effect.catchTags({
      PlatformError: (error) => mapReadError(error, input.documentKind, input.revision),
    }),
  );
  if (!isInsideRoot(path, realFile, realRoot)) {
    return yield* new PersonaIntegrityError({
      anomaly: "escaped",
      documentKind: input.documentKind,
      revision: input.revision,
    });
  }
  const bytes = yield* fs.readFile(realFile).pipe(
    Effect.catchTags({
      PlatformError: (error) => mapReadError(error, input.documentKind, input.revision),
    }),
  );
  if (sha256Hex(bytes) !== input.digest) {
    return yield* new PersonaIntegrityError({
      anomaly: "tampered",
      documentKind: input.documentKind,
      revision: input.revision,
    });
  }
  return new TextDecoder().decode(bytes);
});

const existingDigest = Effect.fn("PersonaBlobs.existingDigest")(function* (
  fs: FileSystem.FileSystem,
  target: string,
) {
  const bytes = yield* fs.readFile(target).pipe(
    Effect.catchTags({
      PlatformError: (error) =>
        error.reason._tag === "NotFound" ? Effect.undefined : Effect.fail(error),
    }),
  );
  return bytes === undefined ? undefined : sha256Hex(bytes);
});

export const writePersonaBlob = Effect.fn("PersonaBlobs.write")(function* (input: {
  readonly files: PersonaFileContext;
  readonly relativePath: string;
  readonly content: string;
  readonly digest: string;
  readonly documentKind: PersonaDocumentKind;
}) {
  const { fs, path } = input.files;
  yield* fs.makeDirectory(input.files.root, { recursive: true }).pipe(
    Effect.catchTags({
      PlatformError: (cause) => new PersonaStorageError({ operation: "write", cause }),
    }),
  );
  const { realRoot, candidate } = yield* resolveBlobPath({
    files: input.files,
    relativePath: input.relativePath,
    documentKind: input.documentKind,
    revision: null,
  });
  if (!isInsideRoot(path, candidate, realRoot)) {
    return yield* new PersonaIntegrityError({
      anomaly: "escaped",
      documentKind: input.documentKind,
      revision: null,
    });
  }
  const existing = yield* existingDigest(fs, candidate).pipe(
    Effect.catchTags({
      PlatformError: (cause) => new PersonaStorageError({ operation: "read", cause }),
    }),
  );
  if (existing === input.digest) return;
  if (existing !== undefined) {
    return yield* new PersonaIntegrityError({
      anomaly: "tampered",
      documentKind: input.documentKind,
      revision: null,
    });
  }
  yield* writeAtomically(input.files, candidate, input.content, input.digest);
});

const writeAtomically = Effect.fn("PersonaBlobs.writeAtomically")(function* (
  files: PersonaFileContext,
  target: string,
  content: string,
  digest: string,
) {
  const { fs, path } = files;
  const directory = path.dirname(target);
  yield* fs.makeDirectory(directory, { recursive: true }).pipe(
    Effect.catchTags({
      PlatformError: (cause) => new PersonaStorageError({ operation: "write", cause }),
    }),
  );
  const tempPath = path.join(directory, `${PERSONA_TEMP_PREFIX}${digest}`);
  yield* fs.writeFileString(tempPath, content).pipe(
    Effect.catchTags({
      PlatformError: (cause) => new PersonaStorageError({ operation: "write", cause }),
    }),
  );
  yield* fs.rename(tempPath, target).pipe(
    Effect.catchTags({
      PlatformError: (cause) => new PersonaStorageError({ operation: "write", cause }),
    }),
  );
});
