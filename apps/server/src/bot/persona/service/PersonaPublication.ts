import { ownerFromSelector, type PersonaDocumentSelector } from "@exodus/contracts/bot";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import { removePersonaBlob, writePersonaBlob } from "../storage/PersonaBlobs.ts";
import {
  blobRelativePath,
  PersonaStorageError,
  preparePersonaBody,
  type PersonaFileContext,
} from "../storage/PersonaFiles.ts";

interface PublicationInput {
  readonly selector: PersonaDocumentSelector;
  readonly content: string;
}

export const publicationGuard = Semaphore.makeUnsafe(1);

type BlobStatus = Result.Result<void, Effect.Error<ReturnType<typeof writePersonaBlob>>>;
class StagedBlobs extends Context.Reference<
  | {
      readonly root: string;
      readonly sql: SqlClient.SqlClient;
      readonly paths: ReadonlyMap<string, BlobStatus>;
    }
  | undefined
>("@exodus/server/bot/persona/service/PersonaPublication/StagedBlobs", {
  defaultValue: () => undefined,
}) {}

const stage = Effect.fn("PersonaPublication.stage")(function* (
  files: PersonaFileContext,
  inputs: ReadonlyArray<PublicationInput>,
) {
  const paths = new Map<string, BlobStatus>();
  for (const { selector, content } of inputs) {
    const prepared = yield* Effect.result(preparePersonaBody(content));
    // The corresponding batch item reports its own size or write failure.
    if (Result.isFailure(prepared)) continue;
    const { digest } = prepared.success;
    const relativePath = blobRelativePath(ownerFromSelector(selector), selector.kind, digest);
    if (paths.has(relativePath)) continue;
    const status = yield* Effect.result(
      writePersonaBlob({
        files,
        relativePath,
        content,
        digest,
        documentKind: selector.kind,
      }),
    );
    paths.set(relativePath, status);
  }
  return paths;
});

const release = Effect.fn("PersonaPublication.release")(function* (
  files: PersonaFileContext,
  sql: SqlClient.SqlClient,
  paths: ReadonlyMap<string, BlobStatus>,
) {
  for (const [path, status] of paths) {
    if (Result.isFailure(status)) continue;
    yield* sql`SELECT 1 FROM exodus_persona_versions WHERE relative_path = ${path} LIMIT 1`.pipe(
      Effect.flatMap((refs) => (refs.length === 0 ? removePersonaBlob(files, path) : Effect.void)),
      Effect.catch((error) => Effect.logError("Persona staged blob cleanup failed", error)),
    );
  }
});

export const personaPublication = (files: PersonaFileContext) => {
  const withStagedBlobs = Effect.fn("PersonaPublication.withStagedBlobs")(function* <A, E, R>(
    inputs: ReadonlyArray<PublicationInput>,
    use: Effect.Effect<A, E, R>,
  ) {
    if (inputs.length === 0) return yield* use;
    const sql = yield* SqlClient.SqlClient;
    if (
      Option.isSome(yield* Effect.serviceOption(sql.transactionService)) ||
      (yield* StagedBlobs)
    ) {
      return yield* new PersonaStorageError({
        operation: "write",
        cause: "Stage persona before starting the transaction.",
      });
    }
    return yield* Effect.acquireUseRelease(
      stage(files, inputs),
      (paths) => Effect.provideService(use, StagedBlobs, { root: files.root, sql, paths }),
      (paths) => release(files, sql, paths),
    ).pipe(publicationGuard.withPermits(1));
  });

  const publish = Effect.fn("PersonaPublication.publish")(function* <A, E, R>(
    input: PublicationInput,
    path: string,
    commit: Effect.Effect<A, E, R>,
  ) {
    const consume = Effect.gen(function* () {
      const staged = yield* StagedBlobs;
      const sql = yield* SqlClient.SqlClient;
      const status =
        staged?.root === files.root && staged.sql === sql ? staged.paths.get(path) : undefined;
      if (status === undefined) {
        return yield* new PersonaStorageError({
          operation: "write",
          cause: "Persona publication was not staged.",
        });
      }
      if (Result.isFailure(status)) return yield* status.failure;
      return yield* commit;
    });
    return yield* (yield* StagedBlobs) === undefined ? withStagedBlobs([input], consume) : consume;
  });
  return { withStagedBlobs, publish };
};
