// @effect-diagnostics-next-line nodeBuiltinImport:off -- Immutable blob digests are compared to SQLite on every read.
import * as NodeCrypto from "node:crypto";
import {
  PERSONA_DOCUMENT_MAX_BYTES,
  PersonaDocumentSelector,
  PersonaDocumentTooLargeError,
  PersonaIntegrityError,
  Revision,
  type BotId,
  type PersonaDocumentKind,
  type PersonaOwner,
} from "@t3tools/contracts/exodus";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

export const PERSONA_DIRECTORY = "persona";
export const PERSONA_TEMP_PREFIX = ".persona-tmp-";
const DIGEST_PATTERN = /^[0-9a-f]{64}$/;
const TEXT = new TextEncoder();

export class PersonaStorageError extends Schema.TaggedError<PersonaStorageError>()(
  "PersonaStorageError",
  {
    operation: Schema.Literals(["read", "write", "remove", "list"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Persona storage ${this.operation} failed.`;
  }
}

export class PersonaRevisionNotFoundError extends Schema.TaggedError<PersonaRevisionNotFoundError>()(
  "PersonaRevisionNotFoundError",
  {
    selector: PersonaDocumentSelector,
    revision: Schema.NullOr(Revision),
  },
) {
  override get message(): string {
    return "Persona revision was not found.";
  }
}

export interface PersonaFileContext {
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly root: string;
}

const utf8Bytes = (content: string) => TEXT.encode(content);

export const sha256Hex = (bytes: Uint8Array) =>
  NodeCrypto.createHash("sha256").update(bytes).digest("hex");

export const preparePersonaBody = Effect.fn("PersonaFiles.prepareBody")(function* (
  content: string,
) {
  const bytes = utf8Bytes(content);
  if (bytes.byteLength > PERSONA_DOCUMENT_MAX_BYTES) {
    return yield* new PersonaDocumentTooLargeError({
      byteLength: bytes.byteLength,
      maxBytes: PERSONA_DOCUMENT_MAX_BYTES,
    });
  }
  return {
    content,
    digest: sha256Hex(bytes),
    byteLength: bytes.byteLength,
    charLength: content.length,
  };
});

export const botPersonaDirectory = (botId: BotId) =>
  `bot/${encodeURIComponent(botId).replaceAll(".", "%2E")}`;

const ownerDirectory = (owner: PersonaOwner) =>
  owner.kind === "bot" ? botPersonaDirectory(owner.botId) : owner.kind;

export const blobRelativePath = (
  owner: PersonaOwner,
  documentKind: PersonaDocumentKind,
  digest: string,
) => `${ownerDirectory(owner)}/${documentKind}/${digest}`;

export const personaRootFromStateDir = (path: Path.Path, stateDir: string) =>
  path.join(stateDir, PERSONA_DIRECTORY);

export const isInsideRoot = (path: Path.Path, candidate: string, root: string) => {
  const relative = path.relative(root, candidate);
  return (
    relative === "" ||
    (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
  );
};

export const assertSafeRelativePath = Effect.fn("PersonaFiles.assertSafeRelativePath")(function* (
  relativePath: string,
  documentKind: PersonaDocumentKind,
  revision: Revision | null,
) {
  const escaped = new PersonaIntegrityError({ anomaly: "escaped", documentKind, revision });
  if (
    relativePath.includes("\0") ||
    relativePath.includes("..") ||
    relativePath.includes("\\") ||
    relativePath.startsWith("/")
  ) {
    return yield* escaped;
  }
  const segments = relativePath.split("/");
  if (segments.length < 3 || segments.some((segment) => segment === "" || segment === ".")) {
    return yield* escaped;
  }
  if (!DIGEST_PATTERN.test(segments.at(-1)!)) return yield* escaped;
  return segments;
});

const mapReadError = (
  error: PlatformError.PlatformError,
  documentKind: PersonaDocumentKind,
  revision: Revision | null,
) =>
  error.reason._tag === "NotFound"
    ? new PersonaIntegrityError({ anomaly: "missing", documentKind, revision })
    : new PersonaStorageError({ operation: "read", cause: error });

export const resolveBlobPath = Effect.fn("PersonaFiles.resolveBlobPath")(function* (input: {
  readonly files: PersonaFileContext;
  readonly relativePath: string;
  readonly documentKind: PersonaDocumentKind;
  readonly revision: Revision | null;
}) {
  const segments = yield* assertSafeRelativePath(
    input.relativePath,
    input.documentKind,
    input.revision,
  );
  const { fs, path, root } = input.files;
  const realRoot = yield* fs.realPath(root).pipe(
    Effect.catchTags({
      PlatformError: (error) => mapReadError(error, input.documentKind, input.revision),
    }),
  );
  const candidate = path.resolve(root, ...segments);
  if (!isInsideRoot(path, candidate, realRoot)) {
    return yield* new PersonaIntegrityError({
      anomaly: "escaped",
      documentKind: input.documentKind,
      revision: input.revision,
    });
  }
  return { realRoot, candidate, segments };
});
