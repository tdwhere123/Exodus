// @effect-diagnostics-next-line nodeBuiltinImport:off -- Node exposes exclusive and no-follow file opens.
import * as NodeFS from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Publish immutable files with a no-replace hard link.
import * as NodeFSP from "node:fs/promises";
import {
  PERSONA_DOCUMENT_MAX_BYTES,
  PersonaIntegrityError,
  type PersonaDocumentKind,
} from "@exodus/contracts/bot";
import type { Revision } from "@exodus/contracts/protocol/identity";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";

import {
  hasCode,
  isUnsafePath,
  UnsafePersonaPath,
  withinPersonaDirectories,
} from "./PersonaDirectories.ts";
import {
  assertSafeRelativePath,
  PERSONA_TEMP_PREFIX,
  PersonaStorageError,
  sha256Hex,
  type PersonaFileContext,
} from "./PersonaFiles.ts";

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
        readRegularFile(files.path.join(parent, segments[segments.length - 1]!)),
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

async function readRegularFile(target: string) {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = NodeFS.constants;
  const file = await NodeFSP.open(target, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new UnsafePersonaPath();
    if (info.size > PERSONA_DOCUMENT_MAX_BYTES) return undefined;
    const buffer = Buffer.alloc(PERSONA_DOCUMENT_MAX_BYTES + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) return buffer.subarray(0, offset);
      offset += bytesRead;
    }
    return undefined;
  } finally {
    await file.close();
  }
}

const matchesDigest = (bytes: Uint8Array | undefined, digest: string): bytes is Uint8Array =>
  bytes !== undefined && sha256Hex(bytes) === digest;

async function readExisting(target: string, digest: string) {
  try {
    return matchesDigest(await readRegularFile(target), digest) ? "match" : "tampered";
  } catch (error) {
    if (hasCode(error, "ENOENT")) return "missing";
    throw error;
  }
}

async function publishBlob(
  directory: string,
  input: { content: string | Uint8Array; digest: string; files: PersonaFileContext },
) {
  const { path } = input.files;
  const target = path.join(directory, input.digest);
  const existing = await readExisting(target, input.digest);
  if (existing !== "missing") return existing;
  const staging = path.join(directory, `${PERSONA_TEMP_PREFIX}${input.digest}-${uuidV4Unsafe()}`);
  const file = await NodeFSP.open(staging, "wx", 0o600);
  try {
    try {
      await file.writeFile(input.content);
      await file.sync();
    } finally {
      await file.close();
    }
    try {
      await NodeFSP.link(staging, target);
      return "match";
    } catch (error) {
      if (!hasCode(error, "EEXIST")) throw error;
      return await readExisting(target, input.digest);
    }
  } finally {
    await NodeFSP.unlink(staging);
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
          const staged = source.path.join(stagedParent, name);
          const target = destination.path.join(targetParent, name);
          const info = await NodeFSP.lstat(staged, { bigint: true });
          if (!info.isFile()) throw new UnsafePersonaPath();
          try {
            await NodeFSP.link(staged, target);
          } catch (cause) {
            if (hasCode(cause, "EEXIST")) return undefined;
            throw cause;
          }
          return { dev: info.dev, ino: info.ino };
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
        withinPersonaDirectories(files, platform, segments.slice(0, -1), false, async (parent) => {
          const target = files.path.join(parent, segments[segments.length - 1]!);
          if (!matchesDigest(await readRegularFile(target), blob.digest)) return;
          const info = await NodeFSP.lstat(target, { bigint: true });
          // The target and the private staging file must still be the only two names.
          if (
            info.isFile() &&
            info.dev === inode.dev &&
            info.ino === inode.ino &&
            info.nlink === 2n
          ) {
            await NodeFSP.unlink(target);
          }
        }).catch((cause: unknown) => {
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
        NodeFSP.unlink(files.path.join(parent, segments[segments.length - 1]!)),
      ).catch((cause: unknown) => {
        if (!hasCode(cause, "ENOENT")) throw cause;
      }),
    catch: (cause) => new PersonaStorageError({ operation: "remove", cause }),
  });
});
