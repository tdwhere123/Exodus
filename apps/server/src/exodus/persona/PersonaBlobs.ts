// @effect-diagnostics-next-line nodeBuiltinImport:off -- Node exposes exclusive and no-follow file opens.
import * as NodeFS from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Publish immutable files with a no-replace hard link.
import * as NodeFSP from "node:fs/promises";
import {
  PersonaIntegrityError,
  type PersonaDocumentKind,
  type Revision,
} from "@t3tools/contracts/exodus";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import type * as PlatformError from "effect/PlatformError";

import {
  assertSafeRelativePath,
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

const hasCode = (error: unknown, code: string) =>
  typeof error === "object" && error !== null && "code" in error && error.code === code;

class UnsafePersonaPath extends Schema.TaggedError<
  UnsafePersonaPath,
  { readonly brand: unique symbol }
>()("UnsafePersonaPath", {}) {}

const isUnsafePath = Schema.is(UnsafePersonaPath);

async function directoryHandle(directory: string, pin: boolean) {
  const info = await NodeFSP.lstat(directory);
  if (!info.isDirectory()) throw new UnsafePersonaPath();
  if (!pin) return undefined;
  return NodeFSP.open(
    directory,
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_DIRECTORY | NodeFS.constants.O_NOFOLLOW,
  );
}

async function mkdirIfMissing(directory: string) {
  try {
    await NodeFSP.mkdir(directory, { mode: 0o700 });
  } catch (error) {
    if (!hasCode(error, "EEXIST")) throw error;
  }
}

async function withinDirectory<T>(
  directory: string,
  children: ReadonlyArray<string>,
  path: PersonaFileContext["path"],
  pin: boolean,
  use: (directory: string) => Promise<T>,
): Promise<T> {
  await mkdirIfMissing(directory);
  const handle = await directoryHandle(directory, pin);
  try {
    // Descriptor-relative traversal keeps each component pinned while a child is opened.
    const parent = handle === undefined ? directory : `/proc/self/fd/${handle.fd}`;
    const [child, ...rest] = children;
    return child === undefined
      ? await use(parent)
      : await withinDirectory(path.join(parent, child), rest, path, pin, use);
  } finally {
    await handle?.close();
  }
}

async function readExisting(target: string, digest: string) {
  const info = await NodeFSP.lstat(target).catch((error: unknown) => {
    if (hasCode(error, "ENOENT")) return undefined;
    throw error;
  });
  if (info === undefined) return "missing";
  if (!info.isFile()) throw new UnsafePersonaPath();
  const file = await NodeFSP.open(
    target,
    NodeFS.constants.O_RDONLY | (NodeFS.constants.O_NOFOLLOW ?? 0),
  );
  try {
    return sha256Hex(await file.readFile()) === digest ? "match" : "tampered";
  } finally {
    await file.close();
  }
}

async function publishBlob(
  directory: string,
  input: { content: string; digest: string; files: PersonaFileContext },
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
  readonly content: string;
  readonly digest: string;
  readonly documentKind: PersonaDocumentKind;
}) {
  const { files, documentKind } = input;
  const segments = yield* assertSafeRelativePath(input.relativePath, documentKind, null);
  const pinDirectories = (yield* HostProcess.Platform) === "linux";
  const status = yield* Effect.tryPromise({
    try: async () => {
      const stateDir = files.path.dirname(files.root);
      await NodeFSP.mkdir(stateDir, { recursive: true });
      const canonicalState = await NodeFSP.realpath(stateDir);
      const root = files.path.join(canonicalState, files.path.basename(files.root));
      return withinDirectory(root, segments.slice(0, -1), files.path, pinDirectories, (directory) =>
        publishBlob(directory, input),
      );
    },
    catch: (cause) =>
      isUnsafePath(cause) || hasCode(cause, "ELOOP") || hasCode(cause, "ENOTDIR")
        ? new PersonaIntegrityError({ anomaly: "escaped", documentKind, revision: null })
        : new PersonaStorageError({ operation: "write", cause }),
  }).pipe(Effect.uninterruptible);
  if (status !== "match") {
    return yield* new PersonaIntegrityError({ anomaly: "tampered", documentKind, revision: null });
  }
});
