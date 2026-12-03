import {
  PERSONA_DOCUMENT_MAX_BYTES,
  PersonaIntegrityError,
  type PersonaDocumentKind,
} from "@exodus/contracts/bot";
import type { Revision } from "@exodus/contracts/protocol/identity";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";

import { withinPersonaDirectories } from "./PersonaDirectories.ts";
import {
  assertSafeRelativePath,
  hasCode,
  isUnsafePath,
  PERSONA_TEMP_PREFIX,
  PersonaStorageError,
  sha256Hex,
  type PersonaFileContext,
  type PinnedPersonaDirectory,
} from "./PersonaFiles.ts";

const TEXT = new TextEncoder();

const blobError = (
  cause: unknown,
  operation: "read" | "write",
  documentKind: PersonaDocumentKind,
  revision: Revision | null,
) =>
  isUnsafePath(cause)
    ? new PersonaIntegrityError({ anomaly: "escaped", documentKind, revision })
    : operation === "read" && hasCode(cause, "ENOENT")
      ? new PersonaIntegrityError({ anomaly: "missing", documentKind, revision })
      : new PersonaStorageError({ operation, cause });

export interface PersonaBlobIdentity {
  readonly relativePath: string;
  readonly digest: string;
  readonly documentKind: PersonaDocumentKind;
  readonly revision: Revision;
}

type PersonaBlobRead = PersonaBlobIdentity & { readonly files: PersonaFileContext };

// The caller's span covers the pinned read and digest check.
const readVerifiedBlobBytes = Effect.fnUntraced(function* (input: PersonaBlobRead) {
  const { files, documentKind, revision } = input;
  const segments = yield* assertSafeRelativePath(input.relativePath, documentKind, revision);
  const platform = yield* HostProcess.Platform;
  const bytes = yield* Effect.tryPromise({
    try: () =>
      withinPersonaDirectories(files, platform, segments.slice(0, -1), false, (parent) =>
        parent.readRegularFile(segments[segments.length - 1]!, PERSONA_DOCUMENT_MAX_BYTES),
      ),
    catch: (cause) => blobError(cause, "read", documentKind, revision),
  });
  if (!matchesDigest(bytes, input.digest)) {
    return yield* new PersonaIntegrityError({ anomaly: "tampered", documentKind, revision });
  }
  return bytes;
});

export const readVerifiedBlob = Effect.fn("PersonaBlobs.readVerified")((input: PersonaBlobRead) =>
  readVerifiedBlobBytes(input).pipe(Effect.map((bytes) => new TextDecoder().decode(bytes))),
);

const matchesDigest = (bytes: Uint8Array | undefined, digest: string): bytes is Uint8Array =>
  bytes !== undefined && sha256Hex(bytes) === digest;

async function readExisting(directory: PinnedPersonaDirectory, digest: string) {
  try {
    const bytes = await directory.readRegularFile(digest, PERSONA_DOCUMENT_MAX_BYTES);
    return matchesDigest(bytes, digest) ? "match" : "tampered";
  } catch (error) {
    if (hasCode(error, "ENOENT")) return "missing";
    throw error;
  }
}

async function publishBlob(
  directory: PinnedPersonaDirectory,
  input: { content: string | Uint8Array; digest: string },
) {
  const existing = await readExisting(directory, input.digest);
  if (existing !== "missing") return existing;
  const staging = `${PERSONA_TEMP_PREFIX}${input.digest}-${uuidV4Unsafe()}`;
  const bytes = typeof input.content === "string" ? TEXT.encode(input.content) : input.content;
  await directory.writeExclusiveFile(staging, bytes);
  try {
    try {
      await directory.hardLinkTo(staging, directory, input.digest);
      return "match";
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
      return await readExisting(directory, input.digest);
    }
  } finally {
    await directory.unlinkChild(staging);
  }
}

export const writePersonaBlob = Effect.fn("PersonaBlobs.write")(function* (input: {
  readonly files: PersonaFileContext;
  readonly relativePath: string;
  readonly content: string | Uint8Array;
  readonly digest: string;
  readonly documentKind: PersonaDocumentKind;
}) {
  const { files, documentKind } = input;
  const segments = yield* assertSafeRelativePath(input.relativePath, documentKind, null);
  const platform = yield* HostProcess.Platform;
  const status = yield* Effect.tryPromise({
    try: () =>
      withinPersonaDirectories(files, platform, segments.slice(0, -1), true, (directory) =>
        publishBlob(directory, input),
      ),
    catch: (cause) => blobError(cause, "write", documentKind, null),
  }).pipe(Effect.uninterruptible);
  if (status !== "match") {
    return yield* new PersonaIntegrityError({ anomaly: "tampered", documentKind, revision: null });
  }
});

export const copyVerifiedPersonaBlob = Effect.fn("PersonaBlobs.copyVerified")(function* (
  source: PersonaFileContext,
  destination: PersonaFileContext,
  blob: PersonaBlobIdentity,
) {
  const content = yield* readVerifiedBlobBytes({ ...blob, files: source });
  yield* writePersonaBlob({ ...blob, files: destination, content });
  yield* readVerifiedBlobBytes({ ...blob, files: destination });
});

export const hasVerifiedPersonaBlob = Effect.fn("PersonaBlobs.hasVerified")(
  (files: PersonaFileContext, blob: PersonaBlobIdentity) =>
    readVerifiedBlobBytes({ ...blob, files }).pipe(
      Effect.as(true),
      Effect.catchTags({
        PersonaIntegrityError: (error) =>
          error.anomaly === "missing" ? Effect.succeed(false) : Effect.fail(error),
      }),
    ),
);

export const verifyPersonaBlob = Effect.fn("PersonaBlobs.verify")(
  (files: PersonaFileContext, blob: PersonaBlobIdentity) =>
    readVerifiedBlobBytes({ ...blob, files }).pipe(Effect.asVoid),
);

// The private staging link pins the inode until the caller commits or rolls back.
export const linkStagedPersonaBlob = Effect.fn("PersonaBlobs.linkStaged")(function* (
  source: PersonaFileContext,
  destination: PersonaFileContext,
  blob: PersonaBlobIdentity,
) {
  const platform = yield* HostProcess.Platform;
  const segments = yield* assertSafeRelativePath(
    blob.relativePath,
    blob.documentKind,
    blob.revision,
  );
  const parents = segments.slice(0, -1);
  const name = segments[segments.length - 1]!;
  return yield* Effect.tryPromise({
    try: () =>
      withinPersonaDirectories(source, platform, parents, false, (stagedParent) =>
        withinPersonaDirectories(destination, platform, parents, true, async (targetParent) => {
          try {
            return await stagedParent.hardLinkTo(name, targetParent, name);
          } catch (cause) {
            if (hasCode(cause, "EEXIST")) return undefined;
            throw cause;
          }
        }),
      ),
    catch: (cause) => blobError(cause, "write", blob.documentKind, blob.revision),
  });
});

export const unlinkUnreferencedStagedPersonaBlob = Effect.fn("PersonaBlobs.unlinkStaged")(
  function* (
    files: PersonaFileContext,
    blob: PersonaBlobIdentity,
    inode: { readonly dev: bigint; readonly ino: bigint },
  ) {
    const platform = yield* HostProcess.Platform;
    const segments = yield* assertSafeRelativePath(
      blob.relativePath,
      blob.documentKind,
      blob.revision,
    );
    yield* Effect.tryPromise({
      try: () =>
        withinPersonaDirectories(files, platform, segments.slice(0, -1), false, (parent) =>
          parent.unlinkIfUnreferencedStaged(segments[segments.length - 1]!, {
            digest: blob.digest,
            dev: inode.dev,
            ino: inode.ino,
            maxBytes: PERSONA_DOCUMENT_MAX_BYTES,
            matchesDigest,
          }),
        ).catch((cause: unknown) => {
          if (!hasCode(cause, "ENOENT")) throw cause;
        }),
      catch: (cause) => new PersonaStorageError({ operation: "remove", cause }),
    });
  },
);

export const removePersonaBlob = Effect.fn("PersonaBlobs.remove")(function* (
  files: PersonaFileContext,
  relativePath: string,
) {
  const segments = relativePath.split("/");
  const platform = yield* HostProcess.Platform;
  yield* Effect.tryPromise({
    try: () =>
      withinPersonaDirectories(files, platform, segments.slice(0, -1), false, (parent) =>
        parent.unlinkChild(segments[segments.length - 1]!),
      ).catch((cause: unknown) => {
        if (!hasCode(cause, "ENOENT")) throw cause;
      }),
    catch: (cause) => new PersonaStorageError({ operation: "remove", cause }),
  });
});
