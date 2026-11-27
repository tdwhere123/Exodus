// @effect-diagnostics-next-line nodeBuiltinImport:off -- Immutable blob digests are compared to SQLite on every read.
import * as NodeCrypto from "node:crypto";
import {
  PERSONA_DOCUMENT_MAX_BYTES,
  PersonaDocumentSelector,
  PersonaDocumentTooLargeError,
  PersonaIntegrityError,
  type PersonaDocumentKind,
  type PersonaOwner,
} from "@exodus/contracts/bot";
import { Revision, type BotId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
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
